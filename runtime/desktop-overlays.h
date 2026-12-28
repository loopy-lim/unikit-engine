#pragma once
#include <atomic>
#include <cstdio>
#include <memory>
#include <mutex>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>
#include <react/renderer/components/view/ViewComponentDescriptor.h>
#include <react/renderer/components/view/ViewEventEmitter.h>
#include <react/renderer/components/view/ViewProps.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>
#include <react/renderer/core/propsConversions.h>
#include <string>
#include <unordered_map>
#include <vector>

namespace facebook::react {

inline constexpr char modalHostViewName[] = "ModalHostView";
inline constexpr char contextMenuName[] = "ContextMenu";

struct DesktopModalViewport {
  static constexpr const char *kKey = "DesktopModalViewport";
  std::atomic<Float> width{800};
  std::atomic<Float> height{600};

  DesktopModalViewport() = default;
  explicit DesktopModalViewport(Size initial)
      : width(initial.width), height(initial.height) {}

  Size current() const {
    return {width.load(std::memory_order_relaxed),
            height.load(std::memory_order_relaxed)};
  }

  void set(Size next) {
    width.store(next.width, std::memory_order_relaxed);
    height.store(next.height, std::memory_order_relaxed);
  }
};

class DesktopModalProps final : public ViewProps {
public:
  bool visible{false};
  bool transparent{false};

  DesktopModalProps() = default;
  DesktopModalProps(const PropsParserContext &context,
                    const DesktopModalProps &source, const RawProps &raw)
      : ViewProps(context, source, raw),
        visible(convertRawProp(context, raw, "visible", source.visible, false)),
        transparent(convertRawProp(context, raw, "transparent",
                                   source.transparent, false)) {}
};

class DesktopModalEventEmitter : public ViewEventEmitter {
public:
  using ViewEventEmitter::ViewEventEmitter;

  void onShow() const {
    dispatchEvent("show", [](jsi::Runtime &rt) { return jsi::Object(rt); });
  }

  void onRequestClose() const {
    dispatchEvent("requestClose",
                  [](jsi::Runtime &rt) { return jsi::Object(rt); });
  }

  void onDismiss() const {
    dispatchEvent("dismiss", [](jsi::Runtime &rt) { return jsi::Object(rt); });
  }
};

class DesktopModalState final {
public:
  using Shared = std::shared_ptr<const DesktopModalState>;

  Size screenSize{800, 600};

  DesktopModalState() = default;
  explicit DesktopModalState(Size size) : screenSize(size) {}
};

class DesktopModalShadowNode final
    : public ConcreteViewShadowNode<modalHostViewName, DesktopModalProps,
                                    DesktopModalEventEmitter,
                                    DesktopModalState> {
public:
  using ConcreteViewShadowNode::ConcreteViewShadowNode;

  static constexpr ShadowNodeTraits BaseTraits() {
    auto traits = ConcreteViewShadowNode::BaseTraits();
    traits.set(ShadowNodeTraits::Trait::RootNodeKind);
    traits.set(ShadowNodeTraits::Trait::Unstable_uncullableView);
    return traits;
  }

  void setModalOriginZero() const {
    ensureUnsealed();
    auto style = yogaNode_.style();
    style.setPosition(yoga::Edge::Left, yoga::StyleLength::points(0));
    style.setPosition(yoga::Edge::Top, yoga::StyleLength::points(0));
    yogaNode_.setStyle(style);
    yogaNode_.setDirty(true);
  }
};

class DesktopModalComponentDescriptor final
    : public ConcreteComponentDescriptor<DesktopModalShadowNode> {
public:
  using ConcreteComponentDescriptor::ConcreteComponentDescriptor;

  State::Shared
  createInitialState(const Props::Shared & /*props*/,
                     const ShadowNodeFamily::Shared &family) const override {
    Size size{800, 600};
    if (auto viewport =
            contextContainer_->find<std::shared_ptr<DesktopModalViewport>>(
                DesktopModalViewport::kKey)) {
      if (*viewport)
        size = (*viewport)->current();
    }
    return std::make_shared<DesktopModalShadowNode::ConcreteState>(
        std::make_shared<const DesktopModalState>(size), family);
  }

  void adopt(ShadowNode &shadowNode) const override {
    auto &modalNode = static_cast<DesktopModalShadowNode &>(shadowNode);
    const auto &stateData =
        static_cast<const DesktopModalShadowNode::ConcreteState &>(
            *shadowNode.getState())
            .getData();
    modalNode.setSize(stateData.screenSize);
    modalNode.setPositionType(YGPositionTypeAbsolute);
    modalNode.setModalOriginZero();
    ConcreteComponentDescriptor::adopt(shadowNode);
  }
};

inline void desktopModalResizeStates(
    Size next,
    const std::unordered_map<Tag, DesktopModalShadowNode::ConcreteState::Shared>
        &states) {
  for (const auto &[_, state] : states) {
    if (!state)
      continue;
    state->updateState([next](const DesktopModalState &previous)
                           -> StateData::Shared {
      if (previous.screenSize == next)
        return nullptr;
      return std::make_shared<const DesktopModalState>(next);
    });
  }
}

struct ContextMenuAction {
  std::string title{};
  bool disabled{false};
  bool destructive{false};
  std::vector<ContextMenuAction> children;

  bool operator==(const ContextMenuAction &) const = default;

  void append(std::string &bytes) const {
    const uint32_t flags = uint32_t(disabled) | uint32_t(destructive) << 1 | uint32_t(children.size()) << 2;
    const uint32_t header[] = {flags, uint32_t(title.size())};
    bytes.append(reinterpret_cast<const char *>(header), sizeof(header));
    bytes.append(title);
    for (const auto &child : children)
      child.append(bytes);
  }
};

struct ContextMenuItems {
  std::vector<ContextMenuAction> roots;

  bool operator==(const ContextMenuItems &) const = default;

  const ContextMenuAction *leaf(const std::string &parents, int32_t index) const {
    if (parents.size() > 3 || index < 0)
      return nullptr;
    const auto *items = &roots;
    for (unsigned char pos : parents) {
      if (pos >= items->size() || (*items)[pos].disabled)
        return nullptr;
      items = &(*items)[pos].children;
    }
    if (size_t(index) >= items->size())
      return nullptr;
    const auto &item = (*items)[index];
    return !item.disabled && item.children.empty() ? &item : nullptr;
  }
};

inline void fromRawValue(const PropsParserContext &, const RawValue &value, ContextMenuItems &result) {
  size_t remaining = 128;
  auto read = [&](auto &recurse, const RawValue &raw, std::vector<ContextMenuAction> &items, unsigned depth) -> bool {
    if (!raw.hasType<std::vector<RawValue>>())
      return false;
    auto list = static_cast<std::vector<RawValue>>(raw);
    if (list.size() > remaining || (depth > 4 && !list.empty()))
      return false;
    remaining -= list.size();
    items.reserve(list.size());
    for (const auto &entry : list) {
      using Fields = std::unordered_map<std::string, RawValue>;
      if (!entry.hasType<Fields>())
        return false;
      auto fields = static_cast<Fields>(entry);
      auto title = fields.find("title");
      if (title == fields.end() || !title->second.hasType<std::string>())
        return false;
      auto &item = items.emplace_back();
      item.title = static_cast<std::string>(title->second);
      if (item.title.size() > 4096)
        return false;
      if (auto it = fields.find("disabled"); it != fields.end() && it->second.hasType<bool>())
        item.disabled = static_cast<bool>(it->second);
      if (auto it = fields.find("destructive"); it != fields.end() && it->second.hasType<bool>())
        item.destructive = static_cast<bool>(it->second);
      if (auto it = fields.find("actions"); it != fields.end() && it->second.hasValue() &&
          !recurse(recurse, it->second, item.children, depth + 1))
        return false;
    }
    return true;
  };
  result.roots.clear();
  if (!read(read, value, result.roots, 1)) {
    result.roots.clear();
    static std::once_flag warned;
    std::call_once(warned, [] { std::fputs("Skipping invalid or over-budget context menu\n", stderr); });
  }
}

class ContextMenuProps final : public ViewProps {
public:
  ContextMenuItems actions{};
  bool disabled{false};

  ContextMenuProps() = default;
  ContextMenuProps(const PropsParserContext &context,
                   const ContextMenuProps &source, const RawProps &raw)
      : ViewProps(context, source, raw),
        actions(convertRawProp(context, raw, "actions", source.actions, ContextMenuItems{})),
        disabled(
            convertRawProp(context, raw, "disabled", source.disabled, false)) {
    auto clamp = [](std::optional<ValueUnit> &v) {
      if (v && v->value < 0)
        v.reset();
    };
    clamp(borderRadii.all);
    clamp(borderRadii.topLeft);
    clamp(borderRadii.topRight);
    clamp(borderRadii.bottomLeft);
    clamp(borderRadii.bottomRight);
    clamp(borderRadii.topStart);
    clamp(borderRadii.topEnd);
    clamp(borderRadii.bottomStart);
    clamp(borderRadii.bottomEnd);
    clamp(borderRadii.startStart);
    clamp(borderRadii.startEnd);
    clamp(borderRadii.endStart);
    clamp(borderRadii.endEnd);
  }
};

class ContextMenuEventEmitter : public ViewEventEmitter {
public:
  using ViewEventEmitter::ViewEventEmitter;

  void onPress(int32_t index, const std::string &parents, const std::string &name) const {
    dispatchEvent("press", [index, parents, name](jsi::Runtime &rt) {
      jsi::Object payload(rt);
      payload.setProperty(rt, "index", index);
      payload.setProperty(rt, "name", jsi::String::createFromUtf8(rt, name));
      jsi::Array path(rt, parents.size() + 1);
      for (size_t i = 0; i < parents.size(); ++i)
        path.setValueAtIndex(rt, i, int32_t(parents[i]));
      path.setValueAtIndex(rt, parents.size(), index);
      payload.setProperty(rt, "indexPath", std::move(path));
      return payload;
    });
  }

  void onCancel() const {
    dispatchEvent("cancel", [](jsi::Runtime &rt) { return jsi::Object(rt); });
  }
};

using DesktopContextMenu =
    ConcreteViewShadowNode<contextMenuName, ContextMenuProps,
                           ContextMenuEventEmitter>;

} // namespace facebook::react
