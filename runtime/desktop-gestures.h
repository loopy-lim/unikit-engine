#pragma once
#include "desktop-overlays.h"
#include "desktop-worklets.h"
#include <ReactCommon/CallInvoker.h>
#include <ReactCommon/TurboModule.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <deque>
#include <folly/dynamic.h>
#include <functional>
#include <initializer_list>
#include <jsi/JSIDynamic.h>
#include <jsi/jsi.h>
#include <limits>
#include <memory>
#include <optional>
#include <react/renderer/components/root/RootShadowNode.h>
#include <react/renderer/components/scrollview/ScrollViewShadowNode.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>
#include <react/renderer/components/view/ViewEventEmitter.h>
#include <react/renderer/components/view/ViewProps.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>
#include <react/renderer/core/DynamicEventPayload.h>
#include <react/renderer/core/ShadowNode.h>
#include <react/renderer/core/propsConversions.h>
#include <react/renderer/mounting/MountingTransaction.h>
#include <react/renderer/mounting/ShadowView.h>
#include <react/renderer/uimanager/primitives.h>
#include <span>
#include <stdexcept>
#include <string>
#include <string_view>
#include <thread>
#include <unordered_map>
#include <unordered_set>
#include <utility>
#include <vector>

namespace facebook::react {

inline constexpr char gestureRootViewName[] = "RNGestureHandlerRootView";
inline constexpr char gestureDetectorName[] = "RNGestureHandlerDetector";

enum class GestureActionType : int32_t {
  None = 0,
  ReanimatedWorklet = 1,
  NativeAnimatedEvent = 2,
  JsFunctionOldApi = 3,
  JsFunctionNewApi = 4,
  NativeDetector = 5,
  VirtualDetector = 6,
};

enum class GesturePointerType : int32_t {
  Touch = 0,
  Stylus = 1,
  Mouse = 2,
  Key = 3,
  Other = 4,
};

enum class GestureTouchEventType : int32_t {
  Undetermined = 0,
  TouchesDown = 1,
  TouchesMove = 2,
  TouchesUp = 3,
  TouchesCancel = 4,
};

enum class GesturePointerPhase : uint8_t {
  Down = 1,
  Move = 2,
  Up = 3,
  Cancel = 4,
};

struct GesturePointerEvent {
  GesturePointerPhase phase{GesturePointerPhase::Cancel};
  uint32_t pointerId{0};
  uint32_t buttonMask{1};
  int32_t pointerType{static_cast<int32_t>(GesturePointerType::Mouse)};
  float surfaceX{0.f};
  float surfaceY{0.f};
  uint64_t timeNs{0};
};

class GestureRootViewProps final : public ViewProps {
public:
  int moduleId{-1};
  bool unstable_forceActive{false};

  GestureRootViewProps() = default;
  GestureRootViewProps(const PropsParserContext &context, const GestureRootViewProps &source,
                       const RawProps &raw)
      : ViewProps(context, source, raw),
        moduleId(convertRawProp(context, raw, "moduleId", source.moduleId, -1)),
        unstable_forceActive(convertRawProp(context, raw, "unstable_forceActive",
                                            source.unstable_forceActive, false)) {}
};

using DesktopGestureRootView =
    ConcreteViewShadowNode<gestureRootViewName, GestureRootViewProps, ViewEventEmitter>;

struct GestureVirtualChild {
  std::vector<int> handlerTags{};
  int viewTag{-1};

  bool operator==(const GestureVirtualChild &) const = default;
};

inline void fromRawValue(const PropsParserContext &context, const RawValue &value,
                         GestureVirtualChild &result) {
  result = {};
  if (!value.hasType<std::unordered_map<std::string, RawValue>>())
    return;
  auto fields = static_cast<std::unordered_map<std::string, RawValue>>(value);
  if (auto it = fields.find("viewTag"); it != fields.end())
    fromRawValue(context, it->second, result.viewTag);
  if (auto it = fields.find("handlerTags"); it != fields.end())
    fromRawValue(context, it->second, result.handlerTags);
}

class GestureDetectorProps final : public ViewProps {
public:
  std::vector<int> handlerTags{};
  int moduleId{-1};
  std::vector<GestureVirtualChild> virtualChildren{};

  GestureDetectorProps() = default;
  GestureDetectorProps(const PropsParserContext &context, const GestureDetectorProps &source,
                       const RawProps &raw)
      : ViewProps(context, source, raw),
        handlerTags(convertRawProp(context, raw, "handlerTags", source.handlerTags, std::vector<int>{})),
        moduleId(convertRawProp(context, raw, "moduleId", source.moduleId, -1)),
        virtualChildren(convertRawProp(context, raw, "virtualChildren", source.virtualChildren,
                                       std::vector<GestureVirtualChild>{})) {}
};

class GestureDetectorEventEmitter final : public ViewEventEmitter {
public:
  using ViewEventEmitter::ViewEventEmitter;

  void send(const char *name, folly::dynamic payload) const {
    dispatchEvent(name, std::move(payload));
  }
};

class DesktopGestureDetector final
    : public ConcreteViewShadowNode<gestureDetectorName, GestureDetectorProps,
                                    GestureDetectorEventEmitter> {
  std::optional<LayoutMetrics> previousLayoutMetrics_;

  static std::shared_ptr<const ShadowNode> unflattenChild(const std::shared_ptr<const ShadowNode> &node) {
    if (!node)
      return node;
    auto cloned = node->clone({});
    auto &traits = (*cloned).*&DesktopGestureDetector::traits_;
    traits.set(ShadowNodeTraits::FormsView);
    traits.set(ShadowNodeTraits::FormsStackingContext);
    return cloned;
  }

  void updateOrderIndexFromChildren() {
    const auto &children = getChildren();
    ShadowNode::orderIndex_ = children.size() == 1 ? children.front()->getOrderIndex() : 0;
  }

  void initialize() {
    ShadowNode::traits_.unset(ShadowNodeTraits::ForceFlattenView);
    ShadowNode::traits_.set(ShadowNodeTraits::FormsView);
    ShadowNode::traits_.set(ShadowNodeTraits::FormsStackingContext);
    const auto &children = getChildren();
    for (size_t i = 0; i < children.size(); ++i)
      ConcreteViewShadowNode::replaceChild(*children[i], unflattenChild(children[i]), i);
    updateOrderIndexFromChildren();
  }

public:
  DesktopGestureDetector(const ShadowNodeFragment &fragment, const ShadowNodeFamily::Shared &family,
                         ShadowNodeTraits traits)
      : ConcreteViewShadowNode(fragment, family, traits) {
    initialize();
  }

  DesktopGestureDetector(const ShadowNode &source, const ShadowNodeFragment &fragment)
      : ConcreteViewShadowNode(source, fragment) {
    const auto &prev = static_cast<const DesktopGestureDetector &>(source).getLayoutMetrics();
    if (prev != EmptyLayoutMetrics)
      previousLayoutMetrics_ = prev;
    initialize();
  }

  void appendChild(const std::shared_ptr<const ShadowNode> &child) override {
    ConcreteViewShadowNode::appendChild(unflattenChild(child));
    updateOrderIndexFromChildren();
  }

  void replaceChild(const ShadowNode &oldChild, const std::shared_ptr<const ShadowNode> &newChild,
                    size_t suggestedIndex = SIZE_MAX) override {
    ConcreteViewShadowNode::replaceChild(oldChild, unflattenChild(newChild), suggestedIndex);
    updateOrderIndexFromChildren();
  }

  void layout(LayoutContext layoutContext) override {
    const auto &children = getChildren();
    if (children.empty()) {
      YogaLayoutableShadowNode::layout(layoutContext);
      return;
    }

    bool anyChildHasNewLayout = false;
    for (const auto &child : children) {
      if (auto yogaChild = std::dynamic_pointer_cast<const YogaLayoutableShadowNode>(child)) {
        if (((*yogaChild).*&DesktopGestureDetector::yogaNode_).getHasNewLayout()) {
          anyChildHasNewLayout = true;
          break;
        }
      }
    }

    YogaLayoutableShadowNode::layout(layoutContext);

    if (!anyChildHasNewLayout && previousLayoutMetrics_.has_value()) {
      setLayoutMetrics(*previousLayoutMetrics_);
      return;
    }

    Float minX = std::numeric_limits<Float>::infinity();
    Float minY = std::numeric_limits<Float>::infinity();
    Float maxX = -std::numeric_limits<Float>::infinity();
    Float maxY = -std::numeric_limits<Float>::infinity();
    bool foundChild = false;

    const auto extend = [&](const Rect &rect) {
      minX = std::min(minX, rect.getMinX());
      minY = std::min(minY, rect.getMinY());
      maxX = std::max(maxX, rect.getMaxX());
      maxY = std::max(maxY, rect.getMaxY());
      foundChild = true;
    };

    for (const auto &child : children) {
      auto yogaChild = std::dynamic_pointer_cast<const YogaLayoutableShadowNode>(child);
      if (!yogaChild)
        continue;
      const auto &frame = yogaChild->getLayoutMetrics().frame;
      extend(frame);
      const auto transform = yogaChild->getTransform();
      if (transform != Transform::Identity())
        extend(frame * transform);
    }

    if (!foundChild)
      return;

    for (const auto &child : children) {
      auto yogaChild = std::dynamic_pointer_cast<const YogaLayoutableShadowNode>(child);
      if (!yogaChild)
        continue;
      yogaChild->ensureUnsealed();
      auto mutableChild = std::const_pointer_cast<YogaLayoutableShadowNode>(yogaChild);
      auto childMetrics = yogaChild->getLayoutMetrics();
      childMetrics.frame.origin.x -= minX;
      childMetrics.frame.origin.y -= minY;
      mutableChild->setLayoutMetrics(childMetrics);
    }

    auto metrics = getLayoutMetrics();
    metrics.frame.origin = Point{minX, minY};
    metrics.frame.size = Size{std::max(Float{0}, maxX - minX), std::max(Float{0}, maxY - minY)};
    const auto contentBounds = getContentBounds();
    metrics.overflowInset = EdgeInsets{
        .left = std::min(contentBounds.getMinX(), Float{0}),
        .top = std::min(contentBounds.getMinY(), Float{0}),
        .right = -std::max(contentBounds.getMaxX() - metrics.frame.size.width, Float{0}),
        .bottom = -std::max(contentBounds.getMaxY() - metrics.frame.size.height, Float{0}),
    };
    setLayoutMetrics(metrics);
  }
};

inline void addDesktopGestures(auto &providers) {
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopGestureRootView>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopGestureDetector>>());
}

inline bool isDesktopGestureComponent(ComponentHandle handle) {
  return handle == DesktopGestureRootView::Handle() || handle == DesktopGestureDetector::Handle();
}

inline void addDesktopGestureConfigs(auto &&view) {
  view("RNGestureHandlerRootView", {"pointerEvents", "moduleId", "unstable_forceActive"}, {});
  view("RNGestureHandlerDetector", {"handlerTags", "moduleId", "virtualChildren", "pointerEvents"},
       {"GestureHandlerEvent", "GestureHandlerStateChange", "GestureHandlerTouchEvent",
        "GestureHandlerReanimatedEvent", "GestureHandlerReanimatedStateChange",
        "GestureHandlerReanimatedTouchEvent", "GestureHandlerAnimatedEvent"});
}

struct GestureBindings {
  std::atomic<jsi::Runtime *> ui{nullptr};
  std::atomic<uint64_t> version{0};
  std::atomic<size_t> pending{0};
};

class DesktopGestures final {
public:
  static constexpr size_t kMaxHandlers = 1024;
  static constexpr size_t kMaxRelationsPerList = 256;
  static constexpr size_t kMaxDetectorHandlers = 64;
  static constexpr size_t kMaxHitAncestors = 512;
  static constexpr size_t kMaxVelocitySamples = 8;
  static constexpr size_t kMaxOutboxEvents = 1024;
  static constexpr double kDefaultTapMaxDurationMs = 500.0;
  static constexpr double kDefaultTapMaxDelayMs = 200.0;
  static constexpr double kDefaultPanMinDist = 10.0;
  static constexpr double kDefaultLongPressMinDurationMs = 500.0;
  static constexpr double kDefaultLongPressMaxDist = 10.0;
  static constexpr uint64_t kVelocityWindowNs = 100'000'000ull;
  static constexpr uint64_t kPointerStoppedNs = 40'000'000ull;

private:
  enum class Kind : uint8_t { Tap = 1, Pan = 2, LongPress = 3 };

  struct HitSlop {
    std::optional<double> left;
    std::optional<double> top;
    std::optional<double> right;
    std::optional<double> bottom;
    std::optional<double> width;
    std::optional<double> height;

    bool contains(double x, double y, double viewW, double viewH) const {
      double l = left ? -*left : 0.0;
      double t = top ? -*top : 0.0;
      double r = right ? viewW + *right : viewW;
      double b = bottom ? viewH + *bottom : viewH;
      if (width) {
        if (left)
          r = l + *width;
        else if (right)
          l = r - *width;
      }
      if (height) {
        if (top)
          b = t + *height;
        else if (bottom)
          t = b - *height;
      }
      return x >= l && x <= r && y >= t && y <= b;
    }
  };

  struct VelocitySample {
    double x{0.0};
    double y{0.0};
    uint64_t timeNs{0};
  };

  struct VelocityTracker {
    std::array<VelocitySample, kMaxVelocitySamples> ring{};
    size_t head{0};
    size_t count{0};
    uint64_t lastMoveNs{0};
    double vx{0.0};
    double vy{0.0};

    void clear() {
      head = 0;
      count = 0;
      lastMoveNs = 0;
      vx = 0.0;
      vy = 0.0;
    }

    void add(double x, double y, uint64_t timeNs) {
      ring[head] = {x, y, timeNs};
      head = (head + 1) % kMaxVelocitySamples;
      if (count < kMaxVelocitySamples)
        ++count;
      lastMoveNs = timeNs;
      compute(timeNs);
    }

    void compute(uint64_t nowNs) {
      if (count < 2) {
        vx = vy = 0.0;
        return;
      }
      const size_t newestIdx = (head + kMaxVelocitySamples - 1) % kMaxVelocitySamples;
      const auto &newest = ring[newestIdx];
      size_t oldestIdx = newestIdx;
      for (size_t i = 1; i < count; ++i) {
        const size_t idx = (newestIdx + kMaxVelocitySamples - i) % kMaxVelocitySamples;
        if (newest.timeNs >= ring[idx].timeNs && newest.timeNs - ring[idx].timeNs <= kVelocityWindowNs)
          oldestIdx = idx;
        else
          break;
      }
      if (oldestIdx == newestIdx) {
        const size_t prevIdx = (newestIdx + kMaxVelocitySamples - 1) % kMaxVelocitySamples;
        if (newest.timeNs > ring[prevIdx].timeNs)
          oldestIdx = prevIdx;
      }
      const auto &oldest = ring[oldestIdx];
      if (newest.timeNs <= oldest.timeNs || (nowNs > newest.timeNs && nowNs - newest.timeNs > kPointerStoppedNs)) {
        vx = vy = 0.0;
        return;
      }
      const double dt = static_cast<double>(newest.timeNs - oldest.timeNs) / 1e9;
      if (dt < 1e-4)
        return;
      const double nextVx = (newest.x - oldest.x) / dt;
      const double nextVy = (newest.y - oldest.y) / dt;
      vx = std::isfinite(nextVx) ? nextVx : 0.0;
      vy = std::isfinite(nextVy) ? nextVy : 0.0;
    }

    std::pair<double, double> releaseVelocity(uint64_t upTimeNs) const {
      if (count < 2 || (upTimeNs > lastMoveNs && upTimeNs - lastMoveNs > kPointerStoppedNs))
        return {0.0, 0.0};
      return {vx, vy};
    }
  };

  struct Handler {
    int32_t tag{0};
    Kind kind{Kind::Tap};
    GestureActionType actionType{GestureActionType::None};
    Tag attachedViewTag{-1};
    bool enabled{true};
    bool shouldCancelWhenOutside{false};
    bool needsPointerData{false};
    bool dispatchesReanimatedEvents{false};
    bool manualActivation{false};
    uint64_t configVersion{0};
    uint32_t mouseButtonMask{1};
    HitSlop hitSlop{};

    int32_t numberOfTaps{1};
    double maxDurationMs{kDefaultTapMaxDurationMs};
    double maxDelayMs{kDefaultTapMaxDelayMs};
    std::optional<double> maxDeltaX;
    std::optional<double> maxDeltaY;
    std::optional<double> maxDist;
    double minDurationMs{kDefaultLongPressMinDurationMs};

    std::optional<double> minDist;
    std::optional<double> activeOffsetXStart;
    std::optional<double> activeOffsetXEnd;
    std::optional<double> failOffsetXStart;
    std::optional<double> failOffsetXEnd;
    std::optional<double> activeOffsetYStart;
    std::optional<double> activeOffsetYEnd;
    std::optional<double> failOffsetYStart;
    std::optional<double> failOffsetYEnd;
    std::optional<double> minVelocity;
    std::optional<double> minVelocityX;
    std::optional<double> minVelocityY;

    std::vector<int32_t> waitFor{};
    std::vector<int32_t> simultaneousHandlers{};
    std::vector<int32_t> blocksHandlers{};

    GestureState state{GestureState::Undetermined};
    bool trackingPointer{false};
    bool touchDown{false};
    uint32_t activePointerId{0};
    size_t hitDepth{std::numeric_limits<size_t>::max()};
    int32_t pointerType{static_cast<int32_t>(GesturePointerType::Mouse)};
    double startSurfaceX{0.0};
    double startSurfaceY{0.0};
    double lastSurfaceX{0.0};
    double lastSurfaceY{0.0};
    double lastLocalX{0.0};
    double lastLocalY{0.0};
    uint64_t downTimeNs{0};
    uint64_t lastEventTimeNs{0};
    uint64_t lastUpTimeNs{0};
    int32_t tapsCompleted{0};
    bool awaitingNextTap{false};
    bool awaitingWaitFor{false};
    bool pendingDiscreteEnd{false};
    VelocityTracker velocity{};

    void resetConfigDefaults() {
      enabled = true;
      shouldCancelWhenOutside = (kind == Kind::Tap || kind == Kind::LongPress);
      needsPointerData = false;
      dispatchesReanimatedEvents = false;
      manualActivation = false;
      mouseButtonMask = 1;
      hitSlop = {};
      numberOfTaps = 1;
      maxDurationMs = kDefaultTapMaxDurationMs;
      maxDelayMs = kDefaultTapMaxDelayMs;
      maxDeltaX.reset();
      maxDeltaY.reset();
      maxDist = kind == Kind::LongPress ? std::optional<double>(kDefaultLongPressMaxDist) : std::nullopt;
      minDurationMs = kDefaultLongPressMinDurationMs;
      minDist.reset();
      activeOffsetXStart.reset();
      activeOffsetXEnd.reset();
      failOffsetXStart.reset();
      failOffsetXEnd.reset();
      activeOffsetYStart.reset();
      activeOffsetYEnd.reset();
      failOffsetYStart.reset();
      failOffsetYEnd.reset();
      minVelocity.reset();
      minVelocityX.reset();
      minVelocityY.reset();
    }

    void resetTracking() {
      state = GestureState::Undetermined;
      trackingPointer = false;
      touchDown = false;
      activePointerId = 0;
      hitDepth = std::numeric_limits<size_t>::max();
      downTimeNs = 0;
      lastEventTimeNs = 0;
      lastUpTimeNs = 0;
      tapsCompleted = 0;
      awaitingNextTap = false;
      awaitingWaitFor = false;
      pendingDiscreteEnd = false;
      velocity.clear();
    }

    bool hasCustomPanCriteria() const {
      return minDist.has_value() || activeOffsetXStart.has_value() || activeOffsetXEnd.has_value() ||
             failOffsetXStart.has_value() || failOffsetXEnd.has_value() || activeOffsetYStart.has_value() ||
             activeOffsetYEnd.has_value() || failOffsetYStart.has_value() || failOffsetYEnd.has_value() ||
             minVelocity.has_value() || minVelocityX.has_value() || minVelocityY.has_value();
    }
  };

  struct MountedView {
    Tag tag{-1};
    Tag parent{-1};
    float x{0.f};
    float y{0.f};
    float width{0.f};
    float height{0.f};
    std::array<float, 6> affine{1.f, 0.f, 0.f, 1.f, 0.f, 0.f};
    float scrollX{0.f};
    float scrollY{0.f};
    bool isRoot{false};
    bool isModal{false};
  };

  struct MountedDetector {
    std::unordered_set<Tag> children;
    Tag viewTag{-1};
    int32_t moduleId{-1};
    std::vector<int32_t> handlerTags{};
    std::weak_ptr<const GestureDetectorEventEmitter> emitter{};
  };

  struct PendingEvent {
    enum class Type : uint8_t { StateChange, Update, Touch };
    Type type{Type::StateChange};
    GestureActionType actionType{GestureActionType::JsFunctionNewApi};
    bool detectorWorklet{false};
    Kind kind{Kind::Tap};
    int32_t handlerTag{0};
    Tag viewTag{-1};
    GestureState state{GestureState::Undetermined};
    GestureState oldState{GestureState::Undetermined};
    int32_t numberOfPointers{1};
    int32_t pointerType{static_cast<int32_t>(GesturePointerType::Mouse)};
    double x{0.0};
    double y{0.0};
    double absoluteX{0.0};
    double absoluteY{0.0};
    double translationX{0.0};
    double translationY{0.0};
    double velocityX{0.0};
    double velocityY{0.0};
    double durationMs{0.0};
    GestureTouchEventType touchType{GestureTouchEventType::Undetermined};
    uint32_t pointerId{0};
    std::weak_ptr<const GestureDetectorEventEmitter> detectorEmitter{};
  };

  int32_t moduleId_{1};
  std::unordered_map<int32_t, Handler> handlers_;
  std::vector<int32_t> handlerOrder_;
  std::unordered_map<Tag, MountedView> views_;
  std::unordered_map<Tag, MountedDetector> detectors_;
  std::deque<PendingEvent> outbox_;
  uint64_t clockNs_{0};
  Tag pressedView_{-1};
  bool flushing_{false};
  bool readingConfig_{false};
  bool runtimeBindingsInstalled_{false};
  std::function<void()> onFabricDispatch_;

  static bool readFiniteInt(jsi::Runtime &rt, const jsi::Value &v, int32_t &out) {
    if (!v.isNumber())
      return false;
    const double d = v.getNumber();
    if (!std::isfinite(d) || std::trunc(d) != d || d < std::numeric_limits<int32_t>::min() ||
        d > std::numeric_limits<int32_t>::max())
      return false;
    out = static_cast<int32_t>(d);
    return true;
  }

  static bool readFiniteDouble(const jsi::Value &v, double &out) {
    if (!v.isNumber())
      return false;
    const double d = v.getNumber();
    if (!std::isfinite(d))
      return false;
    out = d;
    return true;
  }

  static bool isSupportedActionType(int32_t raw, GestureActionType &out) {
    switch (static_cast<GestureActionType>(raw)) {
    case GestureActionType::ReanimatedWorklet:
    case GestureActionType::JsFunctionOldApi:
    case GestureActionType::JsFunctionNewApi:
    case GestureActionType::NativeDetector:
      out = static_cast<GestureActionType>(raw);
      return true;
    default:
      return false;
    }
  }

  static void parseHitSlop(jsi::Runtime &rt, const jsi::Value &val, HitSlop &out) {
    out = {};
    if (val.isUndefined() || val.isNull())
      return;
    double uniform = 0.0;
    if (readFiniteDouble(val, uniform)) {
      out.left = out.top = out.right = out.bottom = uniform;
      return;
    }
    if (!val.isObject())
      throw jsi::JSError(rt, "Invalid hitSlop configuration");
    auto obj = val.asObject(rt);
    if (obj.isArray(rt)) {
      auto arr = obj.asArray(rt);
      if (arr.size(rt) != 6)
        throw jsi::JSError(rt, "Expected 6-element canonical hitSlop array");
      auto slot = [&](size_t idx, std::optional<double> &dst) {
        auto elem = arr.getValueAtIndex(rt, idx);
        if (elem.isNull() || elem.isUndefined())
          return;
        double d = 0.0;
        if (!readFiniteDouble(elem, d))
          throw jsi::JSError(rt, "Invalid hitSlop value");
        dst = d;
      };
      slot(0, out.left);
      slot(1, out.top);
      slot(2, out.right);
      slot(3, out.bottom);
      slot(4, out.width);
      slot(5, out.height);
      if ((out.width && *out.width < 0.0) || (out.height && *out.height < 0.0))
        throw jsi::JSError(rt, "hitSlop width/height must be non-negative");
      return;
    }
    auto optProp = [&](const char *key, std::optional<double> &dst) {
      auto prop = obj.getProperty(rt, key);
      if (prop.isUndefined() || prop.isNull())
        return;
      double d = 0.0;
      if (!readFiniteDouble(prop, d))
        throw jsi::JSError(rt, std::string("Invalid hitSlop.") + key);
      dst = d;
    };
    std::optional<double> horiz, vert;
    optProp("horizontal", horiz);
    optProp("vertical", vert);
    if (horiz)
      out.left = out.right = *horiz;
    if (vert)
      out.top = out.bottom = *vert;
    optProp("left", out.left);
    optProp("top", out.top);
    optProp("right", out.right);
    optProp("bottom", out.bottom);
    optProp("width", out.width);
    optProp("height", out.height);
    if ((out.width && *out.width < 0.0) || (out.height && *out.height < 0.0))
      throw jsi::JSError(rt, "hitSlop width/height must be non-negative");
  }

  void requireMutable(jsi::Runtime &rt) const {
    if (readingConfig_)
      throw jsi::JSError(rt, "Gesture mutation during configuration");
  }

  struct ConfigRead {
    bool &reading;
    ConfigRead(DesktopGestures &owner, jsi::Runtime &rt) : reading(owner.readingConfig_) {
      owner.requireMutable(rt);
      reading = true;
    }
    ~ConfigRead() { reading = false; }
  };

  static bool routesToUI(const Handler &h, GestureActionType action) {
    return action == GestureActionType::ReanimatedWorklet ||
           (action == GestureActionType::NativeDetector && h.dispatchesReanimatedEvents);
  }

  static void validateManualActivation(jsi::Runtime &rt, const Handler &h, GestureActionType action) {
    if (h.manualActivation &&
        (h.kind != Kind::Pan || !desktop_animation_ready() || !h.needsPointerData ||
         (action != GestureActionType::None && !routesToUI(h, action))))
      throw jsi::JSError(rt, "Manual activation requires Pan touch Worklets");
  }

  void applyConfig(jsi::Runtime &rt, Handler &handler, const jsi::Object &config, bool resetFirst) {
    ConfigRead guard(*this, rt);
    Handler next = handler;
    if (resetFirst)
      next.resetConfigDefaults();

    auto route = next.actionType;
    auto names = config.getPropertyNames(rt);
    const size_t count = names.size(rt);
    for (size_t i = 0; i < count; ++i) {
      const auto key = names.getValueAtIndex(rt, i).asString(rt).utf8(rt);
      auto val = config.getProperty(rt, key.c_str());
      if (val.isUndefined())
        continue;

      if (key == "dispatchesReanimatedEvents") {
        if (!val.isBool())
          throw jsi::JSError(rt, "dispatchesReanimatedEvents must be a boolean");
        if (route == GestureActionType::None)
          route = GestureActionType::NativeDetector;
        next.dispatchesReanimatedEvents = val.getBool();
        if (next.dispatchesReanimatedEvents && !desktop_animation_ready())
          throw jsi::JSError(rt, "Gesture Worklets require Reanimated");
        continue;
      }
      if (key == "dispatchesAnimatedEvents") {
        if (val.isBool() && val.getBool())
          throw jsi::JSError(rt, "Native Animated gesture events are not supported");
        continue;
      }
      if (key == "manualActivation") {
        if (!val.isBool())
          throw jsi::JSError(rt, "manualActivation must be a boolean");
        next.manualActivation = val.getBool();
        continue;
      }
      if (key == "activateAfterLongPress") {
        double d = 0.0;
        if (!val.isNull() && (!readFiniteDouble(val, d) || d > 0.0))
          throw jsi::JSError(rt, "activateAfterLongPress is not supported");
        continue;
      }
      if (key == "enabled") {
        if (!val.isBool())
          throw jsi::JSError(rt, "enabled must be a boolean");
        next.enabled = val.getBool();
        continue;
      }
      if (key == "shouldCancelWhenOutside") {
        if (!val.isBool())
          throw jsi::JSError(rt, "shouldCancelWhenOutside must be a boolean");
        next.shouldCancelWhenOutside = val.getBool();
        continue;
      }
      if (key == "needsPointerData") {
        if (!val.isBool())
          throw jsi::JSError(rt, "needsPointerData must be a boolean");
        next.needsPointerData = val.getBool();
        continue;
      }
      if (key == "hitSlop") {
        parseHitSlop(rt, val, next.hitSlop);
        const auto &slop = next.hitSlop;
        if (slop.left > 0 || slop.right > 0 || slop.top > 0 || slop.bottom > 0)
          throw jsi::JSError(rt, "Expanding gesture hitSlop is not supported");
        continue;
      }
      if (key == "mouseButton") {
        int32_t mask = 0;
        if (!readFiniteInt(rt, val, mask) || mask != 1)
          throw jsi::JSError(rt, "Only the left mouse button is supported for gestures");
        next.mouseButtonMask = static_cast<uint32_t>(mask);
        continue;
      }
      if (key == "minPointers" || (next.kind == Kind::LongPress && key == "numberOfPointers")) {
        int32_t n = 0;
        if (!readFiniteInt(rt, val, n) || n != 1)
          throw jsi::JSError(rt, "Only single-pointer gestures are supported");
        continue;
      }
      if (key == "enableTrackpadTwoFingerGesture") {
        if (!val.isBool())
          throw jsi::JSError(rt, "enableTrackpadTwoFingerGesture must be a boolean");
        if (val.getBool())
          throw jsi::JSError(rt, "enableTrackpadTwoFingerGesture is not supported");
        continue;
      }
      if (key == "waitFor" || key == "simultaneousHandlers" || key == "blocksHandlers" ||
          key == "onBegan" || key == "onFailed" || key == "onCancelled" || key == "onActivated" ||
          key == "onEnded" || key == "cancelsTouchesInView" || key == "cancelsJSResponder" || key == "avgTouches" ||
          key == "enableContextMenu" || key == "userSelect" || key == "activeCursor" ||
          key == "touchAction" || key == "id" || key == "testID" || key == "testId") {
        continue;
      }

      if (next.kind == Kind::Tap) {
        auto readOptNonNeg = [&](std::optional<double> &dst) {
          if (val.isNull()) {
            dst.reset();
            return;
          }
          double d = 0.0;
          if (!readFiniteDouble(val, d) || d < 0.0)
            throw jsi::JSError(rt, "Invalid TapGestureHandler config option: " + key);
          dst = d;
        };
        if (key == "numberOfTaps") {
          int32_t n = 0;
          if (!readFiniteInt(rt, val, n) || n < 1)
            throw jsi::JSError(rt, "numberOfTaps must be >= 1");
          next.numberOfTaps = n;
        } else if (key == "maxDurationMs") {
          double d = 0.0;
          if (!readFiniteDouble(val, d) || d <= 0.0)
            throw jsi::JSError(rt, "maxDurationMs must be > 0");
          next.maxDurationMs = d;
        } else if (key == "maxDelayMs") {
          double d = 0.0;
          if (!readFiniteDouble(val, d) || d <= 0.0)
            throw jsi::JSError(rt, "maxDelayMs must be > 0");
          next.maxDelayMs = d;
        } else if (key == "maxDeltaX") {
          readOptNonNeg(next.maxDeltaX);
        } else if (key == "maxDeltaY") {
          readOptNonNeg(next.maxDeltaY);
        } else if (key == "maxDist") {
          readOptNonNeg(next.maxDist);
        } else {
          throw jsi::JSError(rt, "Unsupported TapGestureHandler config option: " + key);
        }
      } else if (next.kind == Kind::LongPress) {
        if (key == "minDurationMs") {
          double d = 0.0;
          if (!readFiniteDouble(val, d) || d < 0.0)
            throw jsi::JSError(rt, "Invalid LongPressGestureHandler config option: " + key);
          next.minDurationMs = d;
        } else if (key == "maxDist") {
          if (val.isNull()) {
            next.maxDist = kDefaultLongPressMaxDist;
          } else {
            double d = 0.0;
            if (!readFiniteDouble(val, d) || d < 0.0)
              throw jsi::JSError(rt, "Invalid LongPressGestureHandler config option: " + key);
            next.maxDist = d;
          }
        } else {
          throw jsi::JSError(rt, "Unsupported LongPressGestureHandler config option: " + key);
        }
      } else {
        auto readOptDouble = [&](std::optional<double> &dst, bool nonNeg) {
          if (val.isNull()) {
            dst.reset();
            return;
          }
          double d = 0.0;
          if (!readFiniteDouble(val, d) || (nonNeg && d < 0.0))
            throw jsi::JSError(rt, "Invalid PanGestureHandler config option: " + key);
          dst = d;
        };
        if (key == "maxPointers") {
          int32_t n = 0;
          if (!readFiniteInt(rt, val, n) || n < 1)
            throw jsi::JSError(rt, "maxPointers must be >= 1");
        } else if (key == "minDist") {
          readOptDouble(next.minDist, true);
        } else if (key == "activeOffsetXStart") {
          readOptDouble(next.activeOffsetXStart, false);
        } else if (key == "activeOffsetXEnd") {
          readOptDouble(next.activeOffsetXEnd, false);
        } else if (key == "failOffsetXStart") {
          readOptDouble(next.failOffsetXStart, false);
        } else if (key == "failOffsetXEnd") {
          readOptDouble(next.failOffsetXEnd, false);
        } else if (key == "activeOffsetYStart") {
          readOptDouble(next.activeOffsetYStart, false);
        } else if (key == "activeOffsetYEnd") {
          readOptDouble(next.activeOffsetYEnd, false);
        } else if (key == "failOffsetYStart") {
          readOptDouble(next.failOffsetYStart, false);
        } else if (key == "failOffsetYEnd") {
          readOptDouble(next.failOffsetYEnd, false);
        } else if (key == "minVelocity") {
          readOptDouble(next.minVelocity, true);
        } else if (key == "minVelocityX") {
          readOptDouble(next.minVelocityX, false);
        } else if (key == "minVelocityY") {
          readOptDouble(next.minVelocityY, false);
        } else {
          throw jsi::JSError(rt, "Unsupported PanGestureHandler config option: " + key);
        }
      }
    }

    validateManualActivation(rt, next, route);
    if (resetFirst || !next.configVersion)
      next.configVersion = ++bindings->version;
    const bool wasEnabled = handler.enabled;
    handler = std::move(next);
    if (wasEnabled && !handler.enabled &&
        (handler.state == GestureState::Began || handler.state == GestureState::Active)) {
      cancelOrFailHandler(handler, handler.state == GestureState::Active ? GestureState::Cancelled
                                                                         : GestureState::Failed,
                          handler.lastSurfaceX, handler.lastSurfaceY, currentTimeNs());
      resolveWaitingHandlers();
    }
  }

  Tag coordinateView(const Handler &h) const {
    if (h.actionType == GestureActionType::NativeDetector) {
      auto detector = detectors_.find(h.attachedViewTag);
      if (detector != detectors_.end() && detector->second.children.size() == 1)
        return *detector->second.children.begin();
    }
    return h.attachedViewTag;
  }

  std::pair<double, double> surfaceToLocal(const Handler &h, double surfaceX, double surfaceY) const {
    const auto chain = hitPath(coordinateView(h));
    if (chain.empty())
      return {surfaceX, surfaceY};
    double px = surfaceX;
    double py = surfaceY;
    for (size_t i = chain.size(); i-- > 0;) {
      const auto &v = views_.at(chain[i]);
      const double a = v.isRoot ? 1.0 : static_cast<double>(v.affine[0]);
      const double b = static_cast<double>(v.affine[1]);
      const double c = static_cast<double>(v.affine[2]);
      const double d = v.isRoot ? 1.0 : static_cast<double>(v.affine[3]);
      const double tx = static_cast<double>(v.affine[4]);
      const double ty = static_cast<double>(v.affine[5]);
      const double e = static_cast<double>(v.x) + tx +
                       (static_cast<double>(v.width) * (1.0 - a) - static_cast<double>(v.height) * c) * 0.5;
      const double f = static_cast<double>(v.y) + ty +
                       (static_cast<double>(v.height) * (1.0 - d) - static_cast<double>(v.width) * b) * 0.5;
      const double det = a * d - b * c;
      if (std::abs(det) < 1e-9)
        return {0.0, 0.0};
      const double dx = px - e;
      const double dy = py - f;
      px = (d * dx - c * dy) / det;
      py = (-b * dx + a * dy) / det;
      if (i > 0) {
        px += static_cast<double>(v.scrollX);
        py += static_cast<double>(v.scrollY);
      }
    }
    return {px, py};
  }

  bool pointInsideHandlerView(const Handler &h, double localX, double localY) const {
    auto it = views_.find(coordinateView(h));
    if (it == views_.end())
      return false;
    return h.hitSlop.contains(localX, localY, static_cast<double>(it->second.width),
                              static_cast<double>(it->second.height));
  }

  void enqueue(const Handler &h, PendingEvent ev) {
    if (h.actionType == GestureActionType::NativeDetector) {
      auto it = detectors_.find(h.attachedViewTag);
      if (it == detectors_.end())
        return;
      ev.detectorEmitter = it->second.emitter;
      ev.detectorWorklet = h.dispatchesReanimatedEvents;
    }
    outbox_.push_back(std::move(ev));
  }

  static uint64_t currentTimeNs() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(
               std::chrono::steady_clock::now().time_since_epoch()).count();
  }

  static double elapsedMs(const Handler &h) {
    if (h.lastEventTimeNs <= h.downTimeNs)
      return 0.0;
    return std::trunc(static_cast<double>(h.lastEventTimeNs - h.downTimeNs) / 1e6);
  }

  void enqueueStateChange(const Handler &h, GestureState nextState, GestureState prevState,
                          int32_t pointerCount, double vx = 0.0, double vy = 0.0) {
    if (outbox_.size() >= kMaxOutboxEvents)
      return;
    PendingEvent ev{};
    ev.type = PendingEvent::Type::StateChange;
    ev.actionType = h.actionType;
    ev.kind = h.kind;
    ev.handlerTag = h.tag;
    ev.viewTag = h.attachedViewTag;
    ev.state = nextState;
    ev.oldState = prevState;
    ev.numberOfPointers = pointerCount;
    ev.pointerType = h.pointerType;
    ev.x = h.lastLocalX;
    ev.y = h.lastLocalY;
    ev.absoluteX = h.lastSurfaceX;
    ev.absoluteY = h.lastSurfaceY;
    if (h.kind == Kind::Pan) {
      ev.translationX = h.lastSurfaceX - h.startSurfaceX;
      ev.translationY = h.lastSurfaceY - h.startSurfaceY;
      ev.velocityX = std::isfinite(vx) ? vx : 0.0;
      ev.velocityY = std::isfinite(vy) ? vy : 0.0;
    }
    if (h.kind == Kind::LongPress)
      ev.durationMs = elapsedMs(h);
    enqueue(h, std::move(ev));
  }

  void enqueueUpdate(const Handler &h, int32_t pointerCount, double vx, double vy) {
    if (outbox_.size() >= kMaxOutboxEvents)
      return;
    PendingEvent ev{};
    ev.type = PendingEvent::Type::Update;
    ev.actionType = h.actionType;
    ev.kind = h.kind;
    ev.handlerTag = h.tag;
    ev.viewTag = h.attachedViewTag;
    ev.state = h.state;
    ev.numberOfPointers = pointerCount;
    ev.pointerType = h.pointerType;
    ev.x = h.lastLocalX;
    ev.y = h.lastLocalY;
    ev.absoluteX = h.lastSurfaceX;
    ev.absoluteY = h.lastSurfaceY;
    if (h.kind == Kind::Pan) {
      ev.translationX = h.lastSurfaceX - h.startSurfaceX;
      ev.translationY = h.lastSurfaceY - h.startSurfaceY;
      ev.velocityX = std::isfinite(vx) ? vx : 0.0;
      ev.velocityY = std::isfinite(vy) ? vy : 0.0;
    }
    if (h.kind == Kind::LongPress)
      ev.durationMs = elapsedMs(h);
    enqueue(h, std::move(ev));
  }

  void enqueueTouch(Handler &h, GestureTouchEventType touchType) {
    if (!h.needsPointerData || outbox_.size() >= kMaxOutboxEvents)
      return;
    if (touchType != GestureTouchEventType::TouchesDown && !h.touchDown)
      return;
    h.touchDown = touchType == GestureTouchEventType::TouchesDown || touchType == GestureTouchEventType::TouchesMove;
    PendingEvent ev{};
    ev.type = PendingEvent::Type::Touch;
    ev.actionType = h.actionType;
    ev.kind = h.kind;
    ev.handlerTag = h.tag;
    ev.viewTag = h.attachedViewTag;
    ev.state = h.state;
    ev.numberOfPointers = h.touchDown ? 1 : 0;
    ev.pointerType = h.pointerType;
    ev.x = h.lastLocalX;
    ev.y = h.lastLocalY;
    ev.absoluteX = h.lastSurfaceX;
    ev.absoluteY = h.lastSurfaceY;
    ev.touchType = touchType;
    ev.pointerId = h.activePointerId;
    enqueue(h, std::move(ev));
  }

  static bool containsTag(const std::vector<int32_t> &list, int32_t tag) {
    return std::find(list.begin(), list.end(), tag) != list.end();
  }

  bool areSimultaneous(const Handler &a, const Handler &b) const {
    return containsTag(a.simultaneousHandlers, b.tag) || containsTag(b.simultaneousHandlers, a.tag);
  }

  bool shouldWaitFor(const Handler &waiter, const Handler &blocker) const {
    return containsTag(waiter.waitFor, blocker.tag) || containsTag(blocker.blocksHandlers, waiter.tag);
  }

  bool isBlockedByWaitFor(const Handler &candidate) const {
    for (const auto &[otherTag, other] : handlers_) {
      if (otherTag == candidate.tag)
        continue;
      if (!shouldWaitFor(candidate, other))
        continue;
      if (other.state == GestureState::Began && (other.trackingPointer || other.awaitingNextTap))
        return true;
    }
    return false;
  }

  bool isBlockedByActiveCompetitor(const Handler &candidate) const {
    for (const auto &[otherTag, other] : handlers_) {
      if (otherTag == candidate.tag)
        continue;
      if (other.state != GestureState::Active)
        continue;
      if (!areSimultaneous(candidate, other))
        return true;
    }
    return false;
  }

  void cancelOrFailHandler(Handler &h, GestureState terminalState, double surfaceX, double surfaceY,
                           uint64_t timeNs) {
    if (h.state != GestureState::Began && h.state != GestureState::Active) {
      h.resetTracking();
      return;
    }
    h.lastSurfaceX = surfaceX;
    h.lastSurfaceY = surfaceY;
    auto [lx, ly] = surfaceToLocal(h, surfaceX, surfaceY);
    h.lastLocalX = lx;
    h.lastLocalY = ly;
    h.lastEventTimeNs = std::max({h.lastEventTimeNs, timeNs, clockNs_});
    enqueueTouch(h, GestureTouchEventType::TouchesCancel);
    const auto prev = h.state;
    h.state = terminalState;
    double vx = 0.0, vy = 0.0;
    if (h.kind == Kind::Pan) {
      auto vel = h.velocity.releaseVelocity(h.lastEventTimeNs);
      vx = vel.first;
      vy = vel.second;
    }
    enqueueStateChange(h, terminalState, prev, h.trackingPointer ? 1 : 0, vx, vy);
    h.resetTracking();
  }

  void failCompetingOnActivation(int32_t activatedTag) {
    const auto activatedIt = handlers_.find(activatedTag);
    if (activatedIt == handlers_.end())
      return;
    std::vector<int32_t> toFail;
    for (const auto &[otherTag, other] : handlers_) {
      if (otherTag == activatedTag)
        continue;
      if (other.state != GestureState::Began)
        continue;
      if (shouldWaitFor(other, activatedIt->second) || !areSimultaneous(activatedIt->second, other))
        toFail.push_back(otherTag);
    }
    for (int32_t tag : toFail) {
      auto it = handlers_.find(tag);
      if (it != handlers_.end() && it->second.state == GestureState::Began) {
        cancelOrFailHandler(it->second, GestureState::Failed, it->second.lastSurfaceX,
                            it->second.lastSurfaceY, clockNs_);
      }
    }
  }

  void activateHandler(Handler &h, bool discreteEnd, double vx, double vy) {
    const auto prev = h.state;
    h.awaitingWaitFor = false;
    h.pendingDiscreteEnd = false;
    h.state = GestureState::Active;
    enqueueStateChange(h, GestureState::Active, prev, 1, vx, vy);
    failCompetingOnActivation(h.tag);
    if (discreteEnd) {
      h.state = GestureState::End;
      enqueueStateChange(h, GestureState::End, GestureState::Active, 1, vx, vy);
      h.resetTracking();
    } else if (h.kind == Kind::Pan) {
      enqueueUpdate(h, 1, vx, vy);
    }
  }

  void activateDueLongPress(Handler &h, uint64_t nowNs) {
    if (isBlockedByActiveCompetitor(h)) {
      cancelOrFailHandler(h, GestureState::Failed, h.lastSurfaceX, h.lastSurfaceY, nowNs);
      return;
    }
    if (isBlockedByWaitFor(h)) {
      h.awaitingWaitFor = true;
      h.pendingDiscreteEnd = false;
      return;
    }
    h.lastEventTimeNs = nowNs;
    activateHandler(h, false, 0.0, 0.0);
  }

  std::vector<int32_t> prioritizedHandlerTags() const {
    std::vector<std::pair<size_t, size_t>> entries;
    entries.reserve(handlerOrder_.size());
    for (size_t idx = 0; idx < handlerOrder_.size(); ++idx) {
      auto it = handlers_.find(handlerOrder_[idx]);
      if (it != handlers_.end())
        entries.emplace_back(it->second.hitDepth, idx);
    }
    std::stable_sort(entries.begin(), entries.end(),
                     [](const auto &a, const auto &b) { return a.first < b.first; });
    std::vector<int32_t> ordered;
    ordered.reserve(entries.size());
    for (const auto &[_, idx] : entries)
      ordered.push_back(handlerOrder_[idx]);
    return ordered;
  }

  void resolveWaitingHandlers() {
    if (std::none_of(handlers_.begin(), handlers_.end(), [](const auto &pair) {
          return pair.second.awaitingWaitFor;
        }))
      return;
    bool progressed = true;
    size_t guard = 0;
    while (progressed && guard++ < kMaxHandlers) {
      progressed = false;
      for (int32_t tag : prioritizedHandlerTags()) {
        auto it = handlers_.find(tag);
        if (it == handlers_.end())
          continue;
        auto &h = it->second;
        if (!h.awaitingWaitFor || h.state != GestureState::Began)
          continue;
        if (isBlockedByActiveCompetitor(h)) {
          cancelOrFailHandler(h, GestureState::Failed, h.lastSurfaceX, h.lastSurfaceY, clockNs_);
          progressed = true;
          continue;
        }
        if (!isBlockedByWaitFor(h)) {
          if (clockNs_ > h.lastEventTimeNs)
            h.lastEventTimeNs = clockNs_;
          activateHandler(h, h.pendingDiscreteEnd, h.velocity.vx, h.velocity.vy);
          progressed = true;
        }
      }
    }
  }

  bool tapViolatesBounds(const Handler &h, double surfaceX, double surfaceY, double localX, double localY,
                         uint64_t timeNs) const {
    if (h.shouldCancelWhenOutside && !pointInsideHandlerView(h, localX, localY))
      return true;
    const double dx = surfaceX - h.startSurfaceX;
    const double dy = surfaceY - h.startSurfaceY;
    if (h.maxDeltaX && std::abs(dx) > *h.maxDeltaX)
      return true;
    if (h.maxDeltaY && std::abs(dy) > *h.maxDeltaY)
      return true;
    if (h.maxDist && (dx * dx + dy * dy) > (*h.maxDist) * (*h.maxDist))
      return true;
    if (timeNs > h.downTimeNs && static_cast<double>(timeNs - h.downTimeNs) / 1e6 > h.maxDurationMs)
      return true;
    return false;
  }

  bool panShouldFail(const Handler &h, double dx, double dy) const {
    if (h.failOffsetXStart && dx < *h.failOffsetXStart)
      return true;
    if (h.failOffsetXEnd && dx > *h.failOffsetXEnd)
      return true;
    if (h.failOffsetYStart && dy < *h.failOffsetYStart)
      return true;
    if (h.failOffsetYEnd && dy > *h.failOffsetYEnd)
      return true;
    return false;
  }

  bool panShouldActivate(const Handler &h, double dx, double dy, double vx, double vy) const {
    if (h.activeOffsetXStart && dx < *h.activeOffsetXStart)
      return true;
    if (h.activeOffsetXEnd && dx > *h.activeOffsetXEnd)
      return true;
    if (h.activeOffsetYStart && dy < *h.activeOffsetYStart)
      return true;
    if (h.activeOffsetYEnd && dy > *h.activeOffsetYEnd)
      return true;
    if (h.minDist && (dx * dx + dy * dy) >= (*h.minDist) * (*h.minDist))
      return true;
    if (h.minVelocity && (vx * vx + vy * vy) >= (*h.minVelocity) * (*h.minVelocity))
      return true;
    if (h.minVelocityX && ((*h.minVelocityX < 0.0 && vx < *h.minVelocityX) ||
                           (*h.minVelocityX >= 0.0 && vx > *h.minVelocityX)))
      return true;
    if (h.minVelocityY && ((*h.minVelocityY < 0.0 && vy < *h.minVelocityY) ||
                           (*h.minVelocityY >= 0.0 && vy > *h.minVelocityY)))
      return true;
    if (!h.hasCustomPanCriteria())
      return (dx * dx + dy * dy) >= (kDefaultPanMinDist * kDefaultPanMinDist);
    return false;
  }

  void expireTimeoutsInternal(uint64_t nowNs) {
    bool anyFailed = false;
    std::vector<Handler *> due;
    for (int32_t tag : handlerOrder_) {
      auto it = handlers_.find(tag);
      if (it == handlers_.end())
        continue;
      auto &h = it->second;
      if (h.state != GestureState::Began)
        continue;
      if (h.kind == Kind::LongPress && h.trackingPointer && !h.awaitingWaitFor && nowNs >= h.downTimeNs &&
          static_cast<double>(nowNs - h.downTimeNs) / 1e6 >= h.minDurationMs)
        due.push_back(&h);
      if (h.kind != Kind::Tap)
        continue;
      if (h.trackingPointer && nowNs > h.downTimeNs &&
          static_cast<double>(nowNs - h.downTimeNs) / 1e6 > h.maxDurationMs) {
        cancelOrFailHandler(h, GestureState::Failed, h.lastSurfaceX, h.lastSurfaceY, nowNs);
        anyFailed = true;
      } else if (h.awaitingNextTap && nowNs > h.lastUpTimeNs &&
                 static_cast<double>(nowNs - h.lastUpTimeNs) / 1e6 > h.maxDelayMs) {
        cancelOrFailHandler(h, GestureState::Failed, h.lastSurfaceX, h.lastSurfaceY, nowNs);
        anyFailed = true;
      }
    }
    std::stable_sort(due.begin(), due.end(), [](const Handler *a, const Handler *b) {
      return a->hitDepth < b->hitDepth;
    });
    for (auto *h : due)
      if (h->state == GestureState::Began)
        activateDueLongPress(*h, nowNs);
    if (anyFailed || !due.empty())
      resolveWaitingHandlers();
  }

  void reconcileDetectors(jsi::Runtime &rt) {
    for (auto &[detectorTag, det] : detectors_) {
      for (int32_t handlerTag : det.handlerTags) {
        auto it = handlers_.find(handlerTag);
        if (it == handlers_.end())
          continue;
        auto &h = it->second;
        if (h.actionType == GestureActionType::None ||
            (h.actionType == GestureActionType::NativeDetector && h.attachedViewTag != detectorTag)) {
          validateManualActivation(rt, h, GestureActionType::NativeDetector);
          h.actionType = GestureActionType::NativeDetector;
          h.attachedViewTag = detectorTag;
        }
      }
    }
  }

  static folly::dynamic handlerData(const PendingEvent &ev) {
    folly::dynamic data = folly::dynamic::object("x", ev.x)("y", ev.y)("absoluteX", ev.absoluteX)(
        "absoluteY", ev.absoluteY)("numberOfPointers", ev.numberOfPointers)(
        "pointerType", ev.pointerType);
    if (ev.kind == Kind::Pan) {
      data["translationX"] = ev.translationX;
      data["translationY"] = ev.translationY;
      data["velocityX"] = ev.velocityX;
      data["velocityY"] = ev.velocityY;
    }
    if (ev.kind == Kind::LongPress)
      data["duration"] = ev.durationMs;
    return data;
  }

  static folly::dynamic eventBody(const PendingEvent &ev, bool detector) {
    const bool touch = ev.type == PendingEvent::Type::Touch;
    folly::dynamic body = detector || touch ? folly::dynamic::object() : handlerData(ev);
    body["handlerTag"] = ev.handlerTag;
    body["state"] = static_cast<int>(ev.state);
    if (!detector)
      body["target"] = ev.viewTag;
    if (ev.type == PendingEvent::Type::StateChange)
      body["oldState"] = static_cast<int>(ev.oldState);
    if (touch) {
      folly::dynamic point = folly::dynamic::object("id", static_cast<int>(ev.pointerId))("x", ev.x)(
          "y", ev.y)("absoluteX", ev.absoluteX)("absoluteY", ev.absoluteY);
      body["eventType"] = static_cast<int>(ev.touchType);
      body["numberOfTouches"] = ev.numberOfPointers;
      body["pointerType"] = ev.pointerType;
      body["changedTouches"] = folly::dynamic::array(point);
      body["allTouches"] = folly::dynamic::array(point);
    } else if (detector) {
      body["handlerData"] = handlerData(ev);
    }
    return body;
  }

  static void emitToDeviceEventEmitter(jsi::Runtime &rt, const char *eventName, jsi::Value payload) {
    auto emitterVal = rt.global().getProperty(rt, "__rctDeviceEventEmitter");
    if (!emitterVal.isObject())
      return;
    auto emitter = emitterVal.asObject(rt);
    auto emitVal = emitter.getProperty(rt, "emit");
    if (!emitVal.isObject() || !emitVal.asObject(rt).isFunction(rt))
      return;
    emitVal.asObject(rt).asFunction(rt).callWithThis(
        rt, emitter, jsi::String::createFromAscii(rt, eventName), std::move(payload));
  }

  void rejectStateChange(Handler &h, const PendingEvent &ev) {
    const auto sameHandler = [&](const PendingEvent &queued) {
      return queued.handlerTag == ev.handlerTag && queued.viewTag == ev.viewTag;
    };
    if (ev.state == GestureState::Began) {
      if (std::erase_if(outbox_, [&](const PendingEvent &queued) {
            return sameHandler(queued) && queued.touchType == GestureTouchEventType::TouchesDown;
          }))
        h.touchDown = false;
      return;
    }
    std::erase_if(outbox_, [&](const PendingEvent &queued) {
      return sameHandler(queued) && queued.type == PendingEvent::Type::Update;
    });
    if (h.trackingPointer)
      return;
    for (auto &queued : outbox_) {
      if (sameHandler(queued) && queued.type == PendingEvent::Type::StateChange &&
          queued.oldState == GestureState::Active && queued.state == GestureState::End) {
        queued.state = GestureState::Cancelled;
        return;
      }
    }
  }

  void dispatchWorklet(const PendingEvent &ev) {
    const bool state = ev.type == PendingEvent::Type::StateChange;
    const bool touch = ev.type == PendingEvent::Type::Touch;
    const char *name = state ? "onGestureHandlerStateChange" : "onGestureHandlerEvent";
    if (ev.detectorWorklet) {
      if (ev.detectorEmitter.expired())
        return;
      name = state ? "onGestureHandlerReanimatedStateChange"
                   : touch ? "onGestureHandlerReanimatedTouchEvent" : "onGestureHandlerReanimatedEvent";
    }
    GestureDecisions reply{ev.handlerTag};
    const bool controllable = touch && ev.kind == Kind::Pan && ev.touchType != GestureTouchEventType::TouchesCancel;
    const bool succeeded = desktop_animation_event(
        name, ev.viewTag, DynamicEventPayload(eventBody(ev, ev.detectorWorklet)), controllable ? &reply : nullptr);
    if (succeeded && !reply.count)
      return;
    auto it = handlers_.find(ev.handlerTag);
    if (it == handlers_.end() || it->second.attachedViewTag != ev.viewTag)
      return;
    auto &h = it->second;
    if (!succeeded) {
      if ((ev.state != GestureState::Began && ev.state != GestureState::Active) ||
          ev.touchType == GestureTouchEventType::TouchesCancel)
        return;
      if (state)
        rejectStateChange(h, ev);
      if (h.trackingPointer) {
        cancelOrFailHandler(h, h.state == GestureState::Active ? GestureState::Cancelled : GestureState::Failed,
                            h.lastSurfaceX, h.lastSurfaceY, clockNs_);
        resolveWaitingHandlers();
      }
      return;
    }
    for (size_t i = 0; i < reply.count && h.trackingPointer; ++i) {
      const auto next = reply.states[i];
      if (next == GestureState::Active && h.state == GestureState::Began) {
        if (isBlockedByActiveCompetitor(h))
          cancelOrFailHandler(h, GestureState::Failed, h.lastSurfaceX, h.lastSurfaceY, clockNs_);
        else if (isBlockedByWaitFor(h))
          h.awaitingWaitFor = true;
        else
          activateHandler(h, false, h.velocity.vx, h.velocity.vy);
      } else if (next == GestureState::Failed || next == GestureState::Cancelled || next == GestureState::End) {
        cancelOrFailHandler(h, next, h.lastSurfaceX, h.lastSurfaceY, clockNs_);
      }
    }
    resolveWaitingHandlers();
  }

  void flushOutbox(jsi::Runtime &rt) {
    if (flushing_)
      return;
    flushing_ = true;
    struct Guard {
      bool &flag;
      ~Guard() { flag = false; }
    } guard{flushing_};

    bool dispatchedFabric = false;
    while (!outbox_.empty()) {
      PendingEvent ev = std::move(outbox_.front());
      outbox_.pop_front();

      const bool state = ev.type == PendingEvent::Type::StateChange;
      if (ev.detectorWorklet || ev.actionType == GestureActionType::ReanimatedWorklet) {
        dispatchWorklet(ev);
      } else if (ev.actionType == GestureActionType::NativeDetector) {
        if (auto emitter = ev.detectorEmitter.lock()) {
          const char *name = state ? "gestureHandlerStateChange"
                                   : ev.type == PendingEvent::Type::Touch ? "gestureHandlerTouchEvent" : "gestureHandlerEvent";
          emitter->send(name, eventBody(ev, true));
          dispatchedFabric = true;
        }
      } else if (ev.actionType == GestureActionType::JsFunctionNewApi ||
                 ev.actionType == GestureActionType::JsFunctionOldApi) {
        const char *name = state ? "onGestureHandlerStateChange" : "onGestureHandlerEvent";
        emitToDeviceEventEmitter(rt, name, DynamicEventPayload(eventBody(ev, false)).asJSIValue(rt));
      }
    }

    if (dispatchedFabric && onFabricDispatch_)
      onFabricDispatch_();
  }

  void resolveAndFlush(jsi::Runtime &rt) {
    resolveWaitingHandlers();
    flushOutbox(rt);
  }

public:
  explicit DesktopGestures(int32_t moduleId = 1, std::function<void()> onFabricDispatch = {})
      : moduleId_(moduleId), onFabricDispatch_(std::move(onFabricDispatch)) {}

  int32_t moduleId() const { return moduleId_; }

  void installRuntimeBindings(jsi::Runtime &rt) {
    if (runtimeBindingsInstalled_)
      return;
    rt.global().setProperty(
        rt, "_isViewFlatteningDisabled",
        jsi::Function::createFromHostFunction(
            rt, jsi::PropNameID::forAscii(rt, "_isViewFlatteningDisabled"), 1,
            [](jsi::Runtime &runtime, const jsi::Value &, const jsi::Value *args, size_t count) -> jsi::Value {
              if (count < 1 || !args[0].isObject())
                return jsi::Value::null();
              auto obj = args[0].asObject(runtime);
              if (!obj.hasNativeState<ShadowNodeWrapper>(runtime))
                return jsi::Value::null();
              auto wrapper = obj.getNativeState<ShadowNodeWrapper>(runtime);
              if (!wrapper || !wrapper->shadowNode)
                return jsi::Value::null();
              const auto &node = *wrapper->shadowNode;
              const bool formsStacking = node.getTraits().check(ShadowNodeTraits::FormsStackingContext);
              const char *name = node.getComponentName();
              const bool isText =
                  name && (std::strcmp(name, "Paragraph") == 0 || std::strcmp(name, "Text") == 0);
              return jsi::Value(formsStacking || isText);
            }));
    runtimeBindingsInstalled_ = true;
  }

  void createGestureHandler(jsi::Runtime &rt, const std::string &name, int32_t tag,
                            const jsi::Object &config) {
    if (tag <= 0)
      throw jsi::JSError(rt, "Gesture handlerTag must be a positive integer");
    if (handlers_.size() >= kMaxHandlers)
      throw jsi::JSError(rt, "Gesture handler limit exceeded");
    if (handlers_.contains(tag))
      throw jsi::JSError(rt, "Duplicate gesture handlerTag");

    Kind kind;
    if (name == "TapGestureHandler")
      kind = Kind::Tap;
    else if (name == "PanGestureHandler")
      kind = Kind::Pan;
    else if (name == "LongPressGestureHandler")
      kind = Kind::LongPress;
    else
      throw jsi::JSError(rt, "Unsupported gesture handler: " + name);

    Handler handler{};
    handler.tag = tag;
    handler.kind = kind;
    handler.resetConfigDefaults();
    applyConfig(rt, handler, config, false);

    handlers_.emplace(tag, std::move(handler));
    handlerOrder_.push_back(tag);
    reconcileDetectors(rt);
  }

  void attachGestureHandler(jsi::Runtime &rt, int32_t handlerTag, Tag viewTag, int32_t rawActionType) {
    requireMutable(rt);
    if (viewTag <= 0)
      throw jsi::JSError(rt, "Gesture viewTag must be a positive integer");
    auto it = handlers_.find(handlerTag);
    if (it == handlers_.end())
      throw jsi::JSError(rt, "Unknown gesture handlerTag");
    GestureActionType actionType;
    if (!isSupportedActionType(rawActionType, actionType)) {
      if (rawActionType == static_cast<int32_t>(GestureActionType::NativeAnimatedEvent))
        throw jsi::JSError(rt, "Native Animated gesture events are not supported");
      if (rawActionType == static_cast<int32_t>(GestureActionType::VirtualDetector))
        throw jsi::JSError(rt, "VirtualGestureDetector is not supported");
      throw jsi::JSError(rt, "Unsupported gesture actionType");
    }
    if (actionType == GestureActionType::ReanimatedWorklet && !desktop_animation_ready())
      throw jsi::JSError(rt, "Gesture Worklets require Reanimated");

    auto &h = it->second;
    validateManualActivation(rt, h, actionType);
    if (h.attachedViewTag != viewTag &&
        (h.state == GestureState::Began || h.state == GestureState::Active)) {
      cancelOrFailHandler(h, h.state == GestureState::Active ? GestureState::Cancelled
                                                             : GestureState::Failed,
                          h.lastSurfaceX, h.lastSurfaceY, currentTimeNs());
      resolveWaitingHandlers();
    }
    h.attachedViewTag = viewTag;
    h.actionType = actionType;
    flushOutbox(rt);
  }

  void setGestureHandlerConfig(jsi::Runtime &rt, int32_t handlerTag, const jsi::Object &config,
                               bool resetFirst) {
    auto it = handlers_.find(handlerTag);
    if (it == handlers_.end())
      throw jsi::JSError(rt, "Unknown gesture handlerTag");
    applyConfig(rt, it->second, config, resetFirst);
    flushOutbox(rt);
  }

  const std::shared_ptr<GestureBindings> bindings = std::make_shared<GestureBindings>();

  void applyBoundConfig(jsi::Runtime &rt, int32_t tag, uint64_t version, const folly::dynamic &config) {
    auto it = handlers_.find(tag);
    if (it == handlers_.end() || it->second.configVersion > version)
      return;
    try {
      applyConfig(rt, it->second, jsi::valueFromDynamic(rt, config).asObject(rt), false);
    } catch (const jsi::JSError &) {
      std::fprintf(stderr, "Gesture binding rejected: invalid or unsupported configuration\n");
      return;
    }
    flushOutbox(rt);
  }

  void configureRelations(jsi::Runtime &rt, int32_t handlerTag, const jsi::Object &relations) {
    requireMutable(rt);
    auto it = handlers_.find(handlerTag);
    if (it == handlers_.end())
      throw jsi::JSError(rt, "Unknown gesture handlerTag");
    auto parseList = [&](const char *key) -> std::vector<int32_t> {
      std::vector<int32_t> result;
      auto val = relations.getProperty(rt, key);
      if (val.isUndefined() || val.isNull())
        return result;
      if (!val.isObject() || !val.asObject(rt).isArray(rt))
        throw jsi::JSError(rt, std::string("Expected array for relation ") + key);
      auto arr = val.asObject(rt).asArray(rt);
      const size_t n = arr.size(rt);
      if (n > kMaxRelationsPerList)
        throw jsi::JSError(rt, "Gesture relation list exceeds limit");
      result.reserve(n);
      for (size_t i = 0; i < n; ++i) {
        int32_t targetTag = 0;
        if (!readFiniteInt(rt, arr.getValueAtIndex(rt, i), targetTag) || targetTag <= 0)
          throw jsi::JSError(rt, "Invalid handlerTag in gesture relations");
        result.push_back(targetTag);
      }
      return result;
    };
    {
      ConfigRead guard(*this, rt);
      auto waitFor = parseList("waitFor");
      auto simultaneous = parseList("simultaneousHandlers");
      auto blocks = parseList("blocksHandlers");
      it->second.waitFor = std::move(waitFor);
      it->second.simultaneousHandlers = std::move(simultaneous);
      it->second.blocksHandlers = std::move(blocks);
    }
    resolveAndFlush(rt);
  }

  void dropGestureHandler(jsi::Runtime &rt, int32_t handlerTag) {
    requireMutable(rt);
    auto it = handlers_.find(handlerTag);
    if (it == handlers_.end())
      return;
    auto &h = it->second;
    const bool tracking = h.state == GestureState::Began || h.state == GestureState::Active;
    if (tracking)
      cancelOrFailHandler(h, h.state == GestureState::Active ? GestureState::Cancelled : GestureState::Failed,
                          h.lastSurfaceX, h.lastSurfaceY, currentTimeNs());
    handlers_.erase(it);
    std::erase(handlerOrder_, handlerTag);
    if (tracking)
      resolveAndFlush(rt);
  }

  void flushOperations(jsi::Runtime &rt) {
    requireMutable(rt);
    reconcileDetectors(rt);
    flushOutbox(rt);
  }

  void onMount(jsi::Runtime &rt, const ShadowViewMutation::List &mutations) {
    bool anyDeleted = false;
    for (const auto &change : mutations) {
      using M = ShadowViewMutation;
      const auto &view = (change.type == M::Remove || change.type == M::Delete)
                             ? change.oldChildShadowView
                             : change.newChildShadowView;

      if (change.type == M::Create || change.type == M::Update) {
        auto &mv = views_[view.tag];
        mv.tag = view.tag;
        mv.isRoot = (view.tag == 1 && view.componentHandle == RootShadowNode::Handle());
        mv.isModal = view.componentHandle == DesktopModalShadowNode::Handle();
        const auto &l = view.layoutMetrics;
        mv.x = l.frame.origin.x;
        mv.y = l.frame.origin.y;
        mv.width = l.frame.size.width;
        mv.height = l.frame.size.height;
        if (view.props && !mv.isRoot) {
          const auto &baseProps = static_cast<const BaseViewProps &>(*view.props);
          const auto matrix = baseProps.resolveTransform(l).matrix;
          mv.affine = {matrix[0], matrix[1], matrix[4], matrix[5], matrix[12], matrix[13]};
        } else {
          mv.affine = {1.f, 0.f, 0.f, 1.f, 0.f, 0.f};
        }
        if (view.componentHandle == ScrollViewShadowNode::Handle() && view.state) {
          const auto &scrollState =
              static_cast<const ScrollViewShadowNode::ConcreteState &>(*view.state).getData();
          mv.scrollX = scrollState.contentOffset.x;
          mv.scrollY = scrollState.contentOffset.y;
        }
        if (view.componentHandle == DesktopGestureDetector::Handle() && view.props) {
          const auto &detProps = static_cast<const GestureDetectorProps &>(*view.props);
          if (!detProps.virtualChildren.empty())
            throw std::runtime_error("RNGestureHandlerDetector virtualChildren are not supported");
          if (detProps.handlerTags.size() > kMaxDetectorHandlers)
            throw std::length_error("RNGestureHandlerDetector handlerTags exceed limit");
          auto &det = detectors_[view.tag];
          auto prevTags = std::move(det.handlerTags);
          det.viewTag = view.tag;
          det.moduleId = detProps.moduleId;
          det.handlerTags.assign(detProps.handlerTags.begin(), detProps.handlerTags.end());
          det.emitter = std::dynamic_pointer_cast<const GestureDetectorEventEmitter>(view.eventEmitter);

          for (int32_t oldTag : prevTags) {
            if (containsTag(det.handlerTags, oldTag))
              continue;
            if (auto hIt = handlers_.find(oldTag);
                hIt != handlers_.end() && hIt->second.actionType == GestureActionType::NativeDetector &&
                hIt->second.attachedViewTag == view.tag) {
              if (hIt->second.state == GestureState::Began || hIt->second.state == GestureState::Active) {
                cancelOrFailHandler(hIt->second,
                                    hIt->second.state == GestureState::Active ? GestureState::Cancelled
                                                                              : GestureState::Failed,
                                    hIt->second.lastSurfaceX, hIt->second.lastSurfaceY,
                                    currentTimeNs());
              }
              hIt->second.attachedViewTag = -1;
              hIt->second.actionType = GestureActionType::None;
              anyDeleted = true;
            }
          }
        }
      } else if (change.type == M::Insert) {
        auto &mv = views_[view.tag];
        mv.tag = view.tag;
        mv.parent = change.parentTag;
        if (auto parent = detectors_.find(change.parentTag); parent != detectors_.end())
          parent->second.children.insert(view.tag);
      } else if (change.type == M::Remove) {
        if (auto parent = detectors_.find(change.parentTag); parent != detectors_.end())
          parent->second.children.erase(view.tag);
        if (auto it = views_.find(view.tag); it != views_.end())
          it->second.parent = -1;
      } else if (change.type == M::Delete) {
        for (int32_t handlerTag : handlerOrder_) {
          auto hIt = handlers_.find(handlerTag);
          if (hIt == handlers_.end() || hIt->second.attachedViewTag != view.tag)
            continue;
          if (hIt->second.state == GestureState::Began || hIt->second.state == GestureState::Active) {
            cancelOrFailHandler(hIt->second,
                                hIt->second.state == GestureState::Active ? GestureState::Cancelled
                                                                          : GestureState::Failed,
                                hIt->second.lastSurfaceX, hIt->second.lastSurfaceY,
                                currentTimeNs());
          }
          if (hIt->second.actionType == GestureActionType::NativeDetector)
            hIt->second.actionType = GestureActionType::None;
          hIt->second.attachedViewTag = -1;
          anyDeleted = true;
        }
        if (pressedView_ == view.tag)
          pressedView_ = -1;
        detectors_.erase(view.tag);
        views_.erase(view.tag);
      }
    }

    reconcileDetectors(rt);
    if (anyDeleted)
      resolveWaitingHandlers();
    flushOutbox(rt);
  }

  void onScrollOffset(Tag scrollTag, float x, float y) {
    if (auto it = views_.find(scrollTag); it != views_.end()) {
      it->second.scrollX = std::isfinite(x) ? x : 0.f;
      it->second.scrollY = std::isfinite(y) ? y : 0.f;
    }
  }

  std::vector<Tag> hitPath(Tag target) const {
    std::vector<Tag> path;
    if (target <= 0 || !views_.contains(target))
      return path;
    std::unordered_set<Tag> visited;
    Tag cur = target;
    while (cur > 0 && path.size() < kMaxHitAncestors) {
      auto it = views_.find(cur);
      if (it == views_.end() || it->second.isModal || !visited.insert(cur).second)
        break;
      path.push_back(cur);
      if (it->second.isRoot || it->second.parent <= 0)
        break;
      cur = it->second.parent;
    }
    return path;
  }

  bool onPointerDown(jsi::Runtime &rt, const GesturePointerEvent &event,
                     std::span<const Tag> hitAncestors) {
    if (!std::isfinite(event.surfaceX) || !std::isfinite(event.surfaceY))
      return false;
    tick(rt, event.timeNs);

    const size_t ancestorLimit = std::min(hitAncestors.size(), kMaxHitAncestors);
    std::unordered_set<Tag> ancestorSet;
    ancestorSet.reserve(ancestorLimit);
    for (size_t i = 0; i < ancestorLimit; ++i)
      ancestorSet.insert(hitAncestors[i]);

    for (int32_t tag : handlerOrder_) {
      auto it = handlers_.find(tag);
      if (it == handlers_.end())
        continue;
      auto &h = it->second;
      if (h.kind == Kind::Tap && h.awaitingNextTap && h.state == GestureState::Began) {
        if (!ancestorSet.contains(h.attachedViewTag) || (h.mouseButtonMask & event.buttonMask) == 0) {
          cancelOrFailHandler(h, GestureState::Failed, event.surfaceX, event.surfaceY, event.timeNs);
          continue;
        }
        auto [lx, ly] = surfaceToLocal(h, event.surfaceX, event.surfaceY);
        if (!pointInsideHandlerView(h, lx, ly)) {
          cancelOrFailHandler(h, GestureState::Failed, event.surfaceX, event.surfaceY, event.timeNs);
        }
      }
    }

    resolveWaitingHandlers();
    bool anyTracking = false;
    bool immediate = false;
    for (size_t i = 0; i < ancestorLimit; ++i) {
      const Tag ancestorTag = hitAncestors[i];
      for (int32_t handlerTag : handlerOrder_) {
        auto it = handlers_.find(handlerTag);
        if (it == handlers_.end())
          continue;
        auto &h = it->second;
        if (!h.enabled || h.attachedViewTag != ancestorTag || h.actionType == GestureActionType::None)
          continue;
        if ((h.mouseButtonMask & event.buttonMask) == 0)
          continue;

        auto [lx, ly] = surfaceToLocal(h, event.surfaceX, event.surfaceY);
        if (!pointInsideHandlerView(h, lx, ly))
          continue;

        if (h.kind == Kind::Tap && h.awaitingNextTap && h.state == GestureState::Began) {
          h.awaitingNextTap = false;
          h.trackingPointer = true;
          h.activePointerId = event.pointerId;
          h.hitDepth = i;
          h.pointerType = event.pointerType;
          h.downTimeNs = event.timeNs;
          h.startSurfaceX = event.surfaceX;
          h.startSurfaceY = event.surfaceY;
          h.lastSurfaceX = event.surfaceX;
          h.lastSurfaceY = event.surfaceY;
          h.lastLocalX = lx;
          h.lastLocalY = ly;
          enqueueTouch(h, GestureTouchEventType::TouchesDown);
          anyTracking = true;
          continue;
        }

        if (h.state != GestureState::Undetermined)
          continue;

        h.trackingPointer = true;
        h.activePointerId = event.pointerId;
        h.hitDepth = i;
        h.pointerType = event.pointerType;
        h.downTimeNs = event.timeNs;
        h.startSurfaceX = event.surfaceX;
        h.startSurfaceY = event.surfaceY;
        h.lastSurfaceX = event.surfaceX;
        h.lastSurfaceY = event.surfaceY;
        h.lastLocalX = lx;
        h.lastLocalY = ly;
        h.lastEventTimeNs = event.timeNs;
        immediate |= h.kind == Kind::LongPress && h.minDurationMs == 0;
        h.tapsCompleted = 0;
        h.awaitingNextTap = false;
        h.awaitingWaitFor = false;
        h.pendingDiscreteEnd = false;
        h.velocity.clear();
        if (h.kind == Kind::Pan)
          h.velocity.add(event.surfaceX, event.surfaceY, event.timeNs);

        h.state = GestureState::Began;
        enqueueStateChange(h, GestureState::Began, GestureState::Undetermined, 1);
        enqueueTouch(h, GestureTouchEventType::TouchesDown);
        anyTracking = true;
      }
    }

    flushOutbox(rt);
    if (immediate)
      tick(rt, event.timeNs);
    return anyTracking;
  }

  bool dispatchTouch(jsi::Runtime &rt, Handler &h, GestureTouchEventType type) {
    const int32_t tag = h.tag;
    enqueueTouch(h, type);
    if (!h.needsPointerData || !routesToUI(h, h.actionType))
      return true;
    flushOutbox(rt);
    auto it = handlers_.find(tag);
    return it != handlers_.end() && it->second.trackingPointer;
  }

  bool onPointerMove(jsi::Runtime &rt, const GesturePointerEvent &event) {
    if (!std::isfinite(event.surfaceX) || !std::isfinite(event.surfaceY))
      return false;
    tick(rt, event.timeNs);

    bool handled = false;
    for (int32_t handlerTag : prioritizedHandlerTags()) {
      auto it = handlers_.find(handlerTag);
      if (it == handlers_.end())
        continue;
      auto &h = it->second;
      if (!h.trackingPointer || h.activePointerId != event.pointerId)
        continue;
      handled = true;

      auto [lx, ly] = surfaceToLocal(h, event.surfaceX, event.surfaceY);
      h.lastSurfaceX = event.surfaceX;
      h.lastSurfaceY = event.surfaceY;
      h.lastLocalX = lx;
      h.lastLocalY = ly;
      h.lastEventTimeNs = event.timeNs;

      if (h.kind == Kind::Tap) {
        if (h.state == GestureState::Began) {
          if (!dispatchTouch(rt, h, GestureTouchEventType::TouchesMove))
            continue;
          if (tapViolatesBounds(h, event.surfaceX, event.surfaceY, lx, ly, event.timeNs))
            cancelOrFailHandler(h, GestureState::Failed, event.surfaceX, event.surfaceY, event.timeNs);
        }
        continue;
      }

      if (h.kind == Kind::LongPress) {
        const double dx = event.surfaceX - h.startSurfaceX;
        const double dy = event.surfaceY - h.startSurfaceY;
        const double maxDist = h.maxDist.value_or(kDefaultLongPressMaxDist);
        const bool violated = (h.shouldCancelWhenOutside && !pointInsideHandlerView(h, lx, ly)) ||
                              (dx * dx + dy * dy) > maxDist * maxDist;
        if (!dispatchTouch(rt, h, GestureTouchEventType::TouchesMove))
          continue;
        if (h.state == GestureState::Began) {
          if (violated)
            cancelOrFailHandler(h, GestureState::Failed, event.surfaceX, event.surfaceY, event.timeNs);
        } else if (h.state == GestureState::Active) {
          if (violated) {
            cancelOrFailHandler(h, GestureState::Cancelled, event.surfaceX, event.surfaceY,
                                event.timeNs);
          } else {
            enqueueUpdate(h, 1, 0.0, 0.0);
          }
        }
        continue;
      }

      h.velocity.add(event.surfaceX, event.surfaceY, event.timeNs);
      const double dx = event.surfaceX - h.startSurfaceX;
      const double dy = event.surfaceY - h.startSurfaceY;

      if (h.shouldCancelWhenOutside && !pointInsideHandlerView(h, lx, ly)) {
        const auto terminal =
            h.state == GestureState::Active ? GestureState::Cancelled : GestureState::Failed;
        cancelOrFailHandler(h, terminal, event.surfaceX, event.surfaceY, event.timeNs);
        continue;
      }

      const auto beforeTouch = h.state;
      if (!dispatchTouch(rt, h, GestureTouchEventType::TouchesMove) || h.state != beforeTouch)
        continue;
      if (h.state == GestureState::Began) {
        if (panShouldFail(h, dx, dy)) {
          cancelOrFailHandler(h, GestureState::Failed, event.surfaceX, event.surfaceY, event.timeNs);
        } else if (!h.manualActivation && panShouldActivate(h, dx, dy, h.velocity.vx, h.velocity.vy)) {
          if (isBlockedByActiveCompetitor(h)) {
            cancelOrFailHandler(h, GestureState::Failed, event.surfaceX, event.surfaceY, event.timeNs);
          } else if (isBlockedByWaitFor(h)) {
            h.awaitingWaitFor = true;
            h.pendingDiscreteEnd = false;
          } else {
            activateHandler(h, false, h.velocity.vx, h.velocity.vy);
          }
        }
      } else if (h.state == GestureState::Active) {
        enqueueUpdate(h, 1, h.velocity.vx, h.velocity.vy);
      }
    }

    resolveAndFlush(rt);
    return handled;
  }

  bool onPointerUp(jsi::Runtime &rt, const GesturePointerEvent &event) {
    if (!std::isfinite(event.surfaceX) || !std::isfinite(event.surfaceY))
      return false;
    tick(rt, event.timeNs);

    bool handled = false;
    for (int32_t handlerTag : prioritizedHandlerTags()) {
      auto it = handlers_.find(handlerTag);
      if (it == handlers_.end())
        continue;
      auto &h = it->second;
      if (!h.trackingPointer || h.activePointerId != event.pointerId)
        continue;
      handled = true;

      auto [lx, ly] = surfaceToLocal(h, event.surfaceX, event.surfaceY);
      h.lastSurfaceX = event.surfaceX;
      h.lastSurfaceY = event.surfaceY;
      h.lastLocalX = lx;
      h.lastLocalY = ly;
      h.lastEventTimeNs = event.timeNs;
      if (!dispatchTouch(rt, h, GestureTouchEventType::TouchesUp))
        continue;

      if (h.kind == Kind::Tap) {
        if (h.state != GestureState::Began) {
          h.resetTracking();
          continue;
        }
        if (tapViolatesBounds(h, event.surfaceX, event.surfaceY, lx, ly, event.timeNs)) {
          cancelOrFailHandler(h, GestureState::Failed, event.surfaceX, event.surfaceY, event.timeNs);
          continue;
        }
        ++h.tapsCompleted;
        if (h.tapsCompleted >= h.numberOfTaps) {
          if (isBlockedByActiveCompetitor(h)) {
            cancelOrFailHandler(h, GestureState::Failed, event.surfaceX, event.surfaceY, event.timeNs);
          } else if (isBlockedByWaitFor(h)) {
            h.trackingPointer = false;
            h.awaitingWaitFor = true;
            h.pendingDiscreteEnd = true;
          } else {
            activateHandler(h, true, 0.0, 0.0);
          }
        } else {
          h.trackingPointer = false;
          h.awaitingNextTap = true;
          h.lastUpTimeNs = event.timeNs;
        }
        continue;
      }

      if (h.state == GestureState::Active) {
        auto [vx, vy] = h.velocity.releaseVelocity(event.timeNs);
        h.state = GestureState::End;
        enqueueStateChange(h, GestureState::End, GestureState::Active, 1, vx, vy);
        h.resetTracking();
      } else if (h.state == GestureState::Began) {
        cancelOrFailHandler(h, GestureState::Failed, event.surfaceX, event.surfaceY, event.timeNs);
      } else {
        h.resetTracking();
      }
    }

    resolveAndFlush(rt);
    return handled;
  }

  bool onPointerCancel(jsi::Runtime &rt, const GesturePointerEvent &event) {
    clockNs_ = event.timeNs;
    bool handled = false;
    const bool hasCoords = std::isfinite(event.surfaceX) && std::isfinite(event.surfaceY);
    for (int32_t handlerTag : handlerOrder_) {
      auto it = handlers_.find(handlerTag);
      if (it == handlers_.end())
        continue;
      auto &h = it->second;
      if (!h.trackingPointer && !h.awaitingNextTap && !h.awaitingWaitFor)
        continue;
      if (h.trackingPointer && h.activePointerId != event.pointerId)
        continue;
      handled = true;

      const double sx = hasCoords ? static_cast<double>(event.surfaceX) : h.lastSurfaceX;
      const double sy = hasCoords ? static_cast<double>(event.surfaceY) : h.lastSurfaceY;
      cancelOrFailHandler(h, GestureState::Cancelled, sx, sy, event.timeNs);
    }
    resolveAndFlush(rt);
    return handled;
  }

  bool handlePointer(jsi::Runtime &rt, const GesturePointerEvent &event,
                     std::span<const Tag> hitAncestors = {}) {
    if (event.pointerId != 0)
      return false;
    switch (event.phase) {
    case GesturePointerPhase::Down:
      pressedView_ = hitAncestors.empty() ? -1 : hitAncestors.front();
      return onPointerDown(rt, event, hitAncestors);
    case GesturePointerPhase::Move:
      return onPointerMove(rt, event);
    case GesturePointerPhase::Up:
      return std::exchange(pressedView_, -1) > 0 ? onPointerUp(rt, event) : onPointerCancel(rt, event);
    case GesturePointerPhase::Cancel:
      pressedView_ = -1;
      return onPointerCancel(rt, event);
    }
    return false;
  }

  void tick(jsi::Runtime &rt, uint64_t nowNs) {
    clockNs_ = nowNs;
    expireTimeoutsInternal(nowNs);
    flushOutbox(rt);
  }

  bool hasActiveGesture() const {
    for (const auto &[_, h] : handlers_)
      if (h.trackingPointer && h.state == GestureState::Active) return true;
    return false;
  }

  bool hasPendingTimers() const {
    for (const auto &[_, h] : handlers_) {
      if (h.state != GestureState::Began)
        continue;
      if (h.kind == Kind::Tap && (h.trackingPointer || h.awaitingNextTap))
        return true;
      if (h.kind == Kind::LongPress && h.trackingPointer && !h.awaitingWaitFor)
        return true;
    }
    return false;
  }

  void reset(jsi::Runtime &) {
    outbox_.clear();
    clockNs_ = 0;
    pressedView_ = -1;
    detectors_.clear();
    views_.clear();
    handlers_.clear();
    handlerOrder_.clear();
  }

  void detach(jsi::Runtime &rt) {
    bindings->ui = nullptr;
    reset(rt);
    if (runtimeBindingsInstalled_) {
      runtimeBindingsInstalled_ = false;
      auto reflectVal = rt.global().getProperty(rt, "Reflect");
      if (reflectVal.isObject()) {
        auto reflect = reflectVal.asObject(rt);
        auto delVal = reflect.getProperty(rt, "deleteProperty");
        if (delVal.isObject() && delVal.asObject(rt).isFunction(rt)) {
          delVal.asObject(rt).asFunction(rt).call(
              rt, rt.global(), jsi::String::createFromAscii(rt, "_isViewFlatteningDisabled"));
        }
      }
    }
  }
};

class DesktopGestureModule final : public TurboModule, public std::enable_shared_from_this<DesktopGestureModule> {
  std::shared_ptr<DesktopGestures> gestures_;
  jsi::Runtime &owner_;
  const std::thread::id thread_ = std::this_thread::get_id();

  static folly::dynamic boundConfig(jsi::Runtime &rt, const jsi::Object &config) {
    auto keys = config.getPropertyNames(rt);
    const auto count = keys.size(rt);
    if (count == 0 || count > 2)
      throw jsi::JSError(rt, "Invalid gesture binding size");
    folly::dynamic result = folly::dynamic::object();
    for (size_t i = 0; i < count; ++i) {
      auto key = keys.getValueAtIndex(rt, i).asString(rt).utf8(rt);
      if (key.empty() || key.size() > 64 || !std::all_of(key.begin(), key.end(), [](char c) {
            return ('a' <= c && c <= 'z') || ('A' <= c && c <= 'Z');
          }))
        throw jsi::JSError(rt, "Invalid gesture binding name");
      auto value = config.getProperty(rt, key.c_str());
      if (value.isUndefined() || key == "activeCursor")
        continue;
      if (value.isBool() || value.isNumber() || value.isNull()) {
        result[key] = jsi::dynamicFromValue(rt, value);
      } else if (key == "hitSlop" && value.isObject() && value.asObject(rt).isArray(rt)) {
        auto slots = value.asObject(rt).asArray(rt);
        if (slots.size(rt) != 6)
          throw jsi::JSError(rt, "Invalid gesture hitSlop binding");
        auto edges = folly::dynamic::array();
        for (size_t j = 0; j < 6; ++j) {
          auto edge = slots.getValueAtIndex(rt, j);
          if (!edge.isNumber() && !edge.isNull() && !edge.isUndefined())
            throw jsi::JSError(rt, "Invalid gesture hitSlop edge");
          edges.push_back(jsi::dynamicFromValue(rt, edge));
        }
        result[key] = std::move(edges);
      } else {
        throw jsi::JSError(rt, "Unsupported gesture binding value");
      }
    }
    return result;
  }

  jsi::Value create(jsi::Runtime &owner, const jsi::PropNameID &key) override {
    if (&owner != &owner_ || std::this_thread::get_id() != thread_)
      throw jsi::JSError(owner, "Gesture module lookup requires the RN runtime");
    const auto name = key.utf8(owner);
    const auto method = methodMap_.find(name);
    if (method == methodMap_.end())
      return jsi::Value::undefined();
    const auto meta = method->second;
    return jsi::Function::createFromHostFunction(
        owner, key, meta.argCount,
        [weak = weak_from_this(), main = &owner_, thread = thread_, meta,
         update = name == "updateGestureHandlerConfig", flush = name == "flushOperations",
         bindings = gestures_->bindings, queue = std::weak_ptr<CallInvoker>(jsInvoker_)](
            jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) {
          if (&rt == main && std::this_thread::get_id() == thread) {
            auto self = weak.lock();
            if (!self)
              throw jsi::JSError(rt, "Gesture module detached");
            return meta.invoker(rt, *self, args, count);
          }
          if (&rt != bindings->ui.load() || (flush ? count != 0 : !update || count != 2 || !args[1].isObject()))
            throw jsi::JSError(rt, "Expected a gesture binding update on the UI runtime");
          auto js = queue.lock();
          if (!js)
            throw jsi::JSError(rt, "Gesture queue detached");
          const auto tag = flush ? 0 : requireInt32(rt, args, count, 0, "handlerTag");
          const auto version = bindings->version.load();
          auto config = flush ? folly::dynamic(nullptr) : boundConfig(rt, args[1].asObject(rt));
          if (!flush && config.empty())
            return jsi::Value::undefined();
          if (bindings->pending.fetch_add(1) >= 1024) {
            --bindings->pending;
            throw jsi::JSError(rt, "Gesture binding queue full");
          }
          js->invokeAsync([weak, bindings, tag, version, config = std::move(config)](jsi::Runtime &owner) {
            --bindings->pending;
            if (auto self = weak.lock()) {
              if (config.isNull())
                self->gestures_->flushOperations(owner);
              else
                self->gestures_->applyBoundConfig(owner, tag, version, config);
            }
          });
          return jsi::Value::undefined();
        });
  }

  static int32_t requireInt32(jsi::Runtime &rt, const jsi::Value *args, size_t count, size_t idx,
                              const char *label) {
    if (idx >= count || !args[idx].isNumber())
      throw jsi::JSError(rt, std::string("Expected numeric ") + label);
    const double d = args[idx].getNumber();
    if (!std::isfinite(d) || std::trunc(d) != d || d < std::numeric_limits<int32_t>::min() ||
        d > std::numeric_limits<int32_t>::max())
      throw jsi::JSError(rt, std::string("Invalid integer ") + label);
    return static_cast<int32_t>(d);
  }

public:
  static constexpr const char *kModuleName = "RNGestureHandlerModule";

  DesktopGestureModule(jsi::Runtime &owner, std::shared_ptr<CallInvoker> js, std::shared_ptr<DesktopGestures> gestures)
      : TurboModule(kModuleName, std::move(js)), gestures_(std::move(gestures)), owner_(owner) {
    methodMap_["createGestureHandler"] = {
        3, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t count) {
          if (count != 3 || !args[0].isString() || !args[2].isObject())
            throw jsi::JSError(rt, "createGestureHandler expects (handlerName, handlerTag, config)");
          auto &self = static_cast<DesktopGestureModule &>(m);
          self.gestures_->installRuntimeBindings(rt);
          const auto name = args[0].asString(rt).utf8(rt);
          const int32_t tag = requireInt32(rt, args, count, 1, "handlerTag");
          self.gestures_->createGestureHandler(rt, name, tag, args[2].asObject(rt));
          return jsi::Value::undefined();
        }};
    methodMap_["attachGestureHandler"] = {
        3, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t count) {
          if (count != 3)
            throw jsi::JSError(rt, "attachGestureHandler expects (handlerTag, viewTag, actionType)");
          auto &self = static_cast<DesktopGestureModule &>(m);
          self.gestures_->installRuntimeBindings(rt);
          const int32_t handlerTag = requireInt32(rt, args, count, 0, "handlerTag");
          const Tag viewTag = static_cast<Tag>(requireInt32(rt, args, count, 1, "viewTag"));
          const int32_t actionType = requireInt32(rt, args, count, 2, "actionType");
          self.gestures_->attachGestureHandler(rt, handlerTag, viewTag, actionType);
          return jsi::Value::undefined();
        }};
    methodMap_["setGestureHandlerConfig"] = {
        2, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t count) {
          if (count != 2 || !args[1].isObject())
            throw jsi::JSError(rt, "setGestureHandlerConfig expects (handlerTag, config)");
          auto &self = static_cast<DesktopGestureModule &>(m);
          const int32_t handlerTag = requireInt32(rt, args, count, 0, "handlerTag");
          self.gestures_->setGestureHandlerConfig(rt, handlerTag, args[1].asObject(rt), true);
          return jsi::Value::undefined();
        }};
    methodMap_["updateGestureHandlerConfig"] = {
        2, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t count) {
          if (count != 2 || !args[1].isObject())
            throw jsi::JSError(rt, "updateGestureHandlerConfig expects (handlerTag, config)");
          auto &self = static_cast<DesktopGestureModule &>(m);
          const int32_t handlerTag = requireInt32(rt, args, count, 0, "handlerTag");
          self.gestures_->setGestureHandlerConfig(rt, handlerTag, args[1].asObject(rt), false);
          return jsi::Value::undefined();
        }};
    methodMap_["configureRelations"] = {
        2, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t count) {
          if (count != 2 || !args[1].isObject())
            throw jsi::JSError(rt, "configureRelations expects (handlerTag, relations)");
          auto &self = static_cast<DesktopGestureModule &>(m);
          const int32_t handlerTag = requireInt32(rt, args, count, 0, "handlerTag");
          self.gestures_->configureRelations(rt, handlerTag, args[1].asObject(rt));
          return jsi::Value::undefined();
        }};
    methodMap_["dropGestureHandler"] = {
        1, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *args, size_t count) {
          if (count != 1)
            throw jsi::JSError(rt, "dropGestureHandler expects (handlerTag)");
          auto &self = static_cast<DesktopGestureModule &>(m);
          const int32_t handlerTag = requireInt32(rt, args, count, 0, "handlerTag");
          self.gestures_->dropGestureHandler(rt, handlerTag);
          return jsi::Value::undefined();
        }};
    methodMap_["flushOperations"] = {
        0, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *, size_t) {
          static_cast<DesktopGestureModule &>(m).gestures_->flushOperations(rt);
          return jsi::Value::undefined();
        }};
    methodMap_["installUIRuntimeBindings"] = {
        0, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *, size_t) {
          auto &gestures = *static_cast<DesktopGestureModule &>(m).gestures_;
          gestures.installRuntimeBindings(rt);
          auto *ui = desktop_gesture_bindings(rt);
          if (ui)
            gestures.bindings->ui = ui;
          return jsi::Value(ui != nullptr);
        }};
    methodMap_["getModuleId"] = {
        0, [](jsi::Runtime &rt, TurboModule &m, const jsi::Value *, size_t) {
          auto &self = static_cast<DesktopGestureModule &>(m);
          self.gestures_->installRuntimeBindings(rt);
          return jsi::Value(self.gestures_->moduleId());
        }};
  }
};

} // namespace facebook::react
