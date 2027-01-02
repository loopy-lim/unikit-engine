#include "host.h"
#include "desktop-text-features.h"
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
#include <modules/skparagraph/include/TextShadow.h>
#include <modules/skunicode/include/SkUnicode_icu.h>

#ifdef UNIKIT_SKIA
sk_sp<skia::textlayout::FontCollection> fontCollection();
SkString skiaFontFamily(uint32_t id);
std::vector<SkString> skiaDefaultFamilies();
extern "C" size_t unikit_grapheme_bytes(const char *, size_t, bool);
#else
SkString portableFontFamily(uint32_t id);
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

std::unique_ptr<Paragraph> paragraphAt(std::string_view inputText, const fb_style &style,
                                       std::span<const fb_text_run> inputRuns, uint32_t lines, int ellipsis, float width,
                                       std::span<const fb_placeholder> placeholders, float fontScale, float minFont) {
  auto fonts = paragraphFonts();
  static auto unicode = SkUnicodes::ICU::Make();
  auto makeStyle = [&](const fb_text_run &run) {
    TextStyle ts;
    const float rawSize = run.size > 0 ? run.size : 14;
    const float size = std::max(minFont, rawSize * fontScale);
    ts.setFontSize(size);
    std::vector<SkString> families;
    if (run.font_id) {
#ifdef UNIKIT_SKIA
      auto family = skiaFontFamily(run.font_id);
#else
      auto family = portableFontFamily(run.font_id);
#endif
      if (family.size()) families.push_back(family);
    }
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
    if (run.shadow_rgba)
      ts.addShadow(TextShadow(color(run.shadow_rgba), SkPoint::Make(run.shadow_x, run.shadow_y),
                              run.shadow_blur / 2.f));
    for (const auto &feature : desktop_text::fontFeatures(run.variant))
      ts.addFontFeature(SkString(feature.c_str()), 1);
    return ts;
  };
  auto build = [&](std::string_view text, std::span<const fb_text_run> runs, bool tail,
                   std::span<const fb_placeholder> attachments) {
    ParagraphStyle config;
    constexpr TextAlign align[] = {TextAlign::kStart, TextAlign::kLeft, TextAlign::kCenter, TextAlign::kRight,
                                   TextAlign::kJustify, TextAlign::kStart, TextAlign::kEnd};
    if ((style.alignment & 7) < std::size(align)) config.setTextAlign(align[style.alignment & 7]);
    if (style.alignment & 8) config.setTextDirection(TextDirection::kRtl);
    if (lines) config.setMaxLines(lines);
    if (tail && lines) config.setEllipsis(u"\u2026");
    auto builder = ParagraphBuilder::make(config, fonts, unicode);
    if (!builder) throw std::runtime_error("Skia paragraph unavailable");
    size_t start = 0, placeholderIndex = 0;
    auto append = [&](const fb_text_run &run) {
      if (run.end < start || run.end > text.size()) throw std::runtime_error("Invalid text run");
      builder->pushStyle(makeStyle(run));
      while (start < run.end) {
        size_t next = run.end;
        while (placeholderIndex < attachments.size() && attachments[placeholderIndex].offset < start)
          throw std::runtime_error("Invalid text placeholder order");
        if (placeholderIndex < attachments.size() && attachments[placeholderIndex].offset < next)
          next = attachments[placeholderIndex].offset;
        if (next > start) builder->addText(text.data() + start, next - start);
        start = next;
        if (start < run.end && placeholderIndex < attachments.size() &&
            attachments[placeholderIndex].offset == start) {
          if (start + 3 > run.end) throw std::runtime_error("Invalid text placeholder run");
          const auto &ph = attachments[placeholderIndex++];
          builder->addPlaceholder(PlaceholderStyle(ph.width, ph.height, PlaceholderAlignment::kBaseline,
                                                   TextBaseline::kAlphabetic, ph.height));
          start += 3;
        }
      }
      builder->pop();
    };
    for (const auto &run : runs) append(run);
    if (runs.empty() && style.bold_start < style.bold_end && style.bold_end <= text.size()) {
      auto plain = [&](uint32_t end, uint32_t bold) {
        fb_text_run r{};
        r.end = end;
        r.rgba = style.text_rgba;
        r.bold = bold;
        r.size = style.font_size;
        r.line_height = style.line_height;
        append(r);
      };
      if (style.bold_start > 0) plain(style.bold_start, 0u);
      plain(style.bold_end, 700u);
      if (style.bold_end < text.size()) plain(uint32_t(text.size()), 0u);
    } else if (start < text.size()) {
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
  };
  if (ellipsis <= 1 || !lines || !std::isfinite(width)) return build(inputText, inputRuns, ellipsis == 1, placeholders);
  auto full = build(inputText, inputRuns, false, placeholders);
  if (!full->didExceedMaxLines()) return full;

  std::vector<size_t> bounds{0};
  for (size_t i = 0; i < inputText.size();) {
    unsigned char c = static_cast<unsigned char>(inputText[i]);
    size_t len = c < 0x80 ? 1 : (c >> 5) == 0x6 ? 2 : (c >> 4) == 0xe ? 3 : (c >> 3) == 0x1e ? 4 : 1;
    i = std::min(inputText.size(), i + len);
    bounds.push_back(i);
  }
  const size_t count = bounds.size() - 1;
  constexpr std::string_view dots = "\xE2\x80\xA6";
  fb_text_run baseRun{};
  baseRun.rgba = style.text_rgba;
  baseRun.bold = style.bold_end ? 700u : 0u;
  baseRun.size = style.font_size;
  baseRun.line_height = style.line_height;
  auto candidate = [&](size_t keepPrefix, size_t keepSuffix) {
    std::string out;
    std::vector<fb_text_run> resultRuns;
    auto appendSegment = [&](size_t from, size_t to) {
      if (to <= from) return;
      size_t byteFrom = bounds[from], byteTo = bounds[to];
      size_t outStart = out.size();
      out.append(inputText.substr(byteFrom, byteTo - byteFrom));
      if (inputRuns.empty()) return;
      size_t cursor = 0;
      for (const auto &run : inputRuns) {
        size_t runStart = cursor, runEnd = run.end;
        cursor = run.end;
        size_t a = std::max(runStart, byteFrom), b = std::min(runEnd, byteTo);
        if (b <= a) continue;
        fb_text_run mapped = run;
        mapped.end = uint32_t(outStart + (b - byteFrom));
        if (!resultRuns.empty() && resultRuns.back().end > outStart && resultRuns.back().end < mapped.end) {
          resultRuns.back().end = mapped.end;
        } else {
          resultRuns.push_back(mapped);
        }
      }
    };
    appendSegment(0, keepPrefix);
    out.append(dots);
    if (inputRuns.empty()) {
      fb_text_run r = baseRun;
      r.end = uint32_t(out.size());
      resultRuns.push_back(r);
    } else {
      fb_text_run r = inputRuns.front();
      r.end = uint32_t(out.size());
      resultRuns.push_back(r);
    }
    appendSegment(count - keepSuffix, count);
    if (resultRuns.empty()) {
      fb_text_run r = baseRun;
      r.end = uint32_t(out.size());
      resultRuns.push_back(r);
    } else if (resultRuns.back().end < out.size()) {
      fb_text_run r = resultRuns.back();
      r.end = uint32_t(out.size());
      resultRuns.push_back(r);
    }
    return std::pair{std::move(out), std::move(resultRuns)};
  };
  auto fits = [&](size_t prefix, size_t suffix) {
    auto [text, runs] = candidate(prefix, suffix);
    auto layout = build(text, runs, false, {});
    return !layout->didExceedMaxLines();
  };
  if (ellipsis == 3) {
    size_t low = 0, high = count;
    while (low < high) {
      size_t mid = (low + high + 1) / 2;
      if (fits(0, mid)) low = mid;
      else high = mid - 1;
    }
    auto [text, runs] = candidate(0, low);
    return build(text, runs, false, {});
  }
  size_t low = 0, high = count;
  size_t best = 0;
  while (low <= high) {
    size_t mid = (low + high) / 2;
    if (fits(mid / 2, mid - mid / 2)) {
      best = mid;
      low = mid + 1;
    } else {
      if (mid == 0) break;
      high = mid - 1;
    }
  }
  auto [text, runs] = candidate(best / 2, best - best / 2);
  return build(text, runs, false, {});
}

std::unique_ptr<Paragraph> paragraph(std::string_view inputText, const fb_style &style,
                                     std::span<const fb_text_run> inputRuns, uint32_t lines, int ellipsis, float width,
                                     std::span<const fb_placeholder> placeholders = {},
                                     float minimumFontSize = 0.f, float maxHeight = INFINITY) {
  auto layoutAt = [&](float scale) {
    return paragraphAt(inputText, style, inputRuns, lines, ellipsis, width, placeholders, scale, minimumFontSize);
  };
  float maxSize = std::isfinite(style.font_size) ? style.font_size : 0.f;
  for (const auto &run : inputRuns)
    if (std::isfinite(run.size)) maxSize = std::max(maxSize, run.size > 0 ? run.size : 14.f);
  auto full = layoutAt(1.f);
  if (minimumFontSize <= 0 || maxSize <= minimumFontSize) return full;
  auto fits = [&](Paragraph &layout) {
    if (layout.didExceedMaxLines()) return false;
    if (std::isfinite(width) && layout.getLongestLine() > width + 0.5f) return false;
    if (std::isfinite(maxHeight) && layout.getHeight() > maxHeight + 0.5f) return false;
    return true;
  };
  if (fits(*full)) return full;
  const float lowRatio = minimumFontSize / maxSize;
  auto lowest = layoutAt(lowRatio);
  if (!fits(*lowest)) return lowest;
  float bottom = lowRatio, top = 1.f;
  auto best = std::move(lowest);
  for (int i = 0; i < 10; ++i) {
    const float mid = (bottom + top) / 2;
    auto candidate = layoutAt(mid);
    if (fits(*candidate)) {
      bottom = mid;
      best = std::move(candidate);
    } else {
      top = mid;
    }
  }
  return best;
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
  fb_text_run inputRun{};
  inputRun.end = uint32_t(display.display.size());
  inputRun.rgba = style.text_rgba;
  inputRun.bold = p.input_weight ? p.input_weight : (p.input_bold ? 700u : 0u);
  inputRun.font_id = p.input_font_id;
  inputRun.italic = p.input_italic;
  inputRun.size = style.font_size;
  inputRun.line_height = style.line_height;
  inputRun.letter_spacing = p.input_letter_spacing;
  std::span<const fb_text_run> runSpan = display.display.empty() ? std::span<const fb_text_run>{} : std::span<const fb_text_run>(&inputRun, 1);
  try {
    out.paragraph = paragraph(display.display, style, runSpan, 0, 0, out.layoutWidth);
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

std::optional<int> Scene::textOffsetAt(int tag, float lx, float ly) const {
  auto it = nodes.find(tag);
  if (it == nodes.end()) return {};
  const auto &node = it->second;
  const auto &p = node.props;
  if (p.kind != 2 || !p.selectable || node.text.empty()) return {};
  try {
    const float fitHeight = p.content_height > 0 ? p.content_height : (p.layout.height > 0 ? p.layout.height : INFINITY);
    auto par = paragraph(node.text, p.style, node.textRuns, p.max_lines, p.tail_ellipsis, p.style.content_width,
                         node.placeholders, p.minimum_font_size, fitHeight);
    if (!par) return {};
    float px = std::clamp(lx - p.style.content_x, 0.f, std::max(0.f, p.style.content_width));
    float py = std::clamp(ly - p.style.content_y, 0.f, std::max(0.f, par->getHeight()));
    int index = std::clamp(int(par->getGlyphPositionAtCoordinate(px, py).position), 0, utf16Length(node.text));
    return snapToGrapheme(node.text, index);
  } catch (...) {
    return {};
  }
}

std::string Scene::selectedText() const {
  if (!selectionTag || selectionAnchor == selectionFocus) return {};
  auto it = nodes.find(selectionTag);
  if (it == nodes.end() || it->second.props.kind != 2 || !it->second.props.selectable) return {};
  int a = std::min(selectionAnchor, selectionFocus);
  int b = std::max(selectionAnchor, selectionFocus);
  auto [first, last] = selectionBytes(it->second.text, a, b);
  return it->second.text.substr(first, last - first);
}

bool Scene::clearSelection() {
  if (!selectionTag && selectionAnchor == 0 && selectionFocus == 0) return false;
  int old = selectionTag;
  selectionTag = 0;
  selectionAnchor = 0;
  selectionFocus = 0;
  if (old && nodes.contains(old)) changed(old);
  return true;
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

void drawImage(const Scene::Node &node, SkCanvas &canvas, const SkRect &area,
               const sk_sp<SkImage> *overrideImage = nullptr, float alpha = 1.f) {
  auto &image = overrideImage ? *overrideImage : node.image;
  if (!image || area.isEmpty()) return;
  auto &p = node.props;
  SkPaint paint;
  if (alpha < 1.f) paint.setAlphaf(std::clamp(alpha, 0.f, 1.f));
  if (p.image_tinted) paint.setColorFilter(SkColorFilters::Blend(color(p.style.text_rgba), SkBlendMode::kSrcIn));
  if (p.image_blur > 0) paint.setImageFilter(SkImageFilters::Blur(p.image_blur, p.image_blur, nullptr));
  float iw = image->width();
  float ih = image->height();
  if (!(iw > 0 && ih > 0)) return;
  const float top = p.cap_insets[0], left = p.cap_insets[1], bottom = p.cap_insets[2], right = p.cap_insets[3];
  if ((top > 0 || left > 0 || bottom > 0 || right > 0) && p.image_mode != 4) {
    const float sourceScale = p.image_scale > 0 ? p.image_scale : 1.f;
    float st = std::min(top * sourceScale, ih), sl = std::min(left * sourceScale, iw);
    float sb = std::min(bottom * sourceScale, ih), sr = std::min(right * sourceScale, iw);
    if (st + sb > ih && st + sb > 0) {
      const float factor = ih / (st + sb);
      st *= factor;
      sb *= factor;
    }
    if (sl + sr > iw && sl + sr > 0) {
      const float factor = iw / (sl + sr);
      sl *= factor;
      sr *= factor;
    }
    float dt = std::min(top, area.height()), dl = std::min(left, area.width());
    float db = std::min(bottom, area.height()), dr = std::min(right, area.width());
    if (dt + db > area.height() && dt + db > 0) {
      const float factor = area.height() / (dt + db);
      dt *= factor;
      db *= factor;
    }
    if (dl + dr > area.width() && dl + dr > 0) {
      const float factor = area.width() / (dl + dr);
      dl *= factor;
      dr *= factor;
    }
    const float sy[3] = {0.f, st, ih - sb};
    const float sh[3] = {st, ih - st - sb, sb};
    const float dy[3] = {area.top(), area.top() + dt, area.bottom() - db};
    const float dh[3] = {dt, area.height() - dt - db, db};
    const float sx[3] = {0.f, sl, iw - sr};
    const float sw[3] = {sl, iw - sl - sr, sr};
    const float dx[3] = {area.left(), area.left() + dl, area.right() - dr};
    const float dw[3] = {dl, area.width() - dl - dr, dr};
    for (int row = 0; row < 3; ++row) {
      if (!(sh[row] > 0 && dh[row] > 0)) continue;
      for (int col = 0; col < 3; ++col) {
        if (!(sw[col] > 0 && dw[col] > 0)) continue;
        canvas.drawImageRect(image, SkRect::MakeXYWH(sx[col], sy[row], sw[col], sh[row]),
                             SkRect::MakeXYWH(dx[col], dy[row], dw[col], dh[row]),
                             SkSamplingOptions(SkFilterMode::kLinear), &paint,
                             SkCanvas::kStrict_SrcRectConstraint);
      }
    }
    return;
  }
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
  auto now = std::chrono::steady_clock::now();
  bool flashing = node.flashUntil != std::chrono::steady_clock::time_point{} && now < node.flashUntil;
  uint32_t rgba = node.props.indicator_rgba ? node.props.indicator_rgba : (flashing ? 0x00000088u : 0u);
  if (!rgba) return;
  float trackStart = 0, trackSpan = 0, thumbStart = 0, thumbLen = 0, limit = 0;
  if (!scene.scrollbarGeometry(node.props.tag, trackStart, trackSpan, thumbStart, thumbLen, limit)) return;
  const auto &l = node.props.layout;
  bool horizontal = node.props.horizontal;
  SkRect rect = horizontal ? SkRect::MakeXYWH(thumbStart, l.height - 6, thumbLen, 4) :
                             SkRect::MakeXYWH(l.width - 6, thumbStart, 4, thumbLen);
  SkPaint paint;
  paint.setAntiAlias(true);
  paint.setColor(color(rgba));
  canvas.drawRoundRect(rect, 2, 2, paint);
}

sk_sp<SkPicture> recordText(const fb_mutation &p, std::unique_ptr<Paragraph> text,
                            std::span<const fb_text_run> runs) {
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
  float pad = 2.f;
  for (const auto &run : runs)
    if (run.shadow_rgba)
      pad = std::max(pad, 2.f + std::max(std::abs(run.shadow_x), std::abs(run.shadow_y)) + run.shadow_blur);
  SkPictureRecorder recorder;
  text->paint(recorder.beginRecording(bounds.makeOutset(pad, pad)), x, y);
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
  if (r->tail_ellipsis > 3 || r->byte_len > (16u << 20)) return false;
  if (!std::isfinite(r->minimum_font_size) || r->minimum_font_size < 0 || r->minimum_font_size > 4096) return false;
  if (r->byte_len && !r->utf8) return false;
  if (r->run_count > 0 && (!r->runs || reinterpret_cast<uintptr_t>(r->runs) % alignof(fb_text_run) != 0))
    return false;
  if (r->placeholder_count > 64 ||
      (r->placeholder_count > 0 && (!r->placeholders ||
          reinterpret_cast<uintptr_t>(r->placeholders) % alignof(fb_placeholder) != 0)))
    return false;
  std::string_view text(reinterpret_cast<const char *>(r->utf8), r->byte_len);
  if (!validUtf8(text)) return false;
  size_t placeholderEnd = 0;
  for (uint32_t i = 0; i < r->placeholder_count; ++i) {
    const auto &ph = r->placeholders[i];
    if (ph.offset < placeholderEnd || ph.offset > text.size() || text.size() - ph.offset < 3 ||
        !std::isfinite(ph.width) || !std::isfinite(ph.height) || ph.width < 0 || ph.height < 0 ||
        ph.width > 4096 || ph.height > 4096 ||
        static_cast<unsigned char>(text[ph.offset]) != 0xef ||
        static_cast<unsigned char>(text[ph.offset + 1]) != 0xbf ||
        static_cast<unsigned char>(text[ph.offset + 2]) != 0xbc)
      return false;
    placeholderEnd = ph.offset + 3;
  }
  if (r->style.bold_end > text.size()) return false;
  if (r->run_count && r->style.bold_end != 0) return false;
  size_t start = 0;
  for (uint32_t i = 0; i < r->run_count; ++i) {
    const auto &run = r->runs[i];
    if (run.end <= start || run.end > text.size() || !validBold(run.bold) || run.italic > 1 ||
        run.decoration > 7 || run.decoration_style > 4 || !std::isfinite(run.letter_spacing) ||
        !std::isfinite(run.size) || run.size <= 0 || !std::isfinite(run.line_height) || run.line_height < 0 ||
        !std::isfinite(run.shadow_x) || !std::isfinite(run.shadow_y) || !std::isfinite(run.shadow_blur) ||
        std::abs(run.shadow_x) > 4096 || std::abs(run.shadow_y) > 4096 || run.shadow_blur < 0 || run.shadow_blur > 1024 ||
        (run.variant & ~desktop_text::kFontVariantMask))
      return false;
    if (run.end < text.size() && (static_cast<unsigned char>(text[run.end]) & 0xc0) == 0x80) return false;
#ifdef UNIKIT_SKIA
    if (run.font_id && skiaFontFamily(run.font_id).isEmpty()) return false;
#else
    if (run.font_id && portableFontFamily(run.font_id).isEmpty()) return false;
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
                            std::span<const fb_text_run>(r->runs, r->run_count), r->max_lines, int(r->tail_ellipsis), r->max_w,
                            std::span<const fb_placeholder>(r->placeholders, r->placeholder_count),
                            r->minimum_font_size, r->max_h);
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
extern "C" int32_t fb_measure_attachments(const fb_measure_request *r, fb_placeholder_rect *out,
                                                       uint32_t capacity, uint32_t *count) {
  try {
    if (!validMeasure(r) || !count || !out) return 1;
    *count = 0;
    std::string_view text(reinterpret_cast<const char *>(r->utf8), r->byte_len);
    auto layout = paragraph(text, r->style, std::span<const fb_text_run>(r->runs, r->run_count),
                            r->max_lines, int(r->tail_ellipsis), r->max_w,
                            std::span<const fb_placeholder>(r->placeholders, r->placeholder_count),
                            r->minimum_font_size, r->max_h);
    auto rects = layout->getRectsForPlaceholders();
    if (rects.size() != r->placeholder_count || rects.size() > capacity) return 1;
    for (size_t i = 0; i < rects.size(); ++i) {
      out[i] = {rects[i].rect.left(), rects[i].rect.top(), rects[i].rect.width(), rects[i].rect.height()};
    }
    *count = uint32_t(rects.size());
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
                            r->max_lines, int(r->tail_ellipsis), r->max_w,
                            std::span<const fb_placeholder>(r->placeholders, r->placeholder_count),
                            r->minimum_font_size, r->max_h);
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
  fb_text_run inputRun{};
  inputRun.end = uint32_t(display.size());
  inputRun.rgba = style.text_rgba;
  inputRun.bold = props.input_weight ? props.input_weight : (props.input_bold ? 700u : 0u);
  inputRun.font_id = props.input_font_id;
  inputRun.italic = props.input_italic;
  inputRun.size = style.font_size;
  inputRun.line_height = style.line_height;
  inputRun.letter_spacing = props.input_letter_spacing;
  std::span<const fb_text_run> runSpan = display.empty() ? std::span<const fb_text_run>{} : std::span<const fb_text_run>(&inputRun, 1);
  paragraph = display.empty() ? nullptr : recordText(props, ::paragraph(display, style, runSpan,
      props.input_flags & 1 ? 0 : 1, 0, style.content_width), runSpan);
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

extern "C" int32_t fb_set_refreshing(void *ctx, uint64_t epoch, uint64_t generation, int32_t tag, uint32_t refreshing) {
  auto &scene = *static_cast<Scene *>(ctx);
  auto it = scene.nodes.find(tag);
  if (it == scene.nodes.end() || epoch != 1 || it->second.props.generation != generation || it->second.props.kind != 14)
    return 0;
  it->second.refreshing = refreshing != 0;
  if (!it->second.refreshing) it->second.pullDistance = 0;
  scene.changed(tag);
  return 0;
}

#ifdef UNIKIT_CLAY
extern "C" uint64_t unikit_asset_dimensions(const char *, const char *, size_t);
fb_image_result Scene::imageSize(const std::string &uri) const {
  auto size = unikit_asset_dimensions(assetRoot.c_str(), uri.data(), uri.size());
  return {int32_t(size >> 32), int32_t(size & 0xffffffff)};
}

uint64_t Scene::requestImage(const ImageFetch &source, int tag, uint64_t transaction) {
  const auto &uri = source.uri;
  if ((!uri.starts_with("https://") && !uri.starts_with("http://")) || uri.size() > 8192 ||
      source.method.size() > 16 || source.body.size() > (1u << 20) || source.headers.size() > 64 ||
      imageUsers.size() >= 1024 || imageRequests.size() >= 2048) return 0;
  auto id = ++nextImage;
  imageUsers.emplace(id, std::pair{tag, transaction});
  imageRequests.emplace_back(id, source);
  return id;
}

void Scene::releaseImage(uint64_t id) {
  if (imageUsers.erase(id)) imageRequests.emplace_back(id, ImageFetch{});
}
#endif

void Scene::apply(const fb_batch &batch) {
  if (batch.abi_version != 24 || batch.surface != 1) throw std::runtime_error("Unexpected Fabric surface");
  epoch = batch.epoch;
  struct AnchorState {
    int scrollTag;
    int contentTag;
    int childTag;
    uint64_t childGen;
    float beforePos;
    float beforeOffset;
    bool horizontal;
  };
  std::vector<AnchorState> anchors;
  for (const auto &[tag, node] : nodes) {
    if (node.props.kind != 5 || node.props.anchor_from == 0) continue;
    int minIdx = int(node.props.anchor_from - 1);
    int contentTag = tag;
    for (int child : node.children) {
      auto cit = nodes.find(child);
      if (cit != nodes.end() && cit->second.props.kind != 14) {
        contentTag = child;
        break;
      }
    }
    auto cit = nodes.find(contentTag);
    if (cit == nodes.end()) continue;
    const auto &items = cit->second.children;
    for (int i = minIdx; i < int(items.size()); ++i) {
      auto iit = nodes.find(items[size_t(i)]);
      if (iit == nodes.end() || iit->second.props.kind == 14) continue;
      const auto &l = iit->second.props.layout;
      float pos = node.props.horizontal ? l.x : l.y;
      float size = node.props.horizontal ? l.width : l.height;
      if (pos + size > node.offset) {
        anchors.push_back({tag, contentTag, items[size_t(i)], iit->second.props.generation, pos, node.offset,
                           bool(node.props.horizontal)});
        break;
      }
    }
  }
  size_t imageIndex = 0;
  auto stringAt = [&](uint32_t offset, uint32_t length) {
    if (!length) return std::string();
    if (offset > batch.byte_len || length > batch.byte_len - offset)
      throw std::runtime_error("Invalid payload string");
    return std::string(reinterpret_cast<const char *>(batch.payload + offset), length);
  };
  auto imageRequestAt = [&](const fb_mutation &p) {
    ImageFetch source;
    source.uri = stringAt(p.text_offset, p.text_len);
    source.method = stringAt(p.image_method_offset, p.image_method_len);
    source.body = stringAt(p.image_body_offset, p.image_body_len);
    if (!p.image_headers_len) return source;
    if (p.image_headers_offset > batch.byte_len || p.image_headers_len > batch.byte_len - p.image_headers_offset)
      throw std::runtime_error("Invalid image headers payload");
    const auto *cursor = batch.payload + p.image_headers_offset;
    size_t left = p.image_headers_len;
    auto read = [&](void *out, size_t size) {
      if (left < size) throw std::runtime_error("Invalid image headers payload");
      std::memcpy(out, cursor, size);
      cursor += size;
      left -= size;
    };
    uint32_t count = 0;
    read(&count, sizeof count);
    if (count > 64) throw std::runtime_error("Invalid image headers count");
    for (uint32_t i = 0; i < count; ++i) {
      uint32_t sizes[2]{};
      read(sizes, sizeof sizes);
      if (sizes[0] == 0 || sizes[0] > 256 || sizes[1] > 4096 || sizes[0] + size_t(sizes[1]) > left)
        throw std::runtime_error("Invalid image header payload");
      std::string name(sizes[0], '\0'), value(sizes[1], '\0');
      read(name.data(), sizes[0]);
      read(value.data(), sizes[1]);
      source.headers.emplace_back(std::move(name), std::move(value));
    }
    if (left) throw std::runtime_error("Invalid image headers payload");
    return source;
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
      if (p.kind == 5) {
        if (p.op == 1) node.offset = std::max(0.f, p.initial_offset);
        node.snapOffsets.clear();
        if (p.snap_mode == 5 && p.snap_count > 0) {
          size_t bytes = size_t(p.snap_count) * sizeof(float);
          if (p.snap_offset <= batch.byte_len && bytes <= batch.byte_len - p.snap_offset) {
            node.snapOffsets.resize(p.snap_count);
            std::memcpy(node.snapOffsets.data(), batch.payload + p.snap_offset, bytes);
            std::erase_if(node.snapOffsets, [](float v) { return !std::isfinite(v); });
            std::sort(node.snapOffsets.begin(), node.snapOffsets.end());
          }
        }
      }
      if (p.kind == 14) {
        node.refreshing = (p.overlay_flags & 1) != 0;
        if (!node.refreshing) node.pullDistance = 0;
      }
      if (p.kind == 4 && !p.keep_image) {
        if (imageIndex >= batch.image_count) throw std::runtime_error("Missing image slot");
        auto &size = batch.images[imageIndex++];
        auto source = imageRequestAt(p);
        node.imageSource = source;
        node.imageFallback = stringAt(p.image_fallback_offset, p.image_fallback_len);
#ifdef UNIKIT_CLAY
        releaseImage(node.remoteImage);
        node.imageUri = source.uri;
        node.remoteImage = requestImage(source, p.tag, batch.transaction);
        size = node.remoteImage ? fb_image_result{-2, -2} : imageSize(source.uri);
        if (size.width <= 0) node.imageUri = node.imageFallback;
        else if (node.remoteImage && !node.imageFallback.empty()) node.imageUri = node.imageFallback;
        node.imageFadeStart = !node.remoteImage && size.width > 0 && p.image_fade_ms > 0
            ? std::chrono::steady_clock::now() : std::chrono::steady_clock::time_point{};
#else
        auto fallback = node.imageFallback.empty() ? DecodedImage{} : decode(node.imageFallback);
        node.fallbackImage = fallback.image;
#ifdef UNIKIT_SKIA
        if (unikitIsLiveSurfaceUri(source.uri)) {
          node.remote.reset();
          node.animation.reset();
          node.image.reset();
          node.imageFrameIndex = 0;
          node.imageFrameStarted = std::chrono::steady_clock::time_point{};
          pendingImages.erase(p.tag);
          if (auto live = unikitSurfaceImage(source.uri)) {
            size = {live->width(), live->height()};
          } else {
            size = {0, 0};
          }
          node.imageFadeStart = std::chrono::steady_clock::time_point{};
        } else
#endif
        {
          node.remote = request(source);
          DecodedImage decoded;
          if (node.remote) {
            if (node.remote->done) {
              decoded.image = node.remote->pixels;
              decoded.animation = node.remote->animation;
            }
          } else {
            decoded = decode(source.uri);
          }
          node.animation = decoded.animation;
          node.imageFrameIndex = 0;
          node.imageFrameStarted = decoded.animation ? std::chrono::steady_clock::now()
                                                     : std::chrono::steady_clock::time_point{};
          node.image = decoded.image ? decoded.image : fallback.image;
          if (node.animation && !node.animation->frames.empty()) node.image = node.animation->frames[0];
          pendingImages.erase(p.tag);
          if (decoded.image) size = {decoded.image->width(), decoded.image->height()};
          else if (node.remote && !node.remote->done) {
            pendingImages[p.tag] = batch.transaction;
            size = {-2, -2};
          } else {
            size = {0, 0};
          }
          node.imageFadeStart = decoded.image && p.image_fade_ms > 0
              ? std::chrono::steady_clock::now() : std::chrono::steady_clock::time_point{};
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
        if (p.op == 1 && (p.view_flags & 16u) != 0 && p.input_limit > 0) focusRequest = p.tag;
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
        std::vector<fb_placeholder> placeholders(p.attachment_count);
        if (p.attachment_count) {
          if (p.attachment_count > 64) throw std::runtime_error("Invalid text attachments");
          size_t bytes = size_t(p.attachment_count) * sizeof(fb_placeholder);
          if (p.attachment_offset > batch.byte_len || bytes > batch.byte_len - p.attachment_offset)
            throw std::runtime_error("Invalid text attachments payload");
          std::memcpy(placeholders.data(), batch.payload + p.attachment_offset, bytes);
          size_t previous = 0;
          for (const auto &ph : placeholders) {
            if (ph.offset < previous || ph.offset > node.text.size() || node.text.size() - ph.offset < 3 ||
                !std::isfinite(ph.width) || !std::isfinite(ph.height) || ph.width < 0 || ph.height < 0 ||
                ph.width > 4096 || ph.height > 4096 ||
                static_cast<unsigned char>(node.text[ph.offset]) != 0xef ||
                static_cast<unsigned char>(node.text[ph.offset + 1]) != 0xbf ||
                static_cast<unsigned char>(node.text[ph.offset + 2]) != 0xbc)
              throw std::runtime_error("Invalid text placeholder");
            previous = ph.offset + 3;
          }
        }
        node.placeholders = std::move(placeholders);
#ifdef UNIKIT_CLAY
        node.runs = std::move(runs);
        node.layoutText();
#else
        node.textRuns = runs;
        const float fitHeight = p.content_height > 0 ? p.content_height : (p.layout.height > 0 ? p.layout.height : INFINITY);
        node.paragraph = recordText(p, paragraph(node.text, p.style, runs, p.max_lines, p.tail_ellipsis, p.style.content_width,
                                                 node.placeholders, p.minimum_font_size, fitHeight), runs);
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
#ifdef UNIKIT_SKIA
      if (p.tag == selectionTag) { selectionTag = 0; selectionAnchor = 0; selectionFocus = 0; }
#endif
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
  for (const auto &anchor : anchors) {
    auto sit = nodes.find(anchor.scrollTag);
    auto cit = nodes.find(anchor.childTag);
    if (sit == nodes.end() || cit == nodes.end()) continue;
    if (cit->second.parent != anchor.contentTag || cit->second.props.generation != anchor.childGen) continue;
    auto &scrollNode = sit->second;
    const auto &l = cit->second.props.layout;
    float afterPos = anchor.horizontal ? l.x : l.y;
    float delta = afterPos - anchor.beforePos;
    float target = scrollNode.offset + delta;
    if (scrollNode.props.autoscroll_threshold > 0 &&
        anchor.beforeOffset <= float(scrollNode.props.autoscroll_threshold - 1)) {
      target = 0.f;
    }
    if (std::abs(target - scrollNode.offset) > 0.5f) {
      if (auto event = setOffset(anchor.scrollTag, target, true)) {
        scrollEvents.push_back(*event);
      }
    }
  }
}

float Scene::imageFadeAlpha(const Node &node) const {
  if (!(node.props.image_fade_ms > 0) || node.imageFadeStart == std::chrono::steady_clock::time_point{}) return 1.f;
  const double elapsed = std::chrono::duration<double, std::milli>(
      std::chrono::steady_clock::now() - node.imageFadeStart).count();
  return std::clamp(float(elapsed / node.props.image_fade_ms), 0.f, 1.f);
}

bool Scene::imageFading() const {
  for (const auto &[_, node] : nodes) {
    if (node.props.image_fade_ms > 0 && node.imageFadeStart != std::chrono::steady_clock::time_point{}) return true;
#ifndef UNIKIT_CLAY
    if (node.animation && node.animation->frames.size() > 1) return true;
#endif
  }
  return false;
}

void Scene::tickImageFades() {
  const auto now = std::chrono::steady_clock::now();
  for (auto &[tag, node] : nodes) {
#ifndef UNIKIT_CLAY
    if (node.animation && node.animation->frames.size() > 1) {
      if (node.imageFrameStarted == std::chrono::steady_clock::time_point{}) node.imageFrameStarted = now;
      double elapsed = std::chrono::duration<double, std::milli>(now - node.imageFrameStarted).count();
      const size_t count = node.animation->frames.size();
      size_t index = node.imageFrameIndex % count;
      bool advanced = false;
      while (elapsed >= node.animation->durations[index]) {
        elapsed -= node.animation->durations[index];
        index = (index + 1) % count;
        for (int guard = 0; guard < 512 && elapsed >= node.animation->durations[index]; ++guard) {
          elapsed -= node.animation->durations[index];
          index = (index + 1) % count;
        }
        advanced = true;
      }
      if (advanced || node.imageFrameIndex != index) {
        node.imageFrameIndex = index;
        node.image = node.animation->frames[index];
        node.imageFrameStarted = now - std::chrono::milliseconds(int(elapsed));
        changed(tag);
      }
    }
#endif
    if (node.imageFadeStart != std::chrono::steady_clock::time_point{}) {
      if (!(node.props.image_fade_ms > 0) ||
          std::chrono::duration<double, std::milli>(now - node.imageFadeStart).count() >= node.props.image_fade_ms)
        node.imageFadeStart = {};
      changed(tag);
    }
  }
}

std::vector<int> Scene::orderedChildren(int tag) const {
  auto it = nodes.find(tag);
  if (it == nodes.end()) return {};
  const auto &children = it->second.children;
  bool needsSort = false;
  for (int child : children) {
    auto cit = nodes.find(child);
    if (cit != nodes.end() && ((cit->second.props.view_flags & 1u) || cit->second.props.z_index != 0)) {
      needsSort = true;
      break;
    }
  }
  if (!needsSort) return children;
  auto ordered = children;
  std::stable_sort(ordered.begin(), ordered.end(), [&](int a, int b) {
    auto ia = nodes.find(a), ib = nodes.find(b);
    int za = ia != nodes.end() ? ia->second.props.z_index : 0;
    int zb = ib != nodes.end() ? ib->second.props.z_index : 0;
    return za < zb;
  });
  return ordered;
}

bool Scene::scrollbarGeometry(int tag, float &trackStart, float &trackSpan, float &thumbStart, float &thumbLen, float &limit) const {
  auto it = nodes.find(tag);
  if (it == nodes.end() || it->second.props.kind != 5) return false;
  const auto &node = it->second;
  const auto &l = node.props.layout;
  bool horizontal = node.props.horizontal != 0;
  float contentWidth = l.width, contentHeight = l.height;
  for (int child : node.children) {
    auto cit = nodes.find(child);
    if (cit == nodes.end()) continue;
    const auto &f = cit->second.props.layout;
    contentWidth = std::max(contentWidth, f.x + f.width);
    contentHeight = std::max(contentHeight, f.y + f.height);
  }
  float extent = horizontal ? l.width : l.height;
  limit = horizontal ? contentWidth - l.width : contentHeight - l.height;
  if (limit <= 0 || extent <= 6) return false;
  trackStart = 3.f;
  trackSpan = extent - 6.f;
  thumbLen = std::clamp(trackSpan * extent / (extent + limit), 18.f, trackSpan);
  thumbStart = trackStart + (trackSpan - thumbLen) * std::clamp(node.offset / limit, 0.f, 1.f);
  return true;
}

std::chrono::steady_clock::time_point Scene::nextFlashDeadline() const {
  auto earliest = std::chrono::steady_clock::time_point::max();
  for (const auto &[_, node] : nodes) {
    if (node.props.kind == 5 && node.flashUntil != std::chrono::steady_clock::time_point{} && node.flashUntil < earliest)
      earliest = node.flashUntil;
  }
  return earliest;
}

bool Scene::expireScrollFlashes(std::chrono::steady_clock::time_point now) {
  bool expired = false;
  for (auto &[tag, node] : nodes) {
    if (node.props.kind == 5 && node.flashUntil != std::chrono::steady_clock::time_point{} && now >= node.flashUntil) {
      node.flashUntil = {};
      changed(tag);
      expired = true;
    }
  }
  return expired;
}

float Scene::snapTarget(int tag, float target, float from, float velocity) const {
  auto it = nodes.find(tag);
  if (it == nodes.end()) return target;
  const auto &node = it->second;
  const auto &p = node.props;
  if (p.kind != 5 || p.snap_mode == 0) return target;
  auto ev = metrics(tag);
  float viewport = p.horizontal ? ev.width : ev.height;
  float maximum = std::max(0.f, p.horizontal ? ev.content_width - ev.width : ev.content_height - ev.height);
  if (maximum <= 0) return 0.f;
  float projected = std::clamp(target, 0.f, maximum);
  if (p.snap_mode == 5) {
    if (node.snapOffsets.empty()) return projected;
    if ((p.free_edges & 1u) && projected < node.snapOffsets.front()) return projected;
    if ((p.free_edges & 2u) && projected > node.snapOffsets.back()) return projected;
    float best = node.snapOffsets.front();
    float bestDist = std::abs(best - projected);
    for (float stop : node.snapOffsets) {
      float clamped = std::clamp(stop, 0.f, maximum);
      float dist = std::abs(clamped - projected);
      if (dist < bestDist) {
        bestDist = dist;
        best = clamped;
      }
    }
    return best;
  }
  float interval = p.snap_mode == 4 ? viewport : p.snap_interval;
  if (!(interval > 0)) return projected;
  float alignment = 0.f;
  if (p.snap_mode == 2) alignment = (viewport - interval) * 0.5f;
  else if (p.snap_mode == 3) alignment = viewport - interval;
  float base = p.disable_interval_momentum ? from : projected;
  float index = std::round((base + alignment) / interval);
  if (p.disable_interval_momentum) {
    float cur = std::round((from + alignment) / interval);
    if (velocity > 0 || (velocity == 0 && target > from)) index = cur + 1.f;
    else if (velocity < 0 || (velocity == 0 && target < from)) index = cur - 1.f;
  }
  return std::clamp(index * interval - alignment, 0.f, maximum);
}

float Scene::snapStep(int tag, float from, float direction) const {
  auto it = nodes.find(tag);
  if (it == nodes.end()) return from;
  const auto &node = it->second;
  const auto &p = node.props;
  if (p.kind != 5 || p.snap_mode == 0 || direction == 0) return from;
  auto ev = metrics(tag);
  float viewport = p.horizontal ? ev.width : ev.height;
  float maximum = std::max(0.f, p.horizontal ? ev.content_width - ev.width : ev.content_height - ev.height);
  if (maximum <= 0) return 0.f;
  if (p.snap_mode == 5) {
    if (node.snapOffsets.empty()) return from;
    if (direction > 0) {
      for (float stop : node.snapOffsets) {
        float clamped = std::clamp(stop, 0.f, maximum);
        if (clamped > from + 0.5f) return clamped;
      }
      return (p.free_edges & 2u) ? maximum : std::clamp(node.snapOffsets.back(), 0.f, maximum);
    }
    for (auto rit = node.snapOffsets.rbegin(); rit != node.snapOffsets.rend(); ++rit) {
      float clamped = std::clamp(*rit, 0.f, maximum);
      if (clamped < from - 0.5f) return clamped;
    }
    return (p.free_edges & 1u) ? 0.f : std::clamp(node.snapOffsets.front(), 0.f, maximum);
  }
  float interval = p.snap_mode == 4 ? viewport : p.snap_interval;
  if (!(interval > 0)) return from;
  float alignment = 0.f;
  if (p.snap_mode == 2) alignment = (viewport - interval) * 0.5f;
  else if (p.snap_mode == 3) alignment = viewport - interval;
  float cur = std::round((from + alignment) / interval);
  float next = direction > 0 ? cur + 1.f : cur - 1.f;
  return std::clamp(next * interval - alignment, 0.f, maximum);
}

bool Scene::revealTag(int tag) {
  if (!nodes.contains(tag) || tag == 1) return false;
  auto &targetNode = nodes.at(tag);
  float left = 0, top = 0, width = targetNode.props.layout.width, height = targetNode.props.layout.height;
  bool moved = false;
  for (int cur = tag; cur != 1;) {
    auto it = nodes.find(cur);
    if (it == nodes.end()) break;
    const auto &node = it->second;
    left += node.props.layout.x;
    top += node.props.layout.y;
    int parentTag = node.parent;
    auto pit = nodes.find(parentTag);
    if (pit == nodes.end()) break;
    auto &parent = pit->second;
    if (parent.props.kind == 5 && !parent.props.scroll_disabled) {
      bool horizontal = parent.props.horizontal != 0;
      float start = horizontal ? left : top;
      float span = horizontal ? width : height;
      float viewport = horizontal ? parent.props.layout.width : parent.props.layout.height;
      float desired = parent.offset;
      if (start < desired) desired = start;
      else if (start + span > desired + viewport) desired = start + span - viewport;
      if (auto event = setOffset(parentTag, desired, true)) {
        moved = true;
        scrollEvents.push_back(*event);
      }
      left -= horizontal ? parent.offset : 0.f;
      top -= horizontal ? 0.f : parent.offset;
    } else if (parent.props.kind == 5) {
      bool horizontal = parent.props.horizontal != 0;
      left -= horizontal ? parent.offset : 0.f;
      top -= horizontal ? 0.f : parent.offset;
    }
    cur = parentTag;
  }
  return moved;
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
    bool aa = false;
    SkRRect shape;
    if (tag != 1) {
      auto containsLiveSurface = [&](auto &check, int current) -> bool {
#ifdef UNIKIT_SKIA
        auto it = nodes.find(current);
        if (it == nodes.end()) return false;
        if (unikitIsLiveSurfaceUri(it->second.imageSource.uri)) return true;
        for (int child : it->second.children) {
          if (check(check, child)) return true;
        }
#endif
        return false;
      };
      bool cacheable = p.kind == 1 && p.style.clip && !node.children.empty() && node.effects.empty() &&
                       node.filters.empty() && p.outline_width == 0 && p.border_widths[0] == 0 &&
                       p.border_widths[1] == 0 && p.border_widths[2] == 0 && p.border_widths[3] == 0 &&
                       !containsLiveSurface(containsLiveSurface, tag);
      if (recording != tag) {
        c.concat(transform(p));
        auto filter = skiaDecodeFilter(node.filters);
        const bool isolate = (p.view_flags & 32u) != 0;
        const bool blend = p.mix_blend_mode != 0;
        if (filter.image || p.opacity < 1 || isolate || blend) {
          if (filter.image && !filter.shadow) c.clipRRect(bounds(p), SkClipOp::kIntersect, true);
          SkPaint layerPaint;
          if (filter.image) layerPaint.setImageFilter(std::move(filter.image));
          layerPaint.setAlphaf(p.opacity);
          if (blend) {
            static constexpr SkBlendMode modes[] = {
                SkBlendMode::kSrcOver, SkBlendMode::kMultiply, SkBlendMode::kScreen, SkBlendMode::kOverlay,
                SkBlendMode::kDarken, SkBlendMode::kLighten, SkBlendMode::kColorDodge, SkBlendMode::kColorBurn,
                SkBlendMode::kHardLight, SkBlendMode::kSoftLight, SkBlendMode::kDifference, SkBlendMode::kExclusion,
                SkBlendMode::kHue, SkBlendMode::kSaturation, SkBlendMode::kColor, SkBlendMode::kLuminosity,
                SkBlendMode::kPlus};
            const auto index = p.mix_blend_mode < std::size(modes) ? p.mix_blend_mode : 0u;
            layerPaint.setBlendMode(modes[index]);
          }
          c.saveLayer(nullptr, &layerPaint);
        }
        if (cacheable && layers.draw(c, *this, tag, [&](SkCanvas &layer) { self(self, layer, tag, tag); }))
          return;
      }
      shape = bounds(p);
      auto matrix = c.getTotalMatrix();
      auto device = matrix.mapRect(shape.rect());
      aa = !shape.isRect() || !matrix.isScaleTranslate() || device.width() < 1 || device.height() < 1;
      if (!node.effects.empty()) skiaDrawEffectsOuter(c, node.effects, shape);
      if (p.style.background_rgba) {
        SkPaint bg;
        bg.setAntiAlias(true);
        bg.setColor(color(p.style.background_rgba));
        c.drawRRect(shape, bg);
      }
      if (!node.effects.empty()) skiaDrawEffectsInner(c, node.effects, shape);
      if (p.outline_width > 0) c.save();
      bool clipped = p.style.clip || p.kind == 5;
      if (clipped) c.clipRRect(shape, true);
      if (p.kind == 12) {
        paintSvg(c, tag);
      } else {
#ifdef UNIKIT_SKIA
        sk_sp<SkImage> liveSurface =
            unikitIsLiveSurfaceUri(node.imageSource.uri) ? unikitSurfaceImage(node.imageSource.uri) : nullptr;
        if (liveSurface) {
          c.save();
          if (!clipped) c.clipRRect(shape, true);
          const auto rect = SkRect::MakeWH(p.layout.width, p.layout.height);
          drawImage(node, c, rect, &liveSurface, 1.f);
          c.restore();
        } else
#endif
        if (node.image) {
          c.save();
          if (!clipped) c.clipRRect(shape, true);
          const auto rect = SkRect::MakeWH(p.layout.width, p.layout.height);
          const float alpha = imageFadeAlpha(node);
          if (alpha < 1.f && node.fallbackImage && node.image != node.fallbackImage)
            drawImage(node, c, rect, &node.fallbackImage, 1.f);
          drawImage(node, c, rect, nullptr, alpha);
          c.restore();
        }
        if (p.border_widths[0] != 0 || p.border_widths[1] != 0 || p.border_widths[2] != 0 ||
            p.border_widths[3] != 0) {
          skiaDrawBorder(c, p, shape, aa, clipped);
        }
        c.translate(p.horizontal ? -node.offset : 0, p.horizontal ? 0 : -node.offset);
        if (p.kind == 2 && node.paragraph) {
#ifdef UNIKIT_SKIA
          if (tag == selectionTag && selectionAnchor != selectionFocus && p.selectable && !node.text.empty()) {
            try {
              const float fitHeight = p.content_height > 0 ? p.content_height : (p.layout.height > 0 ? p.layout.height : INFINITY);
              auto par = paragraph(node.text, p.style, node.textRuns, p.max_lines, p.tail_ellipsis, p.style.content_width,
                                   node.placeholders, p.minimum_font_size, fitHeight);
              if (par) {
                int a = std::min(selectionAnchor, selectionFocus);
                int b = std::max(selectionAnchor, selectionFocus);
                auto rects = par->getRectsForRange(unsigned(a), unsigned(b), RectHeightStyle::kMax, RectWidthStyle::kTight);
                SkPaint hl;
                hl.setColor(SkColorSetARGB(100, 65, 145, 255));
                c.save();
                c.translate(p.style.content_x, p.style.content_y);
                for (const auto &box : rects) c.drawRect(box.rect, hl);
                c.restore();
              }
            } catch (...) {
            }
          }
#endif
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
        } else if (p.kind == 14 && (node.refreshing || node.pullDistance > 0)) {
          auto seconds = std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
          float angle = node.refreshing ? std::fmod(float(seconds) * 360.f, 360.f) : 0.f;
          float sweep = node.refreshing ? 270.f : std::clamp(node.pullDistance / 48.f, 0.f, 1.f) * 300.f;
          float width = p.layout.width;
          if (!(width > 0)) {
            if (auto pit = nodes.find(node.parent); pit != nodes.end()) width = pit->second.props.layout.width;
          }
          float cx = width * 0.5f;
          float cy = p.style.content_y + 18.f;
          SkPaint spinner;
          spinner.setAntiAlias(true);
          spinner.setColor(color(p.indicator_rgba ? p.indicator_rgba : 0x2670f0ffu));
          spinner.setStyle(SkPaint::kStroke_Style);
          spinner.setStrokeWidth(2.5f);
          c.drawArc(SkRect::MakeXYWH(cx - 10.f, cy - 10.f, 20.f, 20.f), angle, sweep, false, spinner);
        }
      }
    }
    if (p.kind != 12) {
      auto ordered = orderedChildren(tag);
      for (int child : ordered) {
        if (p.kind == 5 && nodes.at(child).props.kind == 14) continue;
        self(self, c, child, recording);
      }
      if (p.kind == 5) {
        for (int child : ordered) {
          if (nodes.at(child).props.kind == 14) self(self, c, child, recording);
        }
      }
    }
    if (tag != 1) {
      if (p.kind != 12) {
        c.translate(p.horizontal ? node.offset : 0, p.horizontal ? 0 : node.offset);
        if (p.kind == 5) drawScrollbar(*this, node, c);
      }
      if (p.outline_width > 0) {
        c.restore();
        skiaDrawOutline(c, p, shape, aa);
      }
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
  if (it == scene.nodes.end() || command->epoch != 1 || it->second.props.generation != command->generation) return 0;
  if (command->action == 2) {
    it->second.flashUntil = std::chrono::steady_clock::now() + std::chrono::milliseconds(650);
    scene.changed(command->tag);
    return 0;
  }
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
  auto now = std::chrono::steady_clock::now();
  for (int tag = target->tag; tag != 1; tag = nodes.at(tag).parent) {
    auto &node = nodes.at(tag);
    if (node.props.kind != 5) continue;
    float &remaining = node.props.horizontal ? dx : dy;
    if (!remaining || node.props.scroll_disabled) continue;
    const auto start = metrics(tag);
    const float maximum = node.props.horizontal ? start.content_width - start.width : start.content_height - start.height;
    const float before = std::clamp(node.offset, 0.f, maximum);
    float desired = before + remaining;
    if (node.props.snap_mode != 0) {
      if (node.wheelSnapAt == std::chrono::steady_clock::time_point{} ||
          now - node.wheelSnapAt > std::chrono::milliseconds(250) ||
          (node.wheelSnapAccum != 0.f && (node.wheelSnapAccum > 0.f) != (remaining > 0.f))) {
        node.wheelSnapAccum = 0.f;
      }
      node.wheelSnapAccum += remaining;
      node.wheelSnapAt = now;
      if (std::abs(node.wheelSnapAccum) < 24.f) break;
      desired = snapStep(tag, before, node.wheelSnapAccum);
      node.wheelSnapAccum = 0.f;
    }
    if (auto event = setOffset(tag, desired)) {
      events.push_back(*event);
      if (node.props.snap_mode != 0) break;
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
      auto rect = bounds(p).rect();
      bool clippedInside = rect.contains(point.x(), point.y());
      SkRect hitRect = SkRect::MakeLTRB(rect.left() - p.hit_slop[3], rect.top() - p.hit_slop[0],
                                        rect.right() + p.hit_slop[1], rect.bottom() + p.hit_slop[2]);
      inside = hitRect.contains(point.x(), point.y());
      if (!clippedInside && (p.style.clip || p.kind == 5)) return {};
    }
    if (p.pointer_events != 3) {
      auto childPoint = point;
      if (p.kind == 5) childPoint.offset(p.horizontal ? node.offset : 0, p.horizontal ? 0 : node.offset);
      auto ordered = orderedChildren(tag);
      for (auto it = ordered.rbegin(); it != ordered.rend(); ++it)
        if (auto input = self(self, *it, childPoint)) return input;
    }
    if (!inside || p.pointer_events == 2) return {};
    return fb_input{1, tag, 1, p.generation, 0, 0, x, y, point.x(), point.y()};
  };
  return visit(visit, 1, SkPoint{x, y});
}
#endif
