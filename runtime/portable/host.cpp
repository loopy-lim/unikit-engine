#include "host.h"
#include <jsi/jsilib.h>
#include "animation.h"
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
#include "worklets.h"
#endif
#if defined(UNIKIT_SKIA) || defined(UNIKIT_CLAY)
#include "desktop-layout.h"
#endif
#include <mutex>
#include "mount.h"
#include "desktop-components.h"
#include "desktop-interop.h"
#include "svg.h"
#include <filesystem>
#include <React/RendererCore.h>
#include <algorithm>
#include <array>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <deque>
#include <exception>
#include <fstream>
#include <thread>
#include <utility>
#include <react/nativemodule/dom/NativeDOM.h>
#include <react/nativemodule/featureflags/NativeReactNativeFeatureFlags.h>
#include <react/nativemodule/microtasks/NativeMicrotasks.h>
#include <react/nativemodule/webperformance/NativePerformance.h>
#include <react/performance/timeline/PerformanceEntryReporter.h>
#include <react/renderer/componentregistry/ComponentDescriptorProviderRegistry.h>
#include <react/renderer/components/root/RootComponentDescriptor.h>
#include <react/renderer/components/view/PointerEvent.h>
#include <react/renderer/core/EventDispatcher.h>
#include <react/renderer/core/RawEvent.h>
#include <react/renderer/components/scrollview/ScrollContentViewComponentDescriptor.h>
#include <react/renderer/components/scrollview/ScrollViewComponentDescriptor.h>
#include <react/renderer/components/text/ParagraphComponentDescriptor.h>
#include <react/renderer/components/text/SelectableParagraphComponentDescriptor.h>
#include <react/renderer/components/text/RawTextComponentDescriptor.h>
#include <react/renderer/components/text/TextComponentDescriptor.h>
#include <react/renderer/components/view/ViewComponentDescriptor.h>
#include <react/renderer/runtimescheduler/RuntimeScheduler.h>
#include <react/renderer/runtimescheduler/RuntimeSchedulerBinding.h>
#include <react/renderer/uimanager/LayoutEventEmitter.h>
#include <react/renderer/uimanager/UIManager.h>
#include <react/renderer/uimanager/UIManagerBinding.h>

using namespace facebook::react;
namespace jsi = facebook::jsi;
#include "desktop-storage.h"
#if !defined(UNIKIT_CLAY) && !defined(UNIKIT_SKIA)
#include "swift-bridge.h"
void installMacPlatform(jsi::Runtime &rt);
#endif
#ifdef UNIKIT_SKIA
void unikit_register_linux_fonts(const char *assetRoot);
#endif
namespace {
struct RequestedComponent {
  ComponentDescriptorProviderRegistry &registry;
  std::string_view name;
  void add(const ComponentDescriptorProvider &provider) const {
    if (name == provider.name) registry.add(provider);
  }
};
struct Queue final : CallInvoker
#ifdef UNIKIT_SKIA
    , HostInvokerPump
#endif
{
  struct SyncTask {
    CallFunc fn;
    std::mutex mutex;
    std::condition_variable done;
    bool finished = false;
    std::exception_ptr error;
  };
  jsi::Runtime &rt;
  std::mutex mutex;
  std::deque<CallFunc> tasks;
  std::deque<std::shared_ptr<SyncTask>> syncTasks;
  const std::thread::id owner = std::this_thread::get_id();
  std::function<void()> wake;
  explicit Queue(jsi::Runtime &rt) : rt(rt) {}
  void invokeAsync(CallFunc &&fn) noexcept override {
    std::lock_guard lock(mutex);
    tasks.push_back(std::move(fn));
    if (tasks.size() == 1 && wake) wake();
  }
  CallFunc take() {
    std::lock_guard lock(mutex);
    if (tasks.empty()) return {};
    auto task = std::move(tasks.front());
    tasks.pop_front();
    return task;
  }
#ifdef UNIKIT_SKIA
  void invokeSync(CallFunc &&fn) override {
    if (std::this_thread::get_id() == owner) {
      fn(rt);
      return;
    }
    auto task = std::make_shared<SyncTask>();
    task->fn = std::move(fn);
    {
      std::lock_guard lock(mutex);
      syncTasks.push_back(task);
    }
    if (wake) wake();
    std::unique_lock wait(task->mutex);
    task->done.wait(wait, [&] { return task->finished; });
    if (task->error) std::rethrow_exception(task->error);
  }
  void pumpSyncTasks() override {
    if (std::this_thread::get_id() != owner) return;
    while (true) {
      std::shared_ptr<SyncTask> task;
      {
        std::lock_guard lock(mutex);
        if (syncTasks.empty()) return;
        task = std::move(syncTasks.front());
        syncTasks.pop_front();
      }
      try {
        task->fn(rt);
      } catch (...) {
        task->error = std::current_exception();
      }
      {
        std::lock_guard doneLock(task->mutex);
        task->finished = true;
      }
      task->done.notify_all();
    }
  }
#else
  void invokeSync(CallFunc &&fn) override { fn(rt); }
  void pumpSyncTasks() {}
#endif
  bool hasPending() {
    std::lock_guard lock(mutex);
    return !tasks.empty() || !syncTasks.empty();
  }
  void clear() {
    std::lock_guard lock(mutex);
    tasks.clear();
    syncTasks.clear();
  }
};
struct Beat final : EventBeat {
  using EventBeat::EventBeat;
  using EventBeat::induce;
};
uint64_t now() {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
}
void load(jsi::Runtime &rt, const char *path) {
  if (std::string_view(path).ends_with(".hbc")) {
    rt.evaluateJavaScript(std::make_shared<jsi::FileBuffer>(path), path);
    return;
  }
  std::ifstream input(path, std::ios::binary);
  if (!input) throw std::runtime_error(path);
  std::string source{std::istreambuf_iterator<char>(input), {}};
  rt.evaluateJavaScript(std::make_shared<jsi::StringBuffer>(std::move(source)), path);
}
}

struct Host::Runtime {
  std::unique_ptr<jsi::Runtime> engine;
  jsi::Runtime &rt = *engine;
  std::shared_ptr<Queue> queue = std::make_shared<Queue>(rt);
  std::shared_ptr<ContextContainer> context = std::make_shared<ContextContainer>();
  RuntimeExecutor executor = [q = queue](auto &&task) { q->invokeAsync(std::move(task)); };
  std::shared_ptr<RuntimeScheduler> scheduler = std::make_shared<RuntimeScheduler>(executor);
  LayoutEventEmitter layout;
  std::shared_ptr<UIManager> manager = std::make_shared<UIManager>(executor, context);
  ComponentDescriptorProviderRegistry providers;
  std::shared_ptr<EventDispatcher> dispatcher;
  std::shared_ptr<const MountingCoordinator> coordinator;
  Beat *beat;
  MountSink mount;
  std::shared_ptr<DesktopCommands> commands = std::make_shared<DesktopCommands>(true);
  std::optional<fb_input> press;
#ifdef UNIKIT_CLAY
  std::unordered_map<uint64_t, jsi::Function> imageSizes;
#else
  struct SizeQuery {
    std::shared_ptr<RemoteImage> image;
    jsi::Function resolve;
  };
  std::vector<SizeQuery> sizes;
#endif
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
  std::shared_ptr<ClayWorklets> worklets;
  std::shared_ptr<DesktopGestures> gestures = std::make_shared<DesktopGestures>();
#endif
#if defined(UNIKIT_SKIA) || defined(UNIKIT_CLAY)
  std::shared_ptr<DesktopLayoutDriver> layoutDriver;
#endif
  std::array<int, 4> safeAreaInsets = {0, 0, 0, 0};
  std::function<void()> uninstall;
  std::function<void()> uninstallSwift;

  Scene &scene;
  Runtime(std::unique_ptr<jsi::Runtime> engine, Scene &scene, std::string storage,
          std::function<void()> frame, std::function<void()> work,
          std::shared_ptr<DesktopSafeAreaState> safeArea)
      : engine(std::move(engine)), mount(makeMount(&scene, 1)), scene(scene) {
    queue->wake = std::move(work);
    scene.requestFrame = std::move(frame);
    context->insert("DesktopCommands", commands);
    context->insert(safeAreaStateKey, std::move(safeArea));
    context->insert(RuntimeSchedulerKey, std::weak_ptr<RuntimeScheduler>(scheduler));
    scheduler->setShadowTreeRevisionConsistencyManager(manager->getShadowTreeRevisionConsistencyManager());
    scheduler->setPerformanceEntryReporter(PerformanceEntryReporter::getInstance().get());
    auto owner = std::make_shared<EventBeat::OwnerBox>();
    auto clock = std::make_unique<Beat>(owner, *scheduler);
    beat = clock.get();
    StatePipe state = [ui = manager](const StateUpdate &s) { ui->updateState(s); };
    EventPipe pipe = [](jsi::Runtime &rt, EventTarget *target, const std::string &type,
                        ReactEventPriority priority, const EventPayload &payload, HighResTimeStamp time) {
      auto binding = UIManagerBinding::getBinding(rt);
      const bool terminal = type == "topPointerUp" || type == "topPointerCancel";
      if (target || !terminal)
        binding->dispatchEvent(rt, target, type, priority, payload, time);
      if (!terminal) return;
      auto &processor = binding->getPointerEventsProcessor();
      auto cancel = processor.captureCancellation(0, binding->getUIManager());
      if (cancel.target) {
        auto owner = cancel.target->getEventEmitter()->getEventTarget();
        if (owner)
          binding->dispatchEvent(rt, owner.get(), "topPointerCancel", priority, cancel.event, time);
      }
      processor.forgetPointer(0);
    };
    std::weak_ptr<EventLogger> logger;
    EventQueueProcessor processor(pipe, [s = scheduler](jsi::Runtime &rt) { s->callExpiredTasks(rt); }, state, logger);
    dispatcher = std::make_shared<EventDispatcher>(processor, std::move(clock), state, logger);
    owner->owner = dispatcher;
    providers.add(concreteComponentDescriptorProvider<RootComponentDescriptor>());
    providers.add(concreteComponentDescriptorProvider<ViewComponentDescriptor>());
    providers.setComponentDescriptorProviderRequest([this](ComponentName name) {
      RequestedComponent requested{providers, name};
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopProvider>>());
      requested.add(concreteComponentDescriptorProvider<DesktopSafeViewDescriptor>());
      requested.add(concreteComponentDescriptorProvider<DesktopSystemSafeViewDescriptor>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopImage>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopScreen>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopScreenContainer>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopNavigation>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopRefresh>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSpinner>>());
      addDesktopSvg(requested);
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
      addDesktopGestures(requested);
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopStack>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopContent>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopStackHeader>>());
#endif
      requested.add(concreteComponentDescriptorProvider<TextInputComponentDescriptor>());
      requested.add(concreteComponentDescriptorProvider<ScrollViewComponentDescriptor>());
      requested.add(concreteComponentDescriptorProvider<ScrollContentViewComponentDescriptor>());
    });
    providers.add(concreteComponentDescriptorProvider<ParagraphComponentDescriptor>());
    providers.add(concreteComponentDescriptorProvider<SelectableParagraphComponentDescriptor>());
    providers.add(concreteComponentDescriptorProvider<TextComponentDescriptor>());
    providers.add(concreteComponentDescriptorProvider<RawTextComponentDescriptor>());
    std::shared_ptr<const ComponentDescriptorRegistry> registry = providers.createComponentDescriptorRegistry({dispatcher, context});
    context->insert("ComponentDescriptorRegistry_DO_NOT_USE_PRETTY_PLEASE", std::weak_ptr<const ComponentDescriptorRegistry>(registry));
    manager->setComponentDescriptorRegistry(registry);
#if defined(UNIKIT_SKIA) || defined(UNIKIT_CLAY)
    layoutDriver = std::make_shared<DesktopLayoutDriver>(executor, context, registry);
#endif
    RuntimeSchedulerBinding::createAndInstallIfNeeded(rt, scheduler);
    UIManagerBinding::createAndInstallIfNeeded(rt, manager);
    installDesktopViewConfigs(rt);
    rt.global().setProperty(rt, "__openStorage", jsi::Function::createFromHostFunction(rt,
        jsi::PropNameID::forAscii(rt, "__openStorage"), 0,
        [queue = queue, path = std::move(storage)](jsi::Runtime &rt, const auto &, const auto *, size_t) -> jsi::Value {
          if (path.empty()) return jsi::Value::undefined();
          std::filesystem::create_directories(std::filesystem::path(path).parent_path());
          return jsi::Object::createFromHostObject(rt, std::make_shared<Storage>(rt, queue, path.c_str()));
        }));
    jsi::Object modules(rt);
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
    worklets = installWorklets(rt, modules, queue, manager);
    modules.setProperty(rt, DesktopGestureModule::kModuleName,
        jsi::Object::createFromHostObject(rt, std::make_shared<DesktopGestureModule>(rt, queue, gestures)));
#endif
    if (scene.requestFrame) scene.animations = installAnimations(rt, modules, queue, context, manager, scene.requestFrame);
    modules.setProperty(rt, "NativeDOMCxx", jsi::Object::createFromHostObject(rt, std::make_shared<NativeDOM>(queue)));
    modules.setProperty(rt, "NativeMicrotasksCxx", jsi::Object::createFromHostObject(rt, std::make_shared<NativeMicrotasks>(queue)));
    modules.setProperty(rt, "NativeReactNativeFeatureFlagsCxx", jsi::Object::createFromHostObject(rt, std::make_shared<NativeReactNativeFeatureFlags>(queue)));
    modules.setProperty(rt, "NativePerformanceCxx",
        jsi::Object::createFromHostObject(rt, std::make_shared<NativePerformance>(queue)));
    rt.global().setProperty(rt, "nativeModuleProxy", std::move(modules));
    rt.global().setProperty(rt, "__imageSize", jsi::Function::createFromHostFunction(rt,
        jsi::PropNameID::forAscii(rt, "__imageSize"), 2,
        [this, &scene](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
          if (count != 2) return jsi::Value::undefined();
          auto resolve = args[1].asObject(rt).asFunction(rt);
          auto uri = args[0].isString() ? args[0].asString(rt).utf8(rt) : std::string{};
#ifdef UNIKIT_CLAY
          if (auto id = scene.requestImage(ImageFetch{uri, {}, {}, {}})) imageSizes.emplace(id, std::move(resolve));
          else resolveSize(resolve, scene.imageSize(uri));
#else
          if (auto remote = scene.request(ImageFetch{uri, {}, {}, {}})) sizes.push_back({std::move(remote), std::move(resolve)});
          else resolveSize(resolve, scene.decode(uri).image);
#endif
          return jsi::Value::undefined();
        }));
    rt.global().setProperty(rt, "nativePerformanceNow", jsi::Function::createFromHostFunction(rt,
        jsi::PropNameID::forAscii(rt, "nativePerformanceNow"), 0, [](auto &, auto &, auto *, size_t) { return now() / 1e6; }));
    manager->registerCommitHook(layout);
  }
  ~Runtime() {
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
#ifdef UNIKIT_SKIA
    if (worklets) {
      worklets->stop();
      worklets.reset();
    }
    gestures->detach(rt);
#else
    gestures->detach(rt);
    if (worklets) worklets->stop();
#endif
#endif
    if (uninstallSwift) uninstallSwift();
    if (uninstall) uninstall();
    if (scene.animations) stopAnimations(*scene.animations);
    manager->unregisterCommitHook(layout);
    scheduler->setShadowTreeRevisionConsistencyManager(nullptr);
    queue->clear();
  }
#ifdef UNIKIT_CLAY
  void resolveSize(const jsi::Function &resolve, fb_image_result size) {
    if (size.width) resolve.call(rt, jsi::Array::createWithElements(rt, size.width, size.height));
    else resolve.call(rt, jsi::Value::null());
  }
#else
  void resolveSize(const jsi::Function &resolve, const sk_sp<SkImage> &pixels) {
    if (pixels) resolve.call(rt, jsi::Array::createWithElements(rt, pixels->width(), pixels->height()));
    else resolve.call(rt, jsi::Value::null());
  }
  void pollImages(Scene &scene) {
    if (scene.pendingImages.empty() && sizes.empty()) return;
    scene.pollDownloads();
    std::erase_if(scene.pendingImages, [&](const auto &entry) {
      auto [tag, transaction] = entry;
      auto &node = scene.nodes.at(tag);
      if (!node.remote || !node.remote->done) return false;
      auto pixels = node.remote->pixels;
      node.animation = node.remote->animation;
      node.imageFrameIndex = 0;
      node.imageFrameStarted = node.animation ? std::chrono::steady_clock::now()
                                               : std::chrono::steady_clock::time_point{};
      node.image = pixels ? pixels : node.fallbackImage;
      if (node.animation && !node.animation->frames.empty()) node.image = node.animation->frames[0];
      node.imageFadeStart = pixels && node.props.image_fade_ms > 0
          ? std::chrono::steady_clock::now() : std::chrono::steady_clock::time_point{};
      mount.completeImage({1, node.props.generation, transaction, tag,
                           pixels ? pixels->width() : 0, pixels ? pixels->height() : 0});
      scene.changed(tag);
      return true;
    });
    std::vector<SizeQuery> completed;
    std::erase_if(sizes, [&](SizeQuery &query) {
      if (!query.image->done) return false;
      completed.push_back(std::move(query));
      return true;
    });
    for (auto &query : completed) resolveSize(query.resolve, query.image->pixels);
  }
#endif
  void scroll(const fb_scroll &event) {
    auto payload = mount.scroll(event);
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
    if (event.phase == 0) gestures->onScrollOffset(event.tag, event.x, event.y);
    if (!payload) return;
    static constexpr const char *names[]{"onScroll", "onScrollBeginDrag", "onScrollEndDrag",
                                         "onMomentumScrollBegin", "onMomentumScrollEnd"};
    if (event.phase == 2) worklets->event(names[event.phase], event.tag, scrollEndDrag(*payload, event));
    else worklets->event(names[event.phase], event.tag, *payload);
#endif
  }
  void applyTransaction(const MountingTransaction &tx) {
    mount.apply(tx);
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
    gestures->onMount(rt, tx.getMutations());
    UIManagerBinding::getBinding(rt)->getPointerEventsProcessor().refreshPointerCapture(*manager);
#endif
    manager->reportMount(1);
#if defined(UNIKIT_SKIA) || defined(UNIKIT_CLAY)
    std::vector<int> mountedTags;
    for (const auto &change : tx.getMutations()) {
      if (change.type == ShadowViewMutation::Create || change.type == ShadowViewMutation::Update)
        mountedTags.push_back(change.newChildShadowView.tag);
    }
    if (!mountedTags.empty()) scene.advanceAnimations(mountedTags);
#endif
    for (const auto &change : tx.getMutations()) {
      if (scene.animations) {
        if (change.type == ShadowViewMutation::Create || change.type == ShadowViewMutation::Update)
          syncAnimationOrigin(*scene.animations, change.newChildShadowView.tag, change.newChildShadowView.props.get());
        else if (change.type == ShadowViewMutation::Delete)
          syncAnimationOrigin(*scene.animations, change.oldChildShadowView.tag, nullptr);
      }
      const auto &v = change.newChildShadowView;
      if (change.type != ShadowViewMutation::Create && change.type != ShadowViewMutation::Update) continue;
      if (desktopSvgKind(v.componentHandle) && scene.nodes.contains(v.tag)) {
        auto svg = std::make_shared<SvgNode>(v.componentHandle, v.props);
        SvgElementInfo info;
        if (v.props && desktopSvgElement(v.componentHandle, static_cast<const facebook::react::ViewProps &>(*v.props), info)) {
          svg->xmlTag = info.tag ? info.tag : "";
          svg->raw = std::move(info.raw);
        }
        scene.nodes.at(v.tag).svg = std::move(svg);
      }
      if (v.componentHandle != DesktopProvider::Handle()) continue;
      auto frame = v.layoutMetrics.frame;
      if (change.type == ShadowViewMutation::Update && frame == change.oldChildShadowView.layoutMetrics.frame) continue;
      folly::dynamic insets = folly::dynamic::object("top", safeAreaInsets[0])("right", safeAreaInsets[1])("bottom", safeAreaInsets[2])("left", safeAreaInsets[3]);
      folly::dynamic rect = folly::dynamic::object("x", frame.origin.x)("y", frame.origin.y)("width", frame.size.width)("height", frame.size.height);
      v.eventEmitter->dispatchEvent("insetsChange", folly::dynamic::object("insets", insets)("frame", rect)("verticalCornerAdaptedInsets", insets));
    }
  }
  void cancelPointer() {
    dispatcher->dispatchEvent(RawEvent{"topPointerCancel", std::make_shared<PointerEvent>(), nullptr, {},
                                       RawEvent::Category::ContinuousEnd});
    beat->induce();
  }
  void drain() {
    for (int i = 0; i < 1000; ++i) {
      rt.drainMicrotasks();
      beat->induce();
      queue->pumpSyncTasks();
      auto task = queue->take();
      if (!task) {
        if (coordinator && coordinator->hasPendingTransactions()) {
          auto tx = coordinator->pullTransaction();
          if (!tx) continue;
          applyTransaction(*tx);
          continue;
        }
        for (auto &entry : commands->take())
          if (auto emitter = entry.emitter.lock()) mount.command(entry, emitter);
        if (!scene.scrollEvents.empty()) {
          for (const auto &event : std::exchange(scene.scrollEvents, {})) scroll(event);
          continue;
        }
        if (!queue->hasPending()) return;
        continue;
      }
      task(rt);
    }
    throw std::runtime_error("React did not settle");
  }
  void dimensions(float w, float h, float scale) {
    rt.global().getPropertyAsFunction(rt, "__windowSize").call(rt, w, h, scale);
  }
};

Host::Host(std::unique_ptr<jsi::Runtime> engine, const char *init, const char *bundle, const char *app,
           float w, float h, float scale, std::string storage, const char *state, std::optional<std::string> source,
           std::function<void()> frame, std::function<void()> work, Install install,
           std::function<void(uint64_t, const std::string &)> imageRequest,
           std::function<void(const std::string &, const std::string &, const std::string &)> fatalHandler)
    : runtime(std::make_unique<Runtime>(std::move(engine), scene, std::move(storage), std::move(frame), std::move(work), safeArea)),
      fatal(std::move(fatalHandler)) {
  auto &r = *runtime;
  scene.scale = scale;
#ifdef UNIKIT_SKIA
  r.rt.global().setProperty(r.rt, "__unikitReportFatal", jsi::Function::createFromHostFunction(
      r.rt, jsi::PropNameID::forAscii(r.rt, "__unikitReportFatal"), 3,
      [this](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) {
        auto text = [&](size_t index) {
          if (index >= count || !args[index].isString()) return std::string{};
          return args[index].asString(rt).utf8(rt);
        };
        reportFatal(count > 0 ? text(0) : std::string("Fatal JS Error"), count > 1 ? text(1) : std::string{},
                    count > 2 ? text(2) : std::string{});
        return jsi::Value::undefined();
      }));
#endif
  try {
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
    scene.scrollTo = [this](const fb_scroll_command &command) { scrollTo(command); };
#endif
#ifdef UNIKIT_SKIA
    scene.imageRequest = std::move(imageRequest);
#endif
    scene.assetRoot = (std::filesystem::canonical(std::filesystem::absolute(bundle).parent_path()) / "assets").string();
#ifdef UNIKIT_SKIA
    unikit_register_linux_fonts(scene.assetRoot.c_str());
#endif
    if (install) r.uninstall = install(r.rt, r.queue, scene.assetRoot);
#if !defined(UNIKIT_CLAY) && !defined(UNIKIT_SKIA)
    installMacPlatform(r.rt);
#endif
    if (const char *profile = std::getenv("UNIKIT_IOS_PROFILE"); profile && std::string_view(profile) == "ios") {
      r.rt.global().setProperty(r.rt, "__unikitProfile", jsi::String::createFromAscii(r.rt, "ios"));
    }
    if (const char *idiom = std::getenv("UNIKIT_INTERFACE_IDIOM"); idiom &&
        (std::string_view(idiom) == "phone" || std::string_view(idiom) == "pad" ||
         std::string_view(idiom) == "desktop" || std::string_view(idiom) == "mac")) {
      r.rt.global().setProperty(r.rt, "__unikitInterfaceIdiom", jsi::String::createFromAscii(r.rt, idiom));
    }
    if (const char *rawInsets = std::getenv("UNIKIT_SAFE_AREA_INSETS"); rawInsets && *rawInsets) {
      int t = 0, ri = 0, b = 0, l = 0;
      char extra = 0;
      if (std::sscanf(rawInsets, "%d,%d,%d,%d%c", &t, &ri, &b, &l, &extra) == 4 &&
          t >= 0 && t <= 256 && ri >= 0 && ri <= 256 && b >= 0 && b <= 256 && l >= 0 && l <= 256) {
        r.safeAreaInsets = {t, ri, b, l};
        jsi::Object insetsObj(r.rt);
        insetsObj.setProperty(r.rt, "top", t);
        insetsObj.setProperty(r.rt, "right", ri);
        insetsObj.setProperty(r.rt, "bottom", b);
        insetsObj.setProperty(r.rt, "left", l);
        r.rt.global().setProperty(r.rt, "__unikitSafeAreaInsets", std::move(insetsObj));
      }
    } else if (r.rt.global().hasProperty(r.rt, "__unikitSafeAreaInsets")) {
      auto insetsVal = r.rt.global().getProperty(r.rt, "__unikitSafeAreaInsets");
      if (insetsVal.isObject()) {
        auto obj = insetsVal.asObject(r.rt);
        auto readEdge = [&](const char *k) {
          auto v = obj.getProperty(r.rt, k);
          return v.isNumber() ? std::clamp(int(v.getNumber()), 0, 256) : 0;
        };
        r.safeAreaInsets = {readEdge("top"), readEdge("right"), readEdge("bottom"), readEdge("left")};
      }
    }
    safeArea->set(r.safeAreaInsets[0], r.safeAreaInsets[1], r.safeAreaInsets[2], r.safeAreaInsets[3]);
    auto global = r.rt.global();
    bool compiled = global.hasProperty(r.rt, "__unikitAotEntry");
    if (compiled) global.getPropertyAsFunction(r.rt, "__unikitAotInit").call(r.rt);
    else load(r.rt, init);
#if !defined(UNIKIT_CLAY) && !defined(UNIKIT_SKIA)
    r.uninstallSwift = installMacSwiftModules(r.rt, r.queue);
#endif
    r.rt.global().getPropertyAsFunction(r.rt, "__appState").call(r.rt, state);
    r.dimensions(w, h, scale);
    if (source) r.rt.evaluateJavaScript(std::make_shared<jsi::StringBuffer>(std::move(*source)), bundle);
    else if (compiled) global.getPropertyAsFunction(r.rt, "__unikitAotEntry").call(r.rt);
    else load(r.rt, bundle);
#ifdef UNIKIT_SKIA
    if (failed) return;
#endif
    if (r.rt.global().hasProperty(r.rt, "__unikitRestoreWebAPIs"))
      r.rt.global().getPropertyAsFunction(r.rt, "__unikitRestoreWebAPIs").call(r.rt);
    auto tree = std::make_unique<ShadowTree>(1, LayoutConstraints{{w, h}, {w, h}},
        LayoutContext{.pointScaleFactor = scale}, *r.manager, *r.context);
    r.coordinator = tree->getMountingCoordinator();
#if defined(UNIKIT_SKIA) || defined(UNIKIT_CLAY)
    if (r.layoutDriver) {
      r.manager->setAnimationDelegate(r.layoutDriver.get());
      r.coordinator->setMountingOverrideDelegate(r.layoutDriver);
    }
#endif
    std::string name = app;
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
    name = global.getPropertyAsFunction(r.rt, "__unikitAppName").call(r.rt, jsi::String::createFromUtf8(r.rt, name)).asString(r.rt).utf8(r.rt);
#endif
    r.manager->startSurface(std::move(tree), name, folly::dynamic::object(), DisplayMode::Visible);
    r.drain();
  } catch (const jsi::JSError &error) {
#ifdef UNIKIT_SKIA
    reportFatal("JavaScript Error", error.getMessage(), error.getStack());
#else
    throw std::runtime_error(error.what());
#endif
  } catch (const std::exception &error) {
#ifdef UNIKIT_SKIA
    reportFatal("Startup Error", error.what(), "");
#else
    throw std::runtime_error(error.what());
#endif
  }
}
void Host::reportFatal(const std::string &title, const std::string &message, const std::string &stack) {
  if (failed) return;
  failed = true;
  if (fatal) fatal(title, message, stack);
}
Host::~Host() = default;
void Host::appState(const char *state) {
#ifdef UNIKIT_SKIA
  if (failed) return;
#endif
  auto &r = *runtime;
  r.rt.global().getPropertyAsFunction(r.rt, "__appState").call(r.rt, state);
  r.drain();
}
void Host::appearance(bool dark) {
#ifdef UNIKIT_SKIA
  if (failed) return;
#endif
  auto &r = *runtime;
  r.rt.global().getPropertyAsFunction(r.rt, "__appearance").call(r.rt, dark);
  r.drain();
}
void Host::openURL(const std::string &url) {
#ifdef UNIKIT_SKIA
  if (failed) return;
#endif
  auto &r = *runtime;
  r.rt.global().getPropertyAsFunction(r.rt, "__openURL").call(r.rt, jsi::String::createFromUtf8(r.rt, url));
  r.drain();
}
void Host::drainPendingTasks() {
#ifdef UNIKIT_SKIA
  if (failed) return;
#endif
  auto &queue = *runtime->queue;
  if (!queue.hasPending()) return;
  runtime->drain();
}
#ifdef UNIKIT_CLAY
void Host::imageReady(uint64_t id, int width, int height) {
  auto it = scene.imageUsers.find(id);
  if (it == scene.imageUsers.end()) return;
  auto [tag, transaction] = it->second;
  auto &r = *runtime;
  if (!tag) {
    auto query = r.imageSizes.extract(id);
    scene.releaseImage(id);
    r.resolveSize(query.mapped(), {width, height});
  } else {
    auto &node = scene.nodes.at(tag);
    if (width && height) {
      node.imageUri = "remote:" + std::to_string(id);
      node.imageFadeStart = node.props.image_fade_ms > 0
          ? std::chrono::steady_clock::now() : std::chrono::steady_clock::time_point{};
    } else {
      scene.releaseImage(id);
      node.remoteImage = 0;
      node.imageUri = node.imageFallback;
      node.imageFadeStart = {};
    }
    r.mount.completeImage({1, node.props.generation, transaction, tag, width, height});
    scene.changed(tag);
  }
  r.drain();
}
#endif
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
bool Host::moving() const {
#ifdef UNIKIT_SKIA
  if (failed) return false;
#endif
  if (runtime->layoutDriver && runtime->layoutDriver->running()) return true;
  if (scene.imageFading()) return true;
  return WindowHost::moving() || runtime->worklets->pending() || runtime->gestures->hasPendingTimers();
}

void Host::gesturePointer(const std::string &phase, float x, float y) {
#ifdef UNIKIT_SKIA
  if (failed) return;
#endif
  auto &r = *runtime;
  GesturePointerEvent event{.surfaceX = x, .surfaceY = y, .timeNs = now()};
  if (phase == "down") {
    event.phase = GesturePointerPhase::Down;
    auto hit = scene.hit(x, y);
    r.gestures->handlePointer(r.rt, event, r.gestures->hitPath(hit ? hit->tag : 1));
  } else {
    if (phase == "move") event.phase = GesturePointerPhase::Move;
    else if (phase == "up") event.phase = GesturePointerPhase::Up;
    else if (phase != "cancel") throw std::runtime_error("Unknown pointer phase");
    r.gestures->handlePointer(r.rt, event);
  }
  bool captured = r.gestures->hasActiveGesture();
  if (captured || phase == "cancel") cancelGesture();
  else if (phase == "move") {
    bool dragging = draggingScroll();
    drag(x, y);
    if (!dragging && draggingScroll()) {
      event.phase = GesturePointerPhase::Cancel;
      r.gestures->handlePointer(r.rt, event);
    }
  } else pointer(x, y, phase == "down");
  r.drain();
}
#endif
void Host::update() {
#ifdef UNIKIT_SKIA
  if (failed) return;
#endif
  auto &r = *runtime;
  try {
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
    if (r.gestures->hasPendingTimers()) {
      r.gestures->tick(r.rt, now());
      if (r.gestures->hasActiveGesture()) cancelGesture();
    }
    if (r.worklets->pending()) r.worklets->tick();
#endif
#if defined(UNIKIT_SKIA) || defined(UNIKIT_CLAY)
    if (r.layoutDriver && r.layoutDriver->running() && r.coordinator) {
      if (auto tx = r.coordinator->pullTransaction()) r.applyTransaction(*tx);
    }
#endif
#ifndef UNIKIT_CLAY
    r.pollImages(scene);
#endif
    scene.tickImageFades();
    r.rt.global().getPropertyAsFunction(r.rt, "__frame").call(r.rt, now() / 1e6);
    if (failed) return;
    r.drain();
  } catch (const jsi::JSError &error) {
#ifdef UNIKIT_SKIA
    reportFatal("JavaScript Error", error.getMessage(), error.getStack());
#else
    throw;
#endif
  } catch (const std::exception &error) {
#ifdef UNIKIT_SKIA
    reportFatal("JavaScript Error", error.what(), "");
#else
    throw;
#endif
  }
}
void Host::resize(float w, float h, float scale) {
#ifdef UNIKIT_SKIA
  if (failed) return;
#endif
  scene.scale = scale;
  auto &r = *runtime;
  r.dimensions(w, h, scale);
  r.manager->getShadowTreeRegistry().visit(1, [&](const ShadowTree &tree) {
    auto status = tree.commit([&](const RootShadowNode &root) {
      return root.clone({1, *r.context}, {{w, h}, {w, h}}, {.pointScaleFactor = scale});
    }, {});
    if (status != ShadowTree::CommitStatus::Succeeded) throw std::runtime_error("Resize failed");
  });
  r.drain();
  scene.dirty = true;
}
void Host::acceptPointer(float x, float y, bool down, std::optional<fb_input> hit) {
#ifdef UNIKIT_SKIA
  if (failed) return;
#endif
  auto &r = *runtime;
  if (hit && (!scene.nodes.contains(hit->tag) || scene.nodes.at(hit->tag).props.generation != hit->generation)) hit.reset();
  if (down) r.press = hit;
  if (!r.press) return;
  auto input = *r.press;
  input.time_ns = now();
  input.phase = down ? 1 : hit && hit->tag == input.tag && hit->generation == input.generation ? 2 : 3;
  input.local_x += x - input.surface_x;
  input.local_y += y - input.surface_y;
  input.surface_x = x;
  input.surface_y = y;
  if (!down) r.press.reset();
  if (input.phase == 2 && scene.nodes.at(input.tag).props.kind == 6) scene.focusRequest = input.tag;
  if (!r.mount.dispatch(input) && (input.phase == 2 || input.phase == 3)) r.cancelPointer();
  r.drain();
}
void Host::dispatchScroll(const fb_scroll &event) {
#ifdef UNIKIT_SKIA
  if (failed) return;
#endif
  runtime->scroll(event);
  runtime->drain();
}
void Host::dispatchRefresh(int tag) {
#ifdef UNIKIT_SKIA
  if (failed) return;
#endif
  auto it = scene.nodes.find(tag);
  if (it == scene.nodes.end() || it->second.props.kind != 14) return;
  if (runtime->mount.component) {
    fb_input event{1, tag, 1, it->second.props.generation, now(), 10};
    runtime->mount.component(event, 0, {});
    runtime->drain();
  }
}
void Host::acceptScroll(const fb_scroll &event, uint64_t sequence) {
  auto it = scene.nodes.find(event.tag);
  if (it == scene.nodes.end() || it->second.props.generation != event.generation) return;
  auto &node = it->second;
  if (sequence <= node.scrollSequence || node.props.kind != 5) return;
  node.scrollSequence = sequence;
  if (event.phase) dispatchScroll(event);
  else if (auto applied = scene.setOffset(event.tag, node.props.horizontal ? event.x : event.y)) dispatchScroll(*applied);
}
void Host::edit(int tag, uint32_t phase, std::string text, int start, int end) {
#ifdef UNIKIT_SKIA
  if (failed) return;
#endif
  auto it = scene.nodes.find(tag);
  if (it == scene.nodes.end() || it->second.props.kind != 6) return;
  auto &node = it->second;
  if (phase == 2) {
    scene.changed(tag);
    if (!node.props.input_limit || text.size() > FB_MAX_INPUT_BYTES) return;
    node.text = std::move(text);
    ++node.edits;
    node.layoutInput();
  }
  if (phase == 1) scene.activeInput = tag;
  if (phase == 4) scene.activeInput = 0;
  if (phase != 2 && phase != 5 && phase != 6) scene.changed(tag);
  fb_input input{1, tag, 1, node.props.generation, now(), phase};
  runtime->mount.edit(input, phase == 6 ? text : node.text, node.edits, start, end);
  runtime->drain();
}
#ifdef UNIKIT_SKIA
void Host::dispatchInput(const fb_input &input) {
  if (failed) return;
  if (!runtime->mount.dispatch(input) && (input.phase == 10 || input.phase == 11)) runtime->cancelPointer();
  runtime->drain();
}
void Host::cancelPointer() {
  if (failed) return;
  runtime->cancelPointer();
  runtime->drain();
}
bool Host::requestModalClose() {
  if (failed) return false;
  auto &rt = runtime->rt;
  if (!rt.global().hasProperty(rt, "__unikitRequestModalClose")) return false;
  auto result = rt.global().getPropertyAsFunction(rt, "__unikitRequestModalClose").call(rt);
  runtime->drain();
  return result.isBool() && result.getBool();
}
#endif
void Host::stop() {
#ifdef UNIKIT_SKIA
  if (failed) return;
  if (runtime->worklets) runtime->worklets->stop();
#endif
#if defined(UNIKIT_SKIA) || defined(UNIKIT_CLAY)
  runtime->manager->setAnimationDelegate(nullptr);
  if (runtime->layoutDriver) {
    runtime->layoutDriver->finish();
    if (runtime->layoutDriver->running() && runtime->coordinator) {
      if (auto tx = runtime->coordinator->pullTransaction()) runtime->applyTransaction(*tx);
    }
  }
#endif
  auto &r = *runtime;
  auto tree = r.manager->stopSurface(1);
  tree->commitEmptyTree();
  r.drain();
#ifndef UNIKIT_CLAY
  r.sizes.clear();
#endif
  if (scene.nodes.size() != 1 || !scene.nodes.at(1).children.empty()) throw std::runtime_error("Surface not drained");
}
