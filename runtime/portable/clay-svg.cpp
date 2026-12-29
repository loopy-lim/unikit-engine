#include "host.h"
#include "svg.h"
#include <algorithm>
#include <cmath>
#include <fmt/format.h>

using namespace facebook::react;

namespace {
std::string ink(uint32_t argb) {
  if (argb >> 24 == 255) return fmt::format("#{:06x}", argb & 0xffffff);
  return fmt::format("rgba({},{},{},{})", (argb >> 16) & 255, (argb >> 8) & 255, argb & 255, (argb >> 24) / 255.f);
}

std::string brush(SvgBrush b) {
  if (b.kind == SvgBrushKind::Solid) return ink(b.argb);
  return b.kind == SvgBrushKind::CurrentColor ? "currentColor" : "none";
}

std::string length(SvgLength n) {
  constexpr const char *units[]{"", "%", "em", "ex", "pt", "pc", "mm", "cm", "in"};
  if (!n.valid || !std::isfinite(n.value) || n.unit >= std::size(units)) return "0";
  return fmt::format("{}{}", n.value, units[n.unit]);
}

void shape(const Scene &scene, const Scene::Node &node, std::string &out, unsigned depth) {
  if (!node.svg || node.props.kind != 13) return;
  if (depth > 64 || out.size() > 1024 * 1024) throw std::length_error("SVG exceeds drawing budget");
  auto &s = *node.svg;
  auto &p = static_cast<const DesktopSvgRenderableProps &>(*s.props);
  if (p.display == "none") return;
  bool group = s.handle == DesktopSvgGroup::Handle();
  if (group) out += "<g";
  else if (s.handle == DesktopSvgPath::Handle()) {
    auto &d = static_cast<const DesktopSvgPathProps &>(p).d;
    if (d.size() > kDesktopSvgMaxPathBytes || d.find_first_not_of("MmZzLlHhVvCcSsQqTtAaEe0123456789+.,- \t\n\r") != std::string::npos)
      throw std::invalid_argument("Invalid SVG path");
    out += fmt::format("<path d=\"{}\"", d);
  } else if (s.handle == DesktopSvgRect::Handle()) {
    auto &r = static_cast<const DesktopSvgRectProps &>(p);
    out += fmt::format("<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\"", length(r.x), length(r.y), length(r.rectWidth), length(r.rectHeight));
    if (r.rx.valid) out += fmt::format(" rx=\"{}\"", length(r.rx));
    if (r.ry.valid) out += fmt::format(" ry=\"{}\"", length(r.ry));
  } else if (s.handle == DesktopSvgCircle::Handle()) {
    auto &c = static_cast<const DesktopSvgCircleProps &>(p);
    out += fmt::format("<circle cx=\"{}\" cy=\"{}\" r=\"{}\"", length(c.cx), length(c.cy), length(c.r));
  } else if (s.handle == DesktopSvgEllipse::Handle()) {
    auto &e = static_cast<const DesktopSvgEllipseProps &>(p);
    out += fmt::format("<ellipse cx=\"{}\" cy=\"{}\" rx=\"{}\" ry=\"{}\"", length(e.cx), length(e.cy), length(e.rx), length(e.ry));
  } else if (s.handle == DesktopSvgLine::Handle()) {
    auto &l = static_cast<const DesktopSvgLineProps &>(p);
    out += fmt::format("<line x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\"", length(l.x1), length(l.y1), length(l.x2), length(l.y2));
  } else return;
  auto mask = p.propMask.bits;
  if (p.color.valid) out += fmt::format(" color=\"{}\"", ink(p.color.argb));
  if (mask & kSvgPropFill) out += fmt::format(" fill=\"{}\"", brush(p.fill));
  if (mask & kSvgPropStroke) out += fmt::format(" stroke=\"{}\"", brush(p.stroke));
  if (mask & kSvgPropStrokeWidth) out += fmt::format(" stroke-width=\"{}\"", length(p.strokeWidth));
  if (mask & kSvgPropFillOpacity) out += fmt::format(" fill-opacity=\"{}\"", p.fillOpacity);
  if (mask & kSvgPropStrokeOpacity) out += fmt::format(" stroke-opacity=\"{}\"", p.strokeOpacity);
  if (mask & kSvgPropFillRule) out += fmt::format(" fill-rule=\"{}\"", p.fillRule ? "nonzero" : "evenodd");
  if (mask & kSvgPropStrokeLinecap) out += fmt::format(" stroke-linecap=\"{}\"", p.strokeLinecap == 1 ? "round" : p.strokeLinecap == 2 ? "square" : "butt");
  if (mask & kSvgPropStrokeLinejoin) out += fmt::format(" stroke-linejoin=\"{}\"", p.strokeLinejoin == 1 ? "round" : p.strokeLinejoin == 2 ? "bevel" : "miter");
  if (p.opacity < 1) out += fmt::format(" opacity=\"{}\"", p.opacity);
  auto &m = p.matrix;
  if (m.size() == 6) out += fmt::format(" transform=\"matrix({} {} {} {} {} {})\"", m[0], m[1], m[2], m[3], m[4], m[5]);
  if (group) {
    out += ">";
    for (auto tag : node.children) shape(scene, scene.nodes.at(tag), out, depth + 1);
    out += "</g>";
  } else out += "/>";
}
}

std::string claySvg(const Scene &scene, const Scene::Node &node, float left, float top, float width, float height) {
  auto &p = static_cast<const DesktopSvgViewProps &>(*node.svg->props);
  auto &l = node.props.layout;
  if (!(width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 8388608))
    throw std::length_error("SVG exceeds pixel budget");
  float sx = 1, sy = 1, x = 0, y = 0;
  if (p.vbWidth > 0 && p.vbHeight > 0) {
    sx = l.width / p.vbWidth;
    sy = l.height / p.vbHeight;
    if (p.align != "none" && p.meetOrSlice != 2) sx = sy = p.meetOrSlice == 1 ? std::max(sx, sy) : std::min(sx, sy);
    auto align = [&](const char *min, const char *max) { return p.align.find(min) != std::string::npos ? 0.f : p.align.find(max) != std::string::npos ? 1.f : .5f; };
    x = (l.width - p.vbWidth * sx) * align("xMin", "xMax") - p.minX * sx;
    y = (l.height - p.vbHeight * sy) * align("YMin", "YMax") - p.minY * sy;
  }
  auto out = fmt::format("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{}\" height=\"{}\" viewBox=\"{} {} {} {}\" preserveAspectRatio=\"none\" color=\"{}\">",
      width, height, (left - x) / sx, (top - y) / sy, width / sx, height / sy, ink(p.color.valid ? p.color.argb : 0xff000000));
  for (auto tag : node.children) shape(scene, scene.nodes.at(tag), out, 1);
  return out + "</svg>";
}
