#include "host.h"
#include <jsi/jsilib.h>
#include "animation.h"
#ifdef UNIKIT_CLAY
#include "worklets.h"
#endif
#include <mutex>
#include "mount.h"
#include "desktop-components.h"
#include "desktop-interop.h"
#include "svg.h"
#include <filesystem>
#include <React/RendererCore.h>
#include <chrono>
#include <deque>
#include <fstream>
#include <react/nativemodule/dom/NativeDOM.h>
#include <react/nativemodule/featureflags/NativeReactNativeFeatureFlags.h>
#include <react/nativemodule/microtasks/NativeMicrotasks.h>
#include <react/renderer/componentregistry/ComponentDescriptorProviderRegistry.h>
#include <react/renderer/components/root/RootComponentDescriptor.h>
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
#ifndef UNIKIT_CLAY
void installMacPlatform(jsi::Runtime &rt);
#endif
namespace {
struct RequestedComponent {
  ComponentDescriptorProviderRegistry &registry;
  std::string_view name;
  void add(const ComponentDescriptorProvider &provider) const {
    if (name == provider.name) registry.add(provider);
  }
};
struct Queue final : CallInvoker {
  jsi::Runtime &rt;
  std::mutex mutex;
  std::deque<CallFunc> tasks;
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
  void invokeSync(CallFunc &&fn) override { fn(rt); }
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
  std::shared_ptr<ClayWorklets> worklets;
  std::shared_ptr<DesktopGestures> gestures = std::make_shared<DesktopGestures>();
#else
  struct SizeQuery {
    std::shared_ptr<RemoteImage> image;
    jsi::Function resolve;
  };
  std::vector<SizeQuery> sizes;
#endif
  std::function<void()> uninstall;

  Scene &scene;
  Runtime(std::unique_ptr<jsi::Runtime> engine, Scene &scene, std::string storage,
          std::function<void()> frame, std::function<void()> work)
      : engine(std::move(engine)), mount(makeMount(&scene, 1)), scene(scene) {
    queue->wake = std::move(work);
    scene.requestFrame = std::move(frame);
    context->insert("DesktopCommands", commands);
    context->insert(RuntimeSchedulerKey, std::weak_ptr<RuntimeScheduler>(scheduler));
    scheduler->setShadowTreeRevisionConsistencyManager(manager->getShadowTreeRevisionConsistencyManager());
    auto owner = std::make_shared<EventBeat::OwnerBox>();
    auto clock = std::make_unique<Beat>(owner, *scheduler);
    beat = clock.get();
    StatePipe state = [ui = manager](const StateUpdate &s) { ui->updateState(s); };
    EventPipe pipe = [](jsi::Runtime &rt, EventTarget *target, const std::string &type,
                        ReactEventPriority priority, const EventPayload &payload, HighResTimeStamp time) {
      UIManagerBinding::getBinding(rt)->dispatchEvent(rt, target, type, priority, payload, time);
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
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSafeView>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopImage>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopScreen>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopScreenContainer>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopNavigation>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopRefresh>>());
      requested.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSpinner>>());
      addDesktopSvg(requested);
#ifdef UNIKIT_CLAY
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
#ifdef UNIKIT_CLAY
    worklets = installWorklets(rt, modules, queue, manager);
    modules.setProperty(rt, DesktopGestureModule::kModuleName,
        jsi::Object::createFromHostObject(rt, std::make_shared<DesktopGestureModule>(rt, queue, gestures)));
#endif
    if (scene.requestFrame) scene.animations = installAnimations(rt, modules, queue, context, manager, scene.requestFrame);
    modules.setProperty(rt, "NativeDOMCxx", jsi::Object::createFromHostObject(rt, std::make_shared<NativeDOM>(queue)));
    modules.setProperty(rt, "NativeMicrotasksCxx", jsi::Object::createFromHostObject(rt, std::make_shared<NativeMicrotasks>(queue)));
    modules.setProperty(rt, "NativeReactNativeFeatureFlagsCxx", jsi::Object::createFromHostObject(rt, std::make_shared<NativeReactNativeFeatureFlags>(queue)));
    rt.global().setProperty(rt, "nativeModuleProxy", std::move(modules));
    rt.global().setProperty(rt, "__imageSize", jsi::Function::createFromHostFunction(rt,
        jsi::PropNameID::forAscii(rt, "__imageSize"), 2,
        [this, &scene](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
          if (count != 2) return jsi::Value::undefined();
          auto resolve = args[1].asObject(rt).asFunction(rt);
          auto uri = args[0].isString() ? args[0].asString(rt).utf8(rt) : std::string{};
#ifdef UNIKIT_CLAY
          if (auto id = scene.requestImage(uri)) imageSizes.emplace(id, std::move(resolve));
          else resolveSize(resolve, scene.imageSize(uri));
#else
          if (auto remote = scene.request(uri)) sizes.push_back({std::move(remote), std::move(resolve)});
          else resolveSize(resolve, scene.decode(uri));
#endif
          return jsi::Value::undefined();
        }));
    rt.global().setProperty(rt, "nativePerformanceNow", jsi::Function::createFromHostFunction(rt,
        jsi::PropNameID::forAscii(rt, "nativePerformanceNow"), 0, [](auto &, auto &, auto *, size_t) { return now() / 1e6; }));
    manager->registerCommitHook(layout);
  }
  ~Runtime() {
#ifdef UNIKIT_CLAY
    gestures->detach(rt);
    if (worklets) worklets->stop();
#endif
    if (uninstall) uninstall();
    if (scene.animations) stopAnimations(*scene.animations);
    manager->unregisterCommitHook(layout);
    scheduler->setShadowTreeRevisionConsistencyManager(nullptr);
    queue->tasks.clear();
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
      if (!node.remote->done) return false;
      node.image = node.remote->pixels;
      mount.completeImage({1, node.props.generation, transaction, tag,
                           node.image ? node.image->width() : 0, node.image ? node.image->height() : 0});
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
#ifdef UNIKIT_CLAY
    if (event.phase == 0) gestures->onScrollOffset(event.tag, event.x, event.y);
    if (!payload) return;
    static constexpr const char *names[]{"onScroll", "onScrollBeginDrag", "onScrollEndDrag",
                                         "onMomentumScrollBegin", "onMomentumScrollEnd"};
    if (event.phase == 2) worklets->event(names[event.phase], event.tag, scrollEndDrag(*payload, event));
    else worklets->event(names[event.phase], event.tag, *payload);
#endif
  }
  void drain() {
    for (int i = 0; i < 1000; ++i) {
      rt.drainMicrotasks();
      beat->induce();
      auto task = queue->take();
      if (!task) {
        if (coordinator->hasPendingTransactions()) {
          auto tx = coordinator->pullTransaction();
          if (!tx) continue;
          mount.apply(*tx);
#ifdef UNIKIT_CLAY
          gestures->onMount(rt, tx->getMutations());
#endif
          manager->reportMount(1);
          for (const auto &change : tx->getMutations()) {
            const auto &v = change.newChildShadowView;
            if (change.type != ShadowViewMutation::Create && change.type != ShadowViewMutation::Update) continue;
            if (desktopSvgKind(v.componentHandle) && scene.nodes.contains(v.tag))
              scene.nodes.at(v.tag).svg = std::make_shared<SvgNode>(v.componentHandle, v.props);
            if (v.componentHandle != DesktopProvider::Handle()) continue;
            auto frame = v.layoutMetrics.frame;
            if (change.type == ShadowViewMutation::Update && frame == change.oldChildShadowView.layoutMetrics.frame) continue;
            folly::dynamic insets = folly::dynamic::object("left", 0)("top", 0)("right", 0)("bottom", 0);
            folly::dynamic rect = folly::dynamic::object("x", frame.origin.x)("y", frame.origin.y)("width", frame.size.width)("height", frame.size.height);
            v.eventEmitter->dispatchEvent("insetsChange", folly::dynamic::object("insets", insets)("frame", rect)("verticalCornerAdaptedInsets", insets));
          }
          continue;
        }
        for (auto &entry : commands->take())
          if (auto emitter = entry.emitter.lock()) mount.command(entry, emitter);
#ifdef UNIKIT_CLAY
        if (!scene.scrollEvents.empty()) {
          for (const auto &event : std::exchange(scene.scrollEvents, {})) scroll(event);
          continue;
        }
#endif
        return;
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
           std::function<void()> frame, std::function<void()> work, Install install)
    : runtime(std::make_unique<Runtime>(std::move(engine), scene, std::move(storage), std::move(frame), std::move(work))) {
  auto &r = *runtime;
  try {
#ifdef UNIKIT_CLAY
    scene.scrollTo = [this](const fb_scroll_command &command) { scrollTo(command); };
#endif
    scene.assetRoot = (std::filesystem::canonical(std::filesystem::absolute(bundle).parent_path()) / "assets").string();
    if (install) r.uninstall = install(r.rt, r.queue, scene.assetRoot);
#ifndef UNIKIT_CLAY
    installMacPlatform(r.rt);
#endif
    auto global = r.rt.global();
    bool compiled = global.hasProperty(r.rt, "__unikitAotEntry");
    if (compiled) global.getPropertyAsFunction(r.rt, "__unikitAotInit").call(r.rt);
    else load(r.rt, init);
    r.rt.global().getPropertyAsFunction(r.rt, "__appState").call(r.rt, state);
    r.dimensions(w, h, scale);
    if (source) r.rt.evaluateJavaScript(std::make_shared<jsi::StringBuffer>(std::move(*source)), bundle);
    else if (compiled) global.getPropertyAsFunction(r.rt, "__unikitAotEntry").call(r.rt);
    else load(r.rt, bundle);
    if (r.rt.global().hasProperty(r.rt, "__unikitRestoreWebAPIs"))
      r.rt.global().getPropertyAsFunction(r.rt, "__unikitRestoreWebAPIs").call(r.rt);
    auto tree = std::make_unique<ShadowTree>(1, LayoutConstraints{{w, h}, {w, h}},
        LayoutContext{.pointScaleFactor = scale}, *r.manager, *r.context);
    r.coordinator = tree->getMountingCoordinator();
    std::string name = app;
#ifdef UNIKIT_CLAY
    name = global.getPropertyAsFunction(r.rt, "__unikitAppName").call(r.rt, jsi::String::createFromUtf8(r.rt, name)).asString(r.rt).utf8(r.rt);
#endif
    r.manager->startSurface(std::move(tree), name, folly::dynamic::object(), DisplayMode::Visible);
    r.drain();
  } catch (const std::exception &error) {
    throw std::runtime_error(error.what());
  }
}
Host::~Host() = default;
void Host::appState(const char *state) {
  auto &r = *runtime;
  r.rt.global().getPropertyAsFunction(r.rt, "__appState").call(r.rt, state);
  r.drain();
}
void Host::appearance(bool dark) {
  auto &r = *runtime;
  r.rt.global().getPropertyAsFunction(r.rt, "__appearance").call(r.rt, dark);
  r.drain();
}
void Host::openURL(const std::string &url) {
  auto &r = *runtime;
  r.rt.global().getPropertyAsFunction(r.rt, "__openURL").call(r.rt, jsi::String::createFromUtf8(r.rt, url));
  r.drain();
}
void Host::drainPendingTasks() {
  auto &queue = *runtime->queue;
  {
    std::lock_guard lock(queue.mutex);
    if (queue.tasks.empty()) return;
  }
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
    if (width && height) node.imageUri = "remote:" + std::to_string(id);
    else {
      scene.releaseImage(id);
      node.remoteImage = 0;
    }
    r.mount.completeImage({1, node.props.generation, transaction, tag, width, height});
    scene.changed(tag);
  }
  r.drain();
}

bool Host::moving() const {
  return WindowHost::moving() || runtime->worklets->pending() || runtime->gestures->hasPendingTimers();
}

void Host::gesturePointer(const std::string &phase, float x, float y) {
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
  auto &r = *runtime;
#ifdef UNIKIT_CLAY
  if (r.gestures->hasPendingTimers()) {
    r.gestures->tick(r.rt, now());
    if (r.gestures->hasActiveGesture()) cancelGesture();
  }
  if (r.worklets->pending()) r.worklets->tick();
#else
  r.pollImages(scene);
#endif
  r.rt.global().getPropertyAsFunction(r.rt, "__frame").call(r.rt, now() / 1e6);
  r.drain();
}
void Host::resize(float w, float h, float scale) {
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
  r.mount.dispatch(input);
  r.drain();
}
void Host::dispatchScroll(const fb_scroll &event) {
  runtime->scroll(event);
  runtime->drain();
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
void Host::stop() {
  auto &r = *runtime;
  auto tree = r.manager->stopSurface(1);
  tree->commitEmptyTree();
  r.drain();
#ifndef UNIKIT_CLAY
  r.sizes.clear();
#endif
  if (scene.nodes.size() != 1 || !scene.nodes.at(1).children.empty()) throw std::runtime_error("Surface not drained");
}
