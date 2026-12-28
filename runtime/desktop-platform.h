#pragma once
#include "fabric_bridge.h"
#include "desktop-preferences.h"
#include <deque>
#include <filesystem>
#include <optional>
#include <thread>

class PlatformEvents : public TurboModule {
  uint32_t subscriptions = 0;

public:
  PlatformEvents(const char *name, std::shared_ptr<CallInvoker> js) : TurboModule(name, js) {
    methodMap_["addListener"] = {1,
                                 [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t count) {
                                   if (!count || !args[0].isString())
                                     throw jsi::JSError(rt, "Invalid event name");
                                   ++static_cast<PlatformEvents &>(m).subscriptions;
                                   return jsi::Value::undefined();
                                 }};
    methodMap_["removeListeners"] = {
        1, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t count) {
          auto &listeners = static_cast<PlatformEvents &>(m).subscriptions;
          double n = count ? args[0].asNumber() : -1;
          if (n < 0 || n > listeners || std::trunc(n) != n)
            throw jsi::JSError(rt, "Invalid listener count");
          listeners -= uint32_t(n);
          return jsi::Value::undefined();
        }};
  }
};
class DesktopPreferences {
  desktop_preferences *watch = nullptr;
  desktop_settings last{};
  std::function<void()> notify;
  std::optional<bool> forced;

public:
  static std::shared_ptr<DesktopPreferences> open(std::shared_ptr<CallInvoker> js) {
    auto state = std::make_shared<DesktopPreferences>();
    state->notify = [js, weak = std::weak_ptr(state)] {
      js->invokeAsync([weak](jsi::Runtime &rt) {
        if (auto current = weak.lock(); current && current->watch)
          current->update(rt);
      });
    };
    state->watch = desktop_preferences_open([](void *fn) { (*static_cast<std::function<void()> *>(fn))(); }, &state->notify);
    state->last = state->read();
    return state;
  }
  void close() { desktop_preferences_close(std::exchange(watch, nullptr)); }
  ~DesktopPreferences() { close(); }
  desktop_settings read() const {
    auto value = desktop_preferences_read(watch);
    value.dark = forced.value_or(value.dark == 1);
    return value;
  }
  void overrideScheme(std::optional<bool> next) {
    if (forced != next) {
      forced = next;
      notify();
    }
  }
  void update(jsi::Runtime &rt) {
    const auto next = read();
    const auto old = std::exchange(last, next);
    auto emitter = rt.global().getProperty(rt, "__rctDeviceEventEmitter");
    if (!emitter.isObject())
      return;
    auto object = emitter.asObject(rt);
    auto emit = object.getPropertyAsFunction(rt, "emit");
    if (old.dark != next.dark) {
      jsi::Object preference(rt);
      preference.setProperty(rt, "colorScheme", jsi::String::createFromAscii(rt, next.dark ? "dark" : "light"));
      emit.callWithThis(rt, object, "appearanceChanged", std::move(preference));
    }
    if (old.reader != next.reader && next.reader >= 0)
      emit.callWithThis(rt, object, "screenReaderChanged", bool(next.reader));
    if (old.reduced != next.reduced && next.reduced >= 0)
      emit.callWithThis(rt, object, "reduceMotionChanged", bool(next.reduced));
  }
};
class AccessibilityManager final : public PlatformEvents {
  std::shared_ptr<DesktopPreferences> state;
  static jsi::Value preference(jsi::Runtime &rt, const jsi::Value *args, size_t count, int value) {
    if (count != 2)
      throw jsi::JSError(rt, "Expected success and error callbacks");
    if (value < 0)
      args[1].asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "GSettings preference unavailable"));
    else
      args[0].asObject(rt).asFunction(rt).call(rt, bool(value));
    return jsi::Value::undefined();
  }
public:
  AccessibilityManager(std::shared_ptr<CallInvoker> js, std::shared_ptr<DesktopPreferences> prefs)
      : PlatformEvents("AccessibilityManager", js), state(std::move(prefs)) {
    methodMap_["getCurrentVoiceOverState"] = {2, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t n) {
      return preference(rt, args, n, static_cast<AccessibilityManager &>(m).state->read().reader);
    }};
    methodMap_["getCurrentReduceMotionState"] = {2, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t n) {
      return preference(rt, args, n, static_cast<AccessibilityManager &>(m).state->read().reduced);
    }};
  }
};
class DesktopAppearance final : public PlatformEvents {
  std::shared_ptr<DesktopPreferences> state;
public:
  DesktopAppearance(std::shared_ptr<CallInvoker> js, std::shared_ptr<DesktopPreferences> prefs)
      : PlatformEvents("Appearance", std::move(js)), state(std::move(prefs)) {
    methodMap_["getColorScheme"] = {
        0, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *, size_t) {
          auto &self = static_cast<DesktopAppearance &>(m);
          return jsi::Value(jsi::String::createFromAscii(rt, self.state->read().dark ? "dark" : "light"));
        }};
    methodMap_["setColorScheme"] = {
        1, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t n) {
          auto &self = static_cast<DesktopAppearance &>(m);
          if (n != 1 || !args[0].isString())
            throw jsi::JSError(rt, "Expected a color scheme");
          const auto style = args[0].asString(rt).utf8(rt);
          std::optional<bool> next;
          if (style == "dark")
            next = true;
          else if (style == "light")
            next = false;
          else if (style != "auto" && style != "unspecified")
            throw jsi::JSError(rt, "Invalid color scheme: " + style);
          self.state->overrideScheme(next);
          return jsi::Value::undefined();
        }};
  }
};
class DevSettings final : public PlatformEvents {
  jsi::Runtime *owner;
  const std::thread::id thread = std::this_thread::get_id();

public:
  static constexpr uint32_t menuKey = 13;
  std::vector<std::string> items;
  static void press(jsi::Runtime &rt, std::string title) {
    auto emitter = rt.global().getPropertyAsObject(rt, "__rctDeviceEventEmitter");
    jsi::Object data(rt);
    data.setProperty(rt, "title", jsi::String::createFromUtf8(rt, title));
    emitter.getPropertyAsFunction(rt, "emit").callWithThis(rt, emitter, "didPressMenuItem", std::move(data));
  }
  static void reload(jsi::Runtime &rt) {
    auto result = rt.global().getPropertyAsFunction(rt, "__unikitReload").call(rt);
    if (result.isBool() && !result.getBool())
      return;
    if (fb_request_stop(0))
      throw jsi::JSError(rt, "Unable to stop development surface");
  }
  DevSettings(jsi::Runtime &rt, std::shared_ptr<CallInvoker> js, bool development)
      : PlatformEvents("DevSettings", js), owner(&rt) {
    if (!development)
      return;
    methodMap_["addMenuItem"] = {1, [](jsi::Runtime &rt, TurboModule &module, const jsi::Value *args, size_t n) {
      auto &settings = static_cast<DevSettings &>(module);
      if (&rt != settings.owner || std::this_thread::get_id() != settings.thread)
        throw jsi::JSError(rt, "DevSettings requires the RN runtime");
      if (n != 1 || !args[0].isString())
        throw jsi::JSError(rt, "Expected a development menu title");
      auto title = args[0].asString(rt);
      if (title.length(rt) > 1000)
        throw jsi::JSError(rt, "Invalid development menu title");
      auto text = title.utf8(rt);
      if (text.empty() || text.size() > 1000 ||
          std::any_of(text.begin(), text.end(), [](unsigned char c) { return c < 32 || c == 127; }) ||
          !jsi::String::strictEquals(rt, title, jsi::String::createFromUtf8(rt, text)))
        throw jsi::JSError(rt, "Invalid development menu title");
      auto &items = settings.items;
      if (std::find(items.begin(), items.end(), text) != items.end())
        return jsi::Value::undefined();
      if (items.size() >= menuKey - 1)
        throw jsi::JSError(rt, "At most 12 development shortcuts are supported");
      items.push_back(std::move(text));
      std::fprintf(stderr, "Dev menu F%zu registered\n", items.size());
      return jsi::Value::undefined();
    }};
    methodMap_["metroDisconnected"] = {0, [](jsi::Runtime &rt, TurboModule &, const jsi::Value *, size_t) {
      if (fb_request_stop(1))
        throw jsi::JSError(rt, "Failed to stop disconnected development surface");
      return jsi::Value::undefined();
    }};
    methodMap_["reload"] = {0, [](jsi::Runtime &rt, TurboModule &, const jsi::Value *, size_t) {
      reload(rt);
      return jsi::Value::undefined();
    }};
    methodMap_["onFastRefresh"] = {0, [](jsi::Runtime &, TurboModule &, const jsi::Value *, size_t) {
      std::fprintf(stderr, "React Fast Refresh applied\n");
      return jsi::Value::undefined();
    }};
  }
};
class DesktopDevMenu final : public TurboModule {
  jsi::Runtime *owner;
  const std::thread::id thread = std::this_thread::get_id();
  std::function<void(jsi::Runtime &, uint32_t)> dispatch;

public:
  DesktopDevMenu(jsi::Runtime &rt, std::shared_ptr<CallInvoker> js,
                 std::function<void(jsi::Runtime &, uint32_t)> fn)
      : TurboModule("DevMenu", std::move(js)), owner(&rt), dispatch(std::move(fn)) {
    methodMap_["show"] = {0, [](jsi::Runtime &rt, TurboModule &module, const jsi::Value *, size_t) {
      return static_cast<DesktopDevMenu &>(module).invoke(rt, DevSettings::menuKey);
    }};
    methodMap_["reload"] = {0, [](jsi::Runtime &rt, TurboModule &module, const jsi::Value *, size_t) {
      return static_cast<DesktopDevMenu &>(module).invoke(rt, 0);
    }};
  }

  jsi::Value invoke(jsi::Runtime &rt, uint32_t key) {
    if (owner != &rt || thread != std::this_thread::get_id())
      throw jsi::JSError(rt, "DevMenu requires the RN runtime");
    dispatch(rt, key);
    return jsi::Value::undefined();
  }
};
class SettingsManager final : public TurboModule {
public:
  explicit SettingsManager(std::shared_ptr<CallInvoker> js) : TurboModule("SettingsManager", js) {
    methodMap_["getConstants"] = {0, [](jsi::Runtime &rt, TurboModule &, const jsi::Value *, size_t) {
      return rt.global().getPropertyAsFunction(rt, "__unikitSettings").call(rt);
    }};
    methodMap_["setValues"] = {1, [](jsi::Runtime &rt, TurboModule &, const jsi::Value *args, size_t n) {
      if (!n || !args[0].isObject())
        throw jsi::JSError(rt, "Expected settings object");
      return rt.global().getPropertyAsFunction(rt, "__unikitSettings").call(rt, args[0], false);
    }};
    methodMap_["deleteValues"] = {1, [](jsi::Runtime &rt, TurboModule &, const jsi::Value *args, size_t n) {
      if (!n || !args[0].isObject() || !args[0].asObject(rt).isArray(rt))
        throw jsi::JSError(rt, "Expected setting keys");
      return rt.global().getPropertyAsFunction(rt, "__unikitSettings").call(rt, args[0], true);
    }};
  }
};
class ClipboardReads : public std::enable_shared_from_this<ClipboardReads> {
  std::shared_ptr<CallInvoker> js;
  struct Request {
    jsi::Function resolve, reject;
  };
  std::deque<Request> pending;
  std::jthread worker;
  bool closed = false;

  void start(jsi::Runtime &rt) try {
    worker = std::jthread([queue = js, weak = weak_from_this()] {
      std::string text(limit, '\0');
      const auto size = fb_clipboard_read(reinterpret_cast<uint8_t *>(text.data()), limit);
      const bool ok = size >= 0 && uint32_t(size) <= limit;
      text.resize(ok ? size : 0);
      queue->invokeAsync([weak, ok, text = std::move(text)](jsi::Runtime &rt) {
        auto self = weak.lock();
        if (!self || self->closed)
          return;
        auto result = std::move(self->pending.front());
        self->pending.pop_front();
        if (!self->pending.empty())
          self->start(rt);
        if (ok)
          result.resolve.call(rt, jsi::String::createFromUtf8(rt, text));
        else
          result.reject.call(rt, "Clipboard read failed");
      });
    });
  } catch (const std::system_error &) {
    auto failed = std::exchange(pending, {});
    for (auto &request : failed)
      request.reject.call(rt, "Clipboard worker unavailable");
  }
public:
  static constexpr uint32_t limit = 1024 * 1024;
  explicit ClipboardReads(std::shared_ptr<CallInvoker> queue) : js(std::move(queue)) {}
  jsi::Value read(jsi::Runtime &rt) {
    auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
    auto begin = jsi::Function::createFromHostFunction(
        rt, jsi::PropNameID::forAscii(rt, "readClipboard"), 2,
        [weak = weak_from_this()](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) {
          if (count != 2)
            throw jsi::JSError(rt, "Invalid clipboard Promise executor");
          auto reject = args[1].asObject(rt).asFunction(rt);
          auto self = weak.lock();
          if (!self || self->closed || self->pending.size() >= 8)
            return reject.call(rt, "Clipboard unavailable");
          self->pending.push_back({args[0].asObject(rt).asFunction(rt), std::move(reject)});
          if (self->pending.size() == 1)
            self->start(rt);
          return jsi::Value::undefined();
        });
    return promise.callAsConstructor(rt, begin);
  }
  void close() {
    closed = true;
    pending.clear();
    if (worker.joinable())
      worker.join();
  }
};
class DesktopClipboard final : public PlatformEvents {
  std::shared_ptr<ClipboardReads> reads;
public:
  DesktopClipboard(const char *name, std::shared_ptr<CallInvoker> js, std::shared_ptr<ClipboardReads> reader)
      : PlatformEvents(name, js), reads(std::move(reader)) {
    methodMap_["getConstants"] = {0, [](jsi::Runtime &rt, TurboModule &, const jsi::Value *, size_t) {
      return jsi::Value(jsi::Object(rt));
    }};
    methodMap_["getString"] = {0, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *, size_t) {
      return static_cast<DesktopClipboard &>(m).reads->read(rt);
    }};
    methodMap_["setString"] = {1, [](jsi::Runtime &rt, TurboModule &, const jsi::Value *args, size_t count) {
      if (count != 1 || !args[0].isString())
        throw jsi::JSError(rt, "Expected clipboard text");
      auto text = args[0].asString(rt).utf8(rt);
      if (text.size() > ClipboardReads::limit || fb_clipboard_write(reinterpret_cast<const uint8_t *>(text.data()), uint32_t(text.size())))
        throw jsi::JSError(rt, "Clipboard write failed");
      return jsi::Value::undefined();
    }};
  }
};
class AppState final : public PlatformEvents {
public:
  bool active;
  const char *state() const { return active ? "active" : "inactive"; }
  AppState(std::shared_ptr<CallInvoker> js, bool focused) : PlatformEvents("AppState", js), active(focused) {
    methodMap_["getConstants"] = {
        0, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *, size_t) -> jsi::Value {
          jsi::Object state(rt);
          state.setProperty(rt, "initialAppState", static_cast<AppState &>(m).state());
          return state;
        }};
    methodMap_["getCurrentAppState"] = {
        2, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t n) {
          if (!n)
            throw jsi::JSError(rt, "Missing state callback");
          jsi::Object state(rt);
          state.setProperty(rt, "app_state", static_cast<AppState &>(m).state());
          args[0].asObject(rt).asFunction(rt).call(rt, std::move(state));
          return jsi::Value::undefined();
        }};
  }
};
class ImageLoader final : public TurboModule {
  struct Query {
    jsi::Function resolve, reject;
  };
  struct Pending {
    uint64_t next = 0;
    std::unordered_map<uint64_t, Query> sizes;
  };
  std::shared_ptr<Pending> pending = std::make_shared<Pending>();
  std::function<bool(uint64_t, const std::string &)> submit;
public:
  void retire() { pending->sizes.clear(); }
  void complete(jsi::Runtime &rt, const fb_image_ready &image) {
    auto query = pending->sizes.extract(image.transaction);
    if (query.empty())
      return;
    if (image.width && image.height)
      query.mapped().resolve.call(rt, jsi::Array::createWithElements(rt, image.width, image.height));
    else
      query.mapped().reject.call(rt, "Image load failed");
  }
  ImageLoader(std::shared_ptr<CallInvoker> js, std::function<bool(uint64_t, const std::string &)> submit)
      : TurboModule("ImageLoader", js), submit(std::move(submit)) {
    methodMap_["getSize"] = {
        1, [](jsi::Runtime &rt, TurboModule &module, const jsi::Value *args, size_t count) -> jsi::Value {
          auto promise = rt.global().getPropertyAsObject(rt, "Promise");
          auto uri = count ? args[0].asString(rt).utf8(rt) : std::string{};
          if (uri.starts_with("https://") || uri.starts_with("http://")) {
            auto weak = std::weak_ptr(static_cast<ImageLoader &>(module).pending);
            auto begin = jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, "imageSize"), 2,
                [weak, submit = static_cast<ImageLoader &>(module).submit, uri = std::move(uri)](jsi::Runtime &rt, const auto &, const auto *args, size_t count) {
                  if (count != 2)
                    throw jsi::JSError(rt, "Invalid image Promise executor");
                  auto pending = weak.lock();
                  auto reject = args[1].asObject(rt).asFunction(rt);
                  auto resolve = args[0].asObject(rt).asFunction(rt);
                  if (!pending || pending->sizes.size() >= 64 || uri.size() > 8192 || !submit(++pending->next, uri))
                    return reject.call(rt, "Image query unavailable");
                  pending->sizes.emplace(pending->next, Query{std::move(resolve), std::move(reject)});
                  return jsi::Value::undefined();
                });
            return promise.asFunction(rt).callAsConstructor(rt, begin);
          }
          int32_t width, height;
          if (uri.size() > UINT32_MAX || fb_image_size(reinterpret_cast<const uint8_t *>(uri.data()),
                                                       uint32_t(uri.size()), &width, &height))
            return promise.getPropertyAsFunction(rt, "reject")
                .callWithThis(rt, promise, jsi::String::createFromAscii(rt, "Unsupported local image"));
          return promise.getPropertyAsFunction(rt, "resolve")
              .callWithThis(rt, promise, jsi::Array::createWithElements(rt, width, height));
        }};
  }
};
class StatusBar final : public TurboModule {
  std::string style = "default";
  bool hidden = false;

public:
  explicit StatusBar(std::shared_ptr<CallInvoker> js) : TurboModule("StatusBarManager", js) {
    methodMap_["getConstants"] = {
        0, [](jsi::Runtime &rt, TurboModule &, const jsi::Value *, size_t) -> jsi::Value {
          jsi::Object constants(rt);
          constants.setProperty(rt, "HEIGHT", 0);
          return constants;
        }};
    methodMap_["setStyle"] = {
        2, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t count) {
          auto &bar = static_cast<StatusBar &>(m);
          bar.style = count && args[0].isString() ? args[0].asString(rt).utf8(rt) : "default";
          std::fprintf(stderr, "StatusBar desktop height=0 style=%s\n", bar.style.c_str());
          return jsi::Value::undefined();
        }};
    methodMap_["setHidden"] = {2, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t count) {
                                 if (!count || !args[0].isBool())
                                   throw jsi::JSError(rt, "Invalid visibility");
                                 static_cast<StatusBar &>(m).hidden = args[0].getBool();
                                 return jsi::Value::undefined();
                               }};
  }
};
class DeviceInfo final : public TurboModule {
public:
  fb_viewport viewport;
  static jsi::Object dimensions(jsi::Runtime &rt, fb_viewport v) {
    auto size = [&](uint32_t w, uint32_t h) {
      jsi::Object result(rt);
      result.setProperty(rt, "width", double(w));
      result.setProperty(rt, "height", double(h));
      result.setProperty(rt, "scale", v.scale);
      result.setProperty(rt, "fontScale", 1);
      return result;
    };
    jsi::Object dims(rt);
    dims.setProperty(rt, "windowPhysicalPixels", size(v.width, v.height));
    dims.setProperty(rt, "screenPhysicalPixels", size(v.screen_width, v.screen_height));
    return dims;
  }
  DeviceInfo(std::shared_ptr<CallInvoker> js, fb_viewport initial)
      : TurboModule("DeviceInfo", js), viewport(initial) {
    methodMap_["getConstants"] = {
        0, [](jsi::Runtime &rt, TurboModule &module, const jsi::Value *, size_t) -> jsi::Value {
          jsi::Object constants(rt);
          constants.setProperty(rt, "Dimensions", dimensions(rt, static_cast<DeviceInfo &>(module).viewport));
          return constants;
        }};
  }
};
class SourceCode final : public TurboModule {
public:
  explicit SourceCode(std::shared_ptr<CallInvoker> js) : TurboModule("SourceCode", js) {
    methodMap_["getConstants"] = {
        0, [](jsi::Runtime &rt, TurboModule &, const jsi::Value *, size_t) -> jsi::Value {
          auto path = std::getenv("FB_BUNDLE_PATH");
          std::error_code ec;
          const auto bundle = std::filesystem::canonical(path ? path : "", ec);
          if (ec || !std::filesystem::is_regular_file(bundle, ec))
            throw jsi::JSError(rt, "Missing FB_BUNDLE_PATH");
          jsi::Object constants(rt);
          constants.setProperty(rt, "scriptURL",
                                jsi::String::createFromUtf8(rt, "file://" + bundle.string()));
          return constants;
        }};
  }
};
