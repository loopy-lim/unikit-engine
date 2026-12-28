#pragma once
#include "desktop-commands.h"
#include <functional>
#include <optional>
#include <react/renderer/components/scrollview/ScrollEvent.h>
#include <react/renderer/mounting/MountingTransaction.h>
inline facebook::react::ScrollEndDragEvent scrollEndDrag(const facebook::react::ScrollEvent &event, const fb_scroll &s) {
  facebook::react::ScrollEndDragEvent end(event);
  end.velocity = {s.velocity_x, s.velocity_y};
  end.targetContentOffset = {s.target_x, s.target_y};
  return end;
}
struct MountSink {
  std::function<void(const facebook::react::MountingTransaction &)> apply;
  std::function<void(const facebook::react::MountingTransaction &, void *)> applyFrame;
  std::function<bool(const fb_input &)> dispatch;
  std::function<size_t()> retained;
  std::function<std::optional<facebook::react::ScrollEvent>(const fb_scroll &)> scroll;
  std::function<void(const facebook::react::DesktopCommands::Entry &, const std::shared_ptr<const facebook::react::EventEmitter> &)> command;
  std::function<void(const fb_input &, const std::string &, int32_t, int32_t, int32_t)> edit;
  std::function<void(const fb_image_ready &)> completeImage;
  std::function<void(const fb_input &, int32_t, const std::string &)> component;
  std::function<void(facebook::react::Size)> resizeModals;
};
MountSink makeMount(void *context, uint64_t epoch);
