#include "../fabric_bridge.h"
#ifdef UNIKIT_FABRIC_DESKTOP
#include "jsc-releases.h"
#include <DesktopJSCRuntime.cpp>
#else
#include <jsc/JSCRuntime.cpp>
#endif
#include <react/runtime/JSRuntimeFactory.h>
#include <react/renderer/core/ShadowNode.h>
#include <worklets/NativeModules/WorkletsModuleProxy.h>
#include <worklets/Tools/JSScheduler.h>
#include <worklets/Tools/PlatformLogger.h>
#include <worklets/Tools/UIScheduler.h>
#include <worklets/WorkletRuntime/RuntimeBindings.h>
#ifdef UNIKIT_FABRIC_DESKTOP
#include "../desktop-worklets.h"
#include <jsi/instrumentation.h>
#endif
#ifdef UNIKIT_REANIMATED
#include <worklets/Compat/Holders.h>
#include <reanimated/RuntimeDecorators/RNRuntimeDecorator.h>
#endif
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <deque>
#include <future>
#include <thread>
#include <unistd.h>

struct us_loop_t;
extern "C" void us_wakeup_loop(us_loop_t *loop);

namespace jsi = facebook::jsi;
namespace rn = facebook::react;
namespace wl = worklets;
#ifdef UNIKIT_FABRIC_DESKTOP
void desktop_attach(jsi::Runtime &, std::shared_ptr<rn::CallInvoker>, std::function<double(unsigned)>);
extern "C" void Bun__zeroStackBelow();
bool desktop_surface_stopped();
int desktop_pump(jsi::Runtime &, const std::function<bool()> &);
void desktop_detach(jsi::Runtime &);
#endif

void wl::PlatformLogger::log(const char *v) { std::fprintf(stderr, "[worklets] %s\n", v); }
void wl::PlatformLogger::log(const std::string &v) { log(v.c_str()); }
void wl::PlatformLogger::log(double v) { log(std::to_string(v)); }
void wl::PlatformLogger::log(int v) { log(std::to_string(v)); }
void wl::PlatformLogger::log(bool v) { log(v ? "true" : "false"); }

namespace {
#ifdef UNIKIT_FABRIC_DESKTOP
class DesktopJSC final : public facebook::jsc::JSCRuntime {
  struct Weak final : PointerValue {
    std::shared_ptr<std::optional<jsi::Object>> slot;
    explicit Weak(std::shared_ptr<std::optional<jsi::Object>> value) : slot(std::move(value)) {}
    void invalidate() noexcept override { delete this; }
  };
  struct Modules final : jsi::HostObject {
    std::weak_ptr<jsi::HostObject> target;
    explicit Modules(const std::shared_ptr<jsi::HostObject> &binding) : target(binding) {}
    std::shared_ptr<jsi::HostObject> lock(jsi::Runtime &rt) {
      auto binding = target.lock();
      if (!binding)
        throw jsi::JSError(rt, "Native modules detached");
      return binding;
    }
    jsi::Value get(jsi::Runtime &rt, const jsi::PropNameID &key) override { return lock(rt)->get(rt, key); }
    void set(jsi::Runtime &rt, const jsi::PropNameID &key, const jsi::Value &value) override {
      lock(rt)->set(rt, key, value);
    }
    std::vector<jsi::PropNameID> getPropertyNames(jsi::Runtime &rt) override {
      return lock(rt)->getPropertyNames(rt);
    }
  };
  std::vector<std::shared_ptr<std::optional<jsi::Object>>> slots;
  std::shared_ptr<jsi::HostObject> binding;
  bool installing = false;
  const bool development = std::getenv("FB_METRO_ENTRY") != nullptr;
  std::vector<std::weak_ptr<rn::ShadowNodeWrapper>> shadowRefs;
  void setNativeState(const jsi::Object &object, std::shared_ptr<jsi::NativeState> state) override {
    if (development) {
      if (auto wrapper = std::dynamic_pointer_cast<rn::ShadowNodeWrapper>(state))
        shadowRefs.emplace_back(wrapper);
    }
    JSCRuntime::setNativeState(object, std::move(state));
  }
  jsi::Object createObject(std::shared_ptr<jsi::HostObject> object) override {
    if (!installing)
      return JSCRuntime::createObject(std::move(object));
    if (binding)
      throw std::logic_error("Unexpected extra TurboModule host object");
    binding = std::move(object);
    return JSCRuntime::createObject(std::make_shared<Modules>(binding));
  }

public:
  using JSCRuntime::JSCRuntime;
  ~DesktopJSC() override {
    binding.reset();
    for (const auto &slot : slots)
      slot->reset();
  }
  void installModules(const std::function<void()> &install) {
    installing = true;
    try {
      install();
    } catch (...) {
      installing = false;
      throw;
    }
    installing = false;
    if (!binding)
      throw std::logic_error("Missing TurboModule host object");
  }
  void releaseModules() {
    binding.reset();
    std::fputs("Native module binding released\n", stderr);
  }
  void retireSurface() {
    size_t released = 0;
    for (auto &ref : shadowRefs) {
      if (auto wrapper = ref.lock(); wrapper && wrapper->shadowNode) {
        wrapper->shadowNode.reset();
        ++released;
      }
    }
    shadowRefs.clear();
    std::fprintf(stderr, "Metro retired shadow references=%zu\n", released);
  }
  void drainWeak() {
    releases().drain();
    std::erase_if(shadowRefs, [](const auto &ref) { return ref.expired(); });
    std::erase_if(slots, [](const auto &slot) { return slot.use_count() == 1; });
  }
  jsi::WeakObject createWeakObject(const jsi::Object &object) override {
    auto ctor = global().getPropertyAsFunction(*this, "WeakRef");
    auto ref = ctor.callAsConstructor(*this, object).asObject(*this);
    auto slot = std::make_shared<std::optional<jsi::Object>>(std::move(ref));
    slots.push_back(slot);
    return make<jsi::WeakObject>(new Weak(std::move(slot)));
  }
  jsi::Value lockWeakObject(const jsi::WeakObject &object) override {
    const auto &ref = static_cast<const Weak *>(getPointerValue(object))->slot->value();
    return ref.getPropertyAsFunction(*this, "deref").callWithThis(*this, ref);
  }
};
#else
using DesktopJSC = facebook::jsc::JSCRuntime;
#endif
class BunFactory final : public rn::JSRuntimeFactory {
  JSGlobalContextRef ctx;

public:
  explicit BunFactory(JSGlobalContextRef context) : ctx(context) {}
  std::unique_ptr<rn::JSRuntime> createJSRuntime(std::shared_ptr<rn::MessageQueueThread>) noexcept override {
    try {
      return std::make_unique<rn::JSIRuntimeHolder>(std::make_unique<DesktopJSC>(ctx));
    } catch (...) {
      return nullptr;
    }
  }
};

class Invoker final : public rn::CallInvoker {
  std::mutex mutex;
  std::deque<rn::CallFunc> jobs;
  bool closed = false;
  jsi::Runtime &rt;
  us_loop_t *loop;
  const std::thread::id owner = std::this_thread::get_id();

public:
  Invoker(jsi::Runtime &runtime, us_loop_t *eventLoop) : rt(runtime), loop(eventLoop) {}
  bool onJS() const { return std::this_thread::get_id() == owner; }
  void wake() {
    std::lock_guard lock(mutex);
    if (!closed)
      us_wakeup_loop(loop);
  }
  void invokeAsync(rn::CallFunc &&job) noexcept override {
    {
      std::lock_guard lock(mutex);
      if (closed)
        return;
      jobs.push_back(std::move(job));
      us_wakeup_loop(loop);
    }
  }
  void close() {
    std::deque<rn::CallFunc> abandoned;
    {
      std::lock_guard lock(mutex);
      closed = true;
      abandoned.swap(jobs);
    }
    std::fprintf(stderr, "JS queue closed abandoned=%zu\n", abandoned.size());
  }
  void invokeSync(rn::CallFunc &&job) override {
    if (!onJS())
      throw std::logic_error("cross-thread sync JS invocation unsupported");
    if (closed)
      throw std::logic_error("JS invoker closed");
    job(rt);
  }
  bool pending() {
    std::lock_guard lock(mutex);
    return !jobs.empty();
  }
  void pump() {
    std::deque<rn::CallFunc> batch;
    {
      std::lock_guard lock(mutex);
      batch.swap(jobs);
    }
    for (auto &job : batch)
      invokeSync(std::move(job));
  }
};

class UI final : public wl::UIScheduler {
  std::mutex mutex;
  std::condition_variable wake;
  std::condition_variable idle;
  bool running = false;
  bool requested = false;
  bool stopping = false;
  std::atomic<bool> failed{false};
  us_loop_t *eventLoop;
  std::unique_ptr<wl::WorkletsModuleProxy> retiring;
  std::jthread thread;
  void signal() {
    {
      std::lock_guard lock(mutex);
      requested = true;
    }
    wake.notify_one();
  }
  void loop() {
    for (;;) {
      std::unique_lock lock(mutex);
      wake.wait(lock, [&] { return stopping || requested; });
      if (stopping && !requested) {
        lock.unlock();
        retiring.reset();
        return;
      }
      requested = false;
      running = true;
      lock.unlock();
      try {
        triggerUI([this] { signal(); });
      } catch (const std::exception &e) {
        std::fprintf(stderr, "UI task: %s\n", e.what());
        failed = true;
      } catch (...) {
        failed = true;
      }
      if (failed)
        us_wakeup_loop(eventLoop);
      lock.lock();
      running = false;
      idle.notify_all();
    }
  }

public:
  explicit UI(us_loop_t *loopPtr) : eventLoop(loopPtr), thread([this] { loop(); }) {}
  bool queryIsOnUIThread() const override { return thread.get_id() == std::this_thread::get_id(); }
  bool hasFailed() const { return failed.load(); }
  void scheduleOnUI(std::function<void()> job) override {
    if (canInvokeSync())
      return invokeSync(job, [this] { signal(); });
    {
      std::lock_guard lock(mutex);
      if (stopping)
        throw std::runtime_error("UI stopped");
      UIScheduler::scheduleOnUI(std::move(job));
      requested = true;
    }
    wake.notify_one();
  }
  void sync(std::function<void()> job) {
    if (isOnUIThread())
      return job();
    auto task = std::make_shared<std::packaged_task<void()>>([job = std::move(job)] {
      try {
        job();
      } catch (const std::exception &e) {
        throw std::runtime_error(e.what());
      } catch (...) {
        throw std::runtime_error("unknown UI exception");
      }
    });
    auto result = task->get_future();
    scheduleOnUI([task] { (*task)(); });
    result.get();
  }
  void waitIdle() {
    std::unique_lock lock(mutex);
    idle.wait(lock, [this] { return !running && !requested; });
  }
  void close(std::unique_ptr<wl::WorkletsModuleProxy> proxy = {}) {
    {
      std::lock_guard lock(mutex);
      if (stopping)
        return;
      retiring = std::move(proxy);
      stopping = true;
    }
    wake.notify_one();
    if (thread.joinable())
      thread.join();
  }
  ~UI() override { close(); }
};

class Shared final : public jsi::HostObject {
  std::atomic<double> value{0};
  std::weak_ptr<wl::JSScheduler> scheduler;

public:
  explicit Shared(const std::shared_ptr<wl::JSScheduler> &js) : scheduler(js) {}
  jsi::Value get(jsi::Runtime &rt, const jsi::PropNameID &key) override {
    if (key.utf8(rt) != "value")
      return jsi::Value::undefined();
    return value.load();
  }
  void set(jsi::Runtime &rt, const jsi::PropNameID &key, const jsi::Value &v) override {
    if (key.utf8(rt) != "value" || !v.isNumber() || !std::isfinite(v.getNumber()))
      throw jsi::JSError(rt, "expected finite shared.value");
    value = v.getNumber();
    if (auto js = scheduler.lock(); js && !js->canInvokeSyncOnJS()) {
      std::fprintf(stderr, "Worklets UI pid=%d tid=%d value=%g\n", getpid(), gettid(), value.load());
      js->scheduleOnJS([n = value.load()](jsi::Runtime &main) {
        main.global().getPropertyAsFunction(main, "fbOnResult").call(main, n);
      });
    }
  }
};

struct Host : std::enable_shared_from_this<Host> {
  JSGlobalContextRef ctx;
  std::unique_ptr<rn::JSRuntime> holder;
  std::shared_ptr<Invoker> js;
  std::shared_ptr<UI> ui;
  std::shared_ptr<wl::RNRuntimeStatus> status = std::make_shared<wl::RNRuntimeStatus>();
  std::unique_ptr<wl::WorkletsModuleProxy> proxy;
#ifdef UNIKIT_FABRIC_DESKTOP
  void collectUI() {
    ui->sync([this] {
      proxy->getUIWorkletRuntime()->runSync(
          [](jsi::Runtime &rt) { rt.instrumentation().collectGarbage("Surface stopped"); });
    });
    ui->waitIdle();
    static_cast<DesktopJSC &>(holder->getRuntime()).drainWeak();
  }
#endif
#ifdef UNIKIT_REANIMATED
  std::shared_ptr<reanimated::ReanimatedModuleProxy> animation;
  jsi::Runtime *gestureRuntime = nullptr;
  std::mutex frameMutex;
  std::vector<std::function<void(double)>> frames;
  auto requestFrame() {
    return [weak = weak_from_this()](std::function<void(double)> callback) {
      auto self = weak.lock();
      if (!self)
        throw std::runtime_error("Frame host detached");
      {
        std::lock_guard lock(self->frameMutex);
        self->frames.push_back(std::move(callback));
        if (self->frames.size() > 1)
          return;
      }
      self->js->wake();
    };
  }
  static double timestamp() {
    return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch())
        .count();
  }
  void retireAnimation() {
    if (!animation)
      return;
    ui->sync([this] {
      animation->retireUIEvents();
      decltype(frames) discarded;
      std::lock_guard lock(frameMutex);
      discarded.swap(frames);
    });
    animation.reset();
  }
  void tick() {
    ui->sync([this] {
      decltype(frames) batch;
      {
        std::lock_guard lock(frameMutex);
        batch.swap(frames);
      }
      const auto now = timestamp();
      for (auto &callback : batch)
        callback(now);
      animation->performOperations();
      if (std::getenv("FB_FRAME_PROBE"))
        std::fprintf(stderr, "REA_TICK %d %.3f %zu\n", gettid(), now, batch.size());
    });
  }
#endif
  int result = 0;
  Host(JSGlobalContextRef context, us_loop_t *loop)
      : ctx(context), holder(BunFactory(ctx).createJSRuntime(nullptr)) {
    if (!holder)
      throw std::runtime_error("JSRuntimeFactory failed");
#ifdef UNIKIT_FABRIC_DESKTOP
    static_cast<DesktopJSC &>(holder->getRuntime()).releases().attach(loop);
#endif
    js = std::make_shared<Invoker>(holder->getRuntime(), loop);
    ui = std::make_shared<UI>(loop);
  }
  void attach() {
    auto &rt = holder->getRuntime();
    auto scheduler = std::make_shared<wl::JSScheduler>(rt, js, [j = js] { return j->onJS(); });
    auto bindings = std::make_shared<wl::RuntimeBindings>(wl::RuntimeBindings{
#ifdef UNIKIT_REANIMATED
        requestFrame(), {}, nullptr});
#else
        [](auto) { throw std::logic_error("no display clock in headless host"); }, {}, nullptr});
#endif
    ui->sync([&] {
      proxy = std::make_unique<wl::WorkletsModuleProxy>(scheduler, ui, bindings, status);
      std::fprintf(stderr, "Worklets Hermes created tid=%d\n", gettid());
    });
#ifdef UNIKIT_FABRIC_DESKTOP
    const auto probe = std::getenv("FB_FRAME_PROBE");
    if (probe && std::string_view(probe) == "Motion")
#endif
      proxy->attachToRNRuntime(rt, wl::BundleModeConfig{.enabled = false});
    if (std::getenv("FB_BRIDGE_PROBE") || std::getenv("FB_FRAME_PROBE")) {
      rt.global().setProperty(rt, "fbShared",
                              jsi::Object::createFromHostObject(rt, std::make_shared<Shared>(scheduler)));
      auto bind = [&](const char *name, unsigned argc, jsi::HostFunctionType fn) {
        rt.global().setProperty(rt, name,
                                jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, name),
                                                                      argc, std::move(fn)));
      };
      bind("fbStart", 0, [weak = weak_from_this()](auto &, auto &, auto, auto) {
        auto self = weak.lock();
        if (!self || !self->proxy)
          throw std::runtime_error("Worklets detached");
        self->proxy->start();
        return jsi::Value::undefined();
      });
      bind("fbCommand", 1, [](jsi::Runtime &rt, const auto &, const auto *args, size_t n) {
        if (n != 1 || !args[0].isNumber())
          throw jsi::JSError(rt, "expected integer");
        double input = args[0].getNumber();
        int32_t output;
        if (input < INT32_MIN || input > INT32_MAX || std::trunc(input) != input ||
            fb_host_add(static_cast<int32_t>(input), &output))
          throw jsi::JSError(rt, "unikit command rejected");
        return jsi::Value(output);
      });
      bind("fbFinish", 1, [weak = weak_from_this()](auto &, auto &, const auto *args, size_t n) {
        auto self = weak.lock();
        if (!self)
          throw std::runtime_error("host detached");
        self->result = n == 1 && args[0].isBool() && args[0].getBool() ? 1 : -1;
        return jsi::Value::undefined();
      });
    }
#ifdef UNIKIT_FABRIC_DESKTOP
    desktop_attach(rt, js, [weak = weak_from_this()](unsigned frame) {
      auto self = weak.lock();
      if (!self)
        throw std::runtime_error("UI runtime detached");
      double position = 0;
      self->ui->sync([&] {
        self->proxy->getUIWorkletRuntime()->runSync([&](jsi::Runtime &hermes) {
          auto fn = hermes.global().getPropertyAsFunction(hermes, "__motionFrame");
          position = fn.call(hermes, static_cast<double>(frame)).asNumber();
          std::fprintf(stderr, "HERMES %u %d %.0f\n", frame, gettid(), position);
        });
      });
      return position;
    });
#endif
    std::fprintf(stderr, "RN JSRuntimeFactory pid=%d tid=%d\n", getpid(), gettid());
  }
  bool detach() {
    bool cleared = true;
#ifdef UNIKIT_FABRIC_DESKTOP
    try {
      desktop_detach(holder->getRuntime());
    } catch (...) {
      cleared = false;
    }
#endif
#ifdef UNIKIT_REANIMATED
    if (animation) {
      try {
        ui->waitIdle();
        retireAnimation();
        collectUI();
      } catch (...) {
        cleared = false;
      }
    }
#endif
    for (auto name :
         {"__UI_WORKLET_RUNTIME_HOLDER", "__UI_SCHEDULER_HOLDER", "__reanimatedModuleProxy",
          "_WORKLET_RUNTIME", "_REANIMATED_VERSION_CPP", "_REANIMATED_IS_REDUCED_MOTION", "fbShared",
          "fbStart", "fbCommand", "fbFinish", "fbOnResult", "__workletsModuleProxy", "_WORKLET",
          "__RUNTIME_KIND", "__RUNTIME_NAME", "_WORKLETS_VERSION_CPP", "_startProfiling", "_stopProfiling"}) {
      auto key = JSStringCreateWithUTF8CString(name);
      JSValueRef error = nullptr;
      if (!JSObjectDeleteProperty(ctx, JSContextGetGlobalObject(ctx), key, &error) || error)
        cleared = false;
      JSStringRelease(key);
    }
    ui->close(std::move(proxy));
#ifdef UNIKIT_REANIMATED
    try {
      auto &rt = holder->getRuntime();
      static_cast<DesktopJSC &>(rt).drainWeak();
      auto bun = rt.global().getPropertyAsObject(rt, "Bun");
      bun.getPropertyAsFunction(rt, "gc").callWithThis(rt, bun, true);
    } catch (...) {
      cleared = false;
    }
#endif
    js->close();
    status->setDead();
#ifdef UNIKIT_FABRIC_DESKTOP
    auto &desktopRuntime = static_cast<DesktopJSC &>(holder->getRuntime());
    desktopRuntime.releaseModules();
    desktopRuntime.drainWeak();
#endif
    return cleared && !ui->hasFailed();
  }
};
std::shared_ptr<Host> host;
int detachHost() noexcept {
  auto current = std::move(host);
  if (!current)
    return 1;
  try {
    return current->detach() ? 0 : 1;
  } catch (...) {
    return 2;
  }
}
} // namespace

void unikit_start_ui(std::function<void()> init) { host->ui->sync(std::move(init)); }
#ifdef UNIKIT_FABRIC_DESKTOP
void desktop_retire_surface(jsi::Runtime &rt) {
  static_cast<DesktopJSC &>(rt).retireSurface();
}
void desktop_install_modules(jsi::Runtime &rt, const std::function<void()> &install) {
  static_cast<DesktopJSC &>(rt).installModules(install);
}
bool desktop_animation_pending() {
#ifdef UNIKIT_REANIMATED
  if (host && host->animation) {
    std::lock_guard lock(host->frameMutex);
    return !host->frames.empty();
  }
#endif
  return false;
}
bool desktop_animation_ready() {
#ifdef UNIKIT_REANIMATED
  return host && host->animation && host->proxy;
#else
  return false;
#endif
}
#ifdef UNIKIT_REANIMATED
namespace {
struct GestureReply {
  jsi::Runtime &runtime;
  rn::GestureDecisions *decisions;
};
thread_local GestureReply *gestureReply = nullptr;

jsi::Value setGestureState(jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) {
  auto *reply = gestureReply && &gestureReply->runtime == &rt ? gestureReply->decisions : nullptr;
  if (!reply || count != 2 || !args[0].isNumber() || args[0].getNumber() != reply->handlerTag ||
      !args[1].isNumber())
    throw jsi::JSError(rt, "Gesture state changes require the current Pan touch callback");
  const double state = args[1].getNumber();
  if (state < 1 || state > 5 || state != std::trunc(state) || reply->count == reply->states.size())
    throw jsi::JSError(rt, "Invalid or excessive gesture state changes");
  reply->states[reply->count++] = static_cast<rn::GestureState>(static_cast<int>(state));
  return jsi::Value::undefined();
}
}
#endif
jsi::Runtime *desktop_gesture_bindings(jsi::Runtime &rt) {
#ifdef UNIKIT_REANIMATED
  auto value = rt.global().getProperty(rt, "__RNGH_UI_WORKLET_RUNTIME_HOLDER");
  if (!host || !host->proxy)
    return nullptr;
  if (!value.isObject())
    return value.isUndefined() ? host->gestureRuntime : nullptr;
  auto holder = value.asObject(rt);
  if (!holder.hasNativeState<wl::WorkletRuntimeHolder>(rt))
    return nullptr;
  auto runtime = wl::getWorkletRuntimeFromHolder(rt, holder);
  if (!runtime || runtime != host->proxy->getUIWorkletRuntime())
    return nullptr;
  holder.setNativeState(rt, nullptr);
  if (!desktop_animation_ready() || host->gestureRuntime)
    return host->gestureRuntime;
  host->ui->sync([&] {
    runtime->runSync([](jsi::Runtime &ui) {
      auto key = jsi::PropNameID::forAscii(ui, "_setGestureStateSync");
      ui.global().setProperty(ui, "_setGestureStateSync", jsi::Function::createFromHostFunction(ui, key, 2, setGestureState));
      host->gestureRuntime = &ui;
    });
  });
  return host->gestureRuntime;
#else
  return nullptr;
#endif
}
bool desktop_animation_event(const std::string &name, int tag, const rn::EventPayload &event,
                             rn::GestureDecisions *decisions) {
  bool succeeded = true;
#ifdef UNIKIT_REANIMATED
  if (!desktop_animation_ready())
    return false;
  host->ui->sync([&] {
    auto &animation = *host->animation;
    if (!animation.isAnyHandlerWaitingForEvent(name, tag))
      return;
    auto &rt = wl::getJSIRuntimeFromWorkletRuntime(host->proxy->getUIWorkletRuntime());
    try {
      GestureReply reply{rt, decisions};
      struct Restore {
        GestureReply *previous;
        ~Restore() { gestureReply = previous; }
      } restore{std::exchange(gestureReply, &reply)};
      animation.handleEvent(name, tag, event.asJSIValue(rt), Host::timestamp());
    } catch (const jsi::JSError &) {
      std::fprintf(stderr, "Worklet callback failed: %s\n", name.c_str());
      succeeded = false;
    }
    animation.performOperations();
  });
#endif
  return succeeded;
}
bool desktop_finish_worklets(bool restart) {
  if (!host || !host->proxy)
    return true;
  host->ui->waitIdle();
  if (host->js->pending())
    return false;
#ifdef UNIKIT_REANIMATED
  if (restart && host->animation)
    host->animation->releaseUnmountedNodes(1);
  if (!restart)
    host->retireAnimation();
#endif
  host->collectUI();
  if (host->js->pending())
    return false;
  if (restart)
    return true;
  host->ui->close(std::move(host->proxy));
  static_cast<DesktopJSC &>(host->holder->getRuntime()).drainWeak();
  return true;
}
namespace facebook::react {
class UIManager;
}
std::function<void()> desktop_reanimated(jsi::Runtime &rt, std::shared_ptr<rn::UIManager> manager, bool reducedMotion) {
#ifdef UNIKIT_REANIMATED
  if (!host || host->animation)
    throw jsi::JSError(rt, "Invalid Reanimated lifecycle");
  auto runtimeHolder = rt.global().getPropertyAsObject(rt, "__UI_WORKLET_RUNTIME_HOLDER");
  auto schedulerHolder = rt.global().getPropertyAsObject(rt, "__UI_SCHEDULER_HOLDER");
  auto runtime = wl::getWorkletRuntimeFromHolder(rt, runtimeHolder);
  auto scheduler = wl::getUISchedulerFromHolder(rt, schedulerHolder);
  runtimeHolder.setNativeState(rt, nullptr);
  schedulerHolder.setNativeState(rt, nullptr);
  if (runtime != host->proxy->getUIWorkletRuntime() || scheduler != host->ui)
    throw jsi::JSError(rt, "Unexpected UI runtime or scheduler");
  reanimated::PlatformDepMethodsHolder methods{};
  methods.requestRender = host->requestFrame();
  methods.synchronouslyUpdateUIPropsFunction = [](int, const folly::dynamic &) {
    throw std::logic_error("Linux requires Fabric commits for animated props");
  };
  methods.getAnimationTimestamp = Host::timestamp;
  methods.maybeFlushUIUpdatesQueueFunction = [weak = host->weak_from_this()] {
    if (auto self = weak.lock(); self && self->animation)
      self->animation->performOperations();
  };
  auto animation =
      std::make_shared<reanimated::ReanimatedModuleProxy>(runtime, scheduler, rt, host->js, methods, reducedMotion);
  host->animation = animation;
  host->ui->sync([&] { animation->init(methods); });
  reanimated::RNRuntimeDecorator::decorate(rt, wl::getJSIRuntimeFromWorkletRuntime(runtime), animation);
  animation->initializeFabric(manager);
  std::fprintf(stderr, "Reanimated Fabric initialized\n");
  return [weak = host->weak_from_this()] {
    auto self = weak.lock();
    if (!self)
      throw std::runtime_error("Reanimated detached");
    self->tick();
  };
#else
  throw jsi::JSError(rt, "Reanimated not linked");
#endif
}
void desktop_worklets(jsi::Runtime &rt, bool start) {
  if (!host || !host->proxy || &rt != &host->holder->getRuntime())
    throw jsi::JSError(rt, "Worklets host detached");
  if (start)
    host->proxy->start();
  else
    host->proxy->attachToRNRuntime(rt, wl::BundleModeConfig{.enabled = false});
  std::fprintf(stderr, "Worklets %s tid=%d\n", start ? "started" : "attached", gettid());
}
#endif

extern "C" int unikit_jsi_attach(void *ctx, const void *eventLoop) noexcept {
  if (!ctx || !eventLoop || host)
    return 1;
  try {
    host = std::make_shared<Host>(static_cast<JSGlobalContextRef>(ctx),
                                  static_cast<us_loop_t *>(const_cast<void *>(eventLoop)));
    host->attach();
    return 0;
  } catch (const std::exception &e) {
    std::fprintf(stderr, "attach: %s\n", e.what());
  } catch (...) {
    std::fputs("attach failed\n", stderr);
  }
  if (host && detachHost())
    std::fputs("attach cleanup failed\n", stderr);
  return 2;
}
extern "C" int unikit_jsi_pump() noexcept {
  if (!host)
    return -1;
  try {
#ifdef UNIKIT_FABRIC_DESKTOP
    static_cast<DesktopJSC &>(host->holder->getRuntime()).drainWeak();
#endif
    host->js->pump();
#ifdef UNIKIT_FABRIC_DESKTOP
    if (desktop_surface_stopped())
      Bun__zeroStackBelow();
    host->result = desktop_pump(host->holder->getRuntime(), [] { return host->js->pending(); });
#endif
    return host->ui->hasFailed() ? -1 : host->result;
  } catch (const std::exception &e) {
    std::fprintf(stderr, "JS pump: %s\n", e.what());
  } catch (...) {
    std::fputs("JS pump failed\n", stderr);
  }
  return -1;
}
extern "C" int unikit_jsi_detach() noexcept { return detachHost(); }
extern "C" int unikit_bun_main(int, const char *const *);
extern "C" int32_t fb_static_run(int32_t argc, const char *const *argv) {
  static std::atomic_flag used;
  if (argc < 2 || !argv || used.test_and_set())
    return 1;
  return unikit_bun_main(argc, argv);
}
