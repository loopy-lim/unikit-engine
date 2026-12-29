#pragma once
#include <cmath>
#include <utility>

class FramePacing {
  double lastTarget = 0;

 public:
  void reset() { lastTarget = 0; }

  double minimumDuration(double targetSeconds, double periodSeconds) {
    if (!(targetSeconds > 0 && periodSeconds > 0 && std::isfinite(targetSeconds) && std::isfinite(periodSeconds))) {
      reset();
      return 0;
    }
    double previous = std::exchange(lastTarget, targetSeconds);
    double elapsed = targetSeconds - previous;
    if (!previous || std::abs(elapsed - periodSeconds) >= periodSeconds / 2) return 0;
    return periodSeconds;
  }
};
