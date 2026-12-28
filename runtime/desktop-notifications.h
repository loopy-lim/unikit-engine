#pragma once
#include "desktop-notifications-api.h"
#include <jsi/JSIDynamic.h>
#include <algorithm>
#include <cmath>
#include <map>
#include <string_view>
#include <thread>

class DesktopNotifications final : public TurboModule, public std::enable_shared_from_this<DesktopNotifications> {
  struct Notice {
    folly::dynamic data;
    bool accepted = false;
    bool removing = false;
  };
  struct Relay {
    std::shared_ptr<CallInvoker> js;
    std::weak_ptr<DesktopNotifications> target;
  };
  struct Method {
    const char *name;
    unsigned arity;
  };
  static constexpr Method methods[] = {
      {"getConstants", 0}, {"requestPermissions", 1}, {"checkPermissions", 1}, {"getAuthorizationStatus", 1},
      {"abandonPermissions", 0}, {"getInitialNotification", 0}, {"addListener", 1}, {"removeListeners", 1},
      {"presentLocalNotification", 1}, {"getDeliveredNotifications", 1}, {"removeDeliveredNotifications", 1},
      {"removeAllDeliveredNotifications", 0}, {"getScheduledLocalNotifications", 1}, {"cancelAllLocalNotifications", 0},
      {"cancelLocalNotifications", 1}, {"scheduleLocalNotification", 1}, {"getApplicationIconBadgeNumber", 1},
      {"setApplicationIconBadgeNumber", 1}, {"onFinishRemoteNotification", 2}};

  jsi::Runtime *const owner;
  const std::thread::id thread = std::this_thread::get_id();
  const std::string app;
  std::function<bool()> active;
  bool allowed;
  uint32_t listeners = 0;
  uint64_t serial = 0;
  std::map<uint64_t, Notice> notices;
  Relay relay;
  desktop_notifications *service = nullptr;

  static std::string text(jsi::Runtime &rt, const jsi::Value &value, size_t max) {
    if (!value.isString())
      throw jsi::JSError(rt, "Expected notification text");
    auto source = value.asString(rt);
    if (source.length(rt) > max)
      throw jsi::JSError(rt, "Invalid notification text");
    auto result = source.utf8(rt);
    if (result.size() > max || result.find('\0') != std::string::npos ||
        !jsi::String::strictEquals(rt, source, jsi::String::createFromUtf8(rt, result)))
      throw jsi::JSError(rt, "Invalid notification text");
    return result;
  }

  struct Snapshot {
    size_t remaining = 128;
    size_t bytes = 8192;

    std::string string(jsi::Runtime &rt, const jsi::Value &value) {
      auto result = text(rt, value, bytes);
      bytes -= result.size();
      return result;
    }

    static jsi::Array fields(jsi::Runtime &rt, const jsi::Object &obj) {
      auto object = rt.global().getPropertyAsObject(rt, "Object");
      auto prototype = obj.getPrototype(rt);
      if (!prototype.isNull() && !jsi::Value::strictEquals(rt, prototype, object.getProperty(rt, "prototype")))
        throw jsi::JSError(rt, "Expected plain notification data");
      return object.getPropertyAsFunction(rt, "keys").call(rt, obj).asObject(rt).asArray(rt);
    }

    folly::dynamic copy(jsi::Runtime &rt, const jsi::Value &value, unsigned depth = 0) {
      if (!remaining || depth > 8)
        throw jsi::JSError(rt, "Notification data too large");
      --remaining;
      if (value.isString())
        return string(rt, value);
      if (value.isNull())
        return nullptr;
      if (value.isNumber() && std::isfinite(value.getNumber()))
        return value.getNumber();
      if (value.isBool())
        return value.getBool();
      if (!value.isObject() || value.asObject(rt).isFunction(rt))
        throw jsi::JSError(rt, "Invalid notification data");
      auto obj = value.asObject(rt);
      const bool list = obj.isArray(rt);
      auto entries = list ? obj.asArray(rt) : fields(rt, obj);
      const auto count = entries.size(rt);
      if (count > remaining)
        throw jsi::JSError(rt, "Notification data too large");
      folly::dynamic result = list ? folly::dynamic::array() : folly::dynamic::object();
      for (size_t i = 0; i < count; ++i) {
        auto item = entries.getValueAtIndex(rt, i);
        if (list) {
          result.push_back(copy(rt, item, depth + 1));
        } else {
          auto key = string(rt, item);
          if (key == "__proto__" || key == "constructor" || key == "prototype")
            throw jsi::JSError(rt, "Invalid notification data key");
          result[key] = copy(rt, obj.getProperty(rt, item), depth + 1);
        }
      }
      return result;
    }
  };

  static void received(void *user, uint64_t ticket, desktop_notice_event event) {
    auto &relay = *static_cast<Relay *>(user);
    relay.js->invokeAsync([weak = relay.target, ticket, event](jsi::Runtime &rt) {
      if (auto self = weak.lock(); self && self->active())
        self->complete(rt, ticket, event);
    });
  }

  void complete(jsi::Runtime &rt, uint64_t ticket, desktop_notice_event event) {
    auto it = notices.find(ticket);
    if (it == notices.end())
      return;
    if (event == DESKTOP_NOTICE_ACCEPTED) {
      it->second.accepted = true;
      return;
    }
    auto notice = std::move(it->second);
    notices.erase(it);
    if (event != DESKTOP_NOTICE_ACTIVATED || !notice.accepted || notice.removing || !listeners)
      return;
    auto emitter = rt.global().getProperty(rt, "__rctDeviceEventEmitter");
    if (!emitter.isObject())
      return;
    auto object = std::move(emitter).asObject(rt);
    auto emit = object.getProperty(rt, "emit");
    if (emit.isObject() && emit.asObject(rt).isFunction(rt))
      std::move(emit).asObject(rt).asFunction(rt).callWithThis(
          rt, object, "localNotificationReceived", jsi::valueFromDynamic(rt, notice.data));
  }

  void present(jsi::Runtime &rt, const jsi::Object &input) {
    if (!allowed || !active())
      return;
    auto optional = [&](const char *key, size_t limit) {
      auto value = input.getProperty(rt, key);
      return value.isNull() || value.isUndefined() ? std::string() : text(rt, value, limit);
    };
    auto title = optional("alertTitle", 512);
    auto body = optional("alertBody", 4096);
    auto category = optional("category", 256);
    if (body.empty() && title.empty())
      throw jsi::JSError(rt, "Empty notification");
    auto info = input.getProperty(rt, "userInfo");
    folly::dynamic data = folly::dynamic::object();
    if (!info.isNull() && !info.isUndefined()) {
      if (!info.isObject() || info.asObject(rt).isArray(rt))
        throw jsi::JSError(rt, "Expected notification data object");
      data = Snapshot{}.copy(rt, info);
    }
    if (!allowed || !active())
      return;
    if (notices.size() >= 16 || serial == UINT64_MAX)
      throw jsi::JSError(rt, "Notification queue full");
    if (!service) {
      relay = {jsInvoker_, weak_from_this()};
      service = desktop_notifications_create(received, &relay);
      if (!service)
        throw jsi::JSError(rt, "Notifications unavailable");
    }
    auto ticket = ++serial;
    folly::dynamic payload = folly::dynamic::object("identifier", std::to_string(ticket))("remote", false)
        ("alertTitle", title)("alertBody", body)("userInfo", std::move(data));
    if (!category.empty())
      payload["category"] = category;
    notices.emplace(ticket, Notice{std::move(payload)});
    if (desktop_notifications_send(service, ticket, app.c_str(), title.empty() ? app.c_str() : title.c_str(), body.c_str())) {
      notices.erase(ticket);
      throw jsi::JSError(rt, "Notification not queued");
    }
  }

  void remove(jsi::Runtime &rt, const jsi::Value *ids) {
    std::vector<std::string> selected;
    if (ids) {
      auto list = ids->asObject(rt).asArray(rt);
      auto count = list.size(rt);
      if (count > 16)
        throw jsi::JSError(rt, "Too many notification identifiers");
      for (size_t i = 0; i < count; ++i)
        selected.push_back(text(rt, list.getValueAtIndex(rt, i), 20));
    }
    for (auto &[ticket, notice] : notices) {
      if (notice.removing || (ids && std::find(selected.begin(), selected.end(), std::to_string(ticket)) == selected.end()))
        continue;
      if (desktop_notifications_remove(service, ticket))
        throw jsi::JSError(rt, "Notification removal not queued");
      notice.removing = true;
    }
  }

  static jsi::Value resolved(jsi::Runtime &rt, jsi::Value value) {
    auto promise = rt.global().getPropertyAsObject(rt, "Promise");
    return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(value));
  }

  static jsi::Object permissions(jsi::Runtime &rt, bool alert) {
    jsi::Object result(rt);
    result.setProperty(rt, "alert", alert);
    result.setProperty(rt, "badge", false);
    result.setProperty(rt, "sound", false);
    return result;
  }

  jsi::Value invoke(jsi::Runtime &rt, std::string_view method, const jsi::Value *args, size_t count) {
    auto argument = [&]() -> const jsi::Value & {
      if (count != 1)
        throw jsi::JSError(rt, "Expected one notification argument");
      return args[0];
    };
    auto answer = [&](jsi::Value value) {
      argument().asObject(rt).asFunction(rt).call(rt, std::move(value));
    };
    if (method == "getConstants")
      return jsi::Object(rt);
    if (method == "getInitialNotification")
      return resolved(rt, jsi::Value::null());
    if (method == "requestPermissions") {
      bool alert = argument().asObject(rt).getProperty(rt, "alert").asBool();
      if (alert && active())
        allowed = !app.empty();
      return resolved(rt, permissions(rt, alert && allowed && active()));
    }
    if (method == "abandonPermissions") {
      allowed = false;
      retire();
    } else if (method == "checkPermissions") {
      answer(permissions(rt, allowed && active()));
    } else if (method == "getAuthorizationStatus") {
      answer(jsi::Value(allowed && active() ? 2 : 1));
    } else if (method == "addListener") {
      auto event = text(rt, argument(), 64);
      if ((event != "localNotificationReceived" && event != "remoteNotificationReceived" &&
           event != "remoteNotificationsRegistered" && event != "remoteNotificationRegistrationError") || listeners == UINT32_MAX)
        throw jsi::JSError(rt, "Invalid notification listener");
      ++listeners;
    } else if (method == "removeListeners") {
      double n = argument().asNumber();
      if (n < 0 || n > listeners || std::trunc(n) != n)
        throw jsi::JSError(rt, "Invalid notification listener count");
      listeners -= static_cast<uint32_t>(n);
    } else if (method == "presentLocalNotification") {
      present(rt, argument().asObject(rt));
    } else if (method == "getDeliveredNotifications") {
      folly::dynamic list = folly::dynamic::array();
      for (const auto &[ticket, notice] : notices)
        if (notice.accepted && !notice.removing)
          list.push_back(notice.data);
      answer(jsi::valueFromDynamic(rt, list));
    } else if (method == "removeDeliveredNotifications") {
      remove(rt, &argument());
    } else if (method == "removeAllDeliveredNotifications") {
      remove(rt, nullptr);
    } else if (method == "getScheduledLocalNotifications") {
      answer(jsi::Array(rt, 0));
    } else if (method == "getApplicationIconBadgeNumber") {
      answer(jsi::Value(0));
    } else if (method != "cancelAllLocalNotifications" && method != "cancelLocalNotifications") {
      throw jsi::JSError(rt, "Unsupported notification operation");
    }
    return jsi::Value::undefined();
  }

  void requireOwner(jsi::Runtime &rt) const {
    if (&rt != owner || std::this_thread::get_id() != thread)
      throw jsi::JSError(rt, "Notifications require the RN runtime");
  }

  std::vector<jsi::PropNameID> getPropertyNames(jsi::Runtime &rt) override {
    requireOwner(rt);
    std::vector<jsi::PropNameID> result;
    result.reserve(std::size(methods));
    for (auto method : methods)
      result.push_back(jsi::PropNameID::forAscii(rt, method.name));
    return result;
  }

  jsi::Value create(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    requireOwner(rt);
    auto method = name.utf8(rt);
    auto entry = std::find_if(std::begin(methods), std::end(methods), [&](Method m) { return method == m.name; });
    if (entry == std::end(methods))
      return jsi::Value::undefined();
    return jsi::Function::createFromHostFunction(rt, name, entry->arity,
        [weak = weak_from_this(), owner = owner, thread = thread, method](jsi::Runtime &r, const jsi::Value &,
            const jsi::Value *args, size_t count) -> jsi::Value {
          if (&r != owner || std::this_thread::get_id() != thread)
            throw jsi::JSError(r, "Notifications require the RN runtime");
          auto self = weak.lock();
          if (!self)
            throw jsi::JSError(r, "Notifications detached");
          return self->invoke(r, method, args, count);
        });
  }

public:
  DesktopNotifications(jsi::Runtime &rt, std::shared_ptr<CallInvoker> js, std::string name, std::function<bool()> live)
      : TurboModule("PushNotificationManager", std::move(js)), owner(&rt), app(std::move(name)), active(std::move(live)),
        allowed(!app.empty()) {}

  ~DesktopNotifications() override { retire(); }

  void retire() {
    desktop_notifications_close(std::exchange(service, nullptr));
    notices.clear();
  }
};
