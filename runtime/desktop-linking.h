#pragma once
#include "fabric_bridge.h"
#include <atomic>
#include <cmath>
#include <memory>
#include <optional>
#include <string>
#include <thread>

struct QueuedLink {
  inline static std::atomic_uint pending = 0;
  const uint64_t session;
  const std::string url;

  QueuedLink(uint64_t token, const uint8_t *bytes, uint32_t length)
      : session(token), url(reinterpret_cast<const char *>(bytes), length) {
    ++pending;
  }
  QueuedLink(const QueuedLink &) = delete;
  ~QueuedLink() { --pending; }
};

class Linking final : public TurboModule, public std::enable_shared_from_this<Linking> {
  jsi::Runtime *owner;
  const std::thread::id thread = std::this_thread::get_id();
  std::optional<std::string> initial;
  uint32_t subscriptions = 0;
  uint64_t session = 0;
  bool suspended = false;

  void listen(jsi::Runtime &rt) {
    if (session == UINT64_MAX || fb_link_listen(++session))
      throw jsi::JSError(rt, "Link listener unavailable");
  }

  jsi::Value create(jsi::Runtime &rt, const jsi::PropNameID &name) override {
    if (&rt != owner || std::this_thread::get_id() != thread)
      throw jsi::JSError(rt, "LinkingManager requires the RN runtime");
    auto method = name.utf8(rt);
    if (method != "getInitialURL" && method != "addListener" && method != "removeListeners")
      return jsi::Value::undefined();
    return jsi::Function::createFromHostFunction(rt, name, method == "getInitialURL" ? 0 : 1,
        [weak = weak_from_this(), owner = owner, thread = thread, method](jsi::Runtime &r, const jsi::Value &,
            const jsi::Value *args, size_t count) -> jsi::Value {
          if (&r != owner || std::this_thread::get_id() != thread)
            throw jsi::JSError(r, "LinkingManager requires the RN runtime");
          auto self = weak.lock();
          if (!self)
            throw jsi::JSError(r, "LinkingManager detached");
          if (method == "getInitialURL") {
            auto promise = r.global().getPropertyAsObject(r, "Promise");
            auto url = self->initial ? jsi::Value(jsi::String::createFromUtf8(r, *self->initial)) : jsi::Value::null();
            return promise.getPropertyAsFunction(r, "resolve").callWithThis(r, promise, std::move(url));
          }
          if (method == "addListener") {
            if (count != 1 || !args[0].isString() || args[0].asString(r).utf8(r) != "url" || self->subscriptions == UINT32_MAX)
              throw jsi::JSError(r, "Invalid link subscription");
            if (!self->subscriptions && !self->suspended)
              self->listen(r);
            ++self->subscriptions;
          } else {
            double n = count == 1 && args[0].isNumber() ? args[0].asNumber() : -1;
            if (n < 0 || n > self->subscriptions || std::trunc(n) != n)
              throw jsi::JSError(r, "Invalid link subscription count");
            self->subscriptions -= static_cast<uint32_t>(n);
            if (!self->subscriptions)
              fb_link_stop();
          }
          return jsi::Value::undefined();
        });
  }

public:
  Linking(jsi::Runtime &rt, std::shared_ptr<CallInvoker> js, bool closing)
      : TurboModule("LinkingManager", std::move(js)), owner(&rt), suspended(closing) {
    if (const char *url = std::getenv("FB_INITIAL_URL"))
      initial = url;
  }

  ~Linking() override {
    if (!suspended && subscriptions && std::this_thread::get_id() == thread)
      fb_link_stop();
  }

  void pause() {
    suspended = true;
    fb_link_stop();
  }

  void resume(jsi::Runtime &rt) {
    if (subscriptions)
      listen(rt);
    suspended = false;
  }

  void deliver(jsi::Runtime &rt, uint64_t token, const std::string &url) {
    if (suspended || !subscriptions || token != session)
      return;
    auto value = rt.global().getProperty(rt, "__rctDeviceEventEmitter");
    if (!value.isObject())
      return;
    auto emitter = std::move(value).asObject(rt);
    auto emit = emitter.getProperty(rt, "emit");
    if (!emit.isObject() || !emit.asObject(rt).isFunction(rt))
      return;
    jsi::Object data(rt);
    data.setProperty(rt, "url", jsi::String::createFromUtf8(rt, url));
    std::move(emit).asObject(rt).asFunction(rt).callWithThis(rt, emitter, "url", std::move(data));
  }
};
