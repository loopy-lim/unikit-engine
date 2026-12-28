#pragma once
#include <react/renderer/components/view/BaseViewProps.h>
#include <react/renderer/core/LayoutMetrics.h>
#include <algorithm>
#include <cmath>

namespace facebook::react::desktop_effects {
struct TileAxis {
  float start, length, step;
};
struct Tile {
  TileAxis x, y;
};
inline TileAxis tileAxis(float span, const ValueUnit *length, const std::optional<ValueUnit> &leading,
                         const std::optional<ValueUnit> &trailing, BackgroundRepeatStyle repeat) {
  auto size = length ? length->resolve(span) : span;
  if (!(span > 0 && size > 0 && std::isfinite(size)))
    return {};
  size = std::min(size, 65536.f);
  if (repeat == BackgroundRepeatStyle::Round) {
    const auto count = std::round(span / size);
    if (count > 0)
      size = span / count;
  }
  const auto available = span - size;
  const auto offset = trailing ? available - trailing->resolve(available)
                              : leading ? leading->resolve(available) : 0.f;
  if (!std::isfinite(offset) || size < 1e-4f)
    return {};
  if (repeat == BackgroundRepeatStyle::Space) {
    const auto count = std::floor(span / size);
    if (count > 1)
      return {0, size, std::max(size, available / (count - 1))};
    return {offset, size, 0};
  }
  if (repeat == BackgroundRepeatStyle::NoRepeat)
    return {offset, size, 0};
  return {std::fmod(offset, size), size, size};
}
inline Tile backgroundTile(const BaseViewProps &props, const LayoutMetrics &layout, size_t index) {
  const auto area = layout.getPaddingFrame().size;
  const auto *size = props.backgroundSize.empty() ? nullptr : std::get_if<BackgroundSizeLengthPercentage>(
      &props.backgroundSize[index % props.backgroundSize.size()]);
  const auto position = props.backgroundPosition.empty() ? BackgroundPosition{}
      : props.backgroundPosition[index % props.backgroundPosition.size()];
  const auto repeat = props.backgroundRepeat.empty() ? BackgroundRepeat{}
      : props.backgroundRepeat[index % props.backgroundRepeat.size()];
  return {tileAxis(area.width, size ? std::get_if<ValueUnit>(&size->x) : nullptr, position.left, position.right, repeat.x),
          tileAxis(area.height, size ? std::get_if<ValueUnit>(&size->y) : nullptr, position.top, position.bottom, repeat.y)};
}
}
