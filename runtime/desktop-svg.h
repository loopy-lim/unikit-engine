#pragma once
#include <algorithm>
#include <array>
#include <charconv>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <folly/dynamic.h>
#include <memory>
#include <initializer_list>
#include <limits>
#include <react/renderer/componentregistry/ComponentDescriptorProvider.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>
#include <react/renderer/components/view/ViewEventEmitter.h>
#include <react/renderer/components/view/ViewProps.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>
#include <react/renderer/core/propsConversions.h>
#include <react/renderer/css/CSSColor.h>
#include <react/renderer/css/CSSValueParser.h>
#include <react/renderer/mounting/ShadowView.h>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <vector>

namespace facebook::react {

inline constexpr uint8_t kDesktopSvgMagic = 0x53;
inline constexpr uint8_t kDesktopSvgVersion = 1;
inline constexpr size_t kDesktopSvgMaxPathBytes = 262144;
inline constexpr size_t kDesktopSvgMaxDashCount = 128;

inline constexpr uint16_t kSvgPropFill = 1u << 0;
inline constexpr uint16_t kSvgPropFillOpacity = 1u << 1;
inline constexpr uint16_t kSvgPropFillRule = 1u << 2;
inline constexpr uint16_t kSvgPropStroke = 1u << 3;
inline constexpr uint16_t kSvgPropStrokeOpacity = 1u << 4;
inline constexpr uint16_t kSvgPropStrokeWidth = 1u << 5;
inline constexpr uint16_t kSvgPropStrokeLinecap = 1u << 6;
inline constexpr uint16_t kSvgPropStrokeLinejoin = 1u << 7;
inline constexpr uint16_t kSvgPropStrokeMiterlimit = 1u << 8;
inline constexpr uint16_t kSvgPropStrokeDasharray = 1u << 9;
inline constexpr uint16_t kSvgPropStrokeDashoffset = 1u << 10;
inline constexpr uint16_t kSvgPropColor = 1u << 11;
inline constexpr uint16_t kSvgPropVectorEffect = 1u << 12;

using SvgRawMap = std::unordered_map<std::string, folly::dynamic>;

inline folly::dynamic svgRawValue(const RawValue &value) {
  if (!value.hasValue()) return nullptr;
  if (value.hasType<bool>()) return static_cast<bool>(value);
  if (value.hasType<double>()) return static_cast<double>(value);
  if (value.hasType<std::string>()) return static_cast<std::string>(value);
  if (value.hasType<std::vector<RawValue>>()) {
    auto items = static_cast<std::vector<RawValue>>(value);
    folly::dynamic out = folly::dynamic::array;
    for (const auto &item : items) {
      try {
        out.push_back(svgRawValue(item));
      } catch (...) {
      }
    }
    return out;
  }
  if (value.hasType<std::unordered_map<std::string, RawValue>>()) {
    auto fields = static_cast<std::unordered_map<std::string, RawValue>>(value);
    folly::dynamic out = folly::dynamic::object;
    for (const auto &[key, item] : fields) {
      if (key.empty() || key.size() > 128) continue;
      try {
        out[key] = svgRawValue(item);
      } catch (...) {
      }
    }
    return out;
  }
  return static_cast<folly::dynamic>(value);
}

inline std::shared_ptr<const SvgRawMap> captureSvgRaw(const std::shared_ptr<const SvgRawMap> &source,
                                                      const RawProps &raw) {
  auto next = source ? std::make_shared<SvgRawMap>(*source) : std::make_shared<SvgRawMap>();
  raw.forEachItem([&](std::string_view name, const RawValue &value) {
    if (name.empty() || name.size() > 128 || name[0] == '_' || name.starts_with("on") ||
        name == "children" || name == "ref" || name == "style")
      return;
    if (next->size() >= 256 && !next->contains(std::string(name))) return;
    try {
      folly::dynamic converted = svgRawValue(value);
      auto key = std::string(name);
      if (converted.isNull())
        next->erase(key);
      else
        (*next)[std::move(key)] = std::move(converted);
    } catch (...) {
    }
  });
  return next;
}

struct SvgRawPropsBase {
  std::shared_ptr<const SvgRawMap> svgRaw;
  SvgRawPropsBase() = default;
  SvgRawPropsBase(const SvgRawPropsBase &source, const RawProps &raw) : svgRaw(captureSvgRaw(source.svgRaw, raw)) {}
};

inline constexpr char svgViewName[] = "RNSVGSvgView";
inline constexpr char svgGroupName[] = "RNSVGGroup";
inline constexpr char svgPathName[] = "RNSVGPath";
inline constexpr char svgRectName[] = "RNSVGRect";
inline constexpr char svgCircleName[] = "RNSVGCircle";
inline constexpr char svgLineName[] = "RNSVGLine";
inline constexpr char svgEllipseName[] = "RNSVGEllipse";

struct SvgColor {
  uint32_t argb{0};
  bool valid{false};

  bool operator==(const SvgColor &) const = default;
};

inline void fromRawValue(const PropsParserContext &context, const RawValue &value, SvgColor &result) {
  result = {};
  if (!value.hasValue())
    return;
  if (value.hasType<double>()) {
    const double number = static_cast<double>(value);
    if (number >= INT32_MIN && number <= UINT32_MAX && std::trunc(number) == number)
      result = {static_cast<uint32_t>(static_cast<int64_t>(number)), true};
    return;
  }
  if (value.hasType<std::string>()) {
    const auto parsed = parseCSSProperty<CSSColor>(static_cast<std::string>(value));
    if (std::holds_alternative<CSSColor>(parsed)) {
      const auto c = std::get<CSSColor>(parsed);
      result = {static_cast<uint32_t>(hostPlatformColorFromRGBA(c.r, c.g, c.b, c.a)), true};
    }
    return;
  }
  SharedColor color{};
  fromRawValue(context, value, color);
  if (color)
    result = {static_cast<uint32_t>(*color), true};
}

enum class SvgBrushKind : uint8_t {
  None = 0,
  Solid = 1,
  CurrentColor = 2,
  Unsupported = 3,
  Reference = 4,
};

struct SvgBrush {
  SvgBrushKind kind{SvgBrushKind::None};
  uint32_t argb{0};
  std::string reference{};

  bool operator==(const SvgBrush &) const = default;
};

inline void fromRawValue(const PropsParserContext &context, const RawValue &value, SvgBrush &result) {
  result = {SvgBrushKind::Unsupported, 0};
  if (!value.hasValue()) {
    result = {SvgBrushKind::None, 0};
    return;
  }
  if (value.hasType<std::unordered_map<std::string, RawValue>>()) {
    auto fields = static_cast<std::unordered_map<std::string, RawValue>>(value);
    auto typeIt = fields.find("type");
    if (typeIt == fields.end() || !typeIt->second.hasType<double>())
      return;
    const double type = static_cast<double>(typeIt->second);
    if (type == 0) {
      auto payloadIt = fields.find("payload");
      if (payloadIt == fields.end())
        return;
      SvgColor color{};
      fromRawValue(context, payloadIt->second, color);
      if (color.valid)
        result = {SvgBrushKind::Solid, color.argb};
      return;
    }
    if (type == 1) {
      auto ref = fields.find("brushRef");
      if (ref != fields.end() && ref->second.hasType<std::string>())
        result = {SvgBrushKind::Reference, 0, static_cast<std::string>(ref->second)};
      return;
    }
    if (type == 2) {
      result = {SvgBrushKind::CurrentColor, 0};
      return;
    }
    return;
  }
  if (value.hasType<double>()) {
    SvgColor color{};
    fromRawValue(context, value, color);
    if (color.valid)
      result = {SvgBrushKind::Solid, color.argb};
    return;
  }
  if (value.hasType<std::string>()) {
    auto text = static_cast<std::string>(value);
    if (text == "none") {
      result = {SvgBrushKind::None, 0};
      return;
    }
    if (text == "currentColor") {
      result = {SvgBrushKind::CurrentColor, 0};
      return;
    }
    SvgColor color{};
    fromRawValue(context, value, color);
    if (color.valid)
      result = {SvgBrushKind::Solid, color.argb};
  }
}

struct SvgLength {
  float value{0.f};
  uint8_t unit{0};
  bool valid{false};

  bool operator==(const SvgLength &) const = default;
};

inline void fromRawValue(const PropsParserContext & /*context*/, const RawValue &value, SvgLength &result) {
  result = {};
  if (!value.hasValue())
    return;
  if (value.hasType<double>()) {
    const float number = static_cast<float>(static_cast<double>(value));
    if (std::isfinite(number))
      result = {number, 0, true};
    return;
  }
  if (!value.hasType<std::string>())
    return;
  const auto owned = static_cast<std::string>(value);
  std::string_view text{owned};
  auto isSpace = [](unsigned char c) { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v'; };
  while (!text.empty() && isSpace(static_cast<unsigned char>(text.front())))
    text.remove_prefix(1);
  while (!text.empty() && isSpace(static_cast<unsigned char>(text.back())))
    text.remove_suffix(1);
  if (text.empty())
    return;
  uint8_t unit = 0;
  if (text.back() == '%') {
    unit = 1;
    text.remove_suffix(1);
  } else if (text.size() >= 2) {
    const auto suffix = text.substr(text.size() - 2);
    if (suffix == "px") {
      unit = 0;
      text.remove_suffix(2);
    } else if (suffix == "em") {
      unit = 2;
      text.remove_suffix(2);
    } else if (suffix == "ex") {
      unit = 3;
      text.remove_suffix(2);
    } else if (suffix == "pt") {
      unit = 4;
      text.remove_suffix(2);
    } else if (suffix == "pc") {
      unit = 5;
      text.remove_suffix(2);
    } else if (suffix == "mm") {
      unit = 6;
      text.remove_suffix(2);
    } else if (suffix == "cm") {
      unit = 7;
      text.remove_suffix(2);
    } else if (suffix == "in") {
      unit = 8;
      text.remove_suffix(2);
    }
  }
  if (!text.empty() && text.front() == '+')
    text.remove_prefix(1);
  if (text.empty())
    return;
  float parsed = 0.f;
  const auto [ptr, ec] = std::from_chars(text.data(), text.data() + text.size(), parsed);
  if (ec == std::errc{} && ptr == text.data() + text.size() && std::isfinite(parsed))
    result = {parsed, unit, true};
}

struct SvgPropMask {
  uint16_t bits{0};

  bool operator==(const SvgPropMask &) const = default;
};

inline void fromRawValue(const PropsParserContext & /*context*/, const RawValue &value, SvgPropMask &result) {
  result = {};
  if (!value.hasType<std::vector<RawValue>>())
    return;
  auto items = static_cast<std::vector<RawValue>>(value);
  for (const auto &item : items) {
    if (!item.hasType<std::string>())
      continue;
    const auto name = static_cast<std::string>(item);
    if (name == "fill") result.bits |= kSvgPropFill;
    else if (name == "fillOpacity") result.bits |= kSvgPropFillOpacity;
    else if (name == "fillRule") result.bits |= kSvgPropFillRule;
    else if (name == "stroke") result.bits |= kSvgPropStroke;
    else if (name == "strokeOpacity") result.bits |= kSvgPropStrokeOpacity;
    else if (name == "strokeWidth") result.bits |= kSvgPropStrokeWidth;
    else if (name == "strokeLinecap") result.bits |= kSvgPropStrokeLinecap;
    else if (name == "strokeLinejoin") result.bits |= kSvgPropStrokeLinejoin;
    else if (name == "strokeMiterlimit") result.bits |= kSvgPropStrokeMiterlimit;
    else if (name == "strokeDasharray") result.bits |= kSvgPropStrokeDasharray;
    else if (name == "strokeDashoffset") result.bits |= kSvgPropStrokeDashoffset;
  }
}

class DesktopSvgViewProps final : public ViewProps, public SvgRawPropsBase {
public:
  Float minX{0.f};
  Float minY{0.f};
  Float vbWidth{0.f};
  Float vbHeight{0.f};
  std::string align{};
  int meetOrSlice{0};
  SvgColor color{};
  SvgLength bbWidth{};
  SvgLength bbHeight{};

  DesktopSvgViewProps() = default;
  DesktopSvgViewProps(const PropsParserContext &context, const DesktopSvgViewProps &source, const RawProps &raw)
      : ViewProps(context, source, raw),
        SvgRawPropsBase(source, raw),
        minX(convertRawProp(context, raw, "minX", source.minX, Float{0.f})),
        minY(convertRawProp(context, raw, "minY", source.minY, Float{0.f})),
        vbWidth(convertRawProp(context, raw, "vbWidth", source.vbWidth, Float{0.f})),
        vbHeight(convertRawProp(context, raw, "vbHeight", source.vbHeight, Float{0.f})),
        align(convertRawProp(context, raw, "align", source.align, std::string{})),
        meetOrSlice(convertRawProp(context, raw, "meetOrSlice", source.meetOrSlice, 0)),
        color(convertRawProp(context, raw, "color", source.color, SvgColor{})),
        bbWidth(convertRawProp(context, raw, "bbWidth", source.bbWidth, SvgLength{})),
        bbHeight(convertRawProp(context, raw, "bbHeight", source.bbHeight, SvgLength{})) {}
};

class DesktopSvgRenderableProps : public ViewProps, public SvgRawPropsBase {
public:
  SvgColor color{};
  SvgBrush fill{SvgBrushKind::Solid, 0xff000000u};
  Float fillOpacity{1.f};
  int fillRule{1};
  SvgBrush stroke{SvgBrushKind::None, 0};
  Float strokeOpacity{1.f};
  SvgLength strokeWidth{1.f, 0, true};
  int strokeLinecap{0};
  int strokeLinejoin{0};
  Float strokeMiterlimit{4.f};
  std::vector<SvgLength> strokeDasharray{};
  Float strokeDashoffset{0.f};
  int vectorEffect{0};
  bool hasVectorEffect{false};
  std::vector<Float> matrix{};
  std::string display{};
  SvgPropMask propMask{};

  DesktopSvgRenderableProps() = default;
  DesktopSvgRenderableProps(const PropsParserContext &context, const DesktopSvgRenderableProps &source,
                            const RawProps &raw)
      : ViewProps(context, source, raw),
        SvgRawPropsBase(source, raw),
        color(convertRawProp(context, raw, "color", source.color, SvgColor{})),
        fill(convertRawProp(context, raw, "fill", source.fill, SvgBrush{SvgBrushKind::None, 0})),
        fillOpacity(convertRawProp(context, raw, "fillOpacity", source.fillOpacity, Float{1.f})),
        fillRule(convertRawProp(context, raw, "fillRule", source.fillRule, 1)),
        stroke(convertRawProp(context, raw, "stroke", source.stroke, SvgBrush{SvgBrushKind::None, 0})),
        strokeOpacity(convertRawProp(context, raw, "strokeOpacity", source.strokeOpacity, Float{1.f})),
        strokeWidth(convertRawProp(context, raw, "strokeWidth", source.strokeWidth, SvgLength{1.f, 0, true})),
        strokeLinecap(convertRawProp(context, raw, "strokeLinecap", source.strokeLinecap, 0)),
        strokeLinejoin(convertRawProp(context, raw, "strokeLinejoin", source.strokeLinejoin, 0)),
        strokeMiterlimit(convertRawProp(context, raw, "strokeMiterlimit", source.strokeMiterlimit, Float{4.f})),
        strokeDasharray(convertRawProp(context, raw, "strokeDasharray", source.strokeDasharray,
                                       std::vector<SvgLength>{})),
        strokeDashoffset(convertRawProp(context, raw, "strokeDashoffset", source.strokeDashoffset, Float{0.f})),
        vectorEffect(convertRawProp(context, raw, "vectorEffect", source.vectorEffect, 0)),
        hasVectorEffect([&] {
          const auto *v = raw.at("vectorEffect");
          return v == nullptr ? source.hasVectorEffect : v->hasValue();
        }()),
        matrix(convertRawProp(context, raw, "matrix", source.matrix, std::vector<Float>{})),
        display(convertRawProp(context, raw, "display", source.display, std::string{})),
        propMask(convertRawProp(context, raw, "propList", source.propMask, SvgPropMask{})) {}
};

class DesktopSvgGroupProps final : public DesktopSvgRenderableProps {
public:
  using DesktopSvgRenderableProps::DesktopSvgRenderableProps;
};

class DesktopSvgPathProps final : public DesktopSvgRenderableProps {
public:
  std::string d{};

  DesktopSvgPathProps() = default;
  DesktopSvgPathProps(const PropsParserContext &context, const DesktopSvgPathProps &source, const RawProps &raw)
      : DesktopSvgRenderableProps(context, source, raw),
        d(convertRawProp(context, raw, "d", source.d, std::string{})) {}
};

class DesktopSvgRectProps final : public DesktopSvgRenderableProps {
public:
  SvgLength x{};
  SvgLength y{};
  SvgLength rectWidth{};
  SvgLength rectHeight{};
  SvgLength rx{};
  SvgLength ry{};

  DesktopSvgRectProps() = default;
  DesktopSvgRectProps(const PropsParserContext &context, const DesktopSvgRectProps &source, const RawProps &raw)
      : DesktopSvgRenderableProps(context, source, raw),
        x(convertRawProp(context, raw, "x", source.x, SvgLength{})),
        y(convertRawProp(context, raw, "y", source.y, SvgLength{})),
        rectWidth(convertRawProp(context, raw, "width", source.rectWidth, SvgLength{})),
        rectHeight(convertRawProp(context, raw, "height", source.rectHeight, SvgLength{})),
        rx(convertRawProp(context, raw, "rx", source.rx, SvgLength{})),
        ry(convertRawProp(context, raw, "ry", source.ry, SvgLength{})) {
    yogaStyle.setDimension(yoga::Dimension::Width, yoga::StyleSizeLength::undefined());
    yogaStyle.setDimension(yoga::Dimension::Height, yoga::StyleSizeLength::undefined());
  }
};

class DesktopSvgCircleProps final : public DesktopSvgRenderableProps {
public:
  SvgLength cx{};
  SvgLength cy{};
  SvgLength r{};

  DesktopSvgCircleProps() = default;
  DesktopSvgCircleProps(const PropsParserContext &context, const DesktopSvgCircleProps &source, const RawProps &raw)
      : DesktopSvgRenderableProps(context, source, raw),
        cx(convertRawProp(context, raw, "cx", source.cx, SvgLength{})),
        cy(convertRawProp(context, raw, "cy", source.cy, SvgLength{})),
        r(convertRawProp(context, raw, "r", source.r, SvgLength{})) {}
};

class DesktopSvgLineProps final : public DesktopSvgRenderableProps {
public:
  SvgLength x1{};
  SvgLength y1{};
  SvgLength x2{};
  SvgLength y2{};

  DesktopSvgLineProps() = default;
  DesktopSvgLineProps(const PropsParserContext &context, const DesktopSvgLineProps &source, const RawProps &raw)
      : DesktopSvgRenderableProps(context, source, raw),
        x1(convertRawProp(context, raw, "x1", source.x1, SvgLength{})),
        y1(convertRawProp(context, raw, "y1", source.y1, SvgLength{})),
        x2(convertRawProp(context, raw, "x2", source.x2, SvgLength{})),
        y2(convertRawProp(context, raw, "y2", source.y2, SvgLength{})) {}
};

class DesktopSvgEllipseProps final : public DesktopSvgRenderableProps {
public:
  SvgLength cx{};
  SvgLength cy{};
  SvgLength rx{};
  SvgLength ry{};

  DesktopSvgEllipseProps() = default;
  DesktopSvgEllipseProps(const PropsParserContext &context, const DesktopSvgEllipseProps &source, const RawProps &raw)
      : DesktopSvgRenderableProps(context, source, raw),
        cx(convertRawProp(context, raw, "cx", source.cx, SvgLength{})),
        cy(convertRawProp(context, raw, "cy", source.cy, SvgLength{})),
        rx(convertRawProp(context, raw, "rx", source.rx, SvgLength{})),
        ry(convertRawProp(context, raw, "ry", source.ry, SvgLength{})) {}
};

inline constexpr char svgDefsName[] = "RNSVGDefs";
inline constexpr char svgLinearName[] = "RNSVGLinearGradient";
inline constexpr char svgRadialName[] = "RNSVGRadialGradient";

class DesktopGradientProps final : public ViewProps, public SvgRawPropsBase {
public:
  std::string name;
  std::vector<double> stops, transform;
  int units{};
  SvgLength x1, y1, x2, y2, cx, cy, fx, fy, rx, ry;

  DesktopGradientProps() = default;
  DesktopGradientProps(const PropsParserContext &context, const DesktopGradientProps &source, const RawProps &raw)
      : ViewProps(context, source, raw),
        SvgRawPropsBase(source, raw),
        name(convertRawProp(context, raw, "name", source.name, std::string{})),
        stops(convertRawProp(context, raw, "gradient", source.stops, std::vector<double>{})),
        transform(convertRawProp(context, raw, "gradientTransform", source.transform, std::vector<double>{})),
        units(convertRawProp(context, raw, "gradientUnits", source.units, 0)),
        x1(convertRawProp(context, raw, "x1", source.x1, SvgLength{})),
        y1(convertRawProp(context, raw, "y1", source.y1, SvgLength{})),
        x2(convertRawProp(context, raw, "x2", source.x2, SvgLength{})),
        y2(convertRawProp(context, raw, "y2", source.y2, SvgLength{})),
        cx(convertRawProp(context, raw, "cx", source.cx, SvgLength{})),
        cy(convertRawProp(context, raw, "cy", source.cy, SvgLength{})),
        fx(convertRawProp(context, raw, "fx", source.fx, SvgLength{})),
        fy(convertRawProp(context, raw, "fy", source.fy, SvgLength{})),
        rx(convertRawProp(context, raw, "rx", source.rx, SvgLength{})),
        ry(convertRawProp(context, raw, "ry", source.ry, SvgLength{})) {}
};
class DesktopSvgAnyProps final : public ViewProps, public SvgRawPropsBase {
public:
  DesktopSvgAnyProps() = default;
  DesktopSvgAnyProps(const PropsParserContext &context, const DesktopSvgAnyProps &source, const RawProps &raw)
      : ViewProps(context, source, raw), SvgRawPropsBase(source, raw) {}
};

using DesktopSvgDefs = ConcreteViewShadowNode<svgDefsName, ViewProps, ViewEventEmitter>;
using DesktopSvgLinear = ConcreteViewShadowNode<svgLinearName, DesktopGradientProps, ViewEventEmitter>;
using DesktopSvgRadial = ConcreteViewShadowNode<svgRadialName, DesktopGradientProps, ViewEventEmitter>;

using DesktopSvgView = ConcreteViewShadowNode<svgViewName, DesktopSvgViewProps, ViewEventEmitter>;
using DesktopSvgGroup = ConcreteViewShadowNode<svgGroupName, DesktopSvgGroupProps, ViewEventEmitter>;
using DesktopSvgPath = ConcreteViewShadowNode<svgPathName, DesktopSvgPathProps, ViewEventEmitter>;
using DesktopSvgRect = ConcreteViewShadowNode<svgRectName, DesktopSvgRectProps, ViewEventEmitter>;
using DesktopSvgCircle = ConcreteViewShadowNode<svgCircleName, DesktopSvgCircleProps, ViewEventEmitter>;
using DesktopSvgLine = ConcreteViewShadowNode<svgLineName, DesktopSvgLineProps, ViewEventEmitter>;
using DesktopSvgEllipse = ConcreteViewShadowNode<svgEllipseName, DesktopSvgEllipseProps, ViewEventEmitter>;

inline constexpr char svgTextName[] = "RNSVGText";
using DesktopSvgText = ConcreteViewShadowNode<svgTextName, DesktopSvgAnyProps, ViewEventEmitter>;
inline constexpr char svgTSpanName[] = "RNSVGTSpan";
using DesktopSvgTSpan = ConcreteViewShadowNode<svgTSpanName, DesktopSvgAnyProps, ViewEventEmitter>;
inline constexpr char svgTextPathName[] = "RNSVGTextPath";
using DesktopSvgTextPath = ConcreteViewShadowNode<svgTextPathName, DesktopSvgAnyProps, ViewEventEmitter>;
inline constexpr char svgClipPathName[] = "RNSVGClipPath";
using DesktopSvgClipPath = ConcreteViewShadowNode<svgClipPathName, DesktopSvgAnyProps, ViewEventEmitter>;
inline constexpr char svgMaskName[] = "RNSVGMask";
using DesktopSvgMask = ConcreteViewShadowNode<svgMaskName, DesktopSvgAnyProps, ViewEventEmitter>;
inline constexpr char svgPatternName[] = "RNSVGPattern";
using DesktopSvgPattern = ConcreteViewShadowNode<svgPatternName, DesktopSvgAnyProps, ViewEventEmitter>;
inline constexpr char svgUseName[] = "RNSVGUse";
using DesktopSvgUse = ConcreteViewShadowNode<svgUseName, DesktopSvgAnyProps, ViewEventEmitter>;
inline constexpr char svgSymbolName[] = "RNSVGSymbol";
using DesktopSvgSymbol = ConcreteViewShadowNode<svgSymbolName, DesktopSvgAnyProps, ViewEventEmitter>;
inline constexpr char svgImageName[] = "RNSVGImage";
using DesktopSvgImage = ConcreteViewShadowNode<svgImageName, DesktopSvgAnyProps, ViewEventEmitter>;
inline constexpr char svgMarkerName[] = "RNSVGMarker";
using DesktopSvgMarker = ConcreteViewShadowNode<svgMarkerName, DesktopSvgAnyProps, ViewEventEmitter>;
inline constexpr char svgPolygonName[] = "RNSVGPolygon";
using DesktopSvgPolygon = ConcreteViewShadowNode<svgPolygonName, DesktopSvgAnyProps, ViewEventEmitter>;
inline constexpr char svgPolylineName[] = "RNSVGPolyline";
using DesktopSvgPolyline = ConcreteViewShadowNode<svgPolylineName, DesktopSvgAnyProps, ViewEventEmitter>;

namespace detail {

inline void pushU8(std::string &out, uint8_t value) { out.push_back(static_cast<char>(value)); }

inline void pushU16(std::string &out, uint16_t value) {
  const uint8_t raw[2] = {static_cast<uint8_t>(value & 0xffu), static_cast<uint8_t>((value >> 8) & 0xffu)};
  out.append(reinterpret_cast<const char *>(raw), sizeof(raw));
}

inline void pushU32(std::string &out, uint32_t value) {
  const uint8_t raw[4] = {
      static_cast<uint8_t>(value & 0xffu),
      static_cast<uint8_t>((value >> 8) & 0xffu),
      static_cast<uint8_t>((value >> 16) & 0xffu),
      static_cast<uint8_t>((value >> 24) & 0xffu),
  };
  out.append(reinterpret_cast<const char *>(raw), sizeof(raw));
}

inline void pushF32(std::string &out, float value) {
  uint32_t bits = 0;
  const float clean = std::isfinite(value) ? value : 0.f;
  std::memcpy(&bits, &clean, sizeof(bits));
  pushU32(out, bits);
}

inline void pushLength(std::string &out, SvgLength length) {
  const float value = length.valid && std::isfinite(length.value) ? length.value : 0.f;
  const uint8_t unit = length.valid && length.unit <= 8 ? length.unit : 0;
  pushF32(out, value);
  pushU8(out, unit);
}

inline void pushBrush(std::string &out, SvgBrush brush) {
  pushU8(out, static_cast<uint8_t>(brush.kind));
  if (brush.kind == SvgBrushKind::Solid)
    pushU32(out, brush.argb);
}

inline uint8_t encodeAlign(std::string_view align) {
  if (align == "none") return 0;
  if (align == "xMinYMin") return 1;
  if (align == "xMidYMin") return 2;
  if (align == "xMaxYMin") return 3;
  if (align == "xMinYMid") return 4;
  if (align == "xMidYMid") return 5;
  if (align == "xMaxYMid") return 6;
  if (align == "xMinYMax") return 7;
  if (align == "xMidYMax") return 8;
  if (align == "xMaxYMax") return 9;
  return 5;
}

inline std::optional<std::array<float, 6>> resolveSvgMatrix(const DesktopSvgRenderableProps &props) {
  if (props.matrix.size() == 6) {
    std::array<float, 6> m{};
    bool finite = true;
    for (size_t i = 0; i < 6; ++i) {
      m[i] = static_cast<float>(props.matrix[i]);
      finite = finite && std::isfinite(m[i]);
    }
    if (finite && !(m[0] == 1.f && m[1] == 0.f && m[2] == 0.f && m[3] == 1.f && m[4] == 0.f && m[5] == 0.f))
      return m;
    return std::nullopt;
  }
  if (!props.transform.operations.empty()) {
    const auto resolved = props.resolveTransform(LayoutMetrics{}).matrix;
    const std::array<float, 6> m{
        static_cast<float>(resolved[0]),  static_cast<float>(resolved[1]),
        static_cast<float>(resolved[4]),  static_cast<float>(resolved[5]),
        static_cast<float>(resolved[12]), static_cast<float>(resolved[13]),
    };
    if (std::all_of(m.begin(), m.end(), [](float v) { return std::isfinite(v); }) &&
        !(m[0] == 1.f && m[1] == 0.f && m[2] == 0.f && m[3] == 1.f && m[4] == 0.f && m[5] == 0.f))
      return m;
  }
  return std::nullopt;
}

inline void appendRenderable(uint8_t nodeKind, const DesktopSvgRenderableProps &props, std::string &out) {
  const auto matrix = resolveSvgMatrix(props);
  const bool hidden = props.display == "none" || props.yogaStyle.display() == yoga::Display::None;
  const uint8_t flags = static_cast<uint8_t>((hidden ? 1u : 0u) | (matrix ? 2u : 0u));

  uint16_t mask = props.propMask.bits;
  if (props.color.valid)
    mask |= kSvgPropColor;
  if (props.hasVectorEffect)
    mask |= kSvgPropVectorEffect;

  pushU8(out, kDesktopSvgMagic);
  pushU8(out, kDesktopSvgVersion);
  pushU8(out, nodeKind);
  pushU8(out, flags);
  pushU16(out, mask);

  const float opacity = std::isfinite(props.opacity) ? std::clamp(static_cast<float>(props.opacity), 0.f, 1.f) : 1.f;
  pushF32(out, opacity);
  if (matrix) {
    for (float v : *matrix)
      pushF32(out, v);
  }
  if (mask & kSvgPropFill)
    pushBrush(out, props.fill);
  if (mask & kSvgPropFillOpacity) {
    const float v = std::isfinite(props.fillOpacity) ? std::clamp(static_cast<float>(props.fillOpacity), 0.f, 1.f) : 1.f;
    pushF32(out, v);
  }
  if (mask & kSvgPropFillRule)
    pushU8(out, props.fillRule == 0 ? 0 : 1);
  if (mask & kSvgPropStroke)
    pushBrush(out, props.stroke);
  if (mask & kSvgPropStrokeOpacity) {
    const float v =
        std::isfinite(props.strokeOpacity) ? std::clamp(static_cast<float>(props.strokeOpacity), 0.f, 1.f) : 1.f;
    pushF32(out, v);
  }
  if (mask & kSvgPropStrokeWidth)
    pushLength(out, props.strokeWidth);
  if (mask & kSvgPropStrokeLinecap)
    pushU8(out, props.strokeLinecap == 1 ? 1 : props.strokeLinecap == 2 ? 2 : 0);
  if (mask & kSvgPropStrokeLinejoin)
    pushU8(out, props.strokeLinejoin == 1 ? 1 : props.strokeLinejoin == 2 ? 2 : 0);
  if (mask & kSvgPropStrokeMiterlimit) {
    const float miter = std::isfinite(props.strokeMiterlimit) && props.strokeMiterlimit >= 1.f
                            ? static_cast<float>(props.strokeMiterlimit)
                            : 4.f;
    pushF32(out, miter);
  }
  if (mask & kSvgPropStrokeDasharray) {
    if (props.strokeDasharray.size() > kDesktopSvgMaxDashCount)
      throw std::length_error("SVG strokeDasharray exceeds limit");
    const bool validDash = std::all_of(props.strokeDasharray.begin(), props.strokeDasharray.end(),
                                       [](const SvgLength &l) { return l.valid && std::isfinite(l.value) && l.value >= 0.f; });
    if (!validDash) {
      pushU16(out, 0);
    } else {
      pushU16(out, static_cast<uint16_t>(props.strokeDasharray.size()));
      for (const auto &entry : props.strokeDasharray)
        pushLength(out, entry);
    }
  }
  if (mask & kSvgPropStrokeDashoffset)
    pushF32(out, static_cast<float>(props.strokeDashoffset));
  if (mask & kSvgPropColor)
    pushU32(out, props.color.argb);
  if (mask & kSvgPropVectorEffect) {
    const uint8_t ve =
        props.vectorEffect >= 0 && props.vectorEffect <= 3 ? static_cast<uint8_t>(props.vectorEffect) : 0;
    pushU8(out, ve);
  }
}

} // namespace detail

inline void addDesktopSvg(auto &providers) {
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgDefs>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgLinear>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgRadial>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgView>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgGroup>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgPath>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgRect>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgCircle>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgLine>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgEllipse>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgText>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgTSpan>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgTextPath>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgClipPath>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgMask>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgPattern>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgUse>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgSymbol>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgImage>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgMarker>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgPolygon>>());
  providers.add(concreteComponentDescriptorProvider<ConcreteComponentDescriptor<DesktopSvgPolyline>>());
}

inline uint32_t desktopSvgKind(ComponentHandle handle) {
  if (handle == DesktopSvgDefs::Handle() || handle == DesktopSvgLinear::Handle() || handle == DesktopSvgRadial::Handle())
    return 13;
  if (handle == DesktopSvgView::Handle())
    return 12;
  if (handle == DesktopSvgGroup::Handle() || handle == DesktopSvgPath::Handle() ||
      handle == DesktopSvgRect::Handle() || handle == DesktopSvgCircle::Handle() ||
      handle == DesktopSvgLine::Handle() || handle == DesktopSvgEllipse::Handle())
    return 13;
  if (handle == DesktopSvgText::Handle()) return 13;
  if (handle == DesktopSvgTSpan::Handle()) return 13;
  if (handle == DesktopSvgTextPath::Handle()) return 13;
  if (handle == DesktopSvgClipPath::Handle()) return 13;
  if (handle == DesktopSvgMask::Handle()) return 13;
  if (handle == DesktopSvgPattern::Handle()) return 13;
  if (handle == DesktopSvgUse::Handle()) return 13;
  if (handle == DesktopSvgSymbol::Handle()) return 13;
  if (handle == DesktopSvgImage::Handle()) return 13;
  if (handle == DesktopSvgMarker::Handle()) return 13;
  if (handle == DesktopSvgPolygon::Handle()) return 13;
  if (handle == DesktopSvgPolyline::Handle()) return 13;
  return 0;
}

struct SvgElementInfo {
  const char *tag{nullptr};
  std::shared_ptr<const SvgRawMap> raw;
};

inline bool desktopSvgElement(ComponentHandle handle, const ViewProps &props, SvgElementInfo &out) {
  auto baseRaw = [&](const SvgRawPropsBase &base) -> bool {
    out.raw = base.svgRaw;
    return out.tag != nullptr;
  };
  if (handle == DesktopSvgView::Handle()) {
    out.tag = "svg";
    return baseRaw(static_cast<const DesktopSvgViewProps &>(props));
  }
  if (handle == DesktopSvgDefs::Handle()) {
    out.tag = "defs";
    out.raw = nullptr;
    return true;
  }
  if (handle == DesktopSvgLinear::Handle()) {
    out.tag = "linearGradient";
    return baseRaw(static_cast<const DesktopGradientProps &>(props));
  }
  if (handle == DesktopSvgRadial::Handle()) {
    out.tag = "radialGradient";
    return baseRaw(static_cast<const DesktopGradientProps &>(props));
  }
  if (handle == DesktopSvgGroup::Handle()) { out.tag = "g"; return baseRaw(static_cast<const DesktopSvgGroupProps &>(props)); }
  if (handle == DesktopSvgPath::Handle()) { out.tag = "path"; return baseRaw(static_cast<const DesktopSvgPathProps &>(props)); }
  if (handle == DesktopSvgRect::Handle()) { out.tag = "rect"; return baseRaw(static_cast<const DesktopSvgRectProps &>(props)); }
  if (handle == DesktopSvgCircle::Handle()) { out.tag = "circle"; return baseRaw(static_cast<const DesktopSvgCircleProps &>(props)); }
  if (handle == DesktopSvgLine::Handle()) { out.tag = "line"; return baseRaw(static_cast<const DesktopSvgLineProps &>(props)); }
  if (handle == DesktopSvgEllipse::Handle()) { out.tag = "ellipse"; return baseRaw(static_cast<const DesktopSvgEllipseProps &>(props)); }
  if (handle == DesktopSvgText::Handle()) { out.tag = "text"; return baseRaw(static_cast<const DesktopSvgAnyProps &>(props)); }
  if (handle == DesktopSvgTSpan::Handle()) { out.tag = "tspan"; return baseRaw(static_cast<const DesktopSvgAnyProps &>(props)); }
  if (handle == DesktopSvgTextPath::Handle()) { out.tag = "textPath"; return baseRaw(static_cast<const DesktopSvgAnyProps &>(props)); }
  if (handle == DesktopSvgClipPath::Handle()) { out.tag = "clipPath"; return baseRaw(static_cast<const DesktopSvgAnyProps &>(props)); }
  if (handle == DesktopSvgMask::Handle()) { out.tag = "mask"; return baseRaw(static_cast<const DesktopSvgAnyProps &>(props)); }
  if (handle == DesktopSvgPattern::Handle()) { out.tag = "pattern"; return baseRaw(static_cast<const DesktopSvgAnyProps &>(props)); }
  if (handle == DesktopSvgUse::Handle()) { out.tag = "use"; return baseRaw(static_cast<const DesktopSvgAnyProps &>(props)); }
  if (handle == DesktopSvgSymbol::Handle()) { out.tag = "symbol"; return baseRaw(static_cast<const DesktopSvgAnyProps &>(props)); }
  if (handle == DesktopSvgImage::Handle()) { out.tag = "image"; return baseRaw(static_cast<const DesktopSvgAnyProps &>(props)); }
  if (handle == DesktopSvgMarker::Handle()) { out.tag = "marker"; return baseRaw(static_cast<const DesktopSvgAnyProps &>(props)); }
  if (handle == DesktopSvgPolygon::Handle()) { out.tag = "polygon"; return baseRaw(static_cast<const DesktopSvgAnyProps &>(props)); }
  if (handle == DesktopSvgPolyline::Handle()) { out.tag = "polyline"; return baseRaw(static_cast<const DesktopSvgAnyProps &>(props)); }
  return false;
}

inline void appendDesktopSvg(const ShadowView &view, std::string &bytes) {
  const auto ensureSpace = [&](size_t need) {
    if (need > static_cast<size_t>(std::numeric_limits<uint32_t>::max()) - bytes.size())
      throw std::length_error("SVG batch payload exceeds ABI limit");
  };
  const auto handle = view.componentHandle;
  if (handle == DesktopSvgView::Handle()) {
    ensureSpace(38);
    const auto &props = static_cast<const DesktopSvgViewProps &>(*view.props);
    const bool hasViewBox = !props.align.empty();
    const uint8_t flags = static_cast<uint8_t>((hasViewBox ? 1u : 0u) | (props.color.valid ? 2u : 0u) |
                                               (props.bbWidth.valid ? 4u : 0u) | (props.bbHeight.valid ? 8u : 0u));
    detail::pushU8(bytes, kDesktopSvgMagic);
    detail::pushU8(bytes, kDesktopSvgVersion);
    detail::pushU8(bytes, 0);
    detail::pushU8(bytes, flags);
    detail::pushU8(bytes, hasViewBox ? detail::encodeAlign(props.align) : 0);
    detail::pushU8(bytes, props.meetOrSlice >= 0 && props.meetOrSlice <= 2
                              ? static_cast<uint8_t>(props.meetOrSlice)
                              : 0);
    detail::pushU16(bytes, 0);
    detail::pushF32(bytes, static_cast<float>(props.minX));
    detail::pushF32(bytes, static_cast<float>(props.minY));
    detail::pushF32(bytes, static_cast<float>(props.vbWidth));
    detail::pushF32(bytes, static_cast<float>(props.vbHeight));
    detail::pushU32(bytes, props.color.valid ? props.color.argb : 0u);
    detail::pushLength(bytes, props.bbWidth);
    detail::pushLength(bytes, props.bbHeight);
    return;
  }

  constexpr size_t kRenderableUpperBound = 1024;
  if (handle == DesktopSvgGroup::Handle()) {
    ensureSpace(kRenderableUpperBound);
    detail::appendRenderable(1, static_cast<const DesktopSvgGroupProps &>(*view.props), bytes);
    return;
  }
  if (handle == DesktopSvgPath::Handle()) {
    const auto &props = static_cast<const DesktopSvgPathProps &>(*view.props);
    if (props.d.size() > kDesktopSvgMaxPathBytes)
      throw std::length_error("SVG path exceeds limit");
    ensureSpace(kRenderableUpperBound + 4 + props.d.size());
    detail::appendRenderable(2, props, bytes);
    if (props.d.find('\0') != std::string::npos) {
      detail::pushU32(bytes, 0);
    } else {
      detail::pushU32(bytes, static_cast<uint32_t>(props.d.size()));
      bytes.append(props.d);
    }
    return;
  }
  if (handle == DesktopSvgRect::Handle()) {
    ensureSpace(kRenderableUpperBound + 32);
    const auto &props = static_cast<const DesktopSvgRectProps &>(*view.props);
    detail::appendRenderable(3, props, bytes);
    const uint8_t rectFlags =
        static_cast<uint8_t>((props.rx.valid ? 1u : 0u) | (props.ry.valid ? 2u : 0u));
    detail::pushU8(bytes, rectFlags);
    detail::pushLength(bytes, props.x);
    detail::pushLength(bytes, props.y);
    detail::pushLength(bytes, props.rectWidth);
    detail::pushLength(bytes, props.rectHeight);
    if (props.rx.valid)
      detail::pushLength(bytes, props.rx);
    if (props.ry.valid)
      detail::pushLength(bytes, props.ry);
    return;
  }
  if (handle == DesktopSvgCircle::Handle()) {
    ensureSpace(kRenderableUpperBound + 16);
    const auto &props = static_cast<const DesktopSvgCircleProps &>(*view.props);
    detail::appendRenderable(4, props, bytes);
    detail::pushLength(bytes, props.cx);
    detail::pushLength(bytes, props.cy);
    detail::pushLength(bytes, props.r);
    return;
  }
  if (handle == DesktopSvgLine::Handle()) {
    ensureSpace(kRenderableUpperBound + 24);
    const auto &props = static_cast<const DesktopSvgLineProps &>(*view.props);
    detail::appendRenderable(5, props, bytes);
    detail::pushLength(bytes, props.x1);
    detail::pushLength(bytes, props.y1);
    detail::pushLength(bytes, props.x2);
    detail::pushLength(bytes, props.y2);
    return;
  }
  if (handle == DesktopSvgEllipse::Handle()) {
    ensureSpace(kRenderableUpperBound + 24);
    const auto &props = static_cast<const DesktopSvgEllipseProps &>(*view.props);
    detail::appendRenderable(6, props, bytes);
    detail::pushLength(bytes, props.cx);
    detail::pushLength(bytes, props.cy);
    detail::pushLength(bytes, props.rx);
    detail::pushLength(bytes, props.ry);
  }
}

inline void addDesktopSvgConfigs(auto &view) {
  view(svgDefsName, {}, {});
  view(svgLinearName, {"name", "gradient", "gradientUnits", "gradientTransform", "x1", "y1", "x2", "y2"}, {});
  view(svgRadialName, {"name", "gradient", "gradientUnits", "gradientTransform", "cx", "cy", "fx", "fy", "rx", "ry"}, {});
  view("RNSVGSvgView",
       {"bbWidth", "bbHeight", "minX", "minY", "vbWidth", "vbHeight", "align", "meetOrSlice", "color",
        "pointerEvents", "hitSlop"},
       {});
  view("RNSVGGroup",
       {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule",
        "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke",
        "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray",
        "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight",
        "font"},
       {"SvgLayout"});
  view("RNSVGPath",
       {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule",
        "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke",
        "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray",
        "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "d"},
       {"SvgLayout"});
  view("RNSVGRect",
       {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule",
        "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke",
        "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray",
        "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "x", "y", "width",
        "height", "rx", "ry"},
       {"SvgLayout"});
  view("RNSVGCircle",
       {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule",
        "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke",
        "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray",
        "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "cx", "cy", "r"},
       {"SvgLayout"});
  view("RNSVGLine",
       {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule",
        "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke",
        "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray",
        "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "x1", "y1", "x2", "y2"},
       {"SvgLayout"});
  view("RNSVGEllipse",
       {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule",
        "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke",
        "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray",
        "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "cx", "cy", "rx", "ry"},
       {"SvgLayout"});

  view("RNSVGText", {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule", "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke", "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight", "font", "content", "x", "y", "dx", "dy", "rotate", "textAnchor", "inlineSize", "baselineShift", "verticalAlign", "alignmentBaseline"}, {"SvgLayout"});
  view("RNSVGTSpan", {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule", "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke", "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight", "font", "content", "x", "y", "dx", "dy", "rotate", "textAnchor", "inlineSize", "baselineShift", "verticalAlign", "alignmentBaseline"}, {"SvgLayout"});
  view("RNSVGTextPath", {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule", "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke", "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight", "font", "content", "href", "x", "y", "dx", "dy", "rotate", "textAnchor", "startOffset", "method", "spacing", "midLine", "side"}, {"SvgLayout"});
  view("RNSVGClipPath", {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule", "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke", "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight", "font",}, {"SvgLayout"});
  view("RNSVGMask", {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule", "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke", "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight", "font", "x", "y", "width", "height", "maskUnits", "maskContentUnits", "maskType"}, {"SvgLayout"});
  view("RNSVGPattern", {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule", "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke", "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight", "font", "x", "y", "width", "height", "patternUnits", "patternContentUnits", "patternTransform", "minX", "minY", "vbWidth", "vbHeight", "align", "meetOrSlice"}, {"SvgLayout"});
  view("RNSVGUse", {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule", "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke", "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight", "font", "href", "x", "y", "width", "height"}, {"SvgLayout"});
  view("RNSVGSymbol", {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule", "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke", "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight", "font", "minX", "minY", "vbWidth", "vbHeight", "align", "meetOrSlice"}, {"SvgLayout"});
  view("RNSVGImage", {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule", "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke", "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight", "font", "x", "y", "width", "height", "src", "align", "meetOrSlice"}, {"SvgLayout"});
  view("RNSVGMarker", {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule", "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke", "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight", "font", "refX", "refY", "markerHeight", "markerWidth", "markerUnits", "orient", "minX", "minY", "vbWidth", "vbHeight", "align", "meetOrSlice"}, {"SvgLayout"});
  view("RNSVGPolygon", {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule", "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke", "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight", "font", "points"}, {"SvgLayout"});
  view("RNSVGPolyline", {"name", "opacity", "matrix", "mask", "markerStart", "markerMid", "markerEnd", "clipPath", "clipRule", "responsible", "display", "pointerEvents", "color", "fill", "fillOpacity", "fillRule", "stroke", "strokeOpacity", "strokeWidth", "strokeLinecap", "strokeLinejoin", "strokeDasharray", "strokeDashoffset", "strokeMiterlimit", "vectorEffect", "propList", "filter", "fontSize", "fontWeight", "font", "points"}, {"SvgLayout"});
}

} // namespace facebook::react
