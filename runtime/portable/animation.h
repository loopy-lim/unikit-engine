#pragma once
#include <memory>

namespace facebook::jsi { class Runtime; class Object; }
namespace facebook::react { class CallInvoker; class ContextContainer; class UIManager; }
struct Scene;
struct AnimationClock;

std::shared_ptr<AnimationClock> installAnimations(facebook::jsi::Runtime &, facebook::jsi::Object &,
    const std::shared_ptr<facebook::react::CallInvoker> &, const std::shared_ptr<facebook::react::ContextContainer> &,
    const std::shared_ptr<facebook::react::UIManager> &);
void stopAnimations(AnimationClock &);
