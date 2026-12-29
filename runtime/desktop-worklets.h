#pragma once
#include <array>
#include <cmath>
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

class GestureReply {
  static inline thread_local GestureReply *current = nullptr;
  GestureReply *previous = current;
  jsi::Runtime &runtime;
  GestureDecisions *decisions;

 public:
  GestureReply(jsi::Runtime &rt, GestureDecisions *reply) : runtime(rt), decisions(reply) { current = this; }
  ~GestureReply() { current = previous; }
  GestureReply(const GestureReply &) = delete;
  static void install(jsi::Runtime &ui) {
    auto key = jsi::PropNameID::forAscii(ui, "_setGestureStateSync");
    ui.global().setProperty(ui, "_setGestureStateSync", jsi::Function::createFromHostFunction(ui, key, 2,
        [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t count) {
          auto *reply = current && &current->runtime == &rt ? current->decisions : nullptr;
          if (!reply || count != 2 || !args[0].isNumber() || args[0].getNumber() != reply->handlerTag || !args[1].isNumber())
            throw jsi::JSError(rt, "Gesture state changes require the current Pan touch callback");
          const double state = args[1].getNumber();
          if (state < 1 || state > 5 || state != std::trunc(state) || reply->count == reply->states.size())
            throw jsi::JSError(rt, "Invalid or excessive gesture state changes");
          reply->states[reply->count++] = static_cast<GestureState>(static_cast<int>(state));
          return jsi::Value::undefined();
        }));
  }
};
}

bool desktop_animation_ready();
facebook::jsi::Runtime *desktop_gesture_bindings(facebook::jsi::Runtime &);
bool desktop_animation_event(const std::string &, int, const facebook::react::EventPayload &,
                             facebook::react::GestureDecisions * = nullptr);
