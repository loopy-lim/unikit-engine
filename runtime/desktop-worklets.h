#pragma once
#include <array>
#include <cstdint>
#include <jsi/jsi.h>
#include <react/renderer/core/EventPayload.h>
#include <string>

namespace facebook::react {
enum class GestureState : int32_t {
  Undetermined = 0,
  Failed = 1,
  Began = 2,
  Cancelled = 3,
  Active = 4,
  End = 5,
};

struct GestureDecisions {
  int handlerTag;
  std::array<GestureState, 8> states{};
  size_t count{0};
};
}

bool desktop_animation_ready();
facebook::jsi::Runtime *desktop_gesture_bindings(facebook::jsi::Runtime &);
bool desktop_animation_event(const std::string &, int, const facebook::react::EventPayload &,
                             facebook::react::GestureDecisions * = nullptr);
