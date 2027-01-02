#pragma once

#include <algorithm>
#include <array>
#include <atomic>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>
#include <react/renderer/components/view/ViewComponentDescriptor.h>
#include <react/renderer/components/view/ViewEventEmitter.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>
#include <react/renderer/core/propsConversions.h>
#include <react/renderer/graphics/RectangleEdges.h>
#include <string>
#include <unordered_map>

namespace facebook::react {

inline constexpr char safeAreaStateKey[] = "UnikitSafeAreaInsets";

struct DesktopSafeAreaState {
  std::atomic<float> top{0.f};
  std::atomic<float> right{0.f};
  std::atomic<float> bottom{0.f};
  std::atomic<float> left{0.f};
  void set(float t, float r, float b, float l) {
    top.store(t, std::memory_order_relaxed);
    right.store(r, std::memory_order_relaxed);
    bottom.store(b, std::memory_order_relaxed);
    left.store(l, std::memory_order_relaxed);
  }
  EdgeInsets get() const {
    return {left.load(std::memory_order_relaxed), top.load(std::memory_order_relaxed),
            right.load(std::memory_order_relaxed), bottom.load(std::memory_order_relaxed)};
  }
};

struct SafeAreaEdges {
  std::string top{"additive"}, right{"additive"}, bottom{"additive"}, left{"additive"};
};

inline void fromRawValue(const PropsParserContext &, const RawValue &value, SafeAreaEdges &result) {
  result = {};
  if (!value.hasValue() || !value.hasType<std::unordered_map<std::string, RawValue>>())
    return;
  const auto map = static_cast<std::unordered_map<std::string, RawValue>>(value);
  auto read = [&](const char *key, std::string &out) {
    auto it = map.find(key);
    if (it == map.end() || !it->second.hasType<std::string>())
      return;
    auto mode = static_cast<std::string>(it->second);
    if (mode == "additive" || mode == "maximum" || mode == "off")
      out = std::move(mode);
  };
  read("top", result.top);
  read("right", result.right);
  read("bottom", result.bottom);
  read("left", result.left);
}

class SafeAreaViewProps : public ViewProps {
public:
  std::string mode{"padding"};
  SafeAreaEdges edges;

  SafeAreaViewProps() = default;
  SafeAreaViewProps(const PropsParserContext &context, const SafeAreaViewProps &source, const RawProps &raw)
      : ViewProps(context, source, raw),
        mode(convertRawProp(context, raw, "mode", source.mode, std::string{"padding"})),
        edges(convertRawProp(context, raw, "edges", source.edges, SafeAreaEdges{})) {}
};

inline constexpr char systemSafeViewName[] = "SafeAreaView";

template <const char *Name>
class DesktopSafeAreaShadowNode final
    : public ConcreteViewShadowNode<Name, SafeAreaViewProps, ViewEventEmitter> {
  using Base = ConcreteViewShadowNode<Name, SafeAreaViewProps, ViewEventEmitter>;

public:
  using Base::Base;

  void adjustSafeArea(const EdgeInsets &insets) const {
    const auto &props = this->getConcreteProps();
    const bool margin = props.mode == "margin";
    const auto &style = props.yogaStyle;
    auto value = [&](yoga::Edge edge, yoga::Edge axis, yoga::Edge all) {
      auto chosen = margin ? style.margin(edge) : style.padding(edge);
      if (!chosen.isDefined())
        chosen = margin ? style.margin(axis) : style.padding(axis);
      if (!chosen.isDefined())
        chosen = margin ? style.margin(all) : style.padding(all);
      return chosen.isDefined() ? chosen.value().unwrapOrDefault(0.f) : 0.f;
    };
    auto edge = [](const std::string &mode, float inset, float base) {
      if (mode == "off")
        return base;
      if (mode == "maximum")
        return std::max(inset, base);
      return inset + base;
    };
    const auto top = edge(props.edges.top, insets.top, value(yoga::Edge::Top, yoga::Edge::Vertical, yoga::Edge::All));
    const auto right = edge(props.edges.right, insets.right, value(yoga::Edge::Right, yoga::Edge::Horizontal, yoga::Edge::All));
    const auto bottom = edge(props.edges.bottom, insets.bottom, value(yoga::Edge::Bottom, yoga::Edge::Vertical, yoga::Edge::All));
    const auto left = edge(props.edges.left, insets.left, value(yoga::Edge::Left, yoga::Edge::Horizontal, yoga::Edge::All));
    auto next = this->yogaNode_.style();
    const auto topLength = yoga::StyleLength::points(top);
    const auto rightLength = yoga::StyleLength::points(right);
    const auto bottomLength = yoga::StyleLength::points(bottom);
    const auto leftLength = yoga::StyleLength::points(left);
    if (margin) {
      next.setMargin(yoga::Edge::Top, topLength);
      next.setMargin(yoga::Edge::Right, rightLength);
      next.setMargin(yoga::Edge::Bottom, bottomLength);
      next.setMargin(yoga::Edge::Left, leftLength);
    } else {
      next.setPadding(yoga::Edge::Top, topLength);
      next.setPadding(yoga::Edge::Right, rightLength);
      next.setPadding(yoga::Edge::Bottom, bottomLength);
      next.setPadding(yoga::Edge::Left, leftLength);
    }
    if (!(next == this->yogaNode_.style())) {
      this->yogaNode_.setStyle(next);
      this->yogaNode_.setDirty(true);
    }
  }
};

inline constexpr char safeViewName[] = "RNCSafeAreaView";
using DesktopSafeView = DesktopSafeAreaShadowNode<safeViewName>;
using DesktopSystemSafeView = DesktopSafeAreaShadowNode<systemSafeViewName>;

template <typename ShadowNodeT>
class DesktopSafeAreaDescriptor final : public ConcreteComponentDescriptor<ShadowNodeT> {
public:
  using ConcreteComponentDescriptor<ShadowNodeT>::ConcreteComponentDescriptor;

  void adopt(ShadowNode &shadowNode) const override {
    auto &safe = static_cast<ShadowNodeT &>(shadowNode);
    EdgeInsets insets{};
    if (auto state = this->contextContainer_->template find<std::shared_ptr<DesktopSafeAreaState>>(safeAreaStateKey)) {
      if (*state)
        insets = (*state)->get();
    }
    safe.adjustSafeArea(insets);
    ConcreteComponentDescriptor<ShadowNodeT>::adopt(shadowNode);
  }
};

using DesktopSafeViewDescriptor = DesktopSafeAreaDescriptor<DesktopSafeView>;
using DesktopSystemSafeViewDescriptor = DesktopSafeAreaDescriptor<DesktopSystemSafeView>;

} // namespace facebook::react
