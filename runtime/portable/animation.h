#pragma once
#include <functional>
#include <memory>

namespace facebook::jsi { class Runtime; class Object; }
namespace facebook::react { class CallInvoker; class ContextContainer; class Props; class UIManager; }
struct Scene;
struct AnimationClock;

std::shared_ptr<AnimationClock> installAnimations(facebook::jsi::Runtime &, facebook::jsi::Object &,
    const std::shared_ptr<facebook::react::CallInvoker> &, const std::shared_ptr<facebook::react::ContextContainer> &,
    const std::shared_ptr<facebook::react::UIManager> &, std::function<void()>);
void syncAnimationOrigin(AnimationClock &, int tag, const facebook::react::Props *props);
void stopAnimations(AnimationClock &);
