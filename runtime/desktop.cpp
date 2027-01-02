#include <React/RendererCore.h>
#include <ReactCommon/TurboModuleBinding.h>
#include <react/nativemodule/dom/NativeDOM.h>
#include <react/nativemodule/featureflags/NativeReactNativeFeatureFlags.h>
#include <react/featureflags/ReactNativeFeatureFlags.h>
#include <react/featureflags/ReactNativeFeatureFlagsDefaults.h>
#include <react/nativemodule/idlecallbacks/NativeIdleCallbacks.h>
#include <react/nativemodule/microtasks/NativeMicrotasks.h>
#include <react/nativemodule/webperformance/NativePerformance.h>
#include <react/performance/timeline/PerformanceEntryReporter.h>
#include <react/renderer/animated/AnimatedModule.h>
#include <react/renderer/componentregistry/ComponentDescriptorProviderRegistry.h>
#include <react/renderer/componentregistry/componentNameByReactViewName.h>
#include <react/renderer/componentregistry/native/NativeComponentRegistryBinding.h>
#include <unordered_set>
#include <react/renderer/components/root/RootComponentDescriptor.h>
#include <react/renderer/components/text/ParagraphComponentDescriptor.h>
#include <react/renderer/components/text/SelectableParagraphComponentDescriptor.h>
#include <react/renderer/components/text/RawTextComponentDescriptor.h>
#include <react/renderer/components/text/TextComponentDescriptor.h>
#include <react/renderer/components/view/ViewComponentDescriptor.h>
#include <react/renderer/mounting/Differentiator.h>
#include <react/renderer/observers/events/EventPerformanceLogger.h>
#include <react/renderer/runtimescheduler/RuntimeScheduler.h>
#include <react/renderer/runtimescheduler/RuntimeSchedulerBinding.h>
#include <react/renderer/uimanager/LayoutEventEmitter.h>
#include <react/renderer/uimanager/UIManager.h>
#include <react/renderer/uimanager/UIManagerBinding.h>
#include <sys/utsname.h>

using namespace facebook::react;
namespace jsi = facebook::jsi;
#include "desktop-components.h"
#include "desktop-interop.h"
#include "desktop-overlays.h"
#include "desktop-commands.h"
#include "desktop-layout.h"
#include "desktop-platform.h"
#include "desktop-picker.h"
#include "desktop-alerts.h"
#include "desktop-linking.h"
#include "desktop-notifications.h"
#include "desktop-storage.h"
#include "desktop-network.h"
#include "desktop-websocket.h"
#include "mount.h"
#include <chrono>
#include <map>
#include <unistd.h>
void desktop_worklets(jsi::Runtime &, bool);
void desktop_retire_surface(jsi::Runtime &);
bool desktop_animation_pending();
bool desktop_finish_worklets(bool restart);
void desktop_install_modules(jsi::Runtime &, const std::function<void()> &);
std::function<void()> desktop_reanimated(jsi::Runtime &, std::shared_ptr<UIManager>, bool reducedMotion);
namespace {
void *mountContext;
std::string notificationApp;
class Worklets final : public TurboModule {
public:
  explicit Worklets(std::shared_ptr<CallInvoker> js) : TurboModule("WorkletsModule", js) {
    methodMap_["installTurboModule"] = {
        1, [](jsi::Runtime &rt, TurboModule &, const jsi::Value *args, size_t count) -> jsi::Value {
          if (count != 1 || !args[0].isBool() || args[0].getBool())
            throw jsi::JSError(rt, "Worklets requires non-bundle mode");
          desktop_worklets(rt, false);
          return true;
        }};
    methodMap_["start"] = {0, [](jsi::Runtime &rt, TurboModule &, const jsi::Value *, size_t) -> jsi::Value {
                             desktop_worklets(rt, true);
                             return true;
                           }};
  }
};
class Reanimated final : public TurboModule {
  std::function<void(jsi::Runtime &)> install;

public:
  Reanimated(std::shared_ptr<CallInvoker> js, std::function<void(jsi::Runtime &)> callback)
      : TurboModule("ReanimatedModule", js), install(std::move(callback)) {
    methodMap_["installTurboModule"] = {
        0, [](jsi::Runtime &rt, TurboModule &module, const jsi::Value *, size_t) -> jsi::Value {
          static_cast<Reanimated &>(module).install(rt);
          return true;
        }};
  }
};
class Exceptions final : public TurboModule {
  std::function<void()> fail;
  jsi::Value report(jsi::Runtime &rt, const jsi::Value &message, bool fatal) {
    if (fatal)
      fail();
    auto text = message.asString(rt).utf8(rt);
    std::fprintf(stderr, "RN exception fatal=%d: %s\n", fatal, text.c_str());
    return jsi::Value::undefined();
  }

public:
  Exceptions(std::shared_ptr<CallInvoker> js, std::function<void()> onFatal)
      : TurboModule("ExceptionsManager", js), fail(std::move(onFatal)) {
    methodMap_["reportException"] = {
        1, [](jsi::Runtime &rt, TurboModule &module, const jsi::Value *args, size_t n) {
          if (n != 1 || !args[0].isObject())
            throw jsi::JSError(rt, "Expected exception data");
          auto data = args[0].asObject(rt);
          auto fatal = data.getProperty(rt, "isFatal");
          if (!fatal.isBool())
            throw jsi::JSError(rt, "Expected isFatal boolean");
          return static_cast<Exceptions &>(module).report(rt, data.getProperty(rt, "message"),
                                                          fatal.getBool());
        }};
    methodMap_["reportFatalException"] = {
        3, [](jsi::Runtime &rt, TurboModule &module, const jsi::Value *args, size_t n) {
          if (!n)
            throw jsi::JSError(rt, "Expected fatal exception message");
          return static_cast<Exceptions &>(module).report(rt, args[0], true);
        }};
    methodMap_["reportSoftException"] = {
        3, [](jsi::Runtime &rt, TurboModule &module, const jsi::Value *args, size_t n) {
          if (!n)
            throw jsi::JSError(rt, "Expected soft exception message");
          return static_cast<Exceptions &>(module).report(rt, args[0], false);
        }};
  }
};
class Platform final : public TurboModule {
public:
  explicit Platform(std::shared_ptr<CallInvoker> js) : TurboModule("PlatformConstants", js) {
    methodMap_["getConstants"] = {
        0, [](jsi::Runtime &rt, TurboModule &, const jsi::Value *, size_t) -> jsi::Value {
          utsname os{};
          if (uname(&os))
            throw std::runtime_error("uname failed");
          jsi::Object info(rt), version(rt);
          version.setProperty(rt, "major", 0);
          version.setProperty(rt, "minor", 89);
          version.setProperty(rt, "patch", 1);
          version.setProperty(rt, "prerelease", jsi::Value::null());
          info.setProperty(rt, "reactNativeVersion", std::move(version));
          info.setProperty(rt, "systemName", jsi::String::createFromUtf8(rt, os.sysname));
          info.setProperty(rt, "osVersion", jsi::String::createFromUtf8(rt, os.release));
          info.setProperty(rt, "interfaceIdiom", "desktop");
          info.setProperty(rt, "isTesting", false);
          info.setProperty(rt, "forceTouchAvailable", false);
          return info;
        }};
  }
};
struct Beat : EventBeat {
  using EventBeat::EventBeat;
  using EventBeat::induce;
};
static_assert(sizeof(fb_viewport) == 24 && offsetof(fb_viewport, scale) == 16);
bool validViewport(fb_viewport v) {
  return v.width && v.height && v.screen_width && v.screen_height && std::isfinite(v.scale) &&
         v.scale >= 0.25 && v.scale <= 16 && uint64_t(v.width) * v.height <= 67108864;
}
std::mutex inputMutex;
std::weak_ptr<CallInvoker> inputQueue;
bool networkPosted = false;
bool gestureMotion = false;

struct Desktop : std::enable_shared_from_this<Desktop> {
  fb_viewport viewport{800, 600, 800, 600, 1};
  bool resizePending = false;
  std::shared_ptr<DesktopModalViewport> modalViewport = std::make_shared<DesktopModalViewport>();
  LayoutConstraints constraints() const {
    Size size{Float(viewport.width / viewport.scale), Float(viewport.height / viewport.scale)};
    return {.minimumSize = size, .maximumSize = size};
  }
  LayoutContext layoutContext() const {
    return {.pointScaleFactor = Float(viewport.scale)};
  }
  void resize(jsi::Runtime &rt, fb_viewport next) {
    viewport = next;
    resizePending = true;
    const auto size = constraints().maximumSize;
    modalViewport->set(size);
    {
      std::lock_guard guard(mountMutex);
      mount.resizeModals(size);
    }
    if (auto it = modules.find("DeviceInfo"); it != modules.end())
      static_cast<DeviceInfo &>(*it->second).viewport = next;
    if (started && !stopped) {
      PropsParserContext parser{1, *context};
      if (!manager->getShadowTreeRegistry().visit(1, [&](const ShadowTree &tree) {
            auto status = tree.commit([&](const RootShadowNode &root) {
              return root.clone(parser, constraints(), layoutContext());
            }, {});
            if (status != ShadowTree::CommitStatus::Succeeded)
              throw std::runtime_error("Viewport commit failed");
          }))
        throw std::runtime_error("Missing surface during resize");
    }
    if (auto it = callable.find("RCTDeviceEventEmitter"); it != callable.end()) {
      auto emitter = it->second.call(rt).asObject(rt);
      emitter.getPropertyAsFunction(rt, "emit")
          .callWithThis(rt, emitter, "didUpdateDimensions", DeviceInfo::dimensions(rt, next));
    }
  }
  std::shared_ptr<ContextContainer> context = std::make_shared<ContextContainer>();
  struct Providers {
    ComponentDescriptorProviderRegistry registry;
    std::unordered_set<std::string> names;
    void add(const ComponentDescriptorProvider &provider) {
      registry.add(provider);
      names.emplace(provider.name);
    }
  } providers;
  std::shared_ptr<EventPerformanceLogger> eventLogger;
  std::shared_ptr<RuntimeScheduler> scheduler;
  std::shared_ptr<DesktopLayoutDriver> layoutDriver;
  bool layoutFrame = false;
  std::shared_ptr<UIManager> manager;
  LayoutEventEmitter layoutEvents;
  ~Desktop() {
    if (manager) {
      scheduler->setEventTimingDelegate(nullptr);
      scheduler->setPerformanceEntryReporter(nullptr);
      manager->unregisterMountHook(*eventLogger);
      manager->setAnimationDelegate(nullptr);
      manager->unregisterCommitHook(layoutEvents);
    }
  }
  std::shared_ptr<EventDispatcher> dispatcher;
  std::shared_ptr<const MountingCoordinator> coordinator;
  std::unordered_map<std::string, jsi::Function> callable;
  std::unordered_map<std::string, std::shared_ptr<TurboModule>> modules;
  std::shared_ptr<DesktopPreferences> preferences;
  std::shared_ptr<ClipboardReads> clipboard;
  std::shared_ptr<DesktopGestures> gestures;
  std::weak_ptr<ImageLoader> imageLoader;
  std::weak_ptr<DesktopPicker> picker;
  std::shared_ptr<DesktopAlerts> alerts;
  const bool development = std::getenv("FB_METRO_ENTRY") != nullptr;
  std::weak_ptr<Linking> linking;
  std::weak_ptr<DesktopNotifications> notifications;
  std::weak_ptr<DesktopNetwork> network;
  std::weak_ptr<DesktopWebSocket> sockets;
  Beat *beat = nullptr;
  MountSink mount;
  std::shared_ptr<DesktopCommands> commands = std::make_shared<DesktopCommands>();
  std::function<double(unsigned)> animate;
  bool motion = false;
  std::mutex mountMutex;
  std::function<void()> tick;
  Tag marker = 0;
  bool started = false;
  bool mounted = false;
  bool closing = false;
  bool stopped = false;
  bool failed = false;
  bool restart = false;
  uint64_t epoch = 1;
  uint32_t nextFrame = 0;
  bool focused = false;
  bool frameRequested = false;
  bool animatedFrame = false;
  std::shared_ptr<NativeAnimatedNodesManager> animatedNodes;
  void finishLayout() {
    manager->setAnimationDelegate(nullptr);
    layoutFrame = false;
    if (!layoutDriver || motion)
      return;
    layoutDriver->finish();
    if (layoutDriver->running()) {
      auto final = coordinator->pullTransaction();
      if (!final || layoutDriver->running())
        throw std::runtime_error("Layout animation did not finish");
      mount.apply(*final);
    }
  }
  void retireAnimated() {
    animatedFrame = false;
    animatedNodes.reset();
  }
  std::map<std::string, jsi::Value> networkGlobals;
  void restoreNetwork(jsi::Runtime &rt) {
    if (networkGlobals.empty())
      return;
    auto object = rt.global().getPropertyAsObject(rt, "Object");
    auto define = object.getPropertyAsFunction(rt, "defineProperty");
    auto originals = std::exchange(networkGlobals, {});
    for (auto &[key, value] : originals) {
      jsi::Object desc(rt);
      desc.setProperty(rt, "value", std::move(value));
      desc.setProperty(rt, "writable", true);
      desc.setProperty(rt, "configurable", true);
      define.call(rt, rt.global(), jsi::String::createFromUtf8(rt, key), std::move(desc));
    }
  }
  std::map<uint32_t, jsi::Function> frames;
  void redraw(jsi::Runtime &rt) {
    frameRequested = false;
    if (closing || stopped)
      return;
    layoutFrame = !motion && layoutDriver && layoutDriver->running();
    if (!motion && tick && desktop_animation_pending()) {
      tick();
      layoutFrame = true;
    }
    if (animatedFrame && animatedNodes) {
      animatedNodes->onRender();
      if (std::getenv("FB_TRACE_MOUNT"))
        std::fprintf(stderr, "NativeAnimated frame\n");
    }
    if (frames.empty())
      return;
    auto performance = rt.global().getPropertyAsObject(rt, "performance");
    auto stamp = performance.getPropertyAsFunction(rt, "now").callWithThis(rt, performance).asNumber();
    auto limit = nextFrame;
    while (!frames.empty() && frames.begin()->first <= limit) {
      auto entry = frames.extract(frames.begin());
      entry.mapped().call(rt, stamp);
    }
  }
  std::shared_ptr<DesktopAlerts> dialogs(jsi::Runtime &rt, const std::shared_ptr<CallInvoker> &js) {
    if (!alerts) {
      alerts = std::make_shared<DesktopAlerts>(rt, js, preferences, [weak = weak_from_this()]() -> uint64_t {
        auto d = weak.lock();
        return d && !d->closing ? d->epoch : 0;
      });
    }
    return alerts;
  }
  void devShortcut(jsi::Runtime &rt, const std::shared_ptr<CallInvoker> &js, uint32_t key) {
    if (!development || closing || failed || stopped)
      return;
    if (!key) {
      DevSettings::reload(rt);
      return;
    }
    auto it = modules.find("DevSettings");
    auto settings = it == modules.end() ? nullptr : static_cast<DevSettings *>(it->second.get());
    if (key == DevSettings::menuKey) {
      static const std::vector<std::string> empty;
      dialogs(rt, js)->showDeveloper(rt, settings ? settings->items : empty);
    } else if (settings && key <= settings->items.size())
      DevSettings::press(rt, settings->items[key - 1]);
  }
  void install(jsi::Runtime &rt, std::shared_ptr<CallInvoker> js) {
    if (!preferences)
      preferences = DesktopPreferences::open(js);
    facebook::react::RuntimeExecutor executor = [js](auto &&job) { js->invokeAsync(std::move(job)); };
    scheduler = std::make_shared<RuntimeScheduler>(executor);
    modalViewport->set(constraints().maximumSize);
    context->insert(DesktopModalViewport::kKey, modalViewport);
    context->insert("DesktopCommands", commands);
    context->insert(RuntimeSchedulerKey, std::weak_ptr<RuntimeScheduler>(scheduler));
    auto reporter = PerformanceEntryReporter::getInstance();
    eventLogger = std::make_shared<EventPerformanceLogger>(reporter);
    auto uiManager = std::make_shared<UIManager>(executor, context);
    uiManager->registerCommitHook(layoutEvents);
    uiManager->registerMountHook(*eventLogger);
    manager = std::move(uiManager);
    scheduler->setPerformanceEntryReporter(reporter.get());
    scheduler->setEventTimingDelegate(eventLogger.get());
    scheduler->setShadowTreeRevisionConsistencyManager(manager->getShadowTreeRevisionConsistencyManager());
    auto owner = std::make_shared<EventBeat::OwnerBox>();
    auto clock = std::make_unique<Beat>(owner, *scheduler);
    beat = clock.get();
    StatePipe state = [ui = manager](const StateUpdate &u) { ui->updateState(u); };
    EventPipe pipe = [](jsi::Runtime &rt, EventTarget *target, const std::string &type,
                        ReactEventPriority priority, const EventPayload &payload, HighResTimeStamp timestamp) {
      auto binding = UIManagerBinding::getBinding(rt);
      const bool terminal = type == "topPointerUp" || type == "topPointerCancel";
      if (target || !terminal)
        binding->dispatchEvent(rt, target, type, priority, payload, timestamp);
      if (!terminal)
        return;
      auto &processor = binding->getPointerEventsProcessor();
      auto cancel = processor.captureCancellation(0, binding->getUIManager());
      if (cancel.target) {
        auto owner = cancel.target->getEventEmitter()->getEventTarget();
        if (owner)
          binding->dispatchEvent(rt, owner.get(), "topPointerCancel", priority, cancel.event, timestamp);
      }
      processor.forgetPointer(0);
    };
    EventQueueProcessor processor(pipe, [s = scheduler](jsi::Runtime &rt) { s->callExpiredTasks(rt); }, state,
                                  eventLogger);
    dispatcher = std::make_shared<EventDispatcher>(processor, std::move(clock), state, eventLogger);
    owner->owner = dispatcher;
    providers.add(concreteComponentDescriptorProvider<RootComponentDescriptor>());
    providers.add(concreteComponentDescriptorProvider<ViewComponentDescriptor>());
    providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopProvider>>());
    providers.add(concreteComponentDescriptorProvider<DesktopSafeViewDescriptor>());
    providers.add(concreteComponentDescriptorProvider<DesktopSystemSafeViewDescriptor>());
    providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopScreenContainer>>());
    providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopScreen>>());
    providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopNavigation>>());
    providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopRefresh>>());
    providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopImage>>());
    providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopDrop>>());
    providers.add(concreteComponentDescriptorProvider<DesktopModalComponentDescriptor>());
    providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopContextMenu>>());
    providers.add(concreteComponentDescriptorProvider<TextInputComponentDescriptor>());
    providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSpinner>>());
    providers.add(concreteComponentDescriptorProvider<ScrollViewComponentDescriptor>());
    providers.add(concreteComponentDescriptorProvider<ScrollContentViewComponentDescriptor>());
    addDesktopSvg(providers);
    addDesktopGestures(providers);
    providers.add(concreteComponentDescriptorProvider<ParagraphComponentDescriptor>());
    providers.add(concreteComponentDescriptorProvider<SelectableParagraphComponentDescriptor>());
    providers.add(concreteComponentDescriptorProvider<TextComponentDescriptor>());
    providers.add(concreteComponentDescriptorProvider<RawTextComponentDescriptor>());
    std::shared_ptr<const ComponentDescriptorRegistry> registry =
        providers.registry.createComponentDescriptorRegistry({dispatcher, context});
    bindHasComponentProvider(rt, [names = providers.names](const std::string &name) {
      return names.contains(componentNameByReactViewName(name));
    });
    context->insert("ComponentDescriptorRegistry_DO_NOT_USE_PRETTY_PLEASE",
                    std::weak_ptr<const ComponentDescriptorRegistry>(registry));
    manager->setComponentDescriptorRegistry(registry);
    RuntimeExecutor completion = [weak = weak_from_this(), js](auto &&callback) {
      auto d = weak.lock();
      if (!d || d->closing)
        return;
      js->invokeAsync([weak, epoch = d->epoch, callback = std::move(callback)](jsi::Runtime &rt) {
        if (auto current = weak.lock(); current && current->epoch == epoch && !current->closing)
          callback(rt);
      });
    };
    layoutDriver = std::make_shared<DesktopLayoutDriver>(std::move(completion), context, registry);
    for (auto name : {"fetch", "Headers", "Response", "Request", "AbortController", "AbortSignal", "Blob",
                      "File", "FormData", "URL", "URLSearchParams", "DOMException", "EventTarget", "Event"}) {
      auto value = rt.global().getProperty(rt, name);
      if (!value.isUndefined())
        networkGlobals.emplace(name, std::move(value));
    }
    rt.global().setProperty(rt, "RN$Bridgeless", true);
    installDesktopViewConfigs(rt);
    if (development) {
      rt.global().setProperty(
          rt, "__unikitMetroNotice",
          jsi::Function::createFromHostFunction(
              rt, jsi::PropNameID::forAscii(rt, "__unikitMetroNotice"), 1,
              [weak = weak_from_this(), queue = std::weak_ptr<CallInvoker>(js), owner = &rt,
               thread = std::this_thread::get_id()](jsi::Runtime &r, const auto &, const auto *args, size_t n) {
                if (&r == owner && thread == std::this_thread::get_id() && n == 1 && args[0].isBool()) {
                  auto d = weak.lock();
                  auto invoker = queue.lock();
                  if (d && invoker && !d->closing && !d->failed && !d->stopped)
                    d->dialogs(r, invoker)->metroError(args[0].getBool());
                }
                return jsi::Value::undefined();
              }));
    }
    rt.global().setProperty(rt, "requestAnimationFrame",
                            jsi::Function::createFromHostFunction(
                                rt, jsi::PropNameID::forAscii(rt, "requestAnimationFrame"), 1,
                                [weak = weak_from_this()](jsi::Runtime &r, const auto &, const auto *args,
                                                          size_t n) -> jsi::Value {
                                  auto self = weak.lock();
                                  if (!self || !n || !args[0].isObject() || self->nextFrame == UINT32_MAX)
                                    throw jsi::JSError(r, "Invalid animation frame request");
                                  auto fn = args[0].asObject(r).asFunction(r);
                                  auto id = ++self->nextFrame;
                                  self->frames.emplace(id, std::move(fn));
                                  return static_cast<double>(id);
                                }));
    rt.global().setProperty(
        rt, "cancelAnimationFrame",
        jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, "cancelAnimationFrame"), 1,
            [weak = weak_from_this()](jsi::Runtime &, const auto &, const auto *args, size_t n) {
              if (auto self = weak.lock(); self && n && args[0].isNumber()) {
                const double id = args[0].getNumber();
                if (id >= 1 && id <= UINT32_MAX && id == std::floor(id))
                  self->frames.erase(static_cast<uint32_t>(id));
              }
              return jsi::Value::undefined();
            }));
    rt.global().setProperty(
        rt, "RN$registerCallableModule",
        jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, "RN$registerCallableModule"), 2,
            [weak = weak_from_this()](jsi::Runtime &r, const auto &, const auto *args, size_t count) {
              auto self = weak.lock();
              if (!self || count != 2)
                throw jsi::JSError(r, "invalid callable module");
              self->callable.insert_or_assign(args[0].asString(r).utf8(r), args[1].asObject(r).asFunction(r));
              return jsi::Value::undefined();
            }));
    RuntimeSchedulerBinding::createAndInstallIfNeeded(rt, scheduler);
    UIManagerBinding::createAndInstallIfNeeded(rt, manager);
    desktop_install_modules(rt, [&] {
      TurboModuleBinding::install(
          rt,
          [weak = weak_from_this(), queue = std::weak_ptr<CallInvoker>(js)](
              jsi::Runtime &r, const std::string &name) -> std::shared_ptr<TurboModule> {
            auto self = weak.lock();
            auto js = queue.lock();
            if (!self || !js)
              throw jsi::JSError(r, "Desktop detached");
            if (auto it = self->modules.find(name); it != self->modules.end())
              return it->second;
            std::shared_ptr<TurboModule> module;
            if (name == "ExceptionsManager")
              module = std::make_shared<Exceptions>(js, [weak] {
                if (auto current = weak.lock())
                  current->failed = true;
              });
            else if (name == "WorkletsModule")
              module = std::make_shared<Worklets>(js);
            else if (name == "ReanimatedModule")
              module = std::make_shared<Reanimated>(js, [weak](jsi::Runtime &rt) {
                auto current = weak.lock();
                if (!current)
                  throw jsi::JSError(rt, "Desktop detached");
                current->tick = desktop_reanimated(rt, current->manager, current->preferences->read().reduced == 1);
              });
            else if (name == "DevSettings")
              module = std::make_shared<DevSettings>(r, js, self->development);
            else if (name == "DevMenu")
              module = std::make_shared<DesktopDevMenu>(r, js, [weak, queue](jsi::Runtime &rt, uint32_t key) {
                auto d = weak.lock();
                auto invoker = queue.lock();
                if (d && invoker)
                  d->devShortcut(rt, invoker, key);
              });
            else if (name == "SettingsManager" && self->development)
              module = std::make_shared<SettingsManager>(js);
            else if (name == "KeyboardObserver")
              module = std::make_shared<PlatformEvents>("KeyboardObserver", js);
            else if (name == AnimatedModule::kModuleName && std::getenv("FB_NATIVE_ANIMATED") &&
                     std::string_view(std::getenv("FB_NATIVE_ANIMATED")) == "1") {
              std::weak_ptr<Desktop> target = self;
              auto provider = std::make_shared<NativeAnimatedNodesManagerProvider>(
                  [target](std::function<void()> &&, bool) {
                    if (auto d = target.lock(); d && !d->closing)
                      d->animatedFrame = true;
                  },
                  [target](bool) {
                    if (auto d = target.lock())
                      d->animatedFrame = false;
                  });
              module = std::make_shared<AnimatedModule>(js, std::move(provider));
            } else if (name == DesktopGestureModule::kModuleName) {
              self->gestures = std::make_shared<DesktopGestures>(1, [weak] {
                if (auto d = weak.lock(); d && !d->closing)
                  d->beat->induce();
              });
              if (self->mounted && self->coordinator) {
                std::shared_ptr<const ShadowNode> root = self->coordinator->getBaseRevision().rootShadowNode;
                if (root && !root->getChildren().empty()) {
                  auto empty = root->clone({.children = ShadowNode::emptySharedShadowNodeSharedList(),
                                            .runtimeShadowNodeReference = false});
                  self->gestures->onMount(r, calculateShadowViewMutations(*empty, *root));
                }
              }
              module = std::make_shared<DesktopGestureModule>(r, js, self->gestures);
              std::lock_guard guard(inputMutex);
              gestureMotion = true;
            } else if (name == "AlertManager" || name == "ActionSheetManager") {
              auto alerts = self->dialogs(r, js);
              if (name == "ActionSheetManager")
                module = std::make_shared<DesktopActionSheets>(r, js, std::move(alerts));
              else
                module = std::move(alerts);
            } else if (name == "Networking") {
              auto network = std::make_shared<DesktopNetwork>(r, js, [weak] {
                auto d = weak.lock();
                return d && !d->closing && !d->failed;
              });
              self->network = network;
              module = std::move(network);
            } else if (name == "WebSocketModule") {
              auto sockets = std::make_shared<DesktopWebSocket>(r, js, [weak] {
                auto d = weak.lock();
                return d && !d->closing && !d->failed;
              });
              self->sockets = sockets;
              module = std::move(sockets);
            } else if (name == "PushNotificationManager") {
              auto notifications = std::make_shared<DesktopNotifications>(r, js, notificationApp, [weak] {
                auto d = weak.lock();
                return d && !d->closing && !d->failed;
              });
              self->notifications = notifications;
              module = std::move(notifications);
            } else if (name == "RNDocumentPicker") {
              auto picker = std::make_shared<DesktopPicker>(r, js);
              self->picker = picker;
              module = std::move(picker);
            } else if (name == "Clipboard" || name == "RNCClipboard") {
              if (!self->clipboard)
                self->clipboard = std::make_shared<ClipboardReads>(js);
              module = std::make_shared<DesktopClipboard>(name.c_str(), js, self->clipboard);
            } else if (name == "LinkingManager") {
              auto linking = std::make_shared<Linking>(r, js, self->closing);
              self->linking = linking;
              module = std::move(linking);
            } else if (name == "Appearance")
              module = std::make_shared<DesktopAppearance>(js, self->preferences);
            else if (name == "AccessibilityManager")
              module = std::make_shared<AccessibilityManager>(js, self->preferences);
            else if (name == "AppState")
              module = std::make_shared<AppState>(js, self->focused);
            else if (name == "RNCAsyncStorage" && std::getenv("FB_STORAGE_PATH"))
              module = std::make_shared<Storage>(r, js, std::getenv("FB_STORAGE_PATH"));
            else if (name == "ImageLoader") {
              auto loader = std::make_shared<ImageLoader>(js, [weak](uint64_t token, const std::string &uri) {
                auto d = weak.lock();
                if (!d || d->closing)
                  return false;
                std::lock_guard guard(d->mountMutex);
                return fb_image_query(mountContext, token, reinterpret_cast<const uint8_t *>(uri.data()), uri.size()) == 0;
              });
              self->imageLoader = loader;
              module = std::move(loader);
            }
            else if (name == "StatusBarManager")
              module = std::make_shared<StatusBar>(js);
            else if (name == "DeviceInfo")
              module = std::make_shared<DeviceInfo>(js, self->viewport);
            else if (name == "SourceCode")
              module = std::make_shared<SourceCode>(js);
            else if (name == "PlatformConstants")
              module = std::make_shared<Platform>(js);
            else if (name == NativePerformance::kModuleName)
              module = std::make_shared<NativePerformance>(js);
            else if (name == NativeMicrotasks::kModuleName)
              module = std::make_shared<NativeMicrotasks>(js);
            else if (name == NativeReactNativeFeatureFlags::kModuleName)
              module = std::make_shared<NativeReactNativeFeatureFlags>(js);
            else if (name == NativeDOM::kModuleName)
              module = std::make_shared<NativeDOM>(js);
            else if (name == NativeIdleCallbacks::kModuleName)
              module = std::make_shared<NativeIdleCallbacks>(js);
            std::fprintf(stderr, "TurboModule %s: %s\n", name.c_str(), module ? "installed" : "unavailable");
            if (module)
              self->modules.emplace(name, module);
            return module;
          });
    });
  }
};
std::shared_ptr<Desktop> desktop;
std::mutex motionMutex;
std::weak_ptr<Desktop> activeMotion;
uint64_t nowNs() {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(
             std::chrono::steady_clock::now().time_since_epoch())
      .count();
}
} // namespace
#include "desktop-animated.h"
extern "C" int32_t fb_motion_frame(uint32_t id, void *frameContext, int32_t *target) {
  if (!frameContext || !target || id >= 512)
    return 1;
  try {
    std::shared_ptr<CallInvoker> js;
    {
      std::lock_guard guard(inputMutex);
      js = inputQueue.lock();
    }
    std::lock_guard frameLock(motionMutex);
    auto d = activeMotion.lock();
    if (!d || !js)
      return 2;
    if (d->tick) {
      d->tick();
      if (auto tx = d->coordinator->pullTransaction()) {
        {
          std::lock_guard guard(d->mountMutex);
          d->mount.applyFrame(*tx, frameContext);
        }
        d->manager->reportMount(1);
      }
      *target = 0;
      return 0;
    }
    auto tag = d->marker;
    auto node = d->manager->findShadowNodeByTag_DEPRECATED(tag);
    if (!node || node->getComponentHandle() != ViewShadowNode::Handle())
      return 3;
    const auto beginFrame = nowNs();
    auto x = d->animate(id);
    const auto afterWorklet = nowNs();
    if (!std::isfinite(x) || x < 3 || x > 736 || x != std::floor(x))
      return 4;
    d->manager->setNativeProps_DEPRECATED(node, RawProps(folly::dynamic::object("left", x)));
    auto tx = d->coordinator->pullTransaction();
    if (!tx)
      throw std::runtime_error("Missing Fabric transaction");
    {
      std::lock_guard guard(d->mountMutex);
      d->mount.applyFrame(*tx, frameContext);
    }
    bool updated = false;
    for (const auto &m : tx->getMutations()) {
      if (m.type == ShadowViewMutation::Update && m.newChildShadowView.tag == tag &&
          m.newChildShadowView.layoutMetrics.frame.origin.x == x)
        updated = true;
    }
    if (!updated)
      throw std::runtime_error("Missing motion update");
    *target = tag;
    std::fprintf(stderr, "COMMIT %u %lu %lu %lu %d\n", id, beginFrame, afterWorklet, nowNs(), gettid());
    if (id == 20)
      js->invokeAsync([](jsi::Runtime &rt) {
        const auto begin = nowNs();
        auto duration = std::getenv("FB_BLOCK_JS") ? 200 : 0;
        rt.global().getPropertyAsFunction(rt, "__motionLoad").call(rt, duration);
        std::fprintf(stderr, "JS %d %lu %lu %d\n", duration, begin, nowNs(), gettid());
      });
    return 0;
  } catch (const std::exception &e) {
    std::fprintf(stderr, "motion: %s\n", e.what());
  } catch (...) {
    std::fputs("motion: unknown error\n", stderr);
  }
  return 5;
}
extern "C" int32_t fb_dev_shortcut(uint32_t function_key) {
  try {
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue || function_key > DevSettings::menuKey)
      return 2;
    queue->invokeAsync([function_key, weak = inputQueue](jsi::Runtime &rt) {
      if (auto js = weak.lock(); js && desktop)
        desktop->devShortcut(rt, js, function_key);
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_window_resize(fb_viewport viewport) {
  try {
    if (!validViewport(viewport))
      return 1;
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue)
      return 2;
    queue->invokeAsync([viewport](jsi::Runtime &rt) {
      if (desktop && (!desktop->closing || desktop->restart) && !desktop->motion)
        desktop->resize(rt, viewport);
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_link_enqueue(uint64_t session, const uint8_t *bytes, uint32_t length) {
  if (!session || !bytes || !length || length > 8192)
    return 1;
  try {
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue || QueuedLink::pending >= 32)
      return 2;
    queue->invokeAsync([message = std::make_shared<QueuedLink>(session, bytes, length)](jsi::Runtime &rt) {
      if (desktop && !desktop->closing) {
        if (auto linking = desktop->linking.lock())
          linking->deliver(rt, message->session, message->url);
      }
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_window_focus(int32_t active) {
  try {
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue)
      return 2;
    queue->invokeAsync([focused = active != 0](jsi::Runtime &rt) {
      if (!desktop || desktop->closing || desktop->focused == focused)
        return;
      desktop->focused = focused;
      auto it = desktop->modules.find("AppState");
      if (it == desktop->modules.end())
        return;
      auto &state = static_cast<AppState &>(*it->second);
      state.active = focused;
      auto factory = desktop->callable.find("RCTDeviceEventEmitter");
      if (factory == desktop->callable.end())
        return;
      auto emitter = factory->second.call(rt).asObject(rt);
      jsi::Object data(rt);
      data.setProperty(rt, "app_state", state.state());
      emitter.getPropertyAsFunction(rt, "emit")
          .callWithThis(rt, emitter, "appStateDidChange", std::move(data));
      if (std::getenv("FB_TRACE_MOUNT"))
        std::fprintf(stderr, "AppState %s\n", state.state());
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_js_redraw(uint64_t epoch) {
  try {
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue)
      return 2;
    queue->invokeAsync([epoch, frameTime = nowNs()](jsi::Runtime &rt) {
      if (desktop && desktop->epoch == epoch && !desktop->closing) {
        desktop->redraw(rt);
        if (desktop->gestures && desktop->gestures->hasPendingTimers())
          desktop->gestures->tick(rt, frameTime);
      }
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_http_ready() {
  try {
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue)
      return 2;
    if (!networkPosted) {
      queue->invokeAsync([](jsi::Runtime &rt) {
        {
          std::lock_guard guard(inputMutex);
          networkPosted = false;
        }
        if (desktop && !desktop->failed && (!desktop->closing || desktop->restart)) {
          if (auto network = desktop->network.lock())
            network->drain(rt, desktop->restart);
          if (auto sockets = desktop->sockets.lock())
            sockets->drain(rt, desktop->restart);
        }
      });
      networkPosted = true;
    }
    return 0;
  } catch (...) {
    return 3;
  }
}
static_assert(sizeof(fb_image_ready) == 40);
extern "C" int32_t fb_image_complete(const fb_image_ready *result) {
  if (!result || !result->transaction || result->width < 0 || result->height < 0 ||
      result->width > 4096 || result->height > 4096 || (!result->width != !result->height) ||
      (result->tag != 0 && (result->tag <= 1 || !result->epoch || !result->generation)))
    return 1;
  try {
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue)
      return 2;
    queue->invokeAsync([image = *result](jsi::Runtime &rt) {
      if (!desktop || desktop->closing)
        return;
      if (image.tag == 0) {
        if (auto loader = desktop->imageLoader.lock())
          loader->complete(rt, image);
        return;
      }
      {
        std::lock_guard guard(desktop->mountMutex);
        desktop->mount.completeImage(image);
      }
      desktop->beat->induce();
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_dispatch_scroll(const fb_scroll *scroll) {
  if (!scroll || scroll->tag <= 1 || !scroll->epoch || !scroll->generation || scroll->phase > 4 ||
      !std::isfinite(scroll->velocity_x) || !std::isfinite(scroll->velocity_y))
    return 1;
  for (float value : {scroll->x, scroll->y, scroll->width, scroll->height, scroll->content_width, scroll->content_height,
                      scroll->target_x, scroll->target_y})
    if (!std::isfinite(value) || value < 0)
      return 1;
  try {
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue)
      return 2;
    queue->invokeAsync([event = *scroll](jsi::Runtime &) {
      if (!desktop || desktop->closing || event.epoch != desktop->epoch)
        return;
      std::optional<ScrollEvent> payload;
      {
        std::lock_guard guard(desktop->mountMutex);
        payload = desktop->mount.scroll(event);
      }
      if (!payload)
        return;
      if (desktop->tick && !desktop->motion) {
        static const std::string names[]{"onScroll", "onScrollBeginDrag", "onScrollEndDrag",
                                         "onMomentumScrollBegin", "onMomentumScrollEnd"};
        if (event.phase == 2)
          desktop_animation_event(names[event.phase], event.tag, scrollEndDrag(*payload, event));
        else
          desktop_animation_event(names[event.phase], event.tag, *payload);
      }
      if (desktop->gestures && event.phase == 0)
        desktop->gestures->onScrollOffset(event.tag, event.x, event.y);
      if (auto nodes = desktop->animatedNodes; nodes && event.phase == 0) {
        nodes->scheduleOnUI([listener = nodes->getEventEmitterListener(), tag = event.tag, scroll = *payload] {
          (*listener)(tag, "onScroll", scroll);
        });
        nodes->onRender();
      }
      desktop->beat->induce();
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_dispatch_component(const fb_input *input, int32_t index, const uint8_t *bytes, uint32_t length) {
  if (!input || input->surface != 1 || input->tag <= 1 || !input->generation ||
      !std::isfinite(input->local_x) || !std::isfinite(input->local_y) ||
      input->phase < 1 || input->phase > 10 || (length && !bytes))
    return 1;
  if (input->phase == 4) {
    if (index < 0 || index >= 128 || length < sizeof(uint64_t) || length > sizeof(uint64_t) + 3)
      return 1;
  } else if (input->phase == 9 ? !length || length > FB_MAX_INPUT_BYTES : length != 0) {
    return 1;
  }
  try {
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue)
      return 2;
    std::string data;
    if (length)
      data.assign(reinterpret_cast<const char *>(bytes), length);
    queue->invokeAsync([event = *input, index, data = std::move(data)](jsi::Runtime &) {
      if (!desktop || desktop->closing || desktop->epoch != event.epoch)
        return;
      {
        std::lock_guard guard(desktop->mountMutex);
        desktop->mount.component(event, index, data);
      }
      desktop->beat->induce();
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_alert_response(uint64_t epoch, uint64_t request, uint32_t index) {
  if (!epoch || !request || (index >= 32 && index != UINT32_MAX))
    return 1;
  try {
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue)
      return 2;
    queue->invokeAsync([epoch, request, index](jsi::Runtime &rt) {
      if (!desktop || desktop->closing || desktop->epoch != epoch)
        return;
      if (desktop->alerts)
        desktop->alerts->complete(rt, epoch, request, index);
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_dispatch_input(const fb_input *input) {
  if (!input || input->phase < 1 || input->phase > FB_GESTURE_MOVE || input->surface != 1 || input->tag <= 1 ||
      !std::isfinite(input->surface_x) || !std::isfinite(input->surface_y) ||
      !std::isfinite(input->local_x) || !std::isfinite(input->local_y))
    return 1;
  try {
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue)
      return 2;
    if (input->phase == FB_GESTURE_MOVE && !gestureMotion)
      return 0;
    auto event = *input;
    event.time_ns = nowNs();
    queue->invokeAsync([event](jsi::Runtime &rt) {
      if (!desktop || desktop->closing || event.epoch != desktop->epoch)
        return;
      bool detached = event.phase == FB_POINTER_DETACHED;
      if (!detached) {
        std::lock_guard guard(desktop->mountMutex);
        if (!desktop->mount.dispatch(event)) {
          if (event.phase != 10 && event.phase != 11)
            return;
          detached = true;
        }
      }
      if (auto &gestures = desktop->gestures; gestures && event.phase >= 9) {
        GesturePointerEvent pointer{.surfaceX = event.surface_x, .surfaceY = event.surface_y, .timeNs = event.time_ns};
        if (event.phase == FB_POINTER_DETACHED || event.phase == 11)
          pointer.phase = GesturePointerPhase::Cancel;
        else if (event.phase == 9)
          pointer.phase = GesturePointerPhase::Down;
        else if (event.phase == FB_GESTURE_MOVE)
          pointer.phase = GesturePointerPhase::Move;
        else
          pointer.phase = GesturePointerPhase::Up;
        if (pointer.phase == GesturePointerPhase::Down)
          gestures->handlePointer(rt, pointer, gestures->hitPath(event.tag));
        else
          gestures->handlePointer(rt, pointer);
      }
      if (detached)
        desktop->dispatcher->dispatchEvent(RawEvent{"topPointerCancel", std::make_shared<PointerEvent>(),
                                                   nullptr, {}, RawEvent::Category::ContinuousEnd});
      desktop->beat->induce();
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_dispatch_edit(const fb_input *input, const uint8_t *bytes, uint32_t len, int32_t count,
                                    int32_t start, int32_t end) {
  if (!input || !bytes || len > FB_MAX_INPUT_BYTES || count < 0 || start < 0 || end < start || uint32_t(end) > len ||
      input->phase < 1 || input->phase > 6 || input->surface != 1)
    return 1;
  try {
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue)
      return 2;
    queue->invokeAsync([event = *input, text = std::string(reinterpret_cast<const char *>(bytes), len), count,
                        start, end](jsi::Runtime &) {
      if (!desktop || desktop->closing || event.epoch != desktop->epoch)
        return;
      {
        std::lock_guard guard(desktop->mountMutex);
        desktop->mount.edit(event, text, count, start, end);
      }
      desktop->beat->induce();
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_restart_surface() {
  try {
    const auto app = std::getenv("FB_FRAME_PROBE");
    const auto animated = std::getenv("FB_NATIVE_ANIMATED");
    if ((animated && std::string_view(animated) == "1") ||
        (app && (std::string_view(app) == "Motion" || std::string_view(app) == "Slide")))
      return 3;
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue)
      return 2;
    queue->invokeAsync([](jsi::Runtime &) {
      if (desktop && !desktop->closing) {
        desktop->closing = true;
        desktop->restart = true;
      }
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_request_stop(int32_t status) {
  try {
    std::lock_guard guard(inputMutex);
    auto queue = inputQueue.lock();
    if (!queue)
      return 2;
    queue->invokeAsync([status](jsi::Runtime &) {
      if (desktop) {
        desktop->closing = true;
        desktop->restart = false;
        desktop->failed |= status != 0;
      }
    });
    return 0;
  } catch (...) {
    return 3;
  }
}
extern "C" int32_t fb_set_desktop_context(void *context) {
  if (desktop)
    return 2;
  mountContext = context;
  notificationApp.clear();
  auto consent = std::getenv("FB_ALLOW_NOTIFICATIONS");
  auto app = std::getenv("FB_APP");
  if (context && consent && std::string_view(consent) == "1" && app && std::string_view(app).size() <= 128)
    notificationApp = app;
  return 0;
}
void desktop_attach(jsi::Runtime &rt, std::shared_ptr<CallInvoker> js,
                    std::function<double(unsigned)> animate) {
  if (!mountContext)
    throw std::runtime_error("missing desktop context");
  struct DesktopFlags final : ReactNativeFeatureFlagsDefaults {
    bool shouldPressibilityUseW3CPointerEventsForHover() override { return true; }
  };
  ReactNativeFeatureFlags::override(std::make_unique<DesktopFlags>());
  desktop = std::make_shared<Desktop>();
  desktop->animate = std::move(animate);
  desktop->mount = makeMount(mountContext, 1);
  if (!std::getenv("FB_FRAME_PROBE") &&
      (fb_open_window(mountContext, &desktop->viewport) || !validViewport(desktop->viewport)))
    throw std::runtime_error("Unable to initialize desktop viewport");
  desktop->install(rt, js);
  std::lock_guard guard(inputMutex);
  inputQueue = js;
}
bool desktop_surface_stopped() { return desktop->stopped; }
int desktop_pump(jsi::Runtime &rt, const std::function<bool()> &pending) {
  auto &d = *desktop;
  rt.drainMicrotasks();
  d.beat->induce();
  if (d.failed && !d.closing)
    return -1;
  if (d.stopped) {
    if (pending())
      return 0;
    d.commands->take();
    if (d.gestures)
      d.gestures->reset(rt);
    UIManagerBinding::getBinding(rt)->getPointerEventsProcessor() = PointerEventsProcessor{};
    d.frames.clear();
    d.retireAnimated();
    d.coordinator.reset();
    if (d.development &&
        !rt.global().getPropertyAsFunction(rt, "__unikitDrainMetro").call(rt).getBool())
      return 0;
    auto bun = rt.global().getPropertyAsObject(rt, "Bun");
    auto collect = bun.getPropertyAsFunction(rt, "gc");
    if (d.tick || d.modules.contains("WorkletsModule")) {
      collect.callWithThis(rt, bun, true);
      if (!desktop_finish_worklets(d.restart))
        return 0;
      if (!d.restart)
        d.tick = {};
    }
    collect.callWithThis(rt, bun, true);
    if (d.development && !pending())
      desktop_retire_surface(rt);
    auto retained = d.mount.retained();
    std::fprintf(stderr, "Stopped epoch=%lu pending=%d retainedEmitters=%zu\n", d.epoch, pending(), retained);
    if (pending())
      return 0;
    if (retained)
      return -1;
    if (!d.restart)
      return d.failed ? -1 : 1;
    if (fb_reset_scene(mountContext, ++d.epoch))
      throw std::runtime_error("Surface reset failed");
    d.mount = makeMount(mountContext, d.epoch);
    d.started = d.mounted = d.stopped = d.closing = d.restart = false;
    if (auto linking = d.linking.lock())
      linking->resume(rt);
  }
  if (!d.started) {
    if (!rt.global().hasProperty(rt, "RN$AppRegistry"))
      throw std::runtime_error("No AppRegistry");
    auto tree = std::make_unique<ShadowTree>(
        1, d.constraints(), d.layoutContext(), *d.manager, *d.context);
    d.coordinator = tree->getMountingCoordinator();
    auto app = std::getenv("FB_APP");
    if (!app || !*app)
      throw std::runtime_error("Missing AppRegistry name (FB_APP)");
    const auto probe = std::getenv("FB_FRAME_PROBE");
    d.motion = probe && (std::string_view(probe) == "Motion" || std::string_view(probe) == "Slide");
    if (probe && std::string_view(probe) == "Slide" && !d.tick)
      throw std::runtime_error("Reanimated not initialized");
    if (!d.motion) {
      d.manager->setAnimationDelegate(d.layoutDriver.get());
      d.coordinator->setMountingOverrideDelegate(d.layoutDriver);
    }
    d.restoreNetwork(rt);
    d.manager->startSurface(std::move(tree), app, folly::dynamic::object(),
                            DisplayMode::Visible);
    d.started = true;
  }
  if (!d.closing && (!d.motion || !d.mounted) &&
      (d.layoutFrame || d.coordinator->hasPendingTransactions())) {
    d.layoutFrame = false;
    if (auto tx = d.coordinator->pullTransaction()) {
      if (d.motion && !d.tick) {
        for (const auto &m : tx->getMutations()) {
          const auto &v = m.newChildShadowView;
          if (m.type == ShadowViewMutation::Create && v.props && v.props->nativeId == "motion-marker") {
            if (d.marker)
              throw std::runtime_error("Duplicate motion marker");
            d.marker = v.tag;
          }
        }
        if (!d.marker)
          throw std::runtime_error("Missing motion marker");
      }
      std::unique_lock initialFrame(motionMutex, std::defer_lock);
      if (d.motion)
        initialFrame.lock();
      if (!d.mounted || !tx->getMutations().empty()) {
        d.mount.apply(*tx);
        if (d.gestures)
          d.gestures->onMount(rt, tx->getMutations());
      }
      UIManagerBinding::getBinding(rt)->getPointerEventsProcessor().refreshPointerCapture(*d.manager);
      if (d.tick)
        d.manager->reportMount(1);
      d.mounted = true;
      for (const auto &change : tx->getMutations()) {
        const auto &view = change.newChildShadowView;
        if (view.componentHandle != DesktopProvider::Handle() ||
            (change.type != ShadowViewMutation::Create && change.type != ShadowViewMutation::Update))
          continue;
        auto frame = view.layoutMetrics.frame;
        if (change.type == ShadowViewMutation::Update &&
            frame == change.oldChildShadowView.layoutMetrics.frame)
          continue;
        folly::dynamic insets = folly::dynamic::object("top", 0)("bottom", 0)("left", 0)("right", 0);
        folly::dynamic rect = folly::dynamic::object("x", frame.origin.x)("y", frame.origin.y)(
            "width", frame.size.width)("height", frame.size.height);
        view.eventEmitter->dispatchEvent(
            "insetsChange",
            folly::dynamic::object("insets", insets)("frame", rect)("verticalCornerAdaptedInsets", insets)(
                "horizontalCornerAdaptedInsets", insets));
        d.beat->induce();
        std::fprintf(stderr, "SafeArea %.0fx%.0f\n", frame.size.width, frame.size.height);
      }
      if (d.motion)
        activeMotion = desktop;
    }
  }
  if (d.mounted && !d.closing && !d.motion) {
    if (d.alerts)
      d.alerts->publish(mountContext);
    for (const auto &entry : d.commands->take()) {
      if (auto emitter = entry.emitter.lock())
        d.mount.command(entry, emitter);
    }
  }
  if (d.resizePending && !d.closing && !pending()) {
    if (fb_layout_ready(mountContext))
      throw std::runtime_error("Viewport acknowledgement failed");
    d.resizePending = false;
  }
  if (d.mounted && !d.closing && !d.frameRequested &&
      (!d.frames.empty() || d.animatedFrame ||
       (!d.motion && (d.layoutDriver->running() || (d.tick && desktop_animation_pending()))) ||
       (d.gestures && d.gestures->hasPendingTimers()))) {
    if (fb_request_redraw(mountContext, d.epoch))
      throw std::runtime_error("Redraw request failed");
    d.frameRequested = true;
  }
  if (d.closing) {
    if (!d.restart && d.preferences)
      d.preferences->close();
    if (!d.restart && d.clipboard)
      d.clipboard->close();
    if (auto loader = d.imageLoader.lock())
      loader->retire();
    if (auto picker = d.picker.lock())
      picker->close(d.restart);
    if (d.alerts)
      d.alerts->retire();
    if (auto linking = d.linking.lock())
      linking->pause();
    if (auto notifications = d.notifications.lock())
      notifications->retire();
    if (auto network = d.network.lock())
      network->retire(d.restart);
    if (auto sockets = d.sockets.lock())
      sockets->retire(d.restart);
    d.frames.clear();
    d.frameRequested = false;
    {
      std::lock_guard guard(motionMutex);
      activeMotion.reset();
    }
    d.finishLayout();
    auto tree = d.manager->stopSurface(1);
    if (!tree)
      throw std::runtime_error("Surface 1 not found");
    d.stopped = true;
    tree->commitEmptyTree();
    if (auto tx = d.coordinator->pullTransaction())
      d.mount.apply(*tx);
    if (d.tick)
      d.manager->reportMount(1);
  }
  return 0;
}
void desktop_detach(jsi::Runtime &rt) {
  if (!desktop)
    return;
  {
    std::lock_guard guard(inputMutex);
    inputQueue.reset();
    networkPosted = false;
    gestureMotion = false;
  }
  {
    std::lock_guard guard(motionMutex);
    activeMotion.reset();
  }
  auto d = std::move(desktop);
  d->closing = true;
  if (d->preferences)
    d->preferences->close();
  if (d->clipboard)
    d->clipboard->close();
  if (auto picker = d->picker.lock())
    picker->close();
  if (d->alerts)
    d->alerts->retire();
  if (auto linking = d->linking.lock())
    linking->pause();
  if (auto notifications = d->notifications.lock())
    notifications->retire();
  if (auto network = d->network.lock())
    network->retire(false);
  if (auto sockets = d->sockets.lock())
    sockets->retire(false);
  std::exception_ptr failure;
  try {
    if (d->started && !d->stopped) {
      d->finishLayout();
      auto tree = d->manager->stopSurface(1);
      if (!tree)
        throw std::runtime_error("Missing surface at detach");
      tree->commitEmptyTree();
      if (d->tick)
        d->manager->reportMount(1);
      if (auto tx = d->coordinator->pullTransaction(); tx && d->mounted)
        d->mount.apply(*tx);
    }
  } catch (...) {
    failure = std::current_exception();
  }
  if (d->gestures) {
    try {
      d->gestures->detach(rt);
    } catch (...) {
      if (!failure)
        failure = std::current_exception();
    }
  }
  d->frames.clear();
  d->callable.clear();
  d->retireAnimated();
  d->networkGlobals.clear();
  d->modules.clear();
  auto reflect = rt.global().getPropertyAsObject(rt, "Reflect");
  auto remove = reflect.getPropertyAsFunction(rt, "deleteProperty");
  for (auto name :
       {"requestAnimationFrame", "cancelAnimationFrame", "RN$registerCallableModule", "RN$AppRegistry",
        "RN$stopSurface", "RN$Bridgeless", "nativeFabricUIManager", "nativeRuntimeScheduler"}) {
    try {
      if (!remove.call(rt, rt.global(), jsi::String::createFromAscii(rt, name)).getBool())
        throw std::runtime_error(std::string("Pinned RN binding: ") + name);
    } catch (...) {
      if (!failure)
        failure = std::current_exception();
    }
  }
  std::fprintf(stderr, "Detached callbacks=%zu modules=%zu\n", d->callable.size(), d->modules.size());
  if (failure)
    std::rethrow_exception(failure);
}
