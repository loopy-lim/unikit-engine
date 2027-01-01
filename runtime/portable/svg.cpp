#include "host.h"
#include "svg.h"
#include <algorithm>
#include <cctype>
#include <climits>
#include <cstdint>
#include <cmath>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>
#include <include/core/SkCanvas.h>
#include <include/core/SkColor.h>
#include <include/core/SkMatrix.h>
#include <include/core/SkPaint.h>
#include <include/core/SkPath.h>
#include <include/core/SkShader.h>
#include <include/effects/SkDashPathEffect.h>
#include <include/effects/SkGradient.h>
#include <include/utils/SkParsePath.h>

using namespace facebook::react;
namespace {
struct Bounds {
  float w, h;
  float diagonal() const { return std::hypot(w, h) / std::sqrt(2.f); }
};
float length(SvgLength value, float base) {
  const float units[] = {1, base / 100, 16, 8, 96.f / 72, 16, 96.f / 25.4f, 96.f / 2.54f, 96};
  return value.valid && value.unit < std::size(units) ? value.value * units[value.unit] : 0;
}
float bboxLength(SvgLength value, float fallback) {
  if (!value.valid || !std::isfinite(value.value)) return fallback;
  if (value.unit == 0) return value.value;
  if (value.unit == 1) return value.value / 100.f;
  return length(value, 1);
}
float userLength(SvgLength value, float base, float fallback) {
  if (!value.valid || !std::isfinite(value.value)) return fallback;
  return length(value, base);
}
bool validId(std::string_view name) {
  if (name.empty() || name.size() > 128) return false;
  auto isAlpha = [](unsigned char c) { return std::isalpha(c) || c == '_'; };
  if (!isAlpha(static_cast<unsigned char>(name.front()))) return false;
  for (unsigned char c : name) {
    if (!(std::isalnum(c) || c == '_' || c == '-' || c == '.' || c == ':')) return false;
  }
  return true;
}
SkPath geometry(const SvgNode &node, Bounds box) {
  auto x = [&](SvgLength n) { return length(n, box.w); };
  auto y = [&](SvgLength n) { return length(n, box.h); };
  if (node.handle == DesktopSvgPath::Handle()) {
    auto &d = static_cast<const DesktopSvgPathProps &>(*node.props).d;
    if (d.size() <= kDesktopSvgMaxPathBytes) return SkParsePath::FromSVGString(d.c_str()).value_or(SkPath{});
  } else if (node.handle == DesktopSvgRect::Handle()) {
    auto &p = static_cast<const DesktopSvgRectProps &>(*node.props);
    auto rect = SkRect::MakeXYWH(x(p.x), y(p.y), x(p.rectWidth), y(p.rectHeight));
    if (!rect.isEmpty()) return SkPath::RRect(rect, p.rx.valid ? x(p.rx) : y(p.ry), p.ry.valid ? y(p.ry) : x(p.rx));
  } else if (node.handle == DesktopSvgCircle::Handle()) {
    auto &p = static_cast<const DesktopSvgCircleProps &>(*node.props);
    return SkPath::Circle(x(p.cx), y(p.cy), length(p.r, box.diagonal()));
  } else if (node.handle == DesktopSvgEllipse::Handle()) {
    auto &p = static_cast<const DesktopSvgEllipseProps &>(*node.props);
    auto rx = x(p.rx), ry = y(p.ry);
    if (rx > 0 && ry > 0) return SkPath::Oval(SkRect::MakeXYWH(x(p.cx) - rx, y(p.cy) - ry, 2 * rx, 2 * ry));
  } else if (node.handle == DesktopSvgLine::Handle()) {
    auto &p = static_cast<const DesktopSvgLineProps &>(*node.props);
    return SkPath::Line({x(p.x1), y(p.y1)}, {x(p.x2), y(p.y2)});
  }
  return {};
}

bool gradientPaint(const SvgNode &node, const SkRect &bbox, float viewportW, float viewportH, SkPaint &paint) {
  if (!node.props) return false;
  auto &p = static_cast<const DesktopGradientProps &>(*node.props);
  bool radial = node.handle == DesktopSvgRadial::Handle();
  if (p.stops.empty() || p.stops.size() % 2 || p.stops.size() > 2048) return false;
  size_t count = p.stops.size() / 2;
  std::vector<SkColor4f> colors;
  std::vector<float> positions;
  colors.reserve(count);
  positions.reserve(count);
  float lastOffset = 0;
  for (size_t i = 0; i < count; ++i) {
    double offset = p.stops[i * 2];
    double rawColor = p.stops[i * 2 + 1];
    if (!std::isfinite(offset) || !std::isfinite(rawColor) || std::trunc(rawColor) != rawColor ||
        rawColor < double(INT32_MIN) || rawColor > double(UINT32_MAX))
      return false;
    float position = std::clamp(float(offset), 0.f, 1.f);
    if (i && position < lastOffset) position = lastOffset;
    lastOffset = position;
    uint32_t argb = uint32_t(int64_t(rawColor));
    colors.push_back(SkColor4f::FromColor(SkColor(argb)));
    positions.push_back(position);
  }
  if (colors.size() == 1) {
    colors.push_back(colors.front());
    positions.push_back(1.f);
  }
  SkMatrix transform;
  if (!p.transform.empty()) {
    if (p.transform.size() != 6) return false;
    for (double v : p.transform) if (!std::isfinite(v)) return false;
    transform = SkMatrix::MakeAll(float(p.transform[0]), float(p.transform[2]), float(p.transform[4]),
                                  float(p.transform[1]), float(p.transform[3]), float(p.transform[5]), 0, 0, 1);
  }
  bool userUnits = p.units == 1;
  SkMatrix bboxMatrix;
  if (!userUnits) {
    if (bbox.isEmpty()) return false;
    bboxMatrix = SkMatrix::MakeAll(bbox.width(), 0, bbox.left(), 0, bbox.height(), bbox.top(), 0, 0, 1);
  }
  SkMatrix base = SkMatrix::Concat(bboxMatrix, transform);
  SkGradient::Interpolation interpolation{
      SkGradient::Interpolation::InPremul::kYes,
      SkGradient::Interpolation::ColorSpace::kDestination,
      SkGradient::Interpolation::HueMethod::kShorter};
  SkGradient skGradient(
      SkGradient::Colors(SkSpan<const SkColor4f>(colors.data(), colors.size()),
                         SkSpan<const float>(positions.data(), positions.size()), SkTileMode::kClamp, nullptr),
      interpolation);
  if (!radial) {
    float x1 = userUnits ? userLength(p.x1, viewportW, 0) : bboxLength(p.x1, 0);
    float y1 = userUnits ? userLength(p.y1, viewportH, 0) : bboxLength(p.y1, 0);
    float x2 = userUnits ? userLength(p.x2, viewportW, viewportW) : bboxLength(p.x2, 1);
    float y2 = userUnits ? userLength(p.y2, viewportH, 0) : bboxLength(p.y2, 0);
    SkPoint pts[2] = {{x1, y1}, {x2, y2}};
    auto shader = SkShaders::LinearGradient(pts, skGradient, &base);
    if (!shader) return false;
    paint.setShader(std::move(shader));
    return true;
  }
  float cx = userUnits ? userLength(p.cx, viewportW, viewportW * 0.5f) : bboxLength(p.cx, 0.5f);
  float cy = userUnits ? userLength(p.cy, viewportH, viewportH * 0.5f) : bboxLength(p.cy, 0.5f);
  float rx;
  float ry;
  if (userUnits) {
    rx = p.rx.valid ? userLength(p.rx, viewportW, 0) : (p.ry.valid ? userLength(p.ry, viewportH, 0) : viewportW * 0.5f);
    ry = p.ry.valid ? userLength(p.ry, viewportH, 0) : (p.rx.valid ? userLength(p.rx, viewportW, 0) : viewportH * 0.5f);
  } else {
    float fallback = 0.5f;
    float rxv = p.rx.valid ? bboxLength(p.rx, fallback) : -1;
    float ryv = p.ry.valid ? bboxLength(p.ry, fallback) : -1;
    if (rxv < 0 && ryv < 0) rx = ry = fallback;
    else if (rxv < 0) rx = ryv;
    else if (ryv < 0) ry = rxv;
    else { rx = rxv; ry = ryv; }
  }
  if (!(std::isfinite(cx) && std::isfinite(cy) && std::isfinite(rx) && std::isfinite(ry))) return false;
  if (rx <= 0 || ry <= 0) {
    paint.setColor(SkColor(uint32_t(int64_t(p.stops.back()))));
    return true;
  }
  SkMatrix shape;
  shape.setScale(rx, ry);
  shape.postTranslate(cx, cy);
  SkMatrix local = SkMatrix::Concat(base, shape);
  auto shader = SkShaders::RadialGradient({0, 0}, 1.f, skGradient, &local);
  if (!shader) return false;
  paint.setShader(std::move(shader));
  return true;
}

struct Style {
  SvgBrush fill{SvgBrushKind::Solid, 0xff000000u}, stroke{};
  SkColor color = SK_ColorBLACK;
  float fillAlpha = 1, strokeAlpha = 1, width = 1, miter = 4, offset = 0;
  int rule = 1, cap = 0, join = 0;
  const std::vector<SvgLength> *dash = nullptr;
  void merge(const DesktopSvgRenderableProps &p, Bounds box) {
    auto mask = p.propMask.bits;
    if (p.color.valid) color = p.color.argb;
    if (mask & kSvgPropFill) fill = p.fill;
    if (mask & kSvgPropStroke) stroke = p.stroke;
    if (mask & kSvgPropFillOpacity) fillAlpha = p.fillOpacity;
    if (mask & kSvgPropStrokeOpacity) strokeAlpha = p.strokeOpacity;
    if (mask & kSvgPropFillRule) rule = p.fillRule;
    if (mask & kSvgPropStrokeWidth) width = length(p.strokeWidth, box.diagonal());
    if (mask & kSvgPropStrokeLinecap) cap = p.strokeLinecap;
    if (mask & kSvgPropStrokeLinejoin) join = p.strokeLinejoin;
    if (mask & kSvgPropStrokeMiterlimit) miter = p.strokeMiterlimit;
    if (mask & kSvgPropStrokeDasharray) dash = &p.strokeDasharray;
    if (mask & kSvgPropStrokeDashoffset) offset = p.strokeDashoffset;
  }
  void draw(SkCanvas &canvas, SkPath path, Bounds box,
            const std::unordered_map<std::string, const SvgNode *> &gradients) const {
    path.setFillType(rule ? SkPathFillType::kWinding : SkPathFillType::kEvenOdd);
    auto bbox = path.getBounds();
    for (bool outline : {false, true}) {
      auto brush = outline ? stroke : fill;
      if (brush.kind == SvgBrushKind::None || brush.kind == SvgBrushKind::Unsupported) continue;
      SkPaint paint;
      paint.setAntiAlias(true);
      float alpha = std::clamp(outline ? strokeAlpha : fillAlpha, 0.f, 1.f);
      if (brush.kind == SvgBrushKind::Reference) {
        if (!validId(brush.reference)) continue;
        auto it = gradients.find(brush.reference);
        if (it == gradients.end() || !it->second || !gradientPaint(*it->second, bbox, box.w, box.h, paint)) continue;
        paint.setAlphaf(paint.getAlphaf() * alpha);
      } else {
        paint.setColor(brush.kind == SvgBrushKind::CurrentColor ? color : brush.argb);
        paint.setAlphaf(paint.getAlphaf() * alpha);
      }
      if (outline) {
        if (!(width > 0)) continue;
        paint.setStyle(SkPaint::kStroke_Style);
        paint.setStrokeWidth(width);
        paint.setStrokeCap(SkPaint::Cap(std::clamp(cap, 0, 2)));
        paint.setStrokeJoin(SkPaint::Join(std::clamp(join, 0, 2)));
        paint.setStrokeMiter(std::max(1.f, miter));
        if (dash && !dash->empty() && dash->size() <= kDesktopSvgMaxDashCount) {
          std::vector<float> intervals;
          intervals.reserve(dash->size() * (dash->size() % 2 + 1));
          for (size_t i = 0; i < dash->size() * (dash->size() % 2 + 1); ++i)
            intervals.push_back(length((*dash)[i % dash->size()], box.diagonal()));
          paint.setPathEffect(SkDashPathEffect::Make(intervals, offset));
        }
      }
      canvas.drawPath(path, paint);
    }
  }
};
}

void Scene::paintSvg(SkCanvas &canvas, int tag) const {
  const auto &root = nodes.at(tag);
  if (!root.svg) return;
  auto &view = static_cast<const DesktopSvgViewProps &>(*root.svg->props);
  Bounds box{root.props.layout.width, root.props.layout.height};
  canvas.clipRect(SkRect::MakeWH(box.w, box.h));
  if (view.vbWidth > 0 && view.vbHeight > 0) {
    float sx = box.w / view.vbWidth, sy = box.h / view.vbHeight;
    int align = facebook::react::detail::encodeAlign(view.align);
    if (align) {
      sx = sy = view.meetOrSlice == 1 ? std::max(sx, sy) : std::min(sx, sy);
      canvas.translate((box.w - view.vbWidth * sx) * ((align - 1) % 3) / 2,
                       (box.h - view.vbHeight * sy) * ((align - 1) / 3) / 2);
    }
    canvas.scale(sx, sy);
    canvas.translate(-view.minX, -view.minY);
    box = {view.vbWidth, view.vbHeight};
  }
  std::unordered_map<std::string, const SvgNode *> gradients;
  auto collect = [&](auto &self, int id, int depth) -> void {
    if (depth > 256) return;
    auto it = nodes.find(id);
    if (it == nodes.end()) return;
    const auto &node = it->second;
    if (node.svg && (node.svg->handle == DesktopSvgLinear::Handle() || node.svg->handle == DesktopSvgRadial::Handle())) {
      const auto *props = static_cast<const DesktopGradientProps *>(node.svg->props.get());
      if (props && validId(props->name)) gradients.emplace(props->name, &*node.svg);
    }
    for (int child : node.children) self(self, child, depth + 1);
  };
  for (int child : root.children) collect(collect, child, 0);
  auto visit = [&](auto &self, int id, Style style) -> void {
    auto it = nodes.find(id);
    if (it == nodes.end()) return;
    auto &node = it->second;
    if (!node.svg || node.props.kind != 13) return;
    if (node.svg->handle == DesktopSvgDefs::Handle() || node.svg->handle == DesktopSvgLinear::Handle() ||
        node.svg->handle == DesktopSvgRadial::Handle())
      return;
    auto &p = static_cast<const DesktopSvgRenderableProps &>(*node.svg->props);
    if (p.display == "none" || p.opacity <= 0) return;
    SkAutoCanvasRestore restore(&canvas, true);
    if (auto matrix = facebook::react::detail::resolveSvgMatrix(p)) {
      auto &m = *matrix;
      canvas.concat(SkMatrix::MakeAll(m[0], m[2], m[4], m[1], m[3], m[5], 0, 0, 1));
    }
    if (p.opacity < 1) canvas.saveLayerAlphaf(nullptr, p.opacity);
    style.merge(p, box);
    if (node.svg->handle != DesktopSvgGroup::Handle())
      style.draw(canvas, geometry(*node.svg, box), box, gradients);
    for (int child : node.children) self(self, child, style);
  };
  Style style;
  if (view.color.valid) style.color = view.color.argb;
  for (int child : root.children) visit(visit, child, style);
}
