#include "host.h"
#ifndef UNIKIT_CLAY
#include "compositor.h"
#endif
#include <algorithm>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstring>
#include <span>
#include <stdexcept>
#ifndef UNIKIT_CLAY
#include <include/core/SkBlurTypes.h>
#include <include/core/SkCanvas.h>
#include <include/core/SkColorFilter.h>
#include <include/core/SkFontMgr.h>
#include <include/core/SkPaint.h>
#include <include/core/SkPath.h>
#include <include/core/SkPictureRecorder.h>
#include <include/core/SkRRect.h>
#include <include/core/SkString.h>
#include <include/effects/SkDashPathEffect.h>
#include <include/effects/SkGradient.h>
#include <include/effects/SkImageFilters.h>
#include "fonts.h"
#include <modules/skparagraph/include/DartTypes.h>
#include <modules/skparagraph/include/Metrics.h>
#include <modules/skparagraph/include/ParagraphBuilder.h>
#include <modules/skunicode/include/SkUnicode_icu.h>

#ifdef UNIKIT_SKIA
sk_sp<skia::textlayout::FontCollection> fontCollection();
SkString skiaFontFamily(uint32_t id);
std::vector<SkString> skiaDefaultFamilies();
extern "C" size_t unikit_grapheme_bytes(const char *, size_t, bool);
#endif

namespace {
using namespace skia::textlayout;

SkColor color(uint32_t rgba) { return std::rotr(rgba, 8); }

int fontWeightValue(uint32_t bold) {
  return bold >= 100 ? int(bold) : (bold ? 700 : 400);
}

std::vector<SkString> defaultFamilies() {
#ifdef UNIKIT_SKIA
  return skiaDefaultFamilies();
#else
  static const auto platform = platformFonts();
  return {SkString(platform.family)};
#endif
}

sk_sp<FontCollection> paragraphFonts() {
#ifdef UNIKIT_SKIA
  return fontCollection();
#else
  static auto fonts = [] {
    auto platform = platformFonts();
    auto collection = sk_make_sp<FontCollection>();
    collection->setDefaultFontManager(platform.manager, platform.family);
    return collection;
  }();
  return fonts;
#endif
}

std::unique_ptr<Paragraph> paragraph(std::string_view text, const fb_style &style,
                                     std::span<const fb_text_run> runs, uint32_t lines, bool tail, float width) {
  auto fonts = paragraphFonts();
  static auto unicode = SkUnicodes::ICU::Make();
  ParagraphStyle config;
  constexpr TextAlign align[] = {TextAlign::kStart, TextAlign::kLeft, TextAlign::kCenter, TextAlign::kRight,
                                 TextAlign::kJustify, TextAlign::kStart, TextAlign::kEnd};
  if ((style.alignment & 7) < std::size(align)) config.setTextAlign(align[style.alignment & 7]);
  if (style.alignment & 8) config.setTextDirection(TextDirection::kRtl);
  if (lines) config.setMaxLines(lines);
  if (tail && lines) config.setEllipsis(u"\u2026");
  auto builder = ParagraphBuilder::make(config, fonts, unicode);
  if (!builder) throw std::runtime_error("Skia paragraph unavailable");
  auto makeStyle = [&](const fb_text_run &run) {
    TextStyle ts;
    float size = run.size > 0 ? run.size : 14;
    ts.setFontSize(size);
    std::vector<SkString> families;
#ifdef UNIKIT_SKIA
    if (run.font_id) {
      auto family = skiaFontFamily(run.font_id);
      if (family.size()) families.push_back(family);
    }
#endif
    auto defaults = defaultFamilies();
    families.insert(families.end(), defaults.begin(), defaults.end());
    ts.setFontFamilies(std::move(families));
    ts.setColor(color(run.rgba));
    ts.setFontStyle(SkFontStyle(fontWeightValue(run.bold), 5,
                                run.italic ? SkFontStyle::kItalic_Slant : SkFontStyle::kUpright_Slant));
    ts.setLetterSpacing(run.letter_spacing);
    if (run.line_height > 0) {
      ts.setHeightOverride(true);
      ts.setHeight(run.line_height / size);
    }
    TextDecoration decoration = kNoDecoration;
    if (run.decoration & 1) decoration = TextDecoration(decoration | kUnderline);
    if (run.decoration & 2) decoration = TextDecoration(decoration | kLineThrough);
    if (run.decoration & 4) decoration = TextDecoration(decoration | kOverline);
    ts.setDecoration(decoration);
    ts.setDecorationColor(color(run.decoration_rgba ? run.decoration_rgba : run.rgba));
    int decorationStyle = int(run.decoration_style);
    if (decorationStyle < 0 || decorationStyle > 4) decorationStyle = 0;
    ts.setDecorationStyle(static_cast<TextDecorationStyle>(decorationStyle));
    return ts;
  };
  size_t start = 0;
  auto append = [&](const fb_text_run &run) {
    if (run.end < start || run.end > text.size()) throw std::runtime_error("Invalid text run");
    builder->pushStyle(makeStyle(run));
    if (run.end > start) builder->addText(text.data() + start, run.end - start);
    builder->pop();
    start = run.end;
  };
  for (const auto &run : runs) append(run);
  if (start < text.size()) {
    fb_text_run tailRun{};
    tailRun.end = uint32_t(text.size());
    tailRun.rgba = style.text_rgba;
    tailRun.bold = style.bold_end ? 700u : 0u;
    tailRun.size = style.font_size;
    tailRun.line_height = style.line_height;
    append(tailRun);
  }
  auto result = builder->Build();
  result->layout(std::isfinite(width) ? width : 1e6f);
  return result;
}

std::string maskInputText(std::string_view text) {
  std::string out;
  for (size_t i = 0; i < text.size();) {
    unsigned char c = text[i];
    int len = c < 0x80 ? 1 : (c >> 5) == 0x6 ? 2 : (c >> 4) == 0xe ? 3 : (c >> 3) == 0x1e ? 4 : 1;
    if (i + len > text.size()) len = 1;
    int units = len == 4 ? 2 : 1;
    for (int j = 0; j < units; ++j) out += "\xe2\x80\xa2";
    i += len;
  }
  return out;
}

#ifdef UNIKIT_SKIA
int utf16Length(std::string_view text) {
  int units = 0;
  for (unsigned char c : text) if ((c & 0xc0) != 0x80) units += c >= 0xf0 ? 2 : 1;
  return units;
}

std::pair<size_t, size_t> selectionBytes(std::string_view text, int start, int end) {
  auto byteAt = [&](int offset, bool roundUp) {
    int units = 0;
    size_t i = 0;
    while (i < text.size() && units < offset) {
      unsigned char c = text[i];
      int len = c < 0x80 ? 1 : (c >> 5) == 0x6 ? 2 : (c >> 4) == 0xe ? 3 : (c >> 3) == 0x1e ? 4 : 1;
      if (i + len > text.size()) len = 1;
      int add = len == 4 ? 2 : 1;
      if (!roundUp && units + add > offset) break;
      units += add;
      i += len;
    }
    return i;
  };
  return {byteAt(start, false), byteAt(std::max(start, end), true)};
}

int snapToGrapheme(std::string_view text, int offset) {
  int units = 0, best = 0;
  size_t pos = 0;
  while (pos < text.size()) {
    size_t step = unikit_grapheme_bytes(text.data() + pos, text.size() - pos, false);
    if (!step) break;
    int add = utf16Length(text.substr(pos, step));
    if (units + add > offset) break;
    units += add;
    pos += step;
    best = units;
  }
  return best;
}

struct InputDisplay {
  std::string display;
  bool placeholder = false;
  bool secure = false;
  bool multiline = false;
  int units = 0;
  int start = 0;
  int end = 0;
  int head = 0;
  int markStart = 0;
  int markEnd = 0;
  int preeditUnits = 0;
};

InputDisplay buildInputDisplay(const Scene::Node &node) {
  const auto &p = node.props;
  InputDisplay out;
  out.units = utf16Length(node.text);
  out.secure = (p.input_flags & 2) != 0;
  out.multiline = (p.input_flags & 1) && !out.secure;
  out.start = std::clamp(node.start < 0 ? out.units : node.start, 0, out.units);
  out.end = std::clamp(node.end < out.start ? out.start : node.end, out.start, out.units);
  out.head = node.caretAtStart ? out.start : out.end;
  if (!node.preedit.empty()) {
    auto [first, last] = selectionBytes(node.text, out.start, out.end);
    out.display = node.text;
    out.display.replace(first, last - first, node.preedit);
    out.preeditUnits = utf16Length(node.preedit);
    out.markStart = out.start;
    out.markEnd = out.start + out.preeditUnits;
    out.head = out.markEnd;
  } else if (node.text.empty()) {
    out.display = node.placeholder;
    out.placeholder = true;
    out.head = 0;
  } else {
    out.display = node.text;
    out.markStart = out.start;
    out.markEnd = out.end;
  }
  if (out.secure && !out.placeholder && !out.display.empty()) out.display = maskInputText(out.display);
  return out;
}

struct InputMetrics {
  std::unique_ptr<Paragraph> paragraph;
  float scrollX = 0;
  float rise = 0;
  float caretX = 0;
  float caretTop = 0;
  float caretBottom = 0;
  float baseY = 0;
  float contentWidth = 0;
  float contentHeight = 0;
  float layoutWidth = 1e6f;
};

InputMetrics buildInputMetrics(const Scene &scene, const Scene::Node &node, const InputDisplay &display, int tag) {
  const auto &p = node.props;
  const auto &s = p.style;
  InputMetrics out;
  auto style = s;
  if (display.placeholder) style.text_rgba = p.placeholder_rgba ? p.placeholder_rgba : 0x808080ff;
  if (!style.text_rgba) style.text_rgba = 0x000000ff;
  style.bold_end = p.input_bold;
  out.contentWidth = std::max(0.f, s.content_width);
  out.contentHeight = std::max(0.f, p.content_height > 0 ? p.content_height : p.layout.height);
  out.layoutWidth = display.multiline ? (out.contentWidth > 0 ? out.contentWidth : std::max(0.f, p.layout.width)) : 1e6f;
  try {
    out.paragraph = paragraph(display.display, style, {}, 0, false, out.layoutWidth);
  } catch (...) {
    return out;
  }
  if (!out.paragraph) return out;
  std::vector<LineMetrics> lines;
  out.paragraph->getLineMetrics(lines);
  float widthLimit = out.contentWidth > 0 ? out.contentWidth : p.layout.width;
  auto edge = [&](size_t from, size_t to) -> float {
    if (to <= from) return 0;
    auto rects = out.paragraph->getRectsForRange(unsigned(from), unsigned(to), RectHeightStyle::kMax,
                                                 RectWidthStyle::kTight);
    if (rects.empty()) return 0;
    return rects.back().rect.right();
  };
  out.caretX = edge(0, size_t(display.head));
  out.caretTop = 0;
  out.caretBottom = std::max(out.paragraph->getHeight(), style.font_size > 0 ? style.font_size : 14.f);
  bool focused = scene.activeInput == tag;
  if (!display.multiline) {
    if (!lines.empty())
      out.caretBottom = std::max(float(lines[0].fHeight), style.font_size > 0 ? style.font_size : 14.f);
    if (focused) {
      float maxScroll = std::max(0.f, out.paragraph->getLongestLine() + 1 - widthLimit);
      out.scrollX = std::clamp(std::max(0.f, out.caretX + 1 - widthLimit), 0.f, maxScroll);
    }
  } else if (!lines.empty()) {
    size_t row = lines.size() - 1;
    for (size_t i = 0; i < lines.size(); ++i) {
      size_t lineEnd = size_t(lines[i].fEndIndex);
      if (size_t(display.head) < lineEnd + (lines[i].fHardBreak ? 1 : 0)) {
        row = i;
        break;
      }
    }
    size_t rowStart = size_t(lines[row].fStartIndex);
    out.caretTop = float(lines[row].fBaseline - lines[row].fAscent);
    out.caretBottom = float(lines[row].fBaseline + lines[row].fDescent);
    out.caretX = display.head > int(rowStart) ? edge(rowStart, size_t(display.head)) : float(lines[row].fLeft);
    if (focused) {
      float limit = std::max(0.f, out.paragraph->getHeight() - out.contentHeight);
      if (out.caretBottom - out.rise > out.contentHeight)
        out.rise = std::min(limit, out.caretBottom - out.contentHeight);
      if (out.caretTop - out.rise < 0) out.rise = std::clamp(out.caretTop, 0.f, limit);
      if (out.rise > limit) out.rise = limit;
    }
  }
  out.baseY = s.content_y;
  if (!display.multiline) out.baseY += std::max(0.f, (out.contentHeight - out.paragraph->getHeight()) / 2);
  return out;
}

void drawTextInput(const Scene &scene, const Scene::Node &node, SkCanvas &canvas, int tag, bool caretVisible) {
  const auto &p = node.props;
  const auto &s = p.style;
  bool focused = scene.activeInput == tag;
  bool multiline = (p.input_flags & 1) && !((p.input_flags & 2) != 0);
  auto display = buildInputDisplay(node);
  auto metrics = buildInputMetrics(scene, node, display, tag);
  auto &par = metrics.paragraph;
  if (!par) return;
  int markStart = display.markStart, markEnd = display.markEnd;
  float caretX = metrics.caretX;
  float caretTop = metrics.caretTop, caretBottom = metrics.caretBottom;
  float scrollX = metrics.scrollX, rise = metrics.rise;
  float contentWidth = metrics.contentWidth;
  float baseY = metrics.baseY;
  canvas.save();
  canvas.clipRect(SkRect::MakeWH(p.layout.width, p.layout.height), true);
  if (multiline)
    canvas.clipRect(SkRect::MakeXYWH(s.content_x, s.content_y, contentWidth, metrics.contentHeight), true);
  else
    canvas.clipRect(SkRect::MakeXYWH(s.content_x, 0, contentWidth > 0 ? contentWidth : p.layout.width, p.layout.height), true);
  canvas.translate(s.content_x - scrollX, baseY - rise);
  if (focused && markEnd > markStart) {
    auto rects = par->getRectsForRange(unsigned(markStart), unsigned(markEnd), RectHeightStyle::kMax,
                                       RectWidthStyle::kTight);
    if (node.preedit.empty()) {
      SkPaint paint;
      paint.setColor(SkColorSetARGB(100, 65, 145, 255));
      for (const auto &box : rects) canvas.drawRect(box.rect, paint);
    } else {
      SkPaint paint;
      paint.setColor(color(s.text_rgba));
      paint.setStrokeWidth(1);
      for (const auto &box : rects)
        canvas.drawLine(box.rect.left(), box.rect.bottom() - 1, box.rect.right(), box.rect.bottom() - 1, paint);
    }
  }
  par->paint(&canvas, 0, 0);
  if (focused && markEnd == markStart && caretVisible) {
    SkPaint paint;
    paint.setColor(color(s.text_rgba));
    paint.setStrokeWidth(1);
    canvas.drawLine(caretX, caretTop, caretX, caretBottom, paint);
  }
  canvas.restore();
}
}

std::optional<int> Scene::inputOffsetAt(int tag, float lx, float ly) const {
  auto it = nodes.find(tag);
  if (it == nodes.end()) return {};
  const auto &node = it->second;
  const auto &p = node.props;
  if (p.kind != 6) return {};
  auto display = buildInputDisplay(node);
  if (display.units == 0 || display.placeholder) return 0;
  auto metrics = buildInputMetrics(*this, node, display, tag);
  auto &par = metrics.paragraph;
  if (!par || display.display.empty()) return 0;
  const auto &s = p.style;
  float widthLimit = metrics.contentWidth > 0 ? metrics.contentWidth : p.layout.width;
  float px = lx - s.content_x + metrics.scrollX;
  float py = display.multiline ? ly - metrics.baseY + metrics.rise : 0.f;
  if (display.multiline) {
    px = std::clamp(px, 0.f, std::max(0.f, widthLimit));
    py = std::clamp(py, 0.f, std::max(metrics.contentHeight, par->getHeight()));
  } else {
    px = std::clamp(px, 0.f, std::max(0.f, widthLimit));
    py = 0.f;
  }
  int index = std::clamp(int(par->getGlyphPositionAtCoordinate(px, py).position), 0, utf16Length(display.display));
  if (!node.preedit.empty()) {
    if (index >= display.markEnd) index = index - display.markEnd + display.end;
    else index = std::min(index, display.markStart);
  }
  return snapToGrapheme(node.text, std::clamp(index, 0, display.units));
}

void paintRedBox(SkCanvas &canvas, float width, float height, std::string_view title,
                 std::string_view message, std::string_view stack) {
  if (!(width > 0) || !(height > 0)) return;
  auto fonts = paragraphFonts();
  static auto unicode = SkUnicodes::ICU::Make();
  auto build = [&](std::string_view text, std::vector<SkString> families, SkFontStyle fontStyle,
                   float size, SkColor textColor, float wrapWidth) {
    ParagraphStyle config;
    auto builder = ParagraphBuilder::make(config, fonts, unicode);
    if (!builder) return std::unique_ptr<Paragraph>{};
    TextStyle ts;
    ts.setFontSize(size);
    ts.setFontFamilies(std::move(families));
    ts.setFontStyle(fontStyle);
    ts.setColor(textColor);
    builder->pushStyle(ts);
    if (!text.empty()) builder->addText(text.data(), text.size());
    builder->pop();
    auto result = builder->Build();
    if (result) result->layout(wrapWidth);
    return result;
  };
  float margin = std::clamp(width * 0.06f, 16.f, 48.f);
  float headerHeight = std::clamp(height * 0.12f, 44.f, 72.f);
  float footerHeight = 40.f;
  SkPaint paint;
  paint.setAntiAlias(true);
  paint.setColor(SkColorSetRGB(24, 7, 7));
  canvas.drawRect(SkRect::MakeWH(width, height), paint);
  paint.setColor(SkColorSetRGB(127, 24, 24));
  canvas.drawRect(SkRect::MakeXYWH(0, 0, width, headerHeight), paint);
  paint.setColor(SkColorSetRGB(38, 12, 12));
  canvas.drawRect(SkRect::MakeXYWH(0, height - footerHeight, width, footerHeight), paint);
  auto sans = defaultFamilies();
  auto mono = std::vector<SkString>{SkString("monospace"), SkString("Liberation Mono"), SkString("DejaVu Sans Mono")};
  auto headingText = title.empty() ? std::string_view("Fatal Error") : title;
  float innerWidth = std::max(1.f, width - margin * 2);
  auto heading = build(headingText, sans, SkFontStyle(700, 5, SkFontStyle::kUpright_Slant), 22.f,
                       SkColorSetRGB(255, 255, 255), innerWidth);
  float headingY = (headerHeight - (heading ? heading->getHeight() : 22.f)) / 2;
  if (heading) heading->paint(&canvas, margin, std::max(8.f, headingY));
  float bodyTop = headerHeight + margin * 0.7f;
  float bodyBottom = height - footerHeight - margin * 0.6f;
  if (bodyBottom <= bodyTop) return;
  auto body = build(message.empty() ? std::string_view("Unknown JavaScript error") : message, sans,
                    SkFontStyle(400, 5, SkFontStyle::kUpright_Slant), 16.f, SkColorSetRGB(255, 232, 232), innerWidth);
  float y = bodyTop;
  if (body) {
    body->paint(&canvas, margin, y);
    y += body->getHeight() + 14.f;
  }
  if (!stack.empty() && y < bodyBottom - 12.f) {
    auto detail = build(stack, mono, SkFontStyle(400, 5, SkFontStyle::kUpright_Slant), 12.f,
                        SkColorSetRGB(236, 174, 174), innerWidth);
    if (detail) {
      canvas.save();
      canvas.clipRect(SkRect::MakeXYWH(margin, y, innerWidth, bodyBottom - y));
      detail->paint(&canvas, margin, y);
      canvas.restore();
    }
  }
  auto footer = build("Press Ctrl+R to reload", sans, SkFontStyle(500, 5, SkFontStyle::kUpright_Slant), 13.f,
                      SkColorSetRGB(255, 214, 214), innerWidth);
  if (footer) {
    float footerY = height - footerHeight + (footerHeight - footer->getHeight()) / 2;
    footer->paint(&canvas, margin, footerY);
  }
}
namespace {
#endif

void drawImage(const Scene::Node &node, SkCanvas &canvas, const SkRect &area) {
  auto &image = node.image;
  if (!image || area.isEmpty()) return;
  auto &p = node.props;
  SkPaint paint;
  if (p.image_tinted) paint.setColorFilter(SkColorFilters::Blend(color(p.style.text_rgba), SkBlendMode::kSrcIn));
  float iw = image->width();
  float ih = image->height();
  if (!(iw > 0 && ih > 0)) return;
  float sx = area.width() / iw, sy = area.height() / ih;
  float natural = 1.f / (p.image_scale > 0 ? p.image_scale : 1);
  float scale = natural;
  if (p.image_mode == 2) {
    canvas.drawImageRect(image, area, SkSamplingOptions(SkFilterMode::kLinear), &paint);
    return;
  } else if (p.image_mode == 4) {
    float step = std::min({sx, sy, natural});
    SkMatrix matrix = SkMatrix::Scale(step, step);
    auto shader = image->makeShader(SkTileMode::kRepeat, SkTileMode::kRepeat,
                                    SkSamplingOptions(SkFilterMode::kLinear), &matrix);
    if (shader) {
      SkPaint fill = paint;
      fill.setShader(std::move(shader));
      canvas.drawRect(area, fill);
    }
    return;
  } else if (p.image_mode == 0) {
    scale = std::max(sx, sy);
  } else if (p.image_mode == 1) {
    scale = std::min(sx, sy);
  } else if (p.image_mode == 3) {
    scale = std::min({sx, sy, natural});
  }
  float dw = iw * scale, dh = ih * scale;
  float x = p.image_mode == 5 ? 0 : (area.width() - dw) / 2;
  float y = p.image_mode == 5 ? 0 : (area.height() - dh) / 2;
  canvas.drawImageRect(image, SkRect::MakeXYWH(x, y, dw, dh), SkSamplingOptions(SkFilterMode::kLinear), &paint);
}

void drawScrollbar(const Scene &scene, const Scene::Node &node, SkCanvas &canvas) {
  if (!node.props.indicator_rgba) return;
  const auto &l = node.props.layout;
  bool horizontal = node.props.horizontal;
  float contentWidth = l.width, contentHeight = l.height;
  for (int child : node.children) {
    auto it = scene.nodes.find(child);
    if (it == scene.nodes.end()) continue;
    auto &f = it->second.props.layout;
    contentWidth = std::max(contentWidth, f.x + f.width);
    contentHeight = std::max(contentHeight, f.y + f.height);
  }
  float extent = horizontal ? l.width : l.height;
  float limit = horizontal ? contentWidth - l.width : contentHeight - l.height;
  if (limit <= 0 || extent <= 6) return;
  float track = extent - 6;
  float length = std::clamp(track * extent / (extent + limit), 18.f, track);
  float start = 3 + (track - length) * (limit > 0 ? node.offset / limit : 0);
  SkRect rect = horizontal ? SkRect::MakeXYWH(start, l.height - 6, length, 4) :
                             SkRect::MakeXYWH(l.width - 6, start, 4, length);
  SkPaint paint;
  paint.setAntiAlias(true);
  paint.setColor(color(node.props.indicator_rgba));
  canvas.drawRoundRect(rect, 2, 2, paint);
}

sk_sp<SkPicture> recordText(const fb_mutation &p, std::unique_ptr<Paragraph> text) {
  float x = p.style.content_x, y = p.style.content_y;
  if (p.kind == 6 && !(p.input_flags & 1)) y += std::max(0.f, (p.content_height - text->getHeight()) / 2);
  auto bounds = SkRect::MakeWH(p.layout.width, p.layout.height);
  text->extendedVisit([&](int, const Paragraph::ExtendedVisitorInfo *run) {
    if (!run) return;
    for (int i = 0; i < run->count; ++i) {
      auto pos = run->positions[i] + run->origin;
      bounds.join(run->bounds[i].makeOffset(x + pos.x(), y + pos.y()));
    }
  });
  SkPictureRecorder recorder;
  text->paint(recorder.beginRecording(bounds.makeOutset(2, 2)), x, y);
  return recorder.finishRecordingAsPicture();
}
}

SkMatrix Scene::transform(const fb_mutation &p) {
  auto &l = p.layout;
  auto &a = p.affine;
  auto m = SkMatrix::MakeAll(a[0], a[2], a[4], a[1], a[3], a[5], 0, 0, 1);
  m.preTranslate(-l.width / 2, -l.height / 2);
  m.postTranslate(l.x + l.width / 2, l.y + l.height / 2);
  return m;
}

namespace {
SkRRect bounds(const fb_mutation &p) {
  SkRRect rect;
  SkVector radii[] = {{p.style.radius, p.vertical_radii[0]}, {p.top_right, p.vertical_radii[1]},
                      {p.bottom_right, p.vertical_radii[2]}, {p.bottom_left, p.vertical_radii[3]}};
  rect.setRectRadii(SkRect::MakeWH(p.layout.width, p.layout.height), radii);
  return rect;
}
}

#ifndef UNIKIT_SKIA
extern "C" uint32_t fb_font_id(const uint8_t *, uint32_t) { return 0; }
#endif
namespace {
bool validUtf8(std::string_view text) {
  size_t i = 0;
  while (i < text.size()) {
    unsigned char c = static_cast<unsigned char>(text[i]);
    size_t len = 0;
    uint32_t cp = 0;
    if (c < 0x80) { ++i; continue; }
    else if ((c & 0xe0) == 0xc0) { len = 2; cp = c & 0x1f; }
    else if ((c & 0xf0) == 0xe0) { len = 3; cp = c & 0x0f; }
    else if ((c & 0xf8) == 0xf0) { len = 4; cp = c & 0x07; }
    else return false;
    if (i + len > text.size()) return false;
    for (size_t j = 1; j < len; ++j) {
      unsigned char n = static_cast<unsigned char>(text[i + j]);
      if ((n & 0xc0) != 0x80) return false;
      cp = (cp << 6) | (n & 0x3f);
    }
    if ((len == 2 && cp < 0x80) || (len == 3 && cp < 0x800) || (len == 4 && cp < 0x10000) ||
        cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return false;
    i += len;
  }
  return true;
}
bool validBold(uint32_t weight) {
  return weight == 0 || weight == 1 || (weight >= 100 && weight <= 900);
}
bool validTextStyle(const fb_style &s) {
  if (s.alignment > 14 || (s.alignment & 7) == 7) return false;
  if (s.bold_start > s.bold_end) return false;
  if (!std::isfinite(s.font_size) || s.font_size <= 0) return false;
  if (!std::isfinite(s.line_height) || s.line_height < 0) return false;
  if (!std::isfinite(s.content_x) || !std::isfinite(s.content_y) || !std::isfinite(s.content_width) ||
      s.content_width < 0) return false;
  return true;
}
bool validMeasure(const fb_measure_request *r) {
  if (!r || !validTextStyle(r->style)) return false;
  if (!std::isfinite(r->scale) || r->scale <= 0) return false;
  if (!std::isfinite(r->min_w) || !std::isfinite(r->min_h) || std::isnan(r->max_w) || std::isnan(r->max_h))
    return false;
  if (r->min_w < 0 || r->min_h < 0 || r->min_w > r->max_w || r->min_h > r->max_h) return false;
  if (r->tail_ellipsis > 1 || r->byte_len > (16u << 20)) return false;
  if (r->byte_len && !r->utf8) return false;
  if (r->run_count > 0 && (!r->runs || reinterpret_cast<uintptr_t>(r->runs) % alignof(fb_text_run) != 0))
    return false;
  std::string_view text(reinterpret_cast<const char *>(r->utf8), r->byte_len);
  if (!validUtf8(text)) return false;
  if (r->style.bold_end > text.size()) return false;
  if (r->run_count && r->style.bold_end != 0) return false;
  size_t start = 0;
  for (uint32_t i = 0; i < r->run_count; ++i) {
    const auto &run = r->runs[i];
    if (run.end <= start || run.end > text.size() || !validBold(run.bold) || run.italic > 1 ||
        run.decoration > 3 || run.decoration_style > 4 || !std::isfinite(run.letter_spacing) ||
        !std::isfinite(run.size) || run.size <= 0 || !std::isfinite(run.line_height) || run.line_height < 0)
      return false;
    if (run.end < text.size() && (static_cast<unsigned char>(text[run.end]) & 0xc0) == 0x80) return false;
#ifdef UNIKIT_SKIA
    if (run.font_id && skiaFontFamily(run.font_id).isEmpty()) return false;
#else
    if (run.font_id) return false;
#endif
    start = run.end;
  }
  if (r->run_count && start != text.size()) return false;
  return true;
}
}
extern "C" int32_t fb_measure(const fb_measure_request *r, fb_measure_result *out) {
  try {
    if (!validMeasure(r) || !out || reinterpret_cast<uintptr_t>(out) % alignof(fb_measure_result) != 0) return 1;
    std::string_view text(reinterpret_cast<const char *>(r->utf8), r->byte_len);
    auto layout = paragraph(text.empty() ? std::string_view(" ") : text, r->style,
                            std::span<const fb_text_run>(r->runs, r->run_count), r->max_lines,
                            r->tail_ellipsis == 1, r->max_w);
    auto round = [scale = r->scale](float v) { return std::ceil(v * scale) / scale; };
    float w = text.empty() ? r->min_w : round(layout->getLongestLine());
    float h = round(layout->getHeight());
    if (!std::isfinite(w) || !std::isfinite(h) || !std::isfinite(layout->getAlphabeticBaseline())) return 1;
    out->width = std::clamp(w, r->min_w, r->max_w);
    out->height = std::clamp(h, r->min_h, r->max_h);
    out->baseline = layout->getAlphabeticBaseline();
    return 0;
  } catch (...) {
    return 1;
  }
}
extern "C" int32_t fb_measure_lines(const fb_measure_request *r, void *ctx, fb_line_sink sink) {
  try {
    if (!ctx || !sink || !validMeasure(r)) return 1;
    std::string_view text(reinterpret_cast<const char *>(r->utf8), r->byte_len);
    if (text.empty()) return sink(ctx, nullptr, 0);
    auto layout = paragraph(text, r->style, std::span<const fb_text_run>(r->runs, r->run_count),
                            r->max_lines, r->tail_ellipsis == 1, r->max_w);
    std::vector<LineMetrics> metrics;
    layout->getLineMetrics(metrics);
    if (metrics.size() > 65536) return 1;
    auto at = [&](size_t units, uint32_t &result) {
      size_t posUnits = 0, posBytes = 0;
      while (posUnits < units) {
        if (posBytes >= text.size()) return false;
        unsigned char c = text[posBytes];
        int len = c < 0x80 ? 1 : (c >> 5) == 0x6 ? 2 : (c >> 4) == 0xe ? 3 : (c >> 3) == 0x1e ? 4 : 0;
        if (!len || posBytes + len > text.size()) return false;
        int add = len == 4 ? 2 : 1;
        if (posUnits + add > units) return false;
        posUnits += add;
        posBytes += len;
      }
      result = uint32_t(posBytes);
      return true;
    };
    std::vector<fb_text_line> lines;
    lines.reserve(metrics.size());
    uint32_t start = 0;
    float y = 0;
    for (const auto &line : metrics) {
      uint32_t end = 0;
      if (!at(size_t(line.fEndIncludingNewline), end)) return 1;
      float cap = 0, xHeight = 0;
      for (const auto &[_, styleMetrics] : line.fLineMetrics) {
        cap = std::max(cap, styleMetrics.font_metrics.fCapHeight);
        xHeight = std::max(xHeight, styleMetrics.font_metrics.fXHeight);
      }
      float x = float(line.fLeft), width = float(line.fWidth), height = float(line.fHeight);
      float ascender = float(line.fBaseline) - y;
      float descender = ascender - height;
      if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(width) || !std::isfinite(height) ||
          !std::isfinite(ascender) || !std::isfinite(descender) || !std::isfinite(cap) || !std::isfinite(xHeight))
        return 1;
      lines.push_back({start, end, x, y, width, height, descender, cap, ascender, xHeight});
      start = end;
      y += height;
    }
    return sink(ctx, lines.data(), uint32_t(lines.size()));
  } catch (...) {
    return 1;
  }
}
#endif
extern "C" int32_t fb_mount(void *context, const fb_batch *batch) {
  static_cast<Scene *>(context)->apply(*batch);
  return 0;
}

void Scene::Node::replaceInput(std::string value) {
#ifdef UNIKIT_CLAY
  if (start >= 0 && start == end && preedit.empty() && text != value && start == utf16Units(text))
    start = end = utf16Units(value);
#elif defined(UNIKIT_SKIA)
  if (start >= 0 && start == end && preedit.empty() && text != value && start == utf16Length(text))
    start = end = utf16Length(value);
#endif
  text = std::move(value);
}

void Scene::Node::layoutInput() {
#ifndef UNIKIT_CLAY
  auto style = props.style;
  std::string masked;
  std::string_view display = text;
  if (text.empty()) {
    display = placeholder;
    style.text_rgba = props.placeholder_rgba ? props.placeholder_rgba : 0x808080ff;
  } else if (props.input_flags & 2) {
    masked = maskInputText(text);
    display = masked;
  }
  style.bold_end = props.input_bold;
  if (!style.text_rgba) style.text_rgba = 0x000000ff;
  paragraph = display.empty() ? nullptr : recordText(props, ::paragraph(display, style, {},
      props.input_flags & 1 ? 0 : 1, false, style.content_width));
#endif
}

void portableFocus(void *ctx, int32_t tag, bool active) {
  auto &scene = *static_cast<Scene *>(ctx);
  if (active || scene.focusRequest.value_or(scene.activeInput) == tag) scene.focusRequest = active ? tag : 0;
}

extern "C" int32_t fb_set_text(void *ctx, uint64_t epoch, uint64_t generation, int32_t tag, int32_t count,
                               int32_t start, int32_t end, const uint8_t *value, uint32_t length) {
  auto &scene = *static_cast<Scene *>(ctx);
  auto &node = scene.nodes.at(tag);
  if (epoch != 1 || node.props.generation != generation || node.edits != count) return 0;
  if (value) {
    node.replaceInput(std::string(reinterpret_cast<const char *>(value), length));
    node.layoutInput();
  }
  if (start >= 0 && end >= start) {
    node.start = start;
    node.end = end;
  }
  scene.changed(tag);
  return 0;
}

#ifdef UNIKIT_CLAY
extern "C" uint64_t unikit_asset_dimensions(const char *, const char *, size_t);
fb_image_result Scene::imageSize(const std::string &uri) const {
  auto size = unikit_asset_dimensions(assetRoot.c_str(), uri.data(), uri.size());
  return {int32_t(size >> 32), int32_t(size & 0xffffffff)};
}

uint64_t Scene::requestImage(const std::string &uri, int tag, uint64_t transaction) {
  if ((!uri.starts_with("https://") && !uri.starts_with("http://")) || uri.size() > 8192 ||
      imageUsers.size() >= 1024 || imageRequests.size() >= 2048) return 0;
  auto id = ++nextImage;
  imageUsers.emplace(id, std::pair{tag, transaction});
  imageRequests.emplace_back(id, uri);
  return id;
}

void Scene::releaseImage(uint64_t id) {
  if (imageUsers.erase(id)) imageRequests.emplace_back(id, "");
}
#endif

void Scene::apply(const fb_batch &batch) {
  if (batch.abi_version != 19 || batch.surface != 1) throw std::runtime_error("Unexpected Fabric surface");
  epoch = batch.epoch;
  size_t imageIndex = 0;
  auto stringAt = [&](uint32_t offset, uint32_t length) {
    if (!length) return std::string();
    if (offset > batch.byte_len || length > batch.byte_len - offset)
      throw std::runtime_error("Invalid payload string");
    return std::string(reinterpret_cast<const char *>(batch.payload + offset), length);
  };
  for (const auto &p : std::span(batch.items, batch.count)) {
    switch (p.op) {
    case 1:
      if (!nodes.try_emplace(p.tag).second) throw std::runtime_error("Duplicate Fabric tag");
      [[fallthrough]];
    case 16: {
      auto &node = nodes.at(p.tag);
      node.props = p;
      node.role = stringAt(p.role_offset, p.role_len);
      node.label = stringAt(p.label_offset, p.label_len);
      node.value = stringAt(p.value_offset, p.value_len);
      node.revision = ++revision;
#ifndef UNIKIT_CLAY
      if (p.effects_len) {
        if (p.effects_offset > batch.byte_len || p.effects_len > batch.byte_len - p.effects_offset)
          throw std::runtime_error("Invalid effects payload");
        node.effects.assign(batch.payload + p.effects_offset, batch.payload + p.effects_offset + p.effects_len);
      } else {
        node.effects.clear();
      }
      if (p.filter_count) {
        size_t bytes = size_t(p.filter_count) * sizeof(fb_filter);
        if (p.filter_offset > batch.byte_len || bytes > batch.byte_len - p.filter_offset)
          throw std::runtime_error("Invalid filter payload");
        node.filters.assign(batch.payload + p.filter_offset, batch.payload + p.filter_offset + bytes);
      } else {
        node.filters.clear();
      }
#endif
      if (p.kind == 5 && p.op == 1) node.offset = std::max(0.f, p.initial_offset);
      if (p.kind == 4 && !p.keep_image) {
        if (imageIndex >= batch.image_count) throw std::runtime_error("Missing image slot");
        auto &size = batch.images[imageIndex++];
#ifdef UNIKIT_CLAY
        releaseImage(node.remoteImage);
        node.imageUri = stringAt(p.text_offset, p.text_len);
        node.remoteImage = requestImage(node.imageUri, p.tag, batch.transaction);
        size = node.remoteImage ? fb_image_result{-2, -2} : imageSize(node.imageUri);
        if (size.width <= 0) node.imageUri.clear();
#else
        auto uri = stringAt(p.text_offset, p.text_len);
        node.remote = request(uri);
        node.image = node.remote ? node.remote->pixels : decode(uri);
        pendingImages.erase(p.tag);
        if (node.image) size = {node.image->width(), node.image->height()};
        else if (node.remote) {
          pendingImages[p.tag] = batch.transaction;
          size = {-2, -2};
        }
#endif
      }
      if (p.kind == 6) {
        node.placeholder = stringAt(p.placeholder_offset, p.placeholder_len);
        if (p.op == 1 || (!(p.input_flags & 16) && p.event_count >= node.edits)) {
          node.replaceInput(stringAt(p.text_offset, p.text_len));
          node.edits = p.event_count;
        }
        node.layoutInput();
      }
      if (p.kind == 2) {
        node.text = stringAt(p.text_offset, p.text_len);
        std::vector<fb_text_run> runs(p.run_count);
        if (p.run_count) {
          size_t bytes = size_t(p.run_count) * sizeof(fb_text_run);
          if (p.run_offset > batch.byte_len || bytes > batch.byte_len - p.run_offset)
            throw std::runtime_error("Invalid text runs payload");
          std::memcpy(runs.data(), batch.payload + p.run_offset, bytes);
        }
#ifdef UNIKIT_CLAY
        node.runs = std::move(runs);
        node.layoutText();
#else
        node.paragraph = recordText(p, paragraph(node.text, p.style, runs, p.max_lines, p.tail_ellipsis, p.style.content_width));
#endif
      }
      break;
    }
    case 2:
#ifdef UNIKIT_CLAY
      releaseImage(nodes.at(p.tag).remoteImage);
#else
      pendingImages.erase(p.tag);
#endif
      if (p.tag == activeInput) activeInput = 0;
      if (focusRequest == p.tag) focusRequest.reset();
      if (!nodes.erase(p.tag)) throw std::runtime_error("Missing Fabric tag");
      break;
    case 4: {
      changed(p.parent);
      auto &children = nodes.at(p.parent).children;
      if (size_t(p.index) > children.size()) throw std::runtime_error("Invalid Fabric insertion");
      children.insert(children.begin() + p.index, p.tag);
      nodes.at(p.parent).revision = ++revision;
      nodes.at(p.tag).parent = p.parent;
      break;
    }
    case 8: {
      changed(p.parent);
      nodes.at(p.tag).parent = 0;
      auto &children = nodes.at(p.parent).children;
      if (children.at(p.index) != p.tag) throw std::runtime_error("Invalid Fabric removal");
      children.erase(children.begin() + p.index);
      nodes.at(p.parent).revision = ++revision;
      break;
    }
    default: throw std::runtime_error("Unknown Fabric mutation");
    }
    changed(p.tag);
  }
  if (imageIndex != batch.image_count) throw std::runtime_error("Unused image slot");
}

#ifndef UNIKIT_CLAY
void Scene::paint(SkCanvas &canvas, const Compositor *compositor) const {
  canvas.clear(SK_ColorWHITE);
  layers.begin(canvas);
  auto visit = [&](auto &self, SkCanvas &c, int tag, int recording) -> void {
    if (compositor && !recording && !compositor->intersects(tag)) return;
    auto &node = nodes.at(tag);
    auto &p = node.props;
    if (p.screen_hidden || p.kind == 13) return;
    SkAutoCanvasRestore restore(&c, true);
    if (tag != 1) {
      bool cacheable = p.kind == 1 && p.style.clip && !node.children.empty() && node.effects.empty() &&
                       node.filters.empty() && p.border_widths[0] == 0 && p.border_widths[1] == 0 &&
                       p.border_widths[2] == 0 && p.border_widths[3] == 0;
      if (recording != tag) {
        c.concat(transform(p));
        auto filter = skiaDecodeFilter(node.filters);
        if (filter.image) {
          if (!filter.shadow) c.clipRRect(bounds(p), SkClipOp::kIntersect, true);
          SkPaint layerPaint;
          layerPaint.setImageFilter(std::move(filter.image));
          layerPaint.setAlphaf(p.opacity);
          c.saveLayer(nullptr, &layerPaint);
        } else if (p.opacity < 1) {
          c.saveLayerAlphaf(nullptr, p.opacity);
        }
        if (cacheable && layers.draw(c, *this, tag, [&](SkCanvas &layer) { self(self, layer, tag, tag); }))
          return;
      }
      auto shape = bounds(p);
      if (!node.effects.empty()) skiaDrawEffectsOuter(c, node.effects, shape);
      if (p.style.background_rgba) {
        SkPaint bg;
        bg.setAntiAlias(true);
        bg.setColor(color(p.style.background_rgba));
        c.drawRRect(shape, bg);
      }
      if (!node.effects.empty()) skiaDrawEffectsInner(c, node.effects, shape);
      bool clipped = p.style.clip || p.kind == 5;
      if (clipped) c.clipRRect(shape, true);
      if (p.kind == 12) {
        paintSvg(c, tag);
        return;
      }
      if (node.image) {
        c.save();
        if (!clipped) c.clipRRect(shape, true);
        drawImage(node, c, SkRect::MakeWH(p.layout.width, p.layout.height));
        c.restore();
      }
      if (p.border_widths[0] != 0 || p.border_widths[1] != 0 || p.border_widths[2] != 0 ||
          p.border_widths[3] != 0) {
        auto matrix = c.getTotalMatrix();
        auto device = matrix.mapRect(shape.rect());
        bool aa = !shape.isRect() || !matrix.isScaleTranslate() || device.width() < 1 || device.height() < 1;
        skiaDrawBorder(c, p, shape, aa, clipped);
      }
      c.translate(p.horizontal ? -node.offset : 0, p.horizontal ? 0 : -node.offset);
      if (p.kind == 2 && node.paragraph) {
        c.drawPicture(node.paragraph);
      } else if (p.kind == 6) {
#ifdef UNIKIT_SKIA
        drawTextInput(*this, node, c, tag, caretVisible);
#else
        if (node.paragraph && tag != activeInput) {
          c.clipRRect(shape, true);
          c.drawPicture(node.paragraph);
        }
#endif
      } else if (p.kind == 7 && p.style.text_rgba) {
        auto seconds = std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
        float angle = std::fmod(float(seconds) * 360.f, 360.f);
        SkPaint spinner;
        spinner.setAntiAlias(true);
        spinner.setColor(color(p.style.text_rgba));
        spinner.setStyle(SkPaint::kStroke_Style);
        spinner.setStrokeWidth(2);
        c.drawArc(shape.rect().makeInset(2, 2), angle, 270, false, spinner);
      }
    }
    if (p.kind != 12) {
      for (int child : node.children) self(self, c, child, recording);
    }
    if (tag != 1) {
      c.translate(p.horizontal ? node.offset : 0, p.horizontal ? 0 : node.offset);
      if (p.kind == 5) drawScrollbar(*this, node, c);
    }
  };
  visit(visit, canvas, 1, 0);
  layers.end(*this, compositor != nullptr);
}

uint32_t Scene::cursorAt(float x, float y) const {
  auto target = hit(x, y);
  if (!target) return 0;
  for (int tag = target->tag; tag != 1;) {
    auto it = nodes.find(tag);
    if (it == nodes.end()) break;
    const auto &p = it->second.props;
    if (p.cursor == 0) {
      if ((p.kind == 6 && p.input_limit != 0) || (p.kind == 2 && p.selectable != 0)) return 30;
    } else if (p.cursor != 31) {
      return p.cursor;
    }
    tag = it->second.parent;
  }
  return 0;
}

std::optional<fb_layout> Scene::frame(int tag) const {
  if (!nodes.contains(tag) || tag == 1) return {};
  auto frame = nodes.at(tag).props.layout;
  auto rect = SkRect::MakeWH(frame.width, frame.height);
  while (tag != 1) {
    auto &node = nodes.at(tag);
    if (node.props.screen_hidden) return {};
    rect = transform(node.props).mapRect(rect);
    tag = node.parent;
    if (tag == 1) break;
    if (!nodes.contains(tag)) return {};
    auto &parent = nodes.at(tag);
    if (parent.props.kind == 5) rect.offset(parent.props.horizontal ? -parent.offset : 0, parent.props.horizontal ? 0 : -parent.offset);
    if ((parent.props.kind == 5 || parent.props.style.clip) && !rect.intersect(bounds(parent.props).rect())) return {};
  }
  return fb_layout{rect.x(), rect.y(), rect.width(), rect.height(), frame.scale};
}

#endif
fb_scroll Scene::metrics(int tag) const {
  const auto &node = nodes.at(tag);
  const auto &p = node.props;
  const auto &l = p.layout;
  fb_scroll event{1, p.generation, tag, 0, 0, l.width, l.height, l.width, l.height};
  for (int child : node.children) {
    auto &frame = nodes.at(child).props.layout;
    event.content_width = std::max(event.content_width, frame.x + frame.width);
    event.content_height = std::max(event.content_height, frame.y + frame.height);
  }
  (p.horizontal ? event.x : event.y) = node.offset;
  return event;
}

#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
extern "C" int32_t fb_scroll_to(void *context, const fb_scroll_command *command) {
  auto &scene = *static_cast<Scene *>(context);
  auto it = scene.nodes.find(command->tag);
  if (it == scene.nodes.end() || command->epoch != 1 || it->second.props.generation != command->generation || command->action == 2) return 0;
  scene.scrollTo(*command);
  return 0;
}
#endif

std::optional<fb_scroll> Scene::setOffset(int tag, float offset, bool programmatic) {
  auto &node = nodes.at(tag);
  auto &p = node.props;
  if (p.kind != 5 || (p.scroll_disabled && !programmatic)) return {};
  auto event = metrics(tag);
  float limit = p.horizontal ? event.content_width - event.width : event.content_height - event.height;
  float next = std::clamp(offset, 0.f, limit);
  if (next == node.offset) return {};
  (p.horizontal ? event.x : event.y) = next;
  node.offset = next;
  changed(tag);
  return event;
}

std::vector<fb_scroll> Scene::scroll(float x, float y, float dx, float dy) {
  auto target = hit(x, y);
  if (!target) return {};
  std::vector<fb_scroll> events;
  for (int tag = target->tag; tag != 1; tag = nodes.at(tag).parent) {
    const auto &node = nodes.at(tag);
    if (node.props.kind != 5) continue;
    float &remaining = node.props.horizontal ? dx : dy;
    if (!remaining || node.props.scroll_disabled) continue;
    const auto start = metrics(tag);
    const float maximum = node.props.horizontal ? start.content_width - start.width : start.content_height - start.height;
    const float before = std::clamp(node.offset, 0.f, maximum);
    if (auto event = setOffset(tag, before + remaining)) {
      events.push_back(*event);
      remaining -= node.offset - before;
      if (std::abs(remaining) < 0.001f) break;
      if (node.props.horizontal) dy = 0;
      else dx = 0;
    }
  }
  return events;
}

#ifndef UNIKIT_CLAY
std::optional<fb_input> Scene::hit(float x, float y) const {
  auto visit = [&](auto &self, int tag, SkPoint point) -> std::optional<fb_input> {
    auto &node = nodes.at(tag);
    auto &p = node.props;
    if (p.screen_hidden || p.kind == 13) return {};
    bool inside = false;
    if (tag != 1) {
      SkMatrix inverse;
      if (p.pointer_events == 1 || !transform(p).invert(&inverse)) return {};
      point = inverse.mapPoint(point);
      inside = bounds(p).rect().contains(point.x(), point.y());
      if (!inside && (p.style.clip || p.kind == 5)) return {};
    }
    if (p.pointer_events != 3) {
      auto childPoint = point;
      if (p.kind == 5) childPoint.offset(p.horizontal ? node.offset : 0, p.horizontal ? 0 : node.offset);
      for (auto it = node.children.rbegin(); it != node.children.rend(); ++it)
        if (auto input = self(self, *it, childPoint)) return input;
    }
    if (!inside || p.pointer_events == 2) return {};
    return fb_input{1, tag, 1, p.generation, 0, 0, x, y, point.x(), point.y()};
  };
  return visit(visit, 1, SkPoint{x, y});
}
#endif
