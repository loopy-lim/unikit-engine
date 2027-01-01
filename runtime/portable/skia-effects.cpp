#include "host.h"
#include <algorithm>
#include <array>
#include <bit>
#include <cmath>
#include <cstring>
#include <optional>
#include <vector>
#include <include/core/SkBlurTypes.h>
#include <include/core/SkCanvas.h>
#include <include/core/SkColorFilter.h>
#include <include/core/SkData.h>
#include <include/core/SkImageFilter.h>
#include <include/core/SkMatrix.h>
#include <include/core/SkMaskFilter.h>
#include <include/core/SkPaint.h>
#include <include/core/SkPath.h>
#include <include/core/SkPathBuilder.h>
#include <include/core/SkPicture.h>
#include <include/core/SkPictureRecorder.h>
#include <include/core/SkRRect.h>
#include <include/core/SkRect.h>
#include <include/core/SkShader.h>
#include <include/effects/SkDashPathEffect.h>
#include <include/effects/SkGradient.h>
#include <include/effects/SkImageFilters.h>

namespace {

SkColor color(uint32_t rgba) { return std::rotr(rgba, 8); }

void blurPaint(SkPaint &paint, float radius) {
  if (radius > 0) paint.setMaskFilter(SkMaskFilter::MakeBlur(kNormal_SkBlurStyle, radius * 0.5f, true));
}

bool antialias(const SkCanvas &canvas, const SkRRect &shape) {
  auto matrix = canvas.getTotalMatrix();
  auto device = matrix.mapRect(shape.rect());
  return !shape.isRect() || !matrix.isScaleTranslate() || device.width() < 1 || device.height() < 1;
}

struct Shadow {
  float x = 0, y = 0, blur = 0, spread = 0;
  uint32_t rgba = 0;
  bool inset = false;
};

enum class Unit { Point = 1, Percent = 2 };

struct UnitValue {
  float value = 0;
  Unit unit = Unit::Point;
};

struct Stop {
  uint32_t rgba = 0;
  bool colored = false;
  std::optional<UnitValue> position;
};

struct TileAxis {
  float start = 0, length = 0, step = 0;
};

struct Tile {
  TileAxis x, y;
};

enum class Corner { TopRight, BottomRight, TopLeft, BottomLeft };

struct Direction {
  bool corner = false;
  float degrees = 0;
  Corner which = Corner::TopRight;
};

enum class Keyword { ClosestSide, FarthestSide, ClosestCorner, FarthestCorner };

struct Extent {
  bool explicitSize = false;
  Keyword keyword = Keyword::ClosestSide;
  UnitValue x, y;
};

struct Position {
  std::optional<UnitValue> top, bottom, left, right;
};

struct Layer {
  bool radial = false;
  Direction direction;
  bool circle = false;
  Extent extent;
  Position position;
  std::vector<Stop> stops;
};

struct Background {
  Layer layer;
  std::optional<Tile> tile;
};

struct Effects {
  std::array<float, 4> border{};
  std::vector<Shadow> shadows;
  std::vector<Background> layers;
};

struct Reader {
  const uint8_t *bytes = nullptr;
  size_t size = 0, at = 0;
  bool ok = true;

  bool take(size_t count, const uint8_t *&out) {
    if (!ok || count > size - at) { ok = false; return false; }
    out = bytes + at;
    at += count;
    return true;
  }
  uint8_t u8() {
    const uint8_t *p = nullptr;
    return take(1, p) ? *p : 0;
  }
  uint32_t u32() {
    const uint8_t *p = nullptr;
    if (!take(4, p)) return 0;
    uint32_t value = 0;
    std::memcpy(&value, p, sizeof(value));
    return value;
  }
  float f32() {
    const uint8_t *p = nullptr;
    if (!take(4, p)) return 0;
    float value = 0;
    std::memcpy(&value, p, sizeof(value));
    return value;
  }
  float range(float low, float high) {
    float value = f32();
    if (!std::isfinite(value) || value < low || value > high) { ok = false; return 0; }
    return value;
  }
  UnitValue unit() {
    UnitValue result;
    result.value = range(-65536.f, 65536.f);
    auto raw = u8();
    if (raw == 1) result.unit = Unit::Point;
    else if (raw == 2) result.unit = Unit::Percent;
    else ok = false;
    return result;
  }
  std::vector<Stop> stops() {
    std::vector<Stop> result;
    auto count = u8();
    if (!ok || count == 0 || count > 64) { ok = false; return result; }
    result.reserve(count);
    for (int i = 0; i < count && ok; ++i) {
      Stop stop;
      stop.rgba = u32();
      auto colored = u8();
      if (colored > 1) { ok = false; break; }
      stop.colored = colored == 1;
      auto unit = u8();
      auto value = range(-1e6f, 1e6f);
      std::optional<UnitValue> position;
      if (unit == 1) position = UnitValue{value, Unit::Point};
      else if (unit == 2) position = UnitValue{value, Unit::Percent};
      else if (unit != 0) { ok = false; break; }
      stop.position = position;
      result.push_back(stop);
    }
    return result;
  }
  std::optional<TileAxis> axis() {
    TileAxis axis;
    axis.start = range(-1e6f, 1e6f);
    axis.length = range(0, 65536.f);
    axis.step = range(0, 1e6f);
    if (!ok || !(axis.step == 0 || axis.step >= axis.length)) { ok = false; return {}; }
    return axis;
  }
  bool tile(Tile &result) {
    auto x = axis();
    auto y = axis();
    if (!ok || !x || !y) { ok = false; return false; }
    result = {*x, *y};
    return true;
  }
  bool background(Background &result) {
    auto kind = u8();
    if (!ok || kind > 3) { ok = false; return false; }
    Tile tile;
    bool tiled = kind >= 2;
    if (tiled && !this->tile(tile)) return false;
    auto detail = u8();
    auto degrees = range(-1e6f, 1e6f);
    if (!ok) return false;
    Layer layer;
    if ((kind & 1) == 0) {
      if (detail > 4) { ok = false; return false; }
      if (detail == 0) {
        layer.direction = {false, degrees, Corner::TopRight};
      } else {
        layer.direction = {true, 0, detail == 1 ? Corner::TopRight : detail == 2 ? Corner::BottomRight :
                                       detail == 3 ? Corner::TopLeft : Corner::BottomLeft};
      }
      layer.stops = stops();
    } else {
      if (detail != 0 || degrees != 0) { ok = false; return false; }
      layer.radial = true;
      auto circle = u8();
      auto size = u8();
      if (!ok || circle > 1) { ok = false; return false; }
      layer.circle = circle == 1;
      if (size <= 3) {
        layer.extent.keyword = size == 0 ? Keyword::ClosestSide : size == 1 ? Keyword::FarthestSide :
                               size == 2 ? Keyword::ClosestCorner : Keyword::FarthestCorner;
      } else if (size == 4) {
        layer.extent.explicitSize = true;
        layer.extent.x = unit();
        layer.extent.y = unit();
        if (!ok || layer.extent.x.value < 0 || layer.extent.y.value < 0) { ok = false; return false; }
      } else { ok = false; return false; }
      auto mask = u8();
      if (!ok || mask > 15) { ok = false; return false; }
      if (mask & 1) layer.position.top = unit();
      if (mask & 2) layer.position.bottom = unit();
      if (mask & 4) layer.position.left = unit();
      if (mask & 8) layer.position.right = unit();
      if (!ok) return false;
      layer.stops = stops();
    }
    if (!ok) return false;
    result.layer = std::move(layer);
    if (tiled) result.tile = tile;
    return true;
  }
};

std::optional<Effects> decodeEffects(const std::vector<uint8_t> &bytes) {
  Reader r{bytes.data(), bytes.size(), 0, true};
  auto version = r.u8();
  auto shadowCount = r.u8();
  auto layerCount = r.u8();
  auto reserved = r.u8();
  if (!r.ok || version != 1 || shadowCount > 32 || layerCount > 16 || reserved != 0) return {};
  Effects effects;
  for (auto &edge : effects.border) edge = r.range(0, 65536.f);
  effects.shadows.reserve(shadowCount);
  for (int i = 0; i < shadowCount && r.ok; ++i) {
    Shadow shadow;
    shadow.x = r.range(-65536.f, 65536.f);
    shadow.y = r.range(-65536.f, 65536.f);
    shadow.blur = r.range(0, 1024.f);
    shadow.spread = r.range(-65536.f, 65536.f);
    shadow.rgba = r.u32();
    auto inset = r.u8();
    if (inset > 1) r.ok = false;
    shadow.inset = inset == 1;
    if (r.ok) effects.shadows.push_back(shadow);
  }
  effects.layers.reserve(layerCount);
  for (int i = 0; i < layerCount && r.ok; ++i) {
    Background background;
    if (r.background(background)) effects.layers.push_back(std::move(background));
  }
  if (!r.ok || r.at != r.size) return {};
  return effects;
}

SkRRect padding(const SkRRect &shape, const std::array<float, 4> &border) {
  const auto [top, right, bottom, left] = border;
  auto fit = [](float size, float start, float end) {
    if (start + end > size) return std::pair{size * start / (start + end), 0.f};
    return std::pair{start, size - start - end};
  };
  auto outer = shape.rect();
  auto [x, w] = fit(outer.width(), left, right);
  auto [y, h] = fit(outer.height(), top, bottom);
  auto inner = SkRect::MakeXYWH(outer.left() + x, outer.top() + y, w, h);
  if (inner.isEmpty()) return {};
  auto radii = shape.radii();
  SkVector corners[4];
  for (int i = 0; i < 4; ++i) {
    auto dx = (i == 0 || i == 3) ? left : right;
    auto dy = i < 2 ? top : bottom;
    corners[i] = {std::max(0.f, radii[i].x() - dx), std::max(0.f, radii[i].y() - dy)};
  }
  return SkRRect::MakeRectRadii(inner, corners);
}

void innerShadow(SkCanvas &canvas, const SkRRect &area, const Shadow &shadow) {
  SkPaint paint;
  paint.setAntiAlias(true);
  paint.setColor(color(shadow.rgba));
  auto clear = area;
  clear.inset(shadow.spread, shadow.spread);
  clear.offset(shadow.x, shadow.y);
  if (clear.isEmpty()) {
    canvas.drawRRect(area, paint);
    return;
  }
  blurPaint(paint, shadow.blur);
  auto margin = shadow.blur * 1.5f + 1.f;
  auto outer = area.rect().makeOutset(margin, margin);
  outer.join(clear.rect());
  SkPath ring = SkPathBuilder(SkPathFillType::kEvenOdd).addRect(outer).addRRect(clear).detach();
  canvas.drawPath(ring, paint);
}

float resolveUnit(const UnitValue &value, float reference) {
  return value.unit == Unit::Point ? value.value : value.value * reference / 100.f;
}

SkColor4f tint(uint32_t rgba) {
  auto channel = [&](int shift) { return ((rgba >> shift) & 0xff) / 255.f; };
  return {channel(24), channel(16), channel(8), channel(0)};
}

SkColor4f mixColor(SkColor4f a, SkColor4f b, float weight) {
  auto lerp = [&](float x, float y) { return x + (y - x) * weight; };
  auto alpha = lerp(a.fA, b.fA);
  if (alpha <= 0) return {0, 0, 0, 0};
  return {lerp(a.fR * a.fA, b.fR * b.fA) / alpha, lerp(a.fG * a.fA, b.fG * b.fA) / alpha,
          lerp(a.fB * a.fA, b.fB * b.fA) / alpha, alpha};
}

struct RampStop {
  SkColor4f color;
  float at;
};

SkColor4f blendRamp(RampStop before, RampStop after, float at) {
  return mixColor(before.color, after.color,
                  after.at > before.at ? (at - before.at) / (after.at - before.at) : 1.f);
}

void hintRamp(std::vector<RampStop> &ramp, RampStop left, RampStop right, float at) {
  auto from = left.at, to = right.at;
  auto before = at - from, after = to - at;
  if (before < 1e-6f) {
    ramp.push_back({right.color, at});
  } else if (after < 1e-6f) {
    ramp.push_back({left.color, at});
  } else {
    auto total = before + after;
    auto power = -std::log(2.0) / std::log(before / total);
    std::vector<float> samples;
    if (before > after) {
      for (int step = 0; step < 7; ++step) samples.push_back(from + before * (7 + step) / 13.f);
      samples.push_back(at + after / 3.f);
      samples.push_back(at + after * 2.f / 3.f);
    } else {
      samples.push_back(from + before / 3.f);
      samples.push_back(from + before * 2.f / 3.f);
      for (int step = 0; step < 7; ++step) samples.push_back(at + after * step / 13.f);
    }
    for (auto sample : samples)
      ramp.push_back({mixColor(left.color, right.color, std::pow((sample - from) / total, float(power))), sample});
  }
}

std::optional<std::vector<RampStop>> fixedRamp(const std::vector<Stop> &stops, float unit) {
  std::vector<std::optional<float>> position;
  position.reserve(stops.size());
  for (const auto &stop : stops) {
    std::optional<float> value;
    if (stop.position) {
      if (stop.position->unit == Unit::Point) value = unit > 0 ? stop.position->value / unit : 0.f;
      else value = stop.position->value / 100.f;
    }
    position.push_back(value);
  }
  if (position.empty()) return {};
  if (!position.front()) position.front() = 0;
  if (!position.back()) position.back() = 1;
  float largest = -INFINITY;
  for (auto &slot : position) {
    if (!slot) continue;
    if (*slot < largest) *slot = largest;
    else largest = *slot;
  }
  size_t defined = 0;
  for (size_t i = 1; i < position.size(); ++i) {
    if (!position[i]) continue;
    if (!position[defined]) return {};
    auto start = *position[defined];
    auto step = (*position[i] - start) / float(i - defined);
    for (size_t j = defined + 1; j < i; ++j) position[j] = start + step * float(j - defined);
    defined = i;
  }
  std::vector<RampStop> ramp;
  ramp.reserve(position.size() + 8);
  for (size_t i = 0; i < stops.size(); ++i) {
    if (!position[i]) return {};
    auto at = *position[i];
    if (stops[i].colored) {
      ramp.push_back({tint(stops[i].rgba), at});
      continue;
    }
    if (ramp.empty()) return {};
    auto left = ramp.back();
    if (i + 1 >= stops.size() || !stops[i + 1].colored || !stops[i].position) return {};
    hintRamp(ramp, left, {tint(stops[i + 1].rgba), *position[i + 1]}, at);
  }
  return ramp;
}

void clippedRamp(const std::vector<RampStop> &ramp, float end, std::vector<SkColor4f> &colors, std::vector<float> &positions) {
  colors.clear();
  positions.clear();
  if (ramp.empty()) return;
  auto last = ramp.size() - 1;
  auto solid = [&](SkColor4f c) {
    colors = {c, c};
    positions = {0, end};
  };
  if (ramp[last].at < 0) return solid(ramp[last].color);
  if (ramp[0].at > end) return solid(ramp[0].color);
  size_t low = 0;
  while (low < ramp.size() && ramp[low].at < 0) ++low;
  if (low == ramp.size()) low = last;
  size_t high = last;
  while (high > 0 && ramp[high].at > end) --high;
  if (ramp[low].at > 0) {
    colors.push_back(low > 0 ? blendRamp(ramp[low - 1], ramp[low], 0) : ramp[low].color);
    positions.push_back(0);
  }
  if (low <= high) {
    for (size_t i = low; i <= high; ++i) {
      colors.push_back(ramp[i].color);
      positions.push_back(ramp[i].at);
    }
  }
  if (ramp[high].at < end) {
    colors.push_back(high < last ? blendRamp(ramp[high], ramp[high + 1], end) : ramp[high].color);
    positions.push_back(end);
  }
}

const SkGradient::Interpolation interpolation{
    SkGradient::Interpolation::InPremul::kYes,
    SkGradient::Interpolation::ColorSpace::kDestination,
    SkGradient::Interpolation::HueMethod::kShorter};

float cornerDegrees(Corner corner, float w, float h) {
  auto tilt = std::atan2(h, w) * 180.f / float(std::acos(-1.0));
  switch (corner) {
    case Corner::TopRight: return tilt;
    case Corner::BottomRight: return 180.f - tilt;
    case Corner::BottomLeft: return 180.f + tilt;
    case Corner::TopLeft: return 360.f - tilt;
  }
  return 0;
}

bool paintLayer(const Layer &layer, const SkRect &area, SkPaint &paint) {
  auto w = area.width(), h = area.height();
  if (!layer.radial) {
    auto degrees = layer.direction.corner ? cornerDegrees(layer.direction.which, w, h) : layer.direction.degrees;
    auto normalized = std::fmod(degrees, 360.f);
    if (normalized < 0) normalized += 360.f;
    auto radians = normalized * float(std::acos(-1.0)) / 180.f;
    auto sin = std::sin(radians), cos = std::cos(radians);
    auto half = (std::abs(w * sin) + std::abs(h * cos)) * 0.5f;
    auto cx = area.left() + w * 0.5f, cy = area.top() + h * 0.5f;
    auto ramp = fixedRamp(layer.stops, half * 2);
    if (!ramp) return false;
    std::vector<SkColor4f> colors;
    std::vector<float> positions;
    clippedRamp(*ramp, 1, colors, positions);
    if (colors.empty()) return false;
    SkPoint pts[2] = {{cx - sin * half, cy + cos * half}, {cx + sin * half, cy - cos * half}};
    SkGradient gradient(
        SkGradient::Colors(SkSpan<const SkColor4f>(colors.data(), colors.size()),
                           SkSpan<const float>(positions.data(), positions.size()), SkTileMode::kClamp, nullptr),
        interpolation);
    auto shader = SkShaders::LinearGradient(pts, gradient);
    if (!shader) return false;
    paint.setShader(std::move(shader));
    paint.setStyle(SkPaint::kFill_Style);
    return true;
  }
  auto axis = [](const std::optional<UnitValue> &leading, const std::optional<UnitValue> &trailing, float size) {
    if (leading) return resolveUnit(*leading, size);
    if (trailing) return size - resolveUnit(*trailing, size);
    return size * 0.5f;
  };
  auto cx = area.left() + axis(layer.position.left, layer.position.right, w);
  auto cy = area.top() + axis(layer.position.top, layer.position.bottom, h);
  auto pick = [](bool closest, float a, float b) { return closest ? std::min(a, b) : std::max(a, b); };
  float rx = 0, ry = 0;
  if (layer.extent.explicitSize) {
    rx = resolveUnit(layer.extent.x, w);
    ry = resolveUnit(layer.extent.y, h);
    if (layer.circle) rx = ry = std::max(rx, ry);
  } else {
    auto closest = layer.extent.keyword == Keyword::ClosestSide || layer.extent.keyword == Keyword::ClosestCorner;
    auto ax = pick(closest, std::abs(cx - area.left()), std::abs(w - (cx - area.left())));
    auto ay = pick(closest, std::abs(cy - area.top()), std::abs(h - (cy - area.top())));
    if (layer.extent.keyword != Keyword::ClosestCorner && layer.extent.keyword != Keyword::FarthestCorner) {
      if (layer.circle) rx = ry = pick(closest, ax, ay);
      else { rx = ax; ry = ay; }
    } else if (layer.circle) {
      rx = ry = std::hypot(ax, ay);
    } else {
      rx = ax * std::sqrt(2.f);
      ry = ay * std::sqrt(2.f);
    }
  }
  rx = std::max(0.f, rx);
  ry = std::max(0.f, ry);
  auto ramp = fixedRamp(layer.stops, rx);
  if (!ramp || ramp->empty()) return false;
  auto scale = std::max(1.f, ramp->back().at);
  std::vector<SkColor4f> colors;
  std::vector<float> positions;
  clippedRamp(*ramp, scale, colors, positions);
  if (colors.empty()) return false;
  rx *= scale;
  ry *= scale;
  if (!(rx > 1e-3f && ry > 1e-3f)) {
    paint.setColor(colors.back().toSkColor());
    paint.setShader(nullptr);
    paint.setStyle(SkPaint::kFill_Style);
    return true;
  }
  for (auto &p : positions) p /= scale;
  SkMatrix squash;
  squash.preScale(1, ry / rx, cx, cy);
  SkGradient gradient(
      SkGradient::Colors(SkSpan<const SkColor4f>(colors.data(), colors.size()),
                         SkSpan<const float>(positions.data(), positions.size()), SkTileMode::kClamp, nullptr),
      interpolation);
  auto shader = SkShaders::RadialGradient({cx, cy}, rx, gradient, &squash);
  if (!shader) return false;
  paint.setShader(std::move(shader));
  paint.setStyle(SkPaint::kFill_Style);
  return true;
}

void drawTile(SkCanvas &canvas, const Background &background, const SkRect &area) {
  if (!background.tile) {
    SkPaint paint;
    if (!paintLayer(background.layer, area, paint)) return;
    canvas.drawRect(area, paint);
    return;
  }
  const auto &x = background.tile->x;
  const auto &y = background.tile->y;
  auto origin = SkPoint::Make(area.left() + x.start, area.top() + y.start);
  auto tileRect = SkRect::MakeWH(x.length, y.length);
  if (tileRect.isEmpty()) return;
  if (x.step == 0 && y.step == 0) {
    auto rect = SkRect::MakeXYWH(origin.x(), origin.y(), x.length, y.length);
    SkPaint paint;
    if (!paintLayer(background.layer, rect, paint)) return;
    auto visible = rect;
    if (visible.intersect(area)) canvas.drawRect(visible, paint);
    return;
  }
  SkPaint paint;
  if (!paintLayer(background.layer, tileRect, paint)) return;
  auto cycle = SkRect::MakeWH(std::max(x.step, x.length), std::max(y.step, y.length));
  SkPictureRecorder recorder;
  auto *recording = recorder.beginRecording(cycle);
  recording->drawRect(tileRect, paint);
  auto picture = recorder.finishRecordingAsPicture();
  if (!picture) return;
  auto tx = x.step == 0 ? SkTileMode::kDecal : SkTileMode::kRepeat;
  auto ty = y.step == 0 ? SkTileMode::kDecal : SkTileMode::kRepeat;
  SkMatrix matrix = SkMatrix::Translate(origin.x(), origin.y());
  auto shader = picture->makeShader(tx, ty, SkFilterMode::kNearest, &matrix, &cycle);
  if (!shader) return;
  SkPaint fill;
  fill.setShader(std::move(shader));
  canvas.drawRect(area, fill);
}

void edge(SkCanvas &canvas, const SkRRect &outer, float width, uint32_t rgba, uint8_t style, bool aa) {
  SkPaint paint;
  paint.setColor(color(rgba));
  paint.setAntiAlias(aa);
  if (style == 0) {
    canvas.drawRRect(outer, paint);
    return;
  }
  width = std::min({width, outer.width(), outer.height()});
  if (width <= 0) return;
  SkScalar pattern[2];
  SkPaint::Cap cap;
  if (style == 1) {
    cap = SkPaint::kRound_Cap;
    pattern[0] = 0;
    pattern[1] = width * 2;
  } else {
    cap = SkPaint::kButt_Cap;
    pattern[0] = width * 3;
    pattern[1] = width * 3;
  }
  auto dash = SkDashPathEffect::Make(pattern, 0);
  if (!dash) return;
  paint.setAntiAlias(true);
  paint.setStyle(SkPaint::kStroke_Style);
  paint.setStrokeCap(cap);
  paint.setStrokeWidth(width);
  paint.setPathEffect(std::move(dash));
  auto center = outer;
  center.inset(width * 0.5f, width * 0.5f);
  if (center.isEmpty()) {
    auto bounds = outer.rect();
    if (bounds.width() >= bounds.height())
      canvas.drawLine(bounds.left(), bounds.centerY(), bounds.right(), bounds.centerY(), paint);
    else
      canvas.drawLine(bounds.centerX(), bounds.top(), bounds.centerX(), bounds.bottom(), paint);
  } else {
    canvas.drawPath(SkPath::RRect(center), paint);
  }
}

std::array<float, 20> filterMatrix(uint32_t kind, float value, bool &ok) {
  ok = true;
  std::array<float, 20> m{1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0};
  auto t = std::min(value, 1.f);
  if (kind == 1 || kind == 2 || kind == 5) {
    float factor = value, offset = 0;
    if (kind == 2) offset = (1 - value) / 2;
    else if (kind == 5) { factor = 1 - 2 * t; offset = t; }
    for (int i = 0; i < 3; ++i) { m[i * 6] = factor; m[i * 5 + 4] = offset; }
    return m;
  }
  if (kind == 3 || kind == 7 || kind == 8) {
    float weights[3][3];
    if (kind == 3) {
      for (auto &row : weights) { row[0] = 0.2126f; row[1] = 0.7152f; row[2] = 0.0722f; }
    } else if (kind == 7) {
      for (auto &row : weights) { row[0] = 0.213f; row[1] = 0.715f; row[2] = 0.072f; }
    } else {
      weights[0][0] = 0.393f; weights[0][1] = 0.769f; weights[0][2] = 0.189f;
      weights[1][0] = 0.349f; weights[1][1] = 0.686f; weights[1][2] = 0.168f;
      weights[2][0] = 0.272f; weights[2][1] = 0.534f; weights[2][2] = 0.131f;
    }
    auto amount = kind == 7 ? 1 - value : t;
    for (int row = 0; row < 3; ++row)
      for (int col = 0; col < 3; ++col)
        m[row * 5 + col] += (weights[row][col] - m[row * 5 + col]) * amount;
    return m;
  }
  if (kind == 4) {
    auto radians = value * float(std::acos(-1.0)) / 180.f;
    auto s = std::sin(radians), c = std::cos(radians);
    float base[3] = {0.213f, 0.715f, 0.072f};
    float skew[3][3] = {{-0.213f, -0.715f, 0.928f}, {0.143f, 0.140f, -0.283f}, {-0.787f, 0.715f, 0.072f}};
    for (int row = 0; row < 3; ++row)
      for (int col = 0; col < 3; ++col)
        m[row * 5 + col] = base[col] + c * (m[row * 5 + col] - base[col]) + s * skew[row][col];
    return m;
  }
  if (kind == 6) { m[18] = t; return m; }
  ok = false;
  return m;
}

std::array<float, 20> identityMatrix() {
  return {1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0};
}

}

SkiaFilter skiaDecodeFilter(const std::vector<uint8_t> &bytes) {
  SkiaFilter result;
  if (bytes.empty() || bytes.size() % sizeof(fb_filter) != 0) return result;
  size_t count = bytes.size() / sizeof(fb_filter);
  if (count == 0 || count > 32) return result;
  for (size_t i = 0; i < count; ++i) {
    fb_filter filter{};
    std::memcpy(&filter, bytes.data() + i * sizeof(fb_filter), sizeof(fb_filter));
    auto kind = filter.kind;
    auto value = filter.value, x = filter.x, y = filter.y;
    if (!std::isfinite(value) || !std::isfinite(x) || !std::isfinite(y) || std::abs(value) > 1e6f ||
        std::abs(x) > 1e6f || std::abs(y) > 1e6f)
      return {};
    if (value < 0 && kind != 4) return {};
    if ((kind == 0 || kind == 9) && value > 256) return {};
    if (kind != 9 && (x != 0 || y != 0 || filter.rgba != 0)) return {};
    if (kind > 9) return {};
    if (kind == 0 && value == 0) continue;
    if (kind == 0) {
      result.image = SkImageFilters::Blur(value, value, std::move(result.image));
    } else if (kind == 9) {
      result.shadow = true;
      result.image = SkImageFilters::DropShadow(x, y, value, value, color(filter.rgba),
                                                std::move(result.image));
    } else {
      bool ok = false;
      auto matrix = filterMatrix(kind, value, ok);
      if (!ok) return {};
      result.image = SkImageFilters::ColorFilter(
          SkColorFilters::Matrix(matrix.data()), std::move(result.image));
    }
    if (!result.image) return {};
  }
  if (!result.image) {
    auto identity = identityMatrix();
    result.image = SkImageFilters::ColorFilter(SkColorFilters::Matrix(identity.data()), nullptr);
  }
  return result;
}

bool skiaExpandFilterBounds(const std::vector<uint8_t> &bytes, const SkRect &local, const SkMatrix &transform,
                            SkRect &bounds) {
  if (bytes.empty()) return false;
  if (bytes.size() % sizeof(fb_filter) != 0) return false;
  size_t count = bytes.size() / sizeof(fb_filter);
  if (count == 0 || count > 32) return false;
  bool expand = false;
  for (size_t i = 0; i < count; ++i) {
    fb_filter filter{};
    std::memcpy(&filter, bytes.data() + i * sizeof(fb_filter), sizeof(fb_filter));
    if (!std::isfinite(filter.value) || !std::isfinite(filter.x) || !std::isfinite(filter.y) ||
        std::abs(filter.value) > 1e6f || std::abs(filter.x) > 1e6f || std::abs(filter.y) > 1e6f)
      return false;
    if (filter.kind == 0 && filter.value > 0) {
      auto margin = transform.getMaxScale() * filter.value * 3.f;
      if (!bounds.isFinite()) bounds = transform.mapRect(local);
      bounds.outset(margin, margin);
      expand = true;
    } else if (filter.kind == 9) {
      auto cast = local;
      cast.offset(filter.x, filter.y);
      auto projected = transform.mapRect(cast);
      auto margin = transform.getMaxScale() * filter.value * 1.5f;
      projected.outset(margin, margin);
      if (!bounds.isFinite()) bounds = transform.mapRect(local);
      bounds.join(projected);
      expand = true;
    }
  }
  return expand;
}

void skiaDrawOutline(SkCanvas &canvas, const fb_mutation &props, const SkRRect &outer, bool aa) {
  float width = props.outline_width;
  if (!(width > 0) || !props.outline_color) return;
  float offset = props.outline_offset;
  SkRRect ring = outer;
  ring.outset(offset + width, offset + width);
  if (ring.isEmpty()) return;
  SkRRect inner = outer;
  inner.outset(offset, offset);
  canvas.save();
  if (!inner.isEmpty()) canvas.clipRRect(inner, SkClipOp::kDifference, aa);
  canvas.clipRRect(ring, SkClipOp::kIntersect, aa);
  edge(canvas, ring, width, props.outline_color, uint8_t(props.outline_style), aa);
  canvas.restore();
}

bool skiaExpandOutlineBounds(const fb_mutation &props, const SkRect &local, const SkMatrix &transform, SkRect &bounds) {
  if (!(props.outline_width > 0) || !props.outline_color) return false;
  float spread = std::max(0.f, props.outline_offset + props.outline_width);
  auto cast = local;
  cast.outset(spread, spread);
  auto projected = transform.mapRect(cast);
  if (!bounds.isFinite()) bounds = transform.mapRect(local);
  bounds.join(projected);
  return true;
}

void skiaDrawBorder(SkCanvas &canvas, const fb_mutation &props, const SkRRect &outer, bool aa, bool clip) {
  const auto &widths = props.border_widths;
  const auto &colors = props.border_colors;
  const auto top = widths[0], right = widths[1], bottom = widths[2], left = widths[3];
  const auto w = props.layout.width, h = props.layout.height;
  auto span = [](float size, float start, float end) {
    if (start + end > size) {
      auto split = size * start / (start + end);
      return std::pair{split, split};
    }
    return std::pair{start, size - end};
  };
  auto [x0, x1] = span(w, left, right);
  auto [y0, y1] = span(h, top, bottom);
  auto innerBounds = SkRect::MakeLTRB(x0, y0, x1, y1);
  const auto &styles = props.border_styles;
  canvas.save();
  SkRRect innerClip;
  bool hasInnerClip = !innerBounds.isEmpty();
  if (hasInnerClip) {
    auto radii = outer.radii();
    SkVector corners[4];
    for (int i = 0; i < 4; ++i) {
      auto dx = (i == 0 || i == 3) ? left : right;
      auto dy = i < 2 ? top : bottom;
      corners[i] = {std::max(0.f, radii[i].x() - dx), std::max(0.f, radii[i].y() - dy)};
    }
    innerClip = SkRRect::MakeRectRadii(innerBounds, corners);
    canvas.clipRRect(innerClip, SkClipOp::kDifference, aa);
  }
  bool uniformColors = colors[0] == colors[1] && colors[0] == colors[2] && colors[0] == colors[3];
  bool uniformStyles = styles[0] == styles[1] && styles[0] == styles[2] && styles[0] == styles[3];
  bool uniformWidths = top == right && top == bottom && top == left;
  bool uniform = uniformColors && uniformStyles && (styles[0] == 0 || uniformWidths);
  if (!uniform || styles[0] != 0) canvas.clipRRect(outer, SkClipOp::kIntersect, aa);
  if (uniform) {
    edge(canvas, outer, top, colors[0], styles[0], aa);
  } else {
    auto corners = SkRect::MakeWH(w, h).toQuad();
    auto center = innerBounds.center();
    auto inner = innerBounds.toQuad();
    for (int i = 0; i < 4; ++i) {
      if (widths[i] == 0) continue;
      auto j = (i + 1) % 4;
      SkPoint points[5] = {corners[i], corners[j], inner[j], center, inner[i]};
      auto region = SkPath::Polygon(SkSpan<const SkPoint>(points, 5), true);
      if (styles[i] == 0) {
        SkPaint paint;
        paint.setColor(color(colors[i]));
        canvas.drawPath(region, paint);
      } else {
        canvas.save();
        canvas.clipPath(region, SkClipOp::kIntersect, false);
        edge(canvas, outer, widths[i], colors[i], styles[i], aa);
        canvas.restore();
      }
    }
  }
  canvas.restore();
  if (clip && hasInnerClip) canvas.clipRRect(innerClip, SkClipOp::kIntersect, aa);
}

void skiaDrawEffectsOuter(SkCanvas &canvas, const std::vector<uint8_t> &bytes, const SkRRect &shape) {
  auto effects = decodeEffects(bytes);
  if (!effects) return;
  bool any = false;
  for (const auto &shadow : effects->shadows) if (!shadow.inset) any = true;
  if (!any) return;
  auto aa = antialias(canvas, shape);
  canvas.save();
  canvas.clipRRect(shape, SkClipOp::kDifference, aa);
  for (auto it = effects->shadows.rbegin(); it != effects->shadows.rend(); ++it) {
    const auto &shadow = *it;
    if (shadow.inset) continue;
    SkPaint paint;
    paint.setAntiAlias(aa || shadow.blur > 0);
    paint.setColor(color(shadow.rgba));
    blurPaint(paint, shadow.blur);
    auto cast = shape;
    cast.outset(shadow.spread, shadow.spread);
    cast.offset(shadow.x, shadow.y);
    canvas.drawRRect(cast, paint);
  }
  canvas.restore();
}

void skiaDrawEffectsInner(SkCanvas &canvas, const std::vector<uint8_t> &bytes, const SkRRect &shape) {
  auto effects = decodeEffects(bytes);
  if (!effects) return;
  bool inset = false;
  for (const auto &shadow : effects->shadows) if (shadow.inset) inset = true;
  if (effects->layers.empty() && !inset) return;
  canvas.save();
  canvas.clipRRect(shape, SkClipOp::kIntersect, antialias(canvas, shape));
  auto area = padding(shape, effects->border);
  if (!area.isEmpty()) {
    auto bounds = area.rect();
    for (auto it = effects->layers.rbegin(); it != effects->layers.rend(); ++it) drawTile(canvas, *it, bounds);
    if (inset) {
      canvas.clipRRect(area, SkClipOp::kIntersect, antialias(canvas, area));
      for (auto it = effects->shadows.rbegin(); it != effects->shadows.rend(); ++it)
        if (it->inset) innerShadow(canvas, area, *it);
    }
  }
  canvas.restore();
}

bool skiaExpandEffectsBounds(const std::vector<uint8_t> &bytes, const SkRect &local, const SkMatrix &transform,
                             SkRect &bounds) {
  auto effects = decodeEffects(bytes);
  if (!effects) return false;
  bool expand = false;
  for (const auto &shadow : effects->shadows) {
    if (shadow.inset) continue;
    auto spread = std::max(0.f, shadow.spread);
    auto cast = local;
    cast.outset(spread, spread);
    cast.offset(shadow.x, shadow.y);
    auto projected = transform.mapRect(cast);
    auto margin = transform.getMaxScale() * shadow.blur * 1.5f;
    projected.outset(margin, margin);
    bounds.join(projected);
    expand = true;
  }
  return expand;
}
