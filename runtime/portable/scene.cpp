#include "host.h"
#ifndef UNIKIT_CLAY
#include "compositor.h"
#endif
#include <algorithm>
#include <bit>
#include <cmath>
#include <cstring>
#include <span>
#include <stdexcept>
#ifndef UNIKIT_CLAY
#include <include/core/SkCanvas.h>
#include <include/core/SkColorFilter.h>
#include <include/core/SkFontMgr.h>
#include <include/core/SkPaint.h>
#include <include/core/SkPictureRecorder.h>
#include <include/core/SkRRect.h>
#include "fonts.h"
#include <modules/skparagraph/include/ParagraphBuilder.h>
#include <modules/skunicode/include/SkUnicode_icu.h>

namespace {
using namespace skia::textlayout;
SkColor color(uint32_t rgba) { return std::rotr(rgba, 8); }

std::unique_ptr<Paragraph> paragraph(std::string_view text, const fb_style &style,
                                     std::span<const fb_text_run> runs, uint32_t lines, bool tail, float width) {
  static const auto platform = platformFonts();
  static auto fonts = [] {
    auto collection = sk_make_sp<FontCollection>();
    collection->setDefaultFontManager(platform.manager, platform.family);
    return collection;
  }();
  static auto unicode = SkUnicodes::ICU::Make();
  ParagraphStyle config;
  constexpr TextAlign align[] = {TextAlign::kStart, TextAlign::kLeft, TextAlign::kCenter, TextAlign::kRight,
                                 TextAlign::kJustify, TextAlign::kStart, TextAlign::kEnd};
  if ((style.alignment & 7) < std::size(align)) config.setTextAlign(align[style.alignment & 7]);
  if (style.alignment & 8) config.setTextDirection(TextDirection::kRtl);
  if (lines) config.setMaxLines(lines);
  if (tail && lines) config.setEllipsis(u"…");
  auto builder = ParagraphBuilder::make(config, fonts, unicode);
  if (!builder) throw std::runtime_error("Skia paragraph unavailable");
  size_t start = 0;
  auto append = [&](const fb_text_run &run) {
    if (run.end < start || run.end > text.size()) throw std::runtime_error("Invalid text run");
    TextStyle ts;
    float size = run.size > 0 ? run.size : 14;
    ts.setFontSize(size);
    ts.setFontFamilies({SkString(platform.family)});
    ts.setColor(color(run.rgba));
    ts.setFontStyle(SkFontStyle(run.bold ? 700 : 400, 5, run.italic ? SkFontStyle::kItalic_Slant : SkFontStyle::kUpright_Slant));
    ts.setLetterSpacing(run.letter_spacing);
    if (run.line_height > 0) {
      ts.setHeightOverride(true);
      ts.setHeight(run.line_height / size);
    }
    builder->pushStyle(ts);
    builder->addText(text.data() + start, run.end - start);
    builder->pop();
    start = run.end;
  };
  for (const auto &run : runs) append(run);
  if (start < text.size()) append({uint32_t(text.size()), style.text_rgba, style.bold_end, 0, 0, style.font_size, style.line_height});
  auto result = builder->Build();
  result->layout(std::isfinite(width) ? width : 1e6f);
  return result;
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

extern "C" uint32_t fb_font_id(const uint8_t *, uint32_t) { return 0; }
extern "C" int32_t fb_measure(const fb_measure_request *r, fb_measure_result *out) {
  auto text = paragraph({reinterpret_cast<const char *>(r->utf8), r->byte_len}, r->style, {r->runs, r->run_count},
                        r->max_lines, r->tail_ellipsis, r->max_w);
  out->width = std::clamp(std::ceil(text->getLongestLine()), r->min_w, r->max_w);
  out->height = std::clamp(std::ceil(text->getHeight()), r->min_h, r->max_h);
  out->baseline = text->getAlphabeticBaseline();
  return 0;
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
    for (unsigned char c : text) if ((c & 0xc0) != 0x80) masked += "•";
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
  size_t imageIndex = 0;
  auto stringAt = [&](uint32_t offset, uint32_t length) {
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
      node.revision = ++revision;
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
        if (p.run_count) std::memcpy(runs.data(), batch.payload + p.run_offset, p.run_count * sizeof(fb_text_run));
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
  auto visit = [&](auto &self, SkCanvas &canvas, int tag, int recording) -> void {
    if (compositor && !recording && !compositor->intersects(tag)) return;
    auto &node = nodes.at(tag);
    auto &p = node.props;
    if (p.screen_hidden) return;
    SkAutoCanvasRestore restore(&canvas, true);
    if (tag != 1) {
      if (recording != tag) {
        canvas.concat(transform(p));
        if (p.opacity < 1) canvas.saveLayerAlphaf(nullptr, p.opacity);
        if (!recording && p.kind == 1 && p.style.clip && !node.children.empty() &&
            layers.draw(canvas, *this, tag, [&](SkCanvas &layer) { self(self, layer, tag, tag); })) return;
      }
      auto rect = bounds(p);
      if (p.style.clip || p.kind == 5) canvas.clipRRect(rect, true);
      if (p.style.background_rgba) {
        SkPaint paint;
        paint.setAntiAlias(true);
        paint.setColor(color(p.style.background_rgba));
        canvas.drawRRect(rect, paint);
      }
      if (p.kind == 12) {
        paintSvg(canvas, tag);
        return;
      }
      if (p.kind == 7 && p.style.text_rgba) {
        SkPaint paint;
        paint.setAntiAlias(true);
        paint.setColor(color(p.style.text_rgba));
        paint.setStyle(SkPaint::kStroke_Style);
        paint.setStrokeWidth(2);
        canvas.drawArc(rect.rect().makeInset(2, 2), 0, 270, false, paint);
      }
      if (node.image) {
        canvas.clipRRect(rect, true);
        float w = p.layout.width, h = p.layout.height;
        float iw = node.image->width() / p.image_scale, ih = node.image->height() / p.image_scale;
        float fit = std::min(w / iw, h / ih);
        float scale = p.image_mode == 0 ? std::max(w / iw, h / ih) :
                      p.image_mode == 1 ? fit : p.image_mode == 3 ? std::min(1.f, fit) : 1.f;
        float dw = p.image_mode == 2 ? w : iw * scale, dh = p.image_mode == 2 ? h : ih * scale;
        SkPaint paint;
        if (p.image_tinted) paint.setColorFilter(SkColorFilters::Blend(color(p.style.text_rgba), SkBlendMode::kSrcIn));
        canvas.drawImageRect(node.image, SkRect::MakeXYWH((w - dw) / 2, (h - dh) / 2, dw, dh),
                             SkSamplingOptions(SkFilterMode::kLinear), &paint);
      }
      if (node.paragraph && tag != activeInput) {
        if (p.kind == 6) canvas.clipRRect(rect, true);
        canvas.drawPicture(node.paragraph);
      }
    }
    if (p.kind == 5) canvas.translate(p.horizontal ? -node.offset : 0, p.horizontal ? 0 : -node.offset);
    for (int child : node.children) self(self, canvas, child, recording);
  };
  visit(visit, canvas, 1, 0);
  layers.end(*this, compositor != nullptr);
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

#ifdef UNIKIT_CLAY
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
