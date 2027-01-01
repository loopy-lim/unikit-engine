#pragma once
#include "host.h"
#include "svg.h"
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <fmt/format.h>
#include <folly/dynamic.h>
#include <string>
#include <string_view>
#include <vector>

namespace desktop_svg_xml {

inline const folly::dynamic *field(const std::shared_ptr<const facebook::react::SvgRawMap> &raw, std::string_view key) {
  if (!raw) return nullptr;
  auto it = raw->find(std::string(key));
  return it == raw->end() ? nullptr : &it->second;
}

struct MapView {
  const std::shared_ptr<const facebook::react::SvgRawMap> *raw;
  const folly::dynamic *field(std::string_view key) const { return desktop_svg_xml::field(*raw, key); }
};

inline bool number(const folly::dynamic *value, double &out) {
  if (!value || !value->isNumber()) return false;
  out = value->asDouble();
  return std::isfinite(out);
}

inline bool string(const folly::dynamic *value, std::string &out) {
  if (!value || !value->isString()) return false;
  out = value->asString();
  return true;
}

inline bool boolean(const folly::dynamic *value, bool &out) {
  if (!value || !value->isBool()) return false;
  out = value->asBool();
  return true;
}

inline std::string esc(std::string_view value) {
  std::string out;
  out.reserve(value.size() + 16);
  for (char c : value) {
    switch (c) {
      case '&': out += "&amp;"; break;
      case '<': out += "&lt;"; break;
      case '>': out += "&gt;"; break;
      case '"': out += "&quot;"; break;
      case '\'': out += "&apos;"; break;
      default: out.push_back(c); break;
    }
  }
  return out;
}

inline std::string num(double value) {
  if (!std::isfinite(value)) return "0";
  if (value == std::trunc(value) && std::abs(value) < 1e15) return fmt::format("{}", int64_t(value));
  return fmt::format("{:.6f}", value);
}

inline std::string colorText(const folly::dynamic *value) {
  if (!value || value->isNull()) return {};
  if (value->isString()) return value->asString();
  if (value->isNumber()) {
    uint32_t argb = uint32_t(int64_t(value->asDouble()));
    uint32_t a = (argb >> 24) & 0xff, r = (argb >> 16) & 0xff, g = (argb >> 8) & 0xff, b = argb & 0xff;
    if (a == 255) return fmt::format("#{:02x}{:02x}{:02x}", r, g, b);
    return fmt::format("rgba({},{},{},{:.6f})", r, g, b, a / 255.0);
  }
  if (value->isObject()) {
    for (const auto &item : value->items()) {
      if (!item.first.isString()) continue;
      if (item.first.asString() == "payload") return colorText(&item.second);
    }
  }
  return {};
}

inline std::string brushText(const folly::dynamic *value) {
  if (!value || value->isNull()) return "none";
  if (value->isString() || value->isNumber()) {
    auto text = colorText(value);
    return text.empty() ? "none" : text;
  }
  if (!value->isObject()) return {};
  std::string kind;
  const folly::dynamic *payload = nullptr;
  const folly::dynamic *ref = nullptr;
  for (const auto &item : value->items()) {
    if (!item.first.isString()) continue;
    const auto &key = item.first.asString();
    if (key == "type") {
      if (item.second.isNumber()) kind = num(item.second.asDouble());
    } else if (key == "payload") {
      payload = &item.second;
    } else if (key == "brushRef") {
      ref = &item.second;
    }
  }
  if (kind == "0") {
    auto text = colorText(payload);
    return text.empty() ? "none" : text;
  }
  if (kind == "1") {
    std::string id;
    if (!string(ref, id) || id.empty()) return "none";
    return id.starts_with("url(") ? id : "url(#" + id + ")";
  }
  if (kind == "2") return "currentColor";
  if (kind == "3") return "context-fill";
  if (kind == "4") return "context-stroke";
  return "none";
}

inline bool hasProp(const MapView &m, std::string_view name) {
  auto list = m.field("propList");
  if (!list || !list->isArray()) return false;
  for (size_t i = 0; i < list->size(); ++i) {
    const auto &entry = (*list)[i];
    if (entry.isString() && entry.asString() == name) return true;
  }
  return false;
}

inline std::string matrixText(const folly::dynamic *value) {
  if (!value || !value->isArray()) return {};
  if (value->size() != 6) return {};
  for (size_t i = 0; i < 6; ++i)
    if (!(*value)[i].isNumber() || !std::isfinite((*value)[i].asDouble())) return {};
  return fmt::format("matrix({} {} {} {} {} {})", num((*value)[0].asDouble()), num((*value)[1].asDouble()),
                     num((*value)[2].asDouble()), num((*value)[3].asDouble()), num((*value)[4].asDouble()),
                     num((*value)[5].asDouble()));
}

inline std::string lengthText(const folly::dynamic *value) {
  if (!value) return {};
  if (value->isNumber()) return num(value->asDouble());
  if (value->isString()) return value->asString();
  return {};
}

inline std::string spaceList(const folly::dynamic *value) {
  if (!value) return {};
  if (value->isNumber()) return num(value->asDouble());
  if (value->isString()) return value->asString();
  if (!value->isArray()) return {};
  std::string out;
  for (size_t i = 0; i < value->size(); ++i) {
    auto text = lengthText(&(*value)[i]);
    if (text.empty()) continue;
    if (!out.empty()) out += ' ';
    out += text;
  }
  return out;
}

inline void attr(std::string &out, const char *name, const std::string &value) {
  if (value.empty()) return;
  out += ' ';
  out += name;
  out += "=\"";
  out += esc(value);
  out += '"';
}

inline void appendLength(std::string &out, const char *name, const MapView &m, std::string_view key) {
  attr(out, name, lengthText(m.field(key)));
}

inline void appendNumber(std::string &out, const char *name, const MapView &m, std::string_view key) {
  double v = 0;
  if (number(m.field(key), v)) attr(out, name, num(v));
}

inline void appendCoordList(std::string &out, const char *name, const MapView &m, std::string_view key) {
  auto text = spaceList(m.field(key));
  if (!text.empty()) attr(out, name, text);
}

inline const char *meetName(const MapView &m) {
  double v = 0;
  if (!number(m.field("meetOrSlice"), v)) return "meet";
  if (int(v) == 1) return "slice";
  if (int(v) == 2) return "none";
  return "meet";
}

inline std::string preserveAspect(const MapView &m) {
  std::string align;
  if (!string(m.field("align"), align) || align.empty()) align = "xMidYMid";
  if (align == "none") return "none";
  auto meet = std::string(meetName(m));
  if (meet == "none") return "none";
  return align + " " + meet;
}

inline bool scalarLength(const folly::dynamic *value, double &amount, bool &percent);

inline void appendPresentation(std::string &out, const MapView &m, double strokeScale = 0) {
  if (auto *color = m.field("color")) {
    auto text = colorText(color);
    if (!text.empty()) attr(out, "color", text);
  }
  if (auto *opacity = m.field("opacity")) {
    double v = 0;
    if (number(opacity, v) && v >= 0 && v <= 1) attr(out, "opacity", num(v));
  }
  if (auto *display = m.field("display")) {
    std::string text;
    if (string(display, text) && text == "none") attr(out, "display", text);
  }
  if (auto *matrix = m.field("matrix")) attr(out, "transform", matrixText(matrix));
  if (auto *clip = m.field("clipPath")) {
    std::string id;
    if (string(clip, id) && !id.empty()) attr(out, "clip-path", id.starts_with("url(") ? id : "url(#" + id + ")");
  }
  if (auto *clipRule = m.field("clipRule")) {
    double v = 0;
    if (number(clipRule, v)) attr(out, "clip-rule", int(v) == 0 ? "evenodd" : "nonzero");
  }
  if (auto *mask = m.field("mask")) {
    std::string id;
    if (string(mask, id) && !id.empty()) attr(out, "mask", id.starts_with("url(") ? id : "url(#" + id + ")");
  }
  if (auto *filter = m.field("filter")) {
    std::string id;
    if (string(filter, id) && !id.empty()) attr(out, "filter", id.starts_with("url(") ? id : "url(#" + id + ")");
  }
  if (hasProp(m, "fill")) attr(out, "fill", brushText(m.field("fill")));
  if (hasProp(m, "fillOpacity")) appendNumber(out, "fill-opacity", m, "fillOpacity");
  if (hasProp(m, "fillRule")) {
    double v = 0;
    if (number(m.field("fillRule"), v)) attr(out, "fill-rule", int(v) == 0 ? "evenodd" : "nonzero");
  }
  if (hasProp(m, "stroke")) attr(out, "stroke", brushText(m.field("stroke")));
  if (hasProp(m, "strokeOpacity")) appendNumber(out, "stroke-opacity", m, "strokeOpacity");
  bool nonScaling = false;
  if (hasProp(m, "vectorEffect")) {
    double v = 0;
    if (number(m.field("vectorEffect"), v) && int(v) == 1) nonScaling = true;
  }
  if (hasProp(m, "strokeWidth")) {
    if (nonScaling && strokeScale > 0) {
      double amount = 0;
      bool percent = false;
      if (scalarLength(m.field("strokeWidth"), amount, percent) && !percent)
        attr(out, "stroke-width", num(amount * strokeScale));
      else
        appendLength(out, "stroke-width", m, "strokeWidth");
    } else {
      appendLength(out, "stroke-width", m, "strokeWidth");
    }
  }
  if (hasProp(m, "strokeLinecap")) {
    double v = 0;
    if (number(m.field("strokeLinecap"), v))
      attr(out, "stroke-linecap", int(v) == 1 ? "round" : int(v) == 2 ? "square" : "butt");
  }
  if (hasProp(m, "strokeLinejoin")) {
    double v = 0;
    if (number(m.field("strokeLinejoin"), v))
      attr(out, "stroke-linejoin", int(v) == 1 ? "round" : int(v) == 2 ? "bevel" : "miter");
  }
  if (hasProp(m, "strokeMiterlimit")) appendNumber(out, "stroke-miterlimit", m, "strokeMiterlimit");
  if (hasProp(m, "strokeDasharray")) attr(out, "stroke-dasharray", spaceList(m.field("strokeDasharray")));
  if (hasProp(m, "strokeDashoffset")) appendNumber(out, "stroke-dashoffset", m, "strokeDashoffset");
  if (hasProp(m, "vectorEffect")) {
    double v = 0;
    if (number(m.field("vectorEffect"), v) && int(v) == 1) attr(out, "vector-effect", "non-scaling-stroke");
  }
}

inline void appendFont(std::string &out, const MapView &m) {
  const folly::dynamic *font = m.field("font");
  auto fromFont = [&](std::string_view key) -> const folly::dynamic * {
    if (!font || !font->isObject()) return nullptr;
    for (const auto &item : font->items())
      if (item.first.isString() && item.first.asString() == key) return &item.second;
    return nullptr;
  };
  auto pick = [&](std::string_view rawKey, std::string_view fontKey) -> const folly::dynamic * {
    if (auto *v = m.field(rawKey)) return v;
    return fromFont(fontKey);
  };
  if (auto *v = pick("fontFamily", "fontFamily")) {
    if (v->isString()) attr(out, "font-family", v->asString());
  }
  if (auto *v = pick("fontSize", "fontSize")) attr(out, "font-size", lengthText(v));
  if (auto *v = pick("fontWeight", "fontWeight")) {
    if (v->isNumber()) attr(out, "font-weight", num(v->asDouble()));
    else if (v->isString()) attr(out, "font-weight", v->asString());
  }
  if (auto *v = pick("fontStyle", "fontStyle")) {
    if (v->isString()) attr(out, "font-style", v->asString());
  }
  if (auto *v = pick("textAnchor", "textAnchor")) {
    if (v->isString()) attr(out, "text-anchor", v->asString());
  }
  if (auto *v = pick("textDecoration", "textDecoration")) {
    if (v->isString()) attr(out, "text-decoration", v->asString());
  }
}

inline bool scalarLength(const folly::dynamic *value, double &amount, bool &percent) {
  percent = false;
  if (!value) return false;
  if (value->isNumber()) {
    amount = value->asDouble();
    return std::isfinite(amount);
  }
  if (!value->isString()) return false;
  auto text = value->asString();
  if (text.empty()) return false;
  if (text.back() == '%') {
    percent = true;
    text.pop_back();
  }
  try {
    size_t used = 0;
    amount = std::stod(text, &used);
    return used == text.size() && std::isfinite(amount);
  } catch (...) {
    return false;
  }
}

inline void appendGradient(std::string &out, const MapView &m, bool radial, const std::string &tag) {
  std::string name;
  if (string(m.field("name"), name) && !name.empty()) attr(out, "id", name);
  double units = 0;
  bool userUnits = number(m.field("gradientUnits"), units) && int(units) == 1;
  attr(out, "gradientUnits", userUnits ? "userSpaceOnUse" : "objectBoundingBox");
  auto transformText = [&](const std::vector<double> &mtr) {
    return fmt::format("matrix({} {} {} {} {} {})", num(mtr[0]), num(mtr[1]), num(mtr[2]), num(mtr[3]),
                       num(mtr[4]), num(mtr[5]));
  };
  std::vector<double> matrix;
  if (auto *rawTransform = m.field("gradientTransform")) {
    if (rawTransform->isArray() && rawTransform->size() == 6) {
      bool valid = true;
      for (size_t i = 0; i < 6; ++i)
        if (!(*rawTransform)[i].isNumber() || !std::isfinite((*rawTransform)[i].asDouble())) valid = false;
      if (valid) {
        matrix.resize(6);
        for (size_t i = 0; i < 6; ++i) matrix[i] = (*rawTransform)[i].asDouble();
      }
    }
  }
  bool flat = false;
  if (!radial) {
    appendLength(out, "x1", m, "x1");
    appendLength(out, "y1", m, "y1");
    appendLength(out, "x2", m, "x2");
    appendLength(out, "y2", m, "y2");
  } else {
    double rx = 0, ry = 0, cx = 0, cy = 0, fx = 0, fy = 0;
    bool rxPct = false, ryPct = false, cxPct = false, cyPct = false, fxPct = false, fyPct = false;
    bool hasRx = scalarLength(m.field("rx"), rx, rxPct);
    bool hasRy = scalarLength(m.field("ry"), ry, ryPct);
    bool hasCx = scalarLength(m.field("cx"), cx, cxPct);
    bool hasCy = scalarLength(m.field("cy"), cy, cyPct);
    bool hasFx = scalarLength(m.field("fx"), fx, fxPct);
    bool hasFy = scalarLength(m.field("fy"), fy, fyPct);
    flat = (hasRx && rx == 0) || (hasRy && ry == 0);
    std::string rxText = lengthText(m.field("rx"));
    if (rxText.empty()) rxText = "50%";
    attr(out, "cx", lengthText(m.field("cx")).empty() ? "50%" : lengthText(m.field("cx")));
    attr(out, "cy", lengthText(m.field("cy")).empty() ? "50%" : lengthText(m.field("cy")));
    attr(out, "r", flat ? "50%" : rxText);
    std::string fyText = lengthText(m.field("fy"));
    if (hasRx && hasRy && rx != 0 && ry != 0 && rx != ry && rxPct == ryPct &&
        cyPct == fyPct && cyPct == cxPct && !(userUnits && cyPct)) {
      double scale = ry / rx;
      double offset = cy * (1 - scale) / (cyPct ? 100.0 : 1.0);
      if (matrix.empty()) matrix = {1, 0, 0, 1, 0, 0};
      matrix[4] += matrix[2] * offset;
      matrix[5] += matrix[3] * offset;
      matrix[2] *= scale;
      matrix[3] *= scale;
      if (hasFy) {
        double scaled = cy + (fy - cy) / scale;
        fyText = fmt::format("{}{}", num(scaled), fyPct ? "%" : "");
      }
    }
    if (hasFx) attr(out, "fx", lengthText(m.field("fx")));
    if (!fyText.empty()) attr(out, "fy", fyText);
  }
  if (!matrix.empty()) attr(out, "gradientTransform", transformText(matrix));
  out += '>';
  auto *stops = m.field("gradient");
  if (stops && stops->isArray()) {
    size_t count = stops->size();
    if (count % 2 == 0 && count <= 4096) {
      auto lastColor = count >= 2 ? colorText(&(*stops)[count - 1]) : std::string();
      for (size_t i = 0; i < count; i += 2) {
        if (!(*stops)[i].isNumber()) break;
        double offset = std::clamp((*stops)[i].asDouble(), 0.0, 1.0);
        auto color = flat ? lastColor : colorText(&(*stops)[i + 1]);
        if (color.empty()) continue;
        out += fmt::format("<stop offset=\"{}\" stop-color=\"{}\"/>", num(offset), esc(color));
      }
    }
  }
  out += fmt::format("</{}>", tag);
}

inline void serializeNode(const Scene &scene, int tag, std::string &out, int depth, size_t limit, double strokeScale);

inline void serializeChildren(const Scene &scene, const Scene::Node &node, std::string &out, int depth, size_t limit, double strokeScale) {
  if (depth > 128 || out.size() > limit) return;
  for (int child : node.children) serializeNode(scene, child, out, depth + 1, limit, strokeScale);
}

inline void serializeNode(const Scene &scene, int tag, std::string &out, int depth, size_t limit, double strokeScale) {
  if (depth > 128 || out.size() > limit) return;
  auto it = scene.nodes.find(tag);
  if (it == scene.nodes.end()) return;
  const auto &node = it->second;
  if (!node.svg) return;
  const auto &svg = *node.svg;
  std::string kind = svg.xmlTag;
  if (kind.empty()) return;
  MapView m{&svg.raw};
  if (kind == "defs") {
    out += "<defs>";
    serializeChildren(scene, node, out, depth, limit, strokeScale);
    out += "</defs>";
    return;
  }
  if (kind == "linearGradient" || kind == "radialGradient") {
    out += "<" + kind;
    appendPresentation(out, m, strokeScale);
    appendGradient(out, m, kind == "radialGradient", kind);
    return;
  }
  if (kind == "marker") return;
  if (kind == "symbol") {
    std::string name;
    string(m.field("name"), name);
    out += "<defs><g";
    if (!name.empty()) attr(out, "id", name);
    appendPresentation(out, m, strokeScale);
    out += '>';
    serializeChildren(scene, node, out, depth, limit, strokeScale);
    out += "</g></defs>";
    return;
  }
  if (kind == "clipPath" || kind == "mask" || kind == "pattern") {
    out += "<" + kind;
    std::string name;
    if (string(m.field("name"), name) && !name.empty()) attr(out, "id", name);
    if (kind == "clipPath") {
      double units = 0;
      if (number(m.field("clipPathUnits"), units) && int(units) == 1) attr(out, "clipPathUnits", "userSpaceOnUse");
    } else if (kind == "mask") {
      appendLength(out, "x", m, "x");
      appendLength(out, "y", m, "y");
      appendLength(out, "width", m, "width");
      appendLength(out, "height", m, "height");
      double units = 0;
      if (number(m.field("maskUnits"), units) && int(units) == 1) attr(out, "maskUnits", "userSpaceOnUse");
      else attr(out, "maskUnits", "objectBoundingBox");
      if (number(m.field("maskContentUnits"), units) && int(units) == 0) attr(out, "maskContentUnits", "objectBoundingBox");
      else attr(out, "maskContentUnits", "userSpaceOnUse");
    } else {
      appendLength(out, "x", m, "x");
      appendLength(out, "y", m, "y");
      appendLength(out, "width", m, "width");
      appendLength(out, "height", m, "height");
      double units = 0;
      if (number(m.field("patternUnits"), units) && int(units) == 1) attr(out, "patternUnits", "userSpaceOnUse");
      else attr(out, "patternUnits", "objectBoundingBox");
      auto transform = matrixText(m.field("patternTransform"));
      if (!transform.empty()) attr(out, "patternTransform", transform);
    }
    appendPresentation(out, m, strokeScale);
    out += '>';
    serializeChildren(scene, node, out, depth, limit, strokeScale);
    out += fmt::format("</{}>", kind);
    return;
  }
  if (kind == "use") {
    out += "<use";
    appendPresentation(out, m, strokeScale);
    appendLength(out, "x", m, "x");
    appendLength(out, "y", m, "y");
    std::string href;
    if (string(m.field("href"), href) && !href.empty())
      attr(out, "xlink:href", href.starts_with("#") ? href : "#" + href);
    out += "/>";
    return;
  }
  if (kind == "image") {
    out += "<image";
    appendPresentation(out, m, strokeScale);
    appendLength(out, "x", m, "x");
    appendLength(out, "y", m, "y");
    appendLength(out, "width", m, "width");
    appendLength(out, "height", m, "height");
    attr(out, "preserveAspectRatio", preserveAspect(m));
    std::string href;
    auto *src = m.field("src");
    if (src && src->isString()) href = src->asString();
    else if (src && src->isObject()) {
      for (const auto &item : src->items())
        if (item.first.isString() && item.first.asString() == "uri" && item.second.isString())
          href = item.second.asString();
    }
    if (!href.empty()) attr(out, "xlink:href", href);
    out += "/>";
    return;
  }
  std::string xmlTag = kind;
  if (kind == "g") xmlTag = "g";
  else if (kind == "text") xmlTag = "text";
  else if (kind == "tspan") xmlTag = "tspan";
  else if (kind == "textPath") xmlTag = "textPath";
  else if (kind == "path" || kind == "rect" || kind == "circle" || kind == "ellipse" || kind == "line" ||
           kind == "polygon" || kind == "polyline") xmlTag = kind;
  else xmlTag = "g";
  out += "<" + xmlTag;
  std::string name;
  if (string(m.field("name"), name) && !name.empty()) attr(out, "id", name);
  appendPresentation(out, m, strokeScale);
  if (xmlTag == "path") {
    std::string d;
    if (string(m.field("d"), d)) attr(out, "d", d);
  } else if (xmlTag == "rect") {
    appendLength(out, "x", m, "x");
    appendLength(out, "y", m, "y");
    appendLength(out, "width", m, "width");
    appendLength(out, "height", m, "height");
    appendLength(out, "rx", m, "rx");
    appendLength(out, "ry", m, "ry");
  } else if (xmlTag == "circle") {
    appendLength(out, "cx", m, "cx");
    appendLength(out, "cy", m, "cy");
    appendLength(out, "r", m, "r");
  } else if (xmlTag == "ellipse") {
    appendLength(out, "cx", m, "cx");
    appendLength(out, "cy", m, "cy");
    appendLength(out, "rx", m, "rx");
    appendLength(out, "ry", m, "ry");
  } else if (xmlTag == "line") {
    appendLength(out, "x1", m, "x1");
    appendLength(out, "y1", m, "y1");
    appendLength(out, "x2", m, "x2");
    appendLength(out, "y2", m, "y2");
  } else if (xmlTag == "polygon" || xmlTag == "polyline") {
    auto *points = m.field("points");
    if (points && points->isArray()) {
      std::string pts;
      for (size_t i = 0; i < points->size(); ++i) {
        auto text = lengthText(&(*points)[i]);
        if (text.empty()) continue;
        if (!pts.empty()) pts += ' ';
        pts += text;
      }
      attr(out, "points", pts);
    } else if (points && points->isString()) {
      attr(out, "points", points->asString());
    }
  } else if (xmlTag == "text" || xmlTag == "tspan" || xmlTag == "textPath") {
    appendFont(out, m);
    appendCoordList(out, "x", m, "x");
    appendCoordList(out, "y", m, "y");
    appendCoordList(out, "dx", m, "dx");
    appendCoordList(out, "dy", m, "dy");
    appendCoordList(out, "rotate", m, "rotate");
    if (auto *textLength = m.field("textLength")) attr(out, "textLength", lengthText(textLength));
    if (auto *lengthAdjust = m.field("lengthAdjust")) {
      if (lengthAdjust->isString()) attr(out, "lengthAdjust", lengthAdjust->asString());
    }
  }
  if (xmlTag == "textPath") {
    std::string href;
    if (string(m.field("href"), href) && !href.empty())
      attr(out, "xlink:href", href.starts_with("#") ? href : "#" + href);
    if (auto *start = m.field("startOffset")) attr(out, "startOffset", lengthText(start));
    if (auto *method = m.field("method")) if (method->isString()) attr(out, "method", method->asString());
    if (auto *spacing = m.field("spacing")) if (spacing->isString()) attr(out, "spacing", spacing->asString());
    if (auto *side = m.field("side")) if (side->isString()) attr(out, "side", side->asString());
  }
  out += '>';
  std::string content;
  if (string(m.field("content"), content) && !content.empty()) out += esc(content);
  serializeChildren(scene, node, out, depth, limit, strokeScale);
  out += fmt::format("</{}>", xmlTag);
}

inline float rawNum(const MapView &m, std::string_view key, float fallback) {
  double v = 0;
  return number(m.field(key), v) ? float(v) : fallback;
}

inline std::string build(const Scene &scene, int rootTag, float left, float top, float width, float height, bool crop, double strokeScale = 0) {
  auto it = scene.nodes.find(rootTag);
  if (it == scene.nodes.end() || !it->second.svg) return {};
  const auto &root = it->second;
  MapView m{&root.svg->raw};
  float fullW = root.props.layout.width;
  float fullH = root.props.layout.height;
  if (!(fullW > 0)) fullW = width;
  if (!(fullH > 0)) fullH = height;
  if (!crop && width <= 0) width = fullW;
  if (!crop && height <= 0) height = fullH;
  if (!(width > 0 && height > 0)) return {};
  double minX = rawNum(m, "minX", 0), minY = rawNum(m, "minY", 0);
  double vbW = rawNum(m, "vbWidth", 0), vbH = rawNum(m, "vbHeight", 0);
  std::string align;
  string(m.field("align"), align);
  double meet = 0;
  number(m.field("meetOrSlice"), meet);
  std::string viewBox;
  std::string preserve;
  if (!crop) {
    if (vbW > 0 && vbH > 0) {
      viewBox = fmt::format("{} {} {} {}", num(minX), num(minY), num(vbW), num(vbH));
      preserve = preserveAspect(m);
    } else {
      viewBox = fmt::format("0 0 {} {}", num(width), num(height));
      preserve = "none";
    }
  } else {
    if (vbW > 0 && vbH > 0) {
      double sx = fullW / vbW, sy = fullH / vbH;
      if (align != "none" && int(meet) != 2) sx = sy = int(meet) == 1 ? std::max(sx, sy) : std::min(sx, sy);
      auto alignFactor = [&](const char *low, const char *high) {
        return align.find(low) != std::string::npos ? 0.0 : align.find(high) != std::string::npos ? 1.0 : 0.5;
      };
      double x = (fullW - vbW * sx) * alignFactor("xMin", "xMax") - minX * sx;
      double y = (fullH - vbH * sy) * alignFactor("YMin", "YMax") - minY * sy;
      viewBox = fmt::format("{} {} {} {}", num((left - x) / sx), num((top - y) / sy), num(width / sx),
                            num(height / sy));
      preserve = "none";
    } else {
      viewBox = fmt::format("{} {} {} {}", num(left), num(top), num(width), num(height));
      preserve = "none";
    }
  }
  std::string out;
  out.reserve(1024);
  out += "<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\"";
  attr(out, "width", num(width));
  attr(out, "height", num(height));
  attr(out, "viewBox", viewBox);
  attr(out, "preserveAspectRatio", preserve);
  auto rootColor = colorText(m.field("color"));
  attr(out, "color", rootColor.empty() ? "#000000" : rootColor);
  out += '>';
  constexpr size_t limit = 1024 * 1024;
  serializeChildren(scene, root, out, 1, limit, strokeScale);
  out += "</svg>";
  return out;
}

} // namespace desktop_svg_xml
