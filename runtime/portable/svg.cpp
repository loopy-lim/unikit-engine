#include "host.h"
#include "svg.h"
#include <include/core/SkCanvas.h>
#include <include/core/SkPath.h>
#include <include/effects/SkDashPathEffect.h>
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
SkPath geometry(const SvgNode &node, Bounds box) {
  using namespace facebook::react;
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
struct Style {
  SvgBrush fill{SvgBrushKind::Solid, SK_ColorBLACK}, stroke{};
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
  void draw(SkCanvas &canvas, SkPath path, Bounds box) const {
    path.setFillType(rule ? SkPathFillType::kWinding : SkPathFillType::kEvenOdd);
    for (bool outline : {false, true}) {
      auto brush = outline ? stroke : fill;
      if (brush.kind != SvgBrushKind::Solid && brush.kind != SvgBrushKind::CurrentColor) continue;
      SkPaint paint;
      paint.setAntiAlias(true);
      paint.setColor(brush.kind == SvgBrushKind::CurrentColor ? color : brush.argb);
      paint.setAlphaf(paint.getAlphaf() * std::clamp(outline ? strokeAlpha : fillAlpha, 0.f, 1.f));
      if (outline) {
        if (!(width > 0)) continue;
        paint.setStyle(SkPaint::kStroke_Style);
        paint.setStrokeWidth(width);
        paint.setStrokeCap(SkPaint::Cap(std::clamp(cap, 0, 2)));
        paint.setStrokeJoin(SkPaint::Join(std::clamp(join, 0, 2)));
        paint.setStrokeMiter(std::max(1.f, miter));
        if (dash && !dash->empty() && dash->size() <= kDesktopSvgMaxDashCount) {
          std::vector<float> intervals;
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
  auto visit = [&](auto &self, int id, Style style) -> void {
    auto &node = nodes.at(id);
    if (!node.svg || node.props.kind != 13) return;
    auto &p = static_cast<const DesktopSvgRenderableProps &>(*node.svg->props);
    if (p.display == "none" || p.opacity <= 0) return;
    SkAutoCanvasRestore restore(&canvas, true);
    if (auto matrix = facebook::react::detail::resolveSvgMatrix(p)) {
      auto &m = *matrix;
      canvas.concat(SkMatrix::MakeAll(m[0], m[2], m[4], m[1], m[3], m[5], 0, 0, 1));
    }
    if (p.opacity < 1) canvas.saveLayerAlphaf(nullptr, p.opacity);
    style.merge(p, box);
    if (node.svg->handle != DesktopSvgGroup::Handle()) style.draw(canvas, geometry(*node.svg, box), box);
    for (int child : node.children) self(self, child, style);
  };
  Style style;
  if (view.color.valid) style.color = view.color.argb;
  for (int child : root.children) visit(visit, child, style);
}
