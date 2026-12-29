#pragma once

#include <react/renderer/graphics/Color.h>
#include <algorithm>
#include <cmath>
#include <cstdint>

namespace unikit {
inline uint32_t rgba(const facebook::react::SharedColor &color) {
  if (!color) return 0;
  const auto components = facebook::react::colorComponentsFromColor(color);
  auto byte = [](float value) {
    return static_cast<uint32_t>(std::lround(std::clamp(value, 0.f, 1.f) * 255.f));
  };
  return byte(components.red) << 24 | byte(components.green) << 16 |
      byte(components.blue) << 8 | byte(components.alpha);
}
}
