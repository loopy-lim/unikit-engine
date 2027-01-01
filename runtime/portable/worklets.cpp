#include "worklets.h"
#include "desktop-worklets.h"
#ifdef UNIKIT_SKIA
#include "host.h"
#endif
#include <reanimated/RuntimeDecorators/RNRuntimeDecorator.h>
#include <worklets/Compat/Holders.h>
#include <worklets/NativeModules/WorkletsModuleProxy.h>
#include <worklets/Tools/JSScheduler.h>
#include <worklets/Tools/PlatformLogger.h>
#include <worklets/Tools/UIScheduler.h>
#include <worklets/WorkletRuntime/RuntimeBindings.h>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <deque>
#include <exception>
#include <memory>
#include <mutex>
#include <thread>
#include <utility>
#include <vector>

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

#ifdef UNIKIT_SKIA
struct WaitSlot {
  std::mutex mutex;
  std::condition_variable cv;
  bool done = false;
  std::exception_ptr error;
  void finish() {
    {
      std::lock_guard lock(mutex);
      done = true;
    }
    cv.notify_all();
  }
  void fail(std::exception_ptr failure) {
    {
      std::lock_guard lock(mutex);
      error = std::move(failure);
      done = true;
    }
    cv.notify_all();
  }
};

void waitPumping(const std::shared_ptr<rn::CallInvoker> &js, WaitSlot &slot) {
  auto *pump = dynamic_cast<HostInvokerPump *>(js.get());
  while (true) {
    if (pump) pump->pumpSyncTasks();
    std::unique_lock lock(slot.mutex);
    if (slot.done) {
      auto error = slot.error;
      lock.unlock();
      if (error) std::rethrow_exception(error);
      return;
    }
    slot.cv.wait_for(lock, std::chrono::milliseconds(1));
  }
}

struct Driver;

thread_local std::weak_ptr<Driver> currentDriver;

struct UI final : wl::UIScheduler, std::enable_shared_from_this<UI> {
  std::mutex mutex;
  std::condition_variable cv;
  std::condition_variable finishedCv;
  std::deque<std::function<void()>> jobs;
  std::thread workerThread;
  std::atomic<std::thread::id> workerId{};
  bool started = false;
  bool closing = false;
  bool finished = false;
  std::function<void()> onStart;
  std::function<void()> wakeHost;
  std::mutex failureMutex;
  std::exception_ptr failure;
  std::atomic<bool> failed{false};

  ~UI() override {
    {
      std::lock_guard lock(mutex);
      closing = true;
      jobs.clear();
    }
    cv.notify_all();
    if (workerThread.joinable() && std::this_thread::get_id() != workerThread.get_id()) workerThread.join();
  }

  bool onUI() const {
    auto id = workerId.load();
    return id != std::thread::id{} && std::this_thread::get_id() == id;
  }

  bool queryIsOnUIThread() const override { return onUI(); }

  bool isStarted() {
    std::lock_guard lock(mutex);
    return started;
  }

  bool hasFailure() const { return failed.load(); }

  std::exception_ptr takeFailure() {
    std::lock_guard lock(failureMutex);
    auto error = std::exchange(failure, nullptr);
    failed.store(false);
    return error;
  }

  void start(std::function<void()> init, std::function<void()> wake) {
    {
      std::lock_guard lock(mutex);
      if (started) return;
      started = true;
      onStart = std::move(init);
      wakeHost = std::move(wake);
      workerThread = std::thread([this] { run(); });
    }
    cv.notify_all();
  }

  void run() {
    workerId.store(std::this_thread::get_id());
    std::function<void()> init;
    {
      std::lock_guard lock(mutex);
      init = std::move(onStart);
      onStart = {};
    }
    if (init) init();
    std::unique_lock lock(mutex);
    for (;;) {
      cv.wait(lock, [&] { return closing || !jobs.empty(); });
      if (jobs.empty()) {
        if (closing) break;
        continue;
      }
      auto job = std::move(jobs.front());
      jobs.pop_front();
      lock.unlock();
      try {
        job();
      } catch (...) {
        std::lock_guard failLock(failureMutex);
        if (!failure) failure = std::current_exception();
        failed.store(true);
      }
      lock.lock();
      auto wake = wakeHost;
      bool shouldWake = !closing;
      lock.unlock();
      if (shouldWake && wake) wake();
      lock.lock();
    }
    finished = true;
    workerId.store(std::thread::id{});
    finishedCv.notify_all();
  }

  void scheduleOnUI(std::function<void()> job) override {
    {
      std::lock_guard lock(mutex);
      if (closing) return;
      jobs.push_back(std::move(job));
    }
    cv.notify_one();
  }

  void beginClose(std::function<void()> teardown) {
    {
      std::lock_guard lock(mutex);
      if (closing) return;
      closing = true;
      if (teardown) jobs.push_back(std::move(teardown));
    }
    cv.notify_one();
  }

  void waitFinished() {
    std::unique_lock lock(mutex);
    finishedCv.wait(lock, [&] { return finished; });
  }

  void join() {
    if (workerThread.joinable() && std::this_thread::get_id() != workerThread.get_id()) workerThread.join();
  }
};

struct Driver final : ClayWorklets, std::enable_shared_from_this<Driver> {
  struct Refs {
    std::shared_ptr<reanimated::ReanimatedModuleProxy> animation;
    std::shared_ptr<wl::WorkletRuntime> runtime;
  };

  std::shared_ptr<rn::CallInvoker> js;
  std::shared_ptr<rn::UIManager> manager;
  std::shared_ptr<UI> ui = std::make_shared<UI>();
  std::shared_ptr<wl::RNRuntimeStatus> status = std::make_shared<wl::RNRuntimeStatus>();
  std::unique_ptr<wl::WorkletsModuleProxy> proxy;
  std::shared_ptr<reanimated::ReanimatedModuleProxy> animation;
  const std::thread::id jsThread = std::this_thread::get_id();
  mutable std::mutex stateMutex;
  mutable std::mutex framesMutex;
  std::vector<std::function<void(double)>> frames;
  std::atomic<jsi::Runtime *> gestureRuntime{nullptr};
  std::atomic<bool> ready{false};
  std::atomic<bool> stopping{false};
  bool started = false;

  Refs current() const {
    Refs refs;
    std::lock_guard lock(stateMutex);
    refs.animation = animation;
    if (proxy) refs.runtime = proxy->getUIWorkletRuntime();
    return refs;
  }

  auto requestFrame() {
    return [weak = weak_from_this()](std::function<void(double)> fn) {
      auto self = weak.lock();
      if (!self || self->stopping.load()) return;
      {
        std::lock_guard lock(self->framesMutex);
        self->frames.push_back(std::move(fn));
      }
      if (self->js) self->js->invokeAsync([](jsi::Runtime &) {});
    };
  }

  bool pending() const override {
    if (ui->hasFailure()) return true;
    std::lock_guard lock(framesMutex);
    return !frames.empty();
  }

  void runOnUI(std::function<void()> job) {
    if (stopping.load()) return;
    if (ui->onUI()) {
      job();
      return;
    }
    auto done = std::make_shared<WaitSlot>();
    ui->scheduleOnUI([job = std::move(job), done]() mutable {
      try {
        job();
        done->finish();
      } catch (...) {
        done->fail(std::current_exception());
      }
    });
    waitPumping(js, *done);
  }

  void tickOnUI() {
    std::vector<std::function<void(double)>> batch;
    {
      std::lock_guard lock(framesMutex);
      batch.swap(frames);
    }
    auto time = timestamp();
    for (auto &fn : batch) fn(time);
    auto refs = current();
    if (refs.animation) refs.animation->performOperations();
  }

  void tick() override {
    if (stopping.load()) return;
    if (auto failure = ui->takeFailure()) std::rethrow_exception(failure);
    auto done = std::make_shared<WaitSlot>();
    ui->scheduleOnUI([weak = weak_from_this(), done] {
      try {
        if (auto self = weak.lock(); self && !self->stopping.load()) self->tickOnUI();
        done->finish();
      } catch (...) {
        done->fail(std::current_exception());
      }
    });
    waitPumping(js, *done);
  }

  bool dispatchEvent(const char *name, int tag, const rn::EventPayload &payload, rn::GestureDecisions *decisions) {
    if (stopping.load()) return false;
    auto refs = current();
    if (!refs.animation || !refs.runtime) return false;
    if (!refs.animation->isAnyHandlerWaitingForEvent(name, tag)) return true;
    runOnUI([this, name = std::string(name), tag, payloadPtr = &payload, decisions] {
      auto refs = current();
      if (!refs.animation || !refs.runtime) return;
      auto &rt = wl::getJSIRuntimeFromWorkletRuntime(refs.runtime);
      if (decisions) {
        rn::GestureReply reply(rt, decisions);
        refs.animation->handleEvent(name, tag, payloadPtr->asJSIValue(rt), timestamp());
      } else {
        refs.animation->handleEvent(name, tag, payloadPtr->asJSIValue(rt), timestamp());
      }
      refs.animation->performOperations();
    });
    return true;
  }

  void event(const char *name, int tag, const rn::EventPayload &payload) override {
    if (!dispatchEvent(name, tag, payload, nullptr)) return;
  }

  void teardownOnUI() {
    std::shared_ptr<reanimated::ReanimatedModuleProxy> oldAnimation;
    std::unique_ptr<wl::WorkletsModuleProxy> oldProxy;
    {
      std::lock_guard lock(stateMutex);
      gestureRuntime.store(nullptr);
      status->setDead();
      oldAnimation = std::move(animation);
      oldProxy = std::move(proxy);
    }
    if (oldAnimation) oldAnimation->retireUIEvents();
    {
      std::lock_guard lock(framesMutex);
      frames.clear();
    }
    oldAnimation.reset();
    oldProxy.reset();
  }

  void stop() override {
    bool expected = false;
    if (!stopping.compare_exchange_strong(expected, true)) return;
    ready.store(false);
    try {
      if (!ui->isStarted()) {
        teardownOnUI();
        return;
      }
      auto done = std::make_shared<WaitSlot>();
      ui->beginClose([this, done] {
        try {
          teardownOnUI();
        } catch (...) {
        }
        done->finish();
      });
      waitPumping(js, *done);
      ui->waitFinished();
      ui->join();
    } catch (...) {
      ui->join();
    }
  }

  void attach(jsi::Runtime &rt) {
    if (current().runtime) throw jsi::JSError(rt, "Worklets already attached");
    auto scheduler = std::make_shared<wl::JSScheduler>(rt, js, [id = jsThread] { return std::this_thread::get_id() == id; });
    auto bindings = std::make_shared<wl::RuntimeBindings>(wl::RuntimeBindings{requestFrame(), {}, nullptr});
    auto created = std::make_unique<wl::WorkletsModuleProxy>(scheduler, ui, bindings, status);
    created->attachToRNRuntime(rt, wl::BundleModeConfig{.enabled = false});
    std::lock_guard lock(stateMutex);
    proxy = std::move(created);
  }

  void installAnimation(jsi::Runtime &rt) {
    if (!started || animation) throw jsi::JSError(rt, "Invalid Reanimated lifecycle");
    auto refs = current();
    if (!refs.runtime) throw jsi::JSError(rt, "Invalid Reanimated lifecycle");
    auto holder = rt.global().getPropertyAsObject(rt, "__UI_WORKLET_RUNTIME_HOLDER");
    auto scheduler = rt.global().getPropertyAsObject(rt, "__UI_SCHEDULER_HOLDER");
    auto runtime = wl::getWorkletRuntimeFromHolder(rt, holder);
    if (runtime != refs.runtime || wl::getUISchedulerFromHolder(rt, scheduler) != ui)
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
      if (auto driver = weak.lock(); driver && !driver->stopping.load()) {
        driver->runOnUI([weak] {
          if (auto self = weak.lock()) {
            auto refs = self->current();
            if (refs.animation) refs.animation->performOperations();
          }
        });
      }
    };
    auto module = std::make_shared<reanimated::ReanimatedModuleProxy>(runtime, ui, rt, js, methods, false);
    runOnUI([&module, &methods] { module->init(methods); });
    {
      std::lock_guard lock(stateMutex);
      animation = module;
    }
    reanimated::RNRuntimeDecorator::decorate(rt, wl::getJSIRuntimeFromWorkletRuntime(runtime), module);
    module->initializeFabric(manager);
    ready.store(true);
  }
};
#else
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
#endif
}

bool desktop_animation_ready() {
#ifdef UNIKIT_SKIA
  auto driver = currentDriver.lock();
  return driver && driver->ready.load();
#else
  auto driver = currentDriver.lock();
  return driver && driver->animation && driver->proxy;
#endif
}

jsi::Runtime *desktop_gesture_bindings(jsi::Runtime &rt) {
#ifdef UNIKIT_SKIA
  auto driver = currentDriver.lock();
  if (!driver) return nullptr;
  auto refs = driver->current();
  if (!refs.animation || !refs.runtime) return nullptr;
  auto value = rt.global().getProperty(rt, "__RNGH_UI_WORKLET_RUNTIME_HOLDER");
  if (!value.isObject()) return value.isUndefined() ? driver->gestureRuntime.load() : nullptr;
  auto holder = value.asObject(rt);
  if (!holder.hasNativeState<wl::WorkletRuntimeHolder>(rt)) return nullptr;
  auto runtime = wl::getWorkletRuntimeFromHolder(rt, holder);
  if (!runtime || runtime != refs.runtime) return nullptr;
  holder.setNativeState(rt, nullptr);
  jsi::Runtime *result = nullptr;
  driver->runOnUI([driver, &result] {
    auto *current = driver->gestureRuntime.load();
    if (!current) {
      auto refs = driver->current();
      if (!refs.animation || !refs.runtime) return;
      auto &ui = wl::getJSIRuntimeFromWorkletRuntime(refs.runtime);
      rn::GestureReply::install(ui);
      current = &ui;
      driver->gestureRuntime.store(current);
    }
    result = current;
  });
  return result;
#else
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
#endif
}

bool desktop_animation_event(const std::string &name, int tag, const rn::EventPayload &payload,
                             rn::GestureDecisions *decisions) {
#ifdef UNIKIT_SKIA
  auto driver = currentDriver.lock();
  if (!driver || !driver->ready.load()) return false;
  return driver->dispatchEvent(name.c_str(), tag, payload, decisions);
#else
  auto driver = currentDriver.lock();
  if (!driver || !driver->animation || !driver->proxy) return false;
  auto &ui = wl::getJSIRuntimeFromWorkletRuntime(driver->proxy->getUIWorkletRuntime());
  rn::GestureReply reply(ui, decisions);
  driver->event(name.c_str(), tag, payload);
  return true;
#endif
}

std::shared_ptr<ClayWorklets> installWorklets(jsi::Runtime &rt, jsi::Object &modules,
    std::shared_ptr<rn::CallInvoker> queue, std::shared_ptr<rn::UIManager> manager) {
  auto driver = std::make_shared<Driver>();
  currentDriver = driver;
  driver->js = queue;
#ifndef UNIKIT_SKIA
  driver->ui->queue = queue;
#endif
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
#ifdef UNIKIT_SKIA
    self.ui->start([weak = self.weak_from_this()] { currentDriver = weak; },
        [weak = self.weak_from_this()] {
          if (auto owner = weak.lock(); owner && owner->js) owner->js->invokeAsync([](jsi::Runtime &) {});
        });
#endif
  });
  bind(reanimated, "installTurboModule", 0, [](Driver &self, auto &rt, auto, size_t) { self.installAnimation(rt); });
  modules.setProperty(rt, "WorkletsModule", std::move(worklets));
  modules.setProperty(rt, "ReanimatedModule", std::move(reanimated));
  return driver;
}
