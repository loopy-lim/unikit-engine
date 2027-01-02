#pragma once
#include "desktop-background.h"
#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstdint>
#include <optional>
#include <cstdio>
#include <mutex>
#include <string>
#include <utility>
#include <variant>

namespace facebook::react {

namespace desktop_effects {

inline constexpr uint8_t version = 1;
inline constexpr size_t maxShadows = 32, maxGradients = 16, maxStops = 64;
inline constexpr float maxBlur = 1024, maxExtent = 65536;

struct Writer {
  std::string &bytes;
  void u8(uint8_t value) { bytes.push_back(static_cast<char>(value)); }
  void u32(uint32_t value) {
    for (int i = 0; i < 4; i++)
      u8(uint8_t(value >> 8 * i));
  }
  void f32(float value) { u32(std::bit_cast<uint32_t>(value)); }
  void length(Float value, float low, float high) {
    f32(std::isfinite(value) ? std::clamp(float(value), low, high) : low);
  }
  void unit(ValueUnit value) {
    length(value.value, -maxExtent, maxExtent);
    u8(uint8_t(value.unit));
  }
  static uint32_t color(SharedColor value) { return std::rotl(uint32_t(*value), 8); }
};

struct Gradient {
  uint8_t kind = 0, detail = 0, shape = 0, size = 0, mask = 0;
  float degrees = 0;
  ValueUnit x, y, top, bottom, left, right;
  const std::vector<ColorStop> *stops = nullptr;
  std::optional<Tile> tile;
};

inline std::optional<Gradient> normalize(const BackgroundImage &image) {
  Gradient gradient;
  if (const auto *linear = std::get_if<LinearGradient>(&image)) {
    if (const auto *degrees = std::get_if<Float>(&linear->direction)) {
      if (!std::isfinite(*degrees))
        return std::nullopt;
      gradient.degrees = *degrees;
    } else {
      switch (std::get<GradientKeyword>(linear->direction)) {
        case GradientKeyword::ToTopRight: gradient.detail = 1; break;
        case GradientKeyword::ToBottomRight: gradient.detail = 2; break;
        case GradientKeyword::ToTopLeft: gradient.detail = 3; break;
        case GradientKeyword::ToBottomLeft: gradient.detail = 4; break;
      }
    }
  } else {
    const auto &radial = std::get<RadialGradient>(image);
    gradient.kind = 1;
    gradient.shape = radial.shape == RadialGradientShape::Circle;
    if (const auto *dimensions = std::get_if<RadialGradientSize::Dimensions>(&radial.size.value)) {
      gradient.size = 4;
      gradient.x = dimensions->x;
      gradient.y = dimensions->y;
    } else {
      switch (std::get<RadialGradientSize::SizeKeyword>(radial.size.value)) {
        case RadialGradientSize::SizeKeyword::ClosestSide: gradient.size = 0; break;
        case RadialGradientSize::SizeKeyword::FarthestSide: gradient.size = 1; break;
        case RadialGradientSize::SizeKeyword::ClosestCorner: gradient.size = 2; break;
        case RadialGradientSize::SizeKeyword::FarthestCorner: gradient.size = 3; break;
      }
    }
    if (radial.position.top) {
      gradient.mask |= 1;
      gradient.top = *radial.position.top;
    } else if (radial.position.bottom) {
      gradient.mask |= 2;
      gradient.bottom = *radial.position.bottom;
    }
    if (radial.position.left) {
      gradient.mask |= 4;
      gradient.left = *radial.position.left;
    } else if (radial.position.right) {
      gradient.mask |= 8;
      gradient.right = *radial.position.right;
    }
  }
  gradient.stops = &std::visit(
      [](const auto &source) -> const std::vector<ColorStop> & { return source.colorStops; }, image);
  if (gradient.stops->empty())
    return std::nullopt;
  return gradient;
}

inline void overBudget() {
  static std::once_flag warned;
  std::call_once(warned, [] { std::fputs("Skipping over-budget view shadows or gradients\n", stderr); });
}

template <typename Props>
inline float elevationOf(const Props &props) {
  if constexpr (requires(const Props &p) { p.elevation; }) {
    return std::isfinite(props.elevation) && props.elevation > 0.f ? float(props.elevation) : 0.f;
  } else {
    return 0.f;
  }
}

inline void append(const BaseViewProps &props, const LayoutMetrics &layout, std::string &bytes) {
  const bool legacy = props.shadowOpacity > 0 && std::isfinite(props.shadowOpacity) &&
                      std::isfinite(props.shadowOffset.width) &&
                      std::isfinite(props.shadowOffset.height) && std::isfinite(props.shadowRadius) &&
                      (!props.shadowColor || alphaFromColor(props.shadowColor) > 0);
  float elevation = 0.f;
  if (!legacy && props.boxShadow.empty())
    elevation = std::clamp(elevationOf(props), 0.f, 64.f);
  const bool hasElevation = elevation > 0.f;
  if (props.boxShadow.empty() && props.backgroundImage.empty() && !legacy && !hasElevation)
    return;
  const bool skipShadows = props.boxShadow.size() + size_t(legacy) + size_t(hasElevation) > maxShadows;
  const bool skipGradients = props.backgroundImage.size() > maxGradients;
  if (skipShadows || skipGradients)
    overBudget();
  std::array<Gradient, maxGradients> images;
  size_t gradients = 0;
  for (size_t i = 0; !skipGradients && i < props.backgroundImage.size(); ++i) {
    auto gradient = normalize(props.backgroundImage[i]);
    if (!gradient)
      continue;
    if (gradient->stops->size() > maxStops) {
      overBudget();
      continue;
    }
    if (!props.backgroundSize.empty() || !props.backgroundPosition.empty() || !props.backgroundRepeat.empty())
      gradient->tile = backgroundTile(props, layout, i);
    images[gradients++] = *gradient;
  }
  auto shadows = [&](auto emit) {
    if (skipShadows)
      return;
    for (const auto &shadow : props.boxShadow)
      if (std::isfinite(shadow.offsetX) && std::isfinite(shadow.offsetY) &&
          std::isfinite(shadow.blurRadius) && std::isfinite(shadow.spreadDistance) &&
          (!shadow.color || alphaFromColor(shadow.color) > 0))
        emit(shadow.offsetX, shadow.offsetY, shadow.blurRadius, shadow.spreadDistance,
             shadow.color ? Writer::color(shadow.color) : 0x000000ff, shadow.inset);
    if (legacy) {
      const float opacity = std::clamp(float(props.shadowOpacity), 0.f, 1.f);
      const auto alpha = uint8_t(std::lround(
          opacity * (props.shadowColor ? alphaFromColor(props.shadowColor) : 255)));
      const uint32_t argb = props.shadowColor ? uint32_t(*props.shadowColor) & 0x00ffffff : 0;
      emit(props.shadowOffset.width, props.shadowOffset.height, 2 * props.shadowRadius, 0,
           std::rotl(argb | uint32_t(alpha) << 24, 8), false);
    }
    if (hasElevation) {
      const float blur = std::min(maxBlur, elevation * 1.6f);
      const float offsetY = std::min(maxExtent, elevation * 0.6f);
      const auto alpha = uint8_t(std::clamp(int(std::lround(28.f + elevation * 2.5f)), 24, 72));
      const uint32_t argb = props.shadowColor ? uint32_t(*props.shadowColor) & 0x00ffffff : 0;
      emit(0.f, offsetY, blur, 0.f, std::rotl(argb | uint32_t(alpha) << 24, 8), false);
    }
  };
  size_t count = 0;
  shadows([&](auto &&...) { count++; });
  if (count == 0 && gradients == 0)
    return;
  Writer w{bytes};
  w.u8(version);
  w.u8(uint8_t(count));
  w.u8(uint8_t(gradients));
  w.u8(0);
  const auto widths = props.getBorderWidths().resolve(
      layout.layoutDirection == LayoutDirection::RightToLeft, 0.f);
  for (Float width : {widths.top, widths.right, widths.bottom, widths.left})
    w.length(width, 0, maxExtent);
  shadows([&](Float x, Float y, Float blur, Float spread, uint32_t rgba, bool inset) {
    w.length(x, -maxExtent, maxExtent);
    w.length(y, -maxExtent, maxExtent);
    w.length(blur, 0, maxBlur);
    w.length(spread, -maxExtent, maxExtent);
    w.u32(rgba);
    w.u8(uint8_t(inset));
  });
  for (size_t i = 0; i < gradients; i++) {
    const auto &g = images[i];
    w.u8(g.kind | (g.tile ? 2 : 0));
    if (g.tile) {
      for (auto axis : {g.tile->x, g.tile->y}) {
        w.length(axis.start, -1e6f, 1e6f);
        w.length(axis.length, 0, maxExtent);
        w.length(axis.step, 0, 1e6f);
      }
    }
    w.u8(g.detail);
    w.length(g.degrees, -maxExtent, maxExtent);
    if (g.kind == 1) {
      w.u8(g.shape);
      w.u8(g.size);
      if (g.size == 4) {
        w.length(g.x.value, 0, maxExtent);
        w.u8(uint8_t(g.x.unit));
        w.length(g.y.value, 0, maxExtent);
        w.u8(uint8_t(g.y.unit));
      }
      w.u8(g.mask);
      for (auto [bit, unit] : {std::pair{1, &g.top}, {2, &g.bottom}, {4, &g.left}, {8, &g.right}})
        if (g.mask & bit)
          w.unit(*unit);
    }
    w.u8(uint8_t(g.stops->size()));
    for (const auto &stop : *g.stops) {
      w.u32(stop.color ? Writer::color(stop.color) : 0);
      w.u8(uint8_t(bool(stop.color)));
      w.u8(uint8_t(stop.position.unit));
      w.length(stop.position.value, -maxExtent, maxExtent);
    }
  }
}

}

inline void appendDesktopEffects(const BaseViewProps &props, const LayoutMetrics &layout,
                                 std::string &bytes) {
  desktop_effects::append(props, layout, bytes);
}

}
