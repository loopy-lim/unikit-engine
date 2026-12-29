#include "worklets.h"
#include "desktop-worklets.h"
#include <reanimated/RuntimeDecorators/RNRuntimeDecorator.h>
#include <worklets/Compat/Holders.h>
#include <worklets/NativeModules/WorkletsModuleProxy.h>
#include <worklets/Tools/JSScheduler.h>
#include <worklets/Tools/PlatformLogger.h>
#include <worklets/Tools/UIScheduler.h>
#include <worklets/WorkletRuntime/RuntimeBindings.h>
#include <chrono>
#include <thread>
#include <utility>

namespace jsi = facebook::jsi;
namespace rn = facebook::react;
namespace wl = worklets;

void wl::PlatformLogger::log(const char *v) { std::fprintf(stderr, "[worklets] %s\n", v); }
void wl::PlatformLogger::log(const std::string &v) { log(v.c_str()); }
void wl::PlatformLogger::log(double v) { log(std::to_string(v)); }
void wl::PlatformLogger::log(int v) { log(std::to_string(v)); }
void wl::PlatformLogger::log(bool v) { log(v ? "true" : "false"); }

namespace {
double timestamp() {
  return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

struct UI final : wl::UIScheduler, std::enable_shared_from_this<UI> {
  std::weak_ptr<rn::CallInvoker> queue;
  const std::thread::id owner = std::this_thread::get_id();
  bool queryIsOnUIThread() const override { return std::this_thread::get_id() == owner; }
  void request() {
    if (auto js = queue.lock()) js->invokeAsync([weak = weak_from_this()](jsi::Runtime &) {
      if (auto ui = weak.lock()) ui->triggerUI([&] { ui->request(); });
    });
  }
  void scheduleOnUI(std::function<void()> job) override {
    if (canInvokeSync()) return invokeSync(job, [this] { request(); });
    UIScheduler::scheduleOnUI(std::move(job));
    request();
  }
};

struct Driver final : ClayWorklets, std::enable_shared_from_this<Driver> {
  std::shared_ptr<rn::CallInvoker> js;
  std::shared_ptr<rn::UIManager> manager;
  std::shared_ptr<UI> ui = std::make_shared<UI>();
  std::shared_ptr<wl::RNRuntimeStatus> status = std::make_shared<wl::RNRuntimeStatus>();
  std::unique_ptr<wl::WorkletsModuleProxy> proxy;
  std::shared_ptr<reanimated::ReanimatedModuleProxy> animation;
  std::vector<std::function<void(double)>> frames;
  bool started = false;
  jsi::Runtime *gestureRuntime = nullptr;

  auto requestFrame() {
    return [weak = weak_from_this()](std::function<void(double)> fn) {
      if (auto self = weak.lock()) {
        self->js->invokeAsync([weak, fn = std::move(fn)](jsi::Runtime &) mutable {
          if (auto driver = weak.lock(); driver && driver->proxy) driver->frames.push_back(std::move(fn));
        });
      }
    };
  }
  bool pending() const override { return !frames.empty(); }
  void tick() override {
    auto time = timestamp();
    for (auto &fn : std::exchange(frames, {})) fn(time);
    if (animation) animation->performOperations();
  }
  void event(const char *name, int tag, const rn::EventPayload &payload) override {
    if (!animation || !animation->isAnyHandlerWaitingForEvent(name, tag)) return;
    auto &rt = wl::getJSIRuntimeFromWorkletRuntime(proxy->getUIWorkletRuntime());
    animation->handleEvent(name, tag, payload.asJSIValue(rt), timestamp());
    animation->performOperations();
  }
  void stop() override {
    gestureRuntime = nullptr;
    status->setDead();
    frames.clear();
    if (animation) animation->retireUIEvents();
    animation.reset();
    proxy.reset();
  }
  void attach(jsi::Runtime &rt) {
    if (proxy) throw jsi::JSError(rt, "Worklets already attached");
    auto scheduler = std::make_shared<wl::JSScheduler>(rt, js, [id = ui->owner] { return std::this_thread::get_id() == id; });
    auto bindings = std::make_shared<wl::RuntimeBindings>(wl::RuntimeBindings{requestFrame(), {}, nullptr});
    proxy = std::make_unique<wl::WorkletsModuleProxy>(scheduler, ui, bindings, status);
    proxy->attachToRNRuntime(rt, wl::BundleModeConfig{.enabled = false});
  }
  void installAnimation(jsi::Runtime &rt) {
    if (!started || animation) throw jsi::JSError(rt, "Invalid Reanimated lifecycle");
    auto holder = rt.global().getPropertyAsObject(rt, "__UI_WORKLET_RUNTIME_HOLDER");
    auto scheduler = rt.global().getPropertyAsObject(rt, "__UI_SCHEDULER_HOLDER");
    auto runtime = wl::getWorkletRuntimeFromHolder(rt, holder);
    if (runtime != proxy->getUIWorkletRuntime() || wl::getUISchedulerFromHolder(rt, scheduler) != ui)
      throw jsi::JSError(rt, "Unexpected Reanimated runtime");
    holder.setNativeState(rt, nullptr);
    scheduler.setNativeState(rt, nullptr);
    reanimated::PlatformDepMethodsHolder methods{};
    methods.requestRender = requestFrame();
    methods.getAnimationTimestamp = timestamp;
    methods.synchronouslyUpdateUIPropsFunction = [](int, const folly::dynamic &) {
      throw std::logic_error("Linux requires Fabric commits for animated props");
    };
    methods.maybeFlushUIUpdatesQueueFunction = [weak = weak_from_this()] {
      if (auto driver = weak.lock(); driver && driver->animation) driver->animation->performOperations();
    };
    animation = std::make_shared<reanimated::ReanimatedModuleProxy>(runtime, ui, rt, js, methods, false);
    animation->init(methods);
    reanimated::RNRuntimeDecorator::decorate(rt, wl::getJSIRuntimeFromWorkletRuntime(runtime), animation);
    animation->initializeFabric(manager);
  }
};
thread_local std::weak_ptr<Driver> currentDriver;
}

bool desktop_animation_ready() {
  auto driver = currentDriver.lock();
  return driver && driver->animation && driver->proxy;
}

jsi::Runtime *desktop_gesture_bindings(jsi::Runtime &rt) {
  auto driver = currentDriver.lock();
  if (!driver || !driver->animation || !driver->proxy) return nullptr;
  auto value = rt.global().getProperty(rt, "__RNGH_UI_WORKLET_RUNTIME_HOLDER");
  if (!value.isObject()) return value.isUndefined() ? driver->gestureRuntime : nullptr;
  auto holder = value.asObject(rt);
  if (!holder.hasNativeState<wl::WorkletRuntimeHolder>(rt)) return nullptr;
  auto runtime = wl::getWorkletRuntimeFromHolder(rt, holder);
  if (!runtime || runtime != driver->proxy->getUIWorkletRuntime()) return nullptr;
  holder.setNativeState(rt, nullptr);
  if (!driver->gestureRuntime) {
    auto &ui = wl::getJSIRuntimeFromWorkletRuntime(runtime);
    rn::GestureReply::install(ui);
    driver->gestureRuntime = &ui;
  }
  return driver->gestureRuntime;
}

bool desktop_animation_event(const std::string &name, int tag, const rn::EventPayload &payload,
                             rn::GestureDecisions *decisions) {
  auto driver = currentDriver.lock();
  if (!driver || !driver->animation || !driver->proxy) return false;
  auto &ui = wl::getJSIRuntimeFromWorkletRuntime(driver->proxy->getUIWorkletRuntime());
  rn::GestureReply reply(ui, decisions);
  driver->event(name.c_str(), tag, payload);
  return true;
}

std::shared_ptr<ClayWorklets> installWorklets(jsi::Runtime &rt, jsi::Object &modules,
    std::shared_ptr<rn::CallInvoker> queue, std::shared_ptr<rn::UIManager> manager) {
  auto driver = std::make_shared<Driver>();
  currentDriver = driver;
  driver->js = queue;
  driver->ui->queue = queue;
  driver->manager = std::move(manager);
  auto bind = [&](jsi::Object &module, const char *name, unsigned arity, auto method) {
    module.setProperty(rt, name, jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, name), arity,
        [weak = driver->weak_from_this(), method](jsi::Runtime &rt, const auto &, const auto *args, size_t count) -> jsi::Value {
          auto self = weak.lock();
          if (!self) throw jsi::JSError(rt, "Worklets detached");
          method(*self, rt, args, count);
          return true;
        }));
  };
  jsi::Object worklets(rt), reanimated(rt);
  bind(worklets, "installTurboModule", 1, [](Driver &self, auto &rt, const auto *args, size_t count) {
    if (count != 1 || !args[0].isBool() || args[0].getBool()) throw jsi::JSError(rt, "Worklets requires non-bundle mode");
    self.attach(rt);
  });
  bind(worklets, "start", 0, [](Driver &self, auto &rt, auto, size_t) {
    if (!self.proxy || self.started) throw jsi::JSError(rt, "Invalid Worklets startup");
    self.proxy->start();
    self.started = true;
  });
  bind(reanimated, "installTurboModule", 0, [](Driver &self, auto &rt, auto, size_t) { self.installAnimation(rt); });
  modules.setProperty(rt, "WorkletsModule", std::move(worklets));
  modules.setProperty(rt, "ReanimatedModule", std::move(reanimated));
  return driver;
}
