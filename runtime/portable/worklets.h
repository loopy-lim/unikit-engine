#pragma once

#include <ReactCommon/CallInvoker.h>
#include <jsi/jsi.h>
#include <memory>

namespace facebook::react { class UIManager; class EventPayload; }

struct ClayWorklets {
  virtual ~ClayWorklets() = default;
  virtual bool pending() const = 0;
  virtual void tick() = 0;
  virtual void event(const char *name, int tag, const facebook::react::EventPayload &payload) = 0;
  virtual void stop() = 0;
};

std::shared_ptr<ClayWorklets> installWorklets(facebook::jsi::Runtime &, facebook::jsi::Object &,
    std::shared_ptr<facebook::react::CallInvoker>, std::shared_ptr<facebook::react::UIManager>);
