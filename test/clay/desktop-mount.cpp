#include "UniKitMount.h"
#include <iostream>
#include <stdexcept>

using namespace facebook::react;
using namespace unikit;
using M = ShadowViewMutation;

int main() {
  int manager = 0;
  auto owner = &manager;
  unikit_desktop_attach(owner, 1);
  auto commit = [&](ShadowViewMutationList changes) {
    if (!observe(owner, MountingTransaction(1, ++manager, std::move(changes), {})))
      throw std::runtime_error("Mount failed");
    if (!unikit_desktop_snapshot(owner, 1, nullptr, [](void *, const char *bytes, size_t length) {
          std::cout.write(bytes, length) << std::endl;
        })) throw std::runtime_error("Missing snapshot");
  };
  auto view = [](int tag, uint8_t red) {
    ShadowView child{};
    child.tag = tag;
    child.componentHandle = ViewShadowNode::Handle();
    child.componentName = ViewComponentName;
    auto props = std::make_shared<ViewProps>();
    props->backgroundColor = colorFromRGBA(red, 30, 80, 255);
    child.props = props;
    child.layoutMetrics.frame = {{10, 20}, {100, 80}};
    return child;
  };
  auto first = view(2, 240);
  auto next = view(2, 10);
  commit({M::CreateMutation(first), M::InsertMutation(1, first, 0)});
  commit({M::UpdateMutation(first, next, 1)});
  commit({M::RemoveMutation(1, next, 0), M::DeleteMutation(next)});
  auto scroll = view(3, 0);
  scroll.componentHandle = ScrollViewShadowNode::Handle();
  scroll.componentName = ScrollViewComponentName;
  auto props = std::make_shared<ScrollViewProps>();
  props->backgroundColor = colorFromRGBA(20, 30, 80, 255);
  scroll.props = props;
  scroll.layoutMetrics.frame = {{20, 20}, {60, 40}};
  auto content = view(4, 90);
  content.layoutMetrics.frame = {{0, 60}, {100, 80}};
  commit({M::CreateMutation(scroll), M::InsertMutation(1, scroll, 0),
          M::CreateMutation(content), M::InsertMutation(3, content, 0)});
  auto moved = scroll;
  auto data = std::make_shared<ScrollViewState>();
  data->contentOffset = {0, 50};
  moved.state = std::make_shared<ScrollViewShadowNode::ConcreteState>(data, ShadowNodeFamily::Weak{});
  commit({M::UpdateMutation(scroll, moved, 1)});
  unikit_desktop_detach(owner, 1);
  if (unikit_desktop_snapshot(owner, 1, nullptr, [](void *, const char *, size_t) {})) return 1;
}
