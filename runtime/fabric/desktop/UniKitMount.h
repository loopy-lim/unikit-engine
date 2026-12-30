#pragma once

#include "UniKitColor.h"
#include "UniKitScene.h"
#include <react/renderer/components/scrollview/ScrollViewShadowNode.h>
#include <react/renderer/components/text/ParagraphShadowNode.h>
#include <react/renderer/components/view/ViewShadowNode.h>
#include <react/renderer/mounting/MountingTransaction.h>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace unikit {
inline bool observe(const void *owner, const facebook::react::MountingTransaction &transaction) {
  using namespace facebook::react;
  using M = ShadowViewMutation;
  std::vector<Change> batch;
  std::vector<std::string> strings;
  const auto &mutations = transaction.getMutations();
  batch.reserve(mutations.size());
  strings.reserve(mutations.size());
  for (const auto &mutation : mutations) {
    auto &item = batch.emplace_back();
    item.op = static_cast<int32_t>(mutation.type);
    item.parent = mutation.parentTag;
    item.index = mutation.index;
    if (mutation.type == M::Delete || mutation.type == M::Remove) {
      item.tag = mutation.oldChildShadowView.tag;
      continue;
    }
    const auto &view = mutation.newChildShadowView;
    item.tag = view.tag;
    if (mutation.type == M::Update && view.tag == transaction.getSurfaceId()) {
      const auto &metrics = view.layoutMetrics;
      unikit_desktop_viewport(owner, view.tag, metrics.frame.size.width, metrics.frame.size.height,
                              metrics.pointScaleFactor);
    }
    if (mutation.type == M::Create) continue;
    const auto &frame = view.layoutMetrics.frame;
    item.x = frame.origin.x;
    item.y = frame.origin.y;
    item.width = frame.size.width;
    item.height = frame.size.height;
    if (!view.props) continue;
    const bool paragraph = view.componentHandle == ParagraphShadowNode::Handle();
    const bool scroll = view.componentHandle == ScrollViewShadowNode::Handle();
    if (!paragraph && !scroll && view.componentHandle != ViewShadowNode::Handle()) continue;
    item.kind = paragraph ? 2 : 1;
    const auto &props = static_cast<const BaseViewProps &>(*view.props);
    item.clip = scroll || props.getClipsContentToBounds();
    if (scroll) {
      const auto offset = view.state
          ? static_cast<const ScrollViewShadowNode::ConcreteState &>(*view.state).getData().contentOffset
          : static_cast<const ScrollViewProps &>(props).contentOffset;
      item.offsetX = offset.x;
      item.offsetY = offset.y;
    }
    item.opacity = props.opacity;
    item.background = rgba(props.backgroundColor);
    if (paragraph && view.state) {
      const auto &state = static_cast<const ParagraphShadowNode::ConcreteState &>(*view.state);
      const auto &text = state.getData().attributedString;
      const auto &value = strings.emplace_back(text.getString());
      item.text = value.data();
      item.length = value.size();
      if (!text.getFragments().empty()) {
        const auto &style = text.getFragments().front().textAttributes;
        item.fontSize = std::isfinite(style.fontSize) ? style.fontSize : 14;
        item.foreground = style.foregroundColor ? rgba(style.foregroundColor) : 0x000000ff;
      }
    }
  }
  return unikit_desktop_mount(owner, transaction.getSurfaceId(), batch.data(), batch.size());
}
}
