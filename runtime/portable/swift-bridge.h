#pragma once
#include <functional>
#include <memory>
#include <jsi/jsi.h>

namespace facebook::react {
class CallInvoker;
}

std::function<void()> installMacSwiftModules(facebook::jsi::Runtime &rt,
                                             std::shared_ptr<facebook::react::CallInvoker> invoker);
