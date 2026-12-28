#pragma once
#include <react/renderer/animations/LayoutAnimationDriver.h>
#include <react/renderer/core/RawValue.h>
#include <react/renderer/graphics/rounding.h>
#include <algorithm>
#include <chrono>
#include <cmath>

namespace facebook::react {
class DesktopLayoutDriver final : public LayoutAnimationDriver {
  void animationMutationsForFrame(SurfaceId surface, ShadowViewMutation::List &changes,
                                  uint64_t now) const override {
    LayoutAnimationDriver::animationMutationsForFrame(surface, changes, now);
    for (auto &change : changes) {
      if (change.type != ShadowViewMutation::Update)
        continue;
      auto &layout = change.newChildShadowView.layoutMetrics;
      auto &frame = layout.frame;
      if (layout.pointScaleFactor > 0)
        frame.origin = roundToPixel<&std::round>(frame.origin, layout.pointScaleFactor);
      frame.size.width = std::max(frame.size.width, 0.f);
      frame.size.height = std::max(frame.size.height, 0.f);
    }
  }
  static bool supported(const folly::dynamic &config) {
    if (!config.isObject())
      return false;
    const auto validTime = [](const folly::dynamic &value) {
      return value.isDouble() && value.asDouble() >= 0 && value.asDouble() <= 3600000;
    };
    auto duration = config.get_ptr("duration");
    if (!duration || !validTime(*duration))
      return false;
    for (const auto name : {"create", "update", "delete"}) {
      const auto *part = config.get_ptr(name);
      if (!part)
        continue;
      if (!part->isObject())
        return false;
      auto type = part->get_ptr("type");
      if (!type || (*type != "linear" && *type != "easeInEaseOut" && *type != "easeIn" &&
                    *type != "easeOut" && *type != "spring"))
        return false;
      if (std::string_view(name) != "update") {
        auto property = part->get_ptr("property");
        if (!property || (*property != "opacity" && *property != "scaleX" && *property != "scaleY" &&
                          *property != "scaleXY"))
          return false;
      }
      for (auto key : {"duration", "delay"}) {
        auto value = part->get_ptr(key);
        if (value && !validTime(*value))
          return false;
      }
      if (auto damping = part->get_ptr("springDamping"); damping &&
          (!damping->isDouble() || !(damping->asDouble() >= 0.001 && damping->asDouble() <= 1000)))
        return false;
      if (auto velocity = part->get_ptr("initialVelocity"); velocity &&
          (!velocity->isDouble() || !(std::abs(velocity->asDouble()) <= 1e6)))
        return false;
    }
    return true;
  }

public:
  DesktopLayoutDriver(RuntimeExecutor executor, std::shared_ptr<const ContextContainer> context,
                      const SharedComponentDescriptorRegistry &registry)
      : LayoutAnimationDriver(std::move(executor), context, nullptr) {
    setComponentDescriptorRegistry(registry);
    setClockNow([] {
      return std::chrono::duration_cast<std::chrono::milliseconds>(
          std::chrono::steady_clock::now().time_since_epoch()).count();
    });
  }
  void uiManagerDidConfigureNextLayoutAnimation(jsi::Runtime &rt, const RawValue &raw,
      const jsi::Value &success, const jsi::Value &failure) const override {
    if (!supported(static_cast<folly::dynamic>(raw))) {
      if (failure.isObject() && failure.getObject(rt).isFunction(rt))
        callCallback(LayoutAnimationCallbackWrapper(failure.getObject(rt).getFunction(rt)));
      return;
    }
    LayoutAnimationDriver::uiManagerDidConfigureNextLayoutAnimation(rt, raw, success, failure);
  }
  bool running() const { return !inflightAnimations_.empty(); }
  void finish() {
    std::scoped_lock lock(currentAnimationMutex_);
    currentAnimation_.reset();
    for (auto &animation : inflightAnimations_) {
      animation.successCallback = {};
      animation.completed = true;
    }
  }
};
}
