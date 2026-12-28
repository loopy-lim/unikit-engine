#pragma once
#include <react/renderer/components/view/conversions.h>

namespace facebook::react {
NativeAnimatedNodesManagerProvider::NativeAnimatedNodesManagerProvider(
    NativeAnimatedNodesManager::StartOnRenderCallback start,
    NativeAnimatedNodesManager::StopOnRenderCallback stop,
    NativeAnimatedNodesManager::FrameRateListenerCallback listener)
    : startOnRenderCallback_(std::move(start)), stopOnRenderCallback_(std::move(stop)),
      frameRateListenerCallback_(std::move(listener)) {}

std::shared_ptr<NativeAnimatedNodesManager>
NativeAnimatedNodesManagerProvider::getOrCreate(jsi::Runtime &rt, std::shared_ptr<CallInvoker>) {
  auto binding = UIManagerBinding::getBinding(rt);
  if (!desktop || !binding || &binding->getUIManager() != desktop->manager.get() || desktop->closing)
    throw jsi::JSError(rt, "No active Fabric manager for Animated");
  if (desktop->animatedNodes)
    return desktop->animatedNodes;
  std::weak_ptr<Desktop> weak = desktop;
  desktop->animatedNodes = std::make_shared<NativeAnimatedNodesManager>(
      nullptr,
      [weak](std::unordered_map<Tag, folly::dynamic> &updates) {
        if (auto d = weak.lock(); d && !d->closing && d->animatedNodes)
          d->manager->updateShadowTree(std::move(updates));
      },
      [weak](SurfaceId surface, const RawValue &raw, SharedColor &result) {
        if (auto d = weak.lock(); d && !d->closing)
          fromRawValue(PropsParserContext{surface, *d->context}, raw, result);
      },
      std::move(startOnRenderCallback_), std::move(stopOnRenderCallback_),
      std::move(frameRateListenerCallback_));
  return desktop->animatedNodes;
}
} // namespace facebook::react
