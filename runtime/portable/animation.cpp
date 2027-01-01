#include "animation.h"
#include "host.h"
#include <React/RendererCore.h>
#include <react/renderer/animated/AnimatedModule.h>
#include <react/renderer/components/view/BaseViewProps.h>
#include <react/renderer/components/view/conversions.h>
#include <react/renderer/uimanager/UIManager.h>
#include <react/renderer/uimanager/UIManagerBinding.h>
#include <algorithm>
#include <atomic>
#include <bit>
#include <folly/ScopeGuard.h>
#include <mutex>

using namespace facebook::react;
namespace jsi = facebook::jsi;

namespace facebook::react {
NativeAnimatedNodesManagerProvider::NativeAnimatedNodesManagerProvider(
    NativeAnimatedNodesManager::StartOnRenderCallback start,
    NativeAnimatedNodesManager::StopOnRenderCallback stop,
    NativeAnimatedNodesManager::FrameRateListenerCallback listener)
    : startOnRenderCallback_(std::move(start)), stopOnRenderCallback_(std::move(stop)),
      frameRateListenerCallback_(std::move(listener)) {}

std::shared_ptr<NativeAnimatedNodesManager> NativeAnimatedNodesManagerProvider::getOrCreate(
    jsi::Runtime &rt, std::shared_ptr<CallInvoker>) {
  auto binding = UIManagerBinding::getBinding(rt);
  auto context = binding->getUIManager().getContextContainer();
  auto nodes = context->find<std::weak_ptr<NativeAnimatedNodesManager>>("UniKitAnimatedNodes");
  if (!nodes || nodes->expired()) throw jsi::JSError(rt, "No active UniKit animation clock");
  return nodes->lock();
}
}

struct AnimationClock {
  std::atomic<bool> running{false};
  std::mutex mutex;
  std::shared_ptr<ContextContainer> context;
  std::shared_ptr<AnimatedModule> module;
  std::shared_ptr<NativeAnimatedNodesManager> nodes;
  std::unique_ptr<MergedValueDispatcher> commits;
  std::unordered_map<Tag, TransformOrigin> origins;
  Scene *target = nullptr;

  void apply(Tag tag, const folly::dynamic &props) {
    if (!target || !props.isObject()) return;
    auto it = target->nodes.find(tag);
    if (it == target->nodes.end()) return;
    auto &p = it->second.props;
    if (auto opacity = props.get_ptr("opacity"); opacity && opacity->isNumber()) {
      float next = std::clamp(float(opacity->asDouble()), 0.f, 1.f);
      if (p.opacity != next) {
        p.opacity = next;
        target->changed(tag);
      }
    }
    if (auto transform = props.get_ptr("transform"); transform && transform->isArray()) {
      Transform parsed;
      TransformOrigin origin{};
      if (auto oit = origins.find(tag); oit != origins.end()) origin = oit->second;
      PropsParserContext parserContext{1, *context};
      fromRawValue(parserContext, RawValue(*transform), parsed);
      if (auto rawOrigin = props.get_ptr("transformOrigin"); rawOrigin && rawOrigin->isArray())
        fromRawValue(parserContext, RawValue(*rawOrigin), origin);
      auto m = BaseViewProps::resolveTransform({p.layout.width, p.layout.height}, parsed, origin).matrix;
      const float affine[] = {m[0], m[1], m[4], m[5], m[12], m[13]};
      if (!std::equal(std::begin(affine), std::end(affine), p.affine)) {
        std::copy_n(affine, 6, p.affine);
        target->changed(tag);
      }
    }
    if (auto color = props.get_ptr("backgroundColor"); color && color->isNumber()) {
      auto next = std::rotl(uint32_t(color->asInt()), 8);
      if (p.style.background_rgba != next) {
        p.style.background_rgba = next;
        target->changed(tag);
      }
    }
  }
};

std::shared_ptr<AnimationClock> installAnimations(jsi::Runtime &rt, jsi::Object &modules,
    const std::shared_ptr<CallInvoker> &queue, const std::shared_ptr<ContextContainer> &context,
    const std::shared_ptr<UIManager> &manager, std::function<void()> frame) {
  auto clock = std::make_shared<AnimationClock>();
  clock->context = context;
  clock->commits = std::make_unique<MergedValueDispatcher>(
      [queue](std::function<void()> &&task) { queue->invokeAsync(std::move(task)); },
      [weak = std::weak_ptr(manager)](std::unordered_map<Tag, folly::dynamic> &&changes) {
        if (auto ui = weak.lock()) ui->updateShadowTree(std::move(changes));
      });
  clock->nodes = std::make_shared<NativeAnimatedNodesManager>(
      [owner = clock.get()](Tag tag, const folly::dynamic &props) { owner->apply(tag, props); },
      [owner = clock.get()](auto &updates) { owner->commits->dispatch(updates); },
      [context](SurfaceId surface, const RawValue &raw, SharedColor &result) {
        fromRawValue(PropsParserContext{surface, *context}, raw, result);
      },
      [weak = std::weak_ptr(clock), frame = std::move(frame)](auto &&, bool) {
        if (auto owner = weak.lock()) {
          owner->running = true;
          frame();
        }
      },
      [weak = std::weak_ptr(clock)](bool) {
        if (auto owner = weak.lock()) owner->running = false;
      });
  context->insert("UniKitAnimatedNodes", std::weak_ptr(clock->nodes));
  clock->module = std::make_shared<AnimatedModule>(queue, std::make_shared<NativeAnimatedNodesManagerProvider>());
  TurboModuleWithJSIBindings::installJSIBindings(clock->module, rt);
  modules.setProperty(rt, "NativeAnimatedModule", jsi::Object::createFromHostObject(rt, clock->module));
  return clock;
}

void syncAnimationOrigin(AnimationClock &clock, int tag, const Props *props) {
  std::lock_guard lock(clock.mutex);
  if (auto *view = dynamic_cast<const BaseViewProps *>(props); view && view->transformOrigin.isSet()) {
    clock.origins[tag] = view->transformOrigin;
  } else {
    clock.origins.erase(tag);
  }
}

void stopAnimations(AnimationClock &clock) {
  std::lock_guard lock(clock.mutex);
  clock.origins.clear();
  clock.nodes.reset();
  clock.module.reset();
}

bool Scene::animating() const { return animations && animations->running.load(); }

void Scene::advanceAnimations(std::span<const int> mounted) {
  if (!animations) return;
  auto &clock = *animations;
  std::lock_guard lock(clock.mutex);
  if (!clock.nodes) return;
  clock.target = this;
  auto reset = folly::makeGuard([&clock] { clock.target = nullptr; });
  clock.nodes->onRender();
  if (!mounted.empty() && clock.nodes->hasManagedProps()) {
    for (int tag : mounted) clock.apply(tag, clock.nodes->getManagedProps(tag));
  }
}
