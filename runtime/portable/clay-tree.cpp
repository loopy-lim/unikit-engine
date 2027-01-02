#include "host.h"
#include "desktop-text-features.h"
#include <algorithm>
#include <cmath>
#include <cctype>
#include <cstring>
#include <fmt/format.h>
#include <folly/json.h>
#include <pango/pangocairo.h>
#include <utility>

using folly::dynamic;

std::string claySvg(const Scene &, int, const Scene::Node &, float, float, float, float);

namespace {
std::vector<std::string> families{ "" };
std::unordered_map<std::string, uint32_t> fontIds;

bool validFamily(const std::string &name) {
  return !name.empty() && name.size() <= 256 && std::all_of(name.begin(), name.end(), [](unsigned char c) {
    return c >= 128 || std::isalnum(c) || c == ' ' || c == '-' || c == '_' || c == '.';
  });
}
}

extern "C" uint32_t fb_font_id(const uint8_t *data, uint32_t length) {
  if (length > 256) return 0;
  std::string name(reinterpret_cast<const char *>(data), length);
  if (!validFamily(name)) return 0;
  if (auto found = fontIds.find(name); found != fontIds.end()) return found->second;
  if (families.size() >= 1024) return 0;
  auto id = families.size();
  families.push_back(name);
  fontIds.emplace(name, id);
  return id;
}

extern "C" void unikit_font_alias(const char *alias, const char *family) {
  auto id = fb_font_id(reinterpret_cast<const uint8_t *>(family), std::strlen(family));
  if (id && validFamily(alias)) fontIds.try_emplace(alias, id);
}

static PangoLayout *buildParagraph(const fb_measure_request *r, float scale, float minFont) {
  auto context = pango_font_map_create_context(pango_cairo_font_map_get_default());
  auto layout = pango_layout_new(context);
  g_object_unref(context);
  pango_layout_set_text(layout, reinterpret_cast<const char *>(r->utf8), r->byte_len);
  if (std::isfinite(r->max_w)) pango_layout_set_width(layout, std::min(r->max_w, 1.e6f) * PANGO_SCALE);
  pango_layout_set_wrap(layout, PANGO_WRAP_WORD_CHAR);
  if (r->max_lines) {
    pango_layout_set_height(layout, -int(r->max_lines));
    pango_layout_set_ellipsize(layout, PANGO_ELLIPSIZE_END);
  }
  auto attrs = pango_attr_list_new();
  unsigned start = 0;
  auto span = [&](const fb_text_run &run) {
    auto add = [&](PangoAttribute *attr) {
      attr->start_index = start;
      attr->end_index = run.end;
      pango_attr_list_insert(attrs, attr);
    };
    const float size = std::max(minFont, (run.size > 0 ? run.size : 14.f) * scale);
    add(pango_attr_size_new_absolute(size * PANGO_SCALE));
    if (run.font_id) add(pango_attr_family_new(families.at(run.font_id).c_str()));
    if (run.bold == 1 || run.bold >= 600) add(pango_attr_weight_new(PANGO_WEIGHT_BOLD));
    if (run.italic) add(pango_attr_style_new(PANGO_STYLE_ITALIC));
    if (run.line_height > 0) add(pango_attr_line_height_new_absolute(run.line_height * PANGO_SCALE));
    if (run.letter_spacing) add(pango_attr_letter_spacing_new(run.letter_spacing * PANGO_SCALE));
    const auto features = desktop_text::pangoFeatures(run.variant);
    if (!features.empty()) add(pango_attr_font_features_new(features.c_str()));
    start = run.end;
  };
  for (auto &run : std::span(r->runs, r->run_count)) span(run);
  if (!r->run_count) {
    fb_text_run fallback{};
    fallback.end = r->byte_len;
    fallback.bold = r->style.bold_end ? 1u : 0u;
    fallback.size = r->style.font_size;
    fallback.line_height = r->style.line_height;
    span(fallback);
  }
  pango_layout_set_attributes(layout, attrs);
  pango_attr_list_unref(attrs);
  return layout;
}

static bool paragraphFits(PangoLayout *layout, const fb_measure_request *r) {
  if (r->max_lines && pango_layout_is_ellipsized(layout)) return false;
  int width = 0, height = 0;
  pango_layout_get_pixel_size(layout, &width, &height);
  if (std::isfinite(r->max_w) && float(width) > r->max_w + 0.5f) return false;
  if (std::isfinite(r->max_h) && float(height) > r->max_h + 0.5f) return false;
  return true;
}

static PangoLayout *paragraph(const fb_measure_request *r, float *usedScale = nullptr) {
  float maxSize = std::isfinite(r->style.font_size) ? r->style.font_size : 0.f;
  for (const auto &run : std::span(r->runs, r->run_count))
    if (std::isfinite(run.size)) maxSize = std::max(maxSize, run.size > 0 ? run.size : 14.f);
  auto full = buildParagraph(r, 1.f, r->minimum_font_size);
  if (usedScale) *usedScale = 1.f;
  if (r->minimum_font_size <= 0 || maxSize <= r->minimum_font_size) return full;
  if (paragraphFits(full, r)) return full;
  const float lowRatio = r->minimum_font_size / maxSize;
  auto lowest = buildParagraph(r, lowRatio, r->minimum_font_size);
  if (!paragraphFits(lowest, r)) {
    g_object_unref(full);
    if (usedScale) *usedScale = lowRatio;
    return lowest;
  }
  g_object_unref(full);
  float bottom = lowRatio, top = 1.f;
  auto best = lowest;
  float bestScale = lowRatio;
  for (int i = 0; i < 10; ++i) {
    const float mid = (bottom + top) / 2;
    auto candidate = buildParagraph(r, mid, r->minimum_font_size);
    if (paragraphFits(candidate, r)) {
      bottom = mid;
      g_object_unref(best);
      best = candidate;
      bestScale = mid;
    } else {
      g_object_unref(candidate);
    }
  }
  if (usedScale) *usedScale = bestScale;
  return best;
}

extern "C" int32_t fb_measure_attachments(const fb_measure_request *r, fb_placeholder_rect *out,
                                                       uint32_t capacity, uint32_t *count) {
  try {
    if (!r || !count || !out) return 1;
    *count = 0;
    if (!r->placeholder_count) return 0;
    if (r->placeholder_count > capacity) return 1;
    auto layout = paragraph(r);
    for (uint32_t i = 0; i < r->placeholder_count; ++i) {
      PangoRectangle pos{};
      pango_layout_index_to_pos(layout, int(r->placeholders[i].offset), &pos);
      constexpr float unit = 1.f / PANGO_SCALE;
      out[i] = {pos.x * unit, pos.y * unit, r->placeholders[i].width, r->placeholders[i].height};
    }
    *count = r->placeholder_count;
    g_object_unref(layout);
    return 0;
  } catch (...) {
    return 1;
  }
}

extern "C" int32_t fb_measure_lines(const fb_measure_request *r, void *ctx, fb_line_sink sink) {
  auto layout = paragraph(r);
  auto it = pango_layout_get_iter(layout);
  std::vector<fb_text_line> lines;
  do {
    auto line = pango_layout_iter_get_line_readonly(it);
    PangoRectangle rect;
    pango_layout_iter_get_line_extents(it, nullptr, &rect);
    constexpr float unit = 1.f / PANGO_SCALE;
    float ascent = (pango_layout_iter_get_baseline(it) - rect.y) * unit;
    lines.push_back({unsigned(line->start_index), unsigned(line->start_index + line->length), rect.x * unit, rect.y * unit,
                     rect.width * unit, rect.height * unit, rect.height * unit - ascent, 0, ascent, 0});
  } while (pango_layout_iter_next_line(it));
  pango_layout_iter_free(it);
  g_object_unref(layout);
  return sink(ctx, lines.data(), lines.size());
}

extern "C" int32_t fb_measure(const fb_measure_request *r, fb_measure_result *out) {
  auto layout = paragraph(r);
  int w, h;
  pango_layout_get_pixel_size(layout, &w, &h);
  out->width = std::clamp(float(w), r->min_w, r->max_w);
  out->height = std::clamp(float(h), r->min_h, r->max_h);
  out->baseline = float(pango_layout_get_baseline(layout)) / PANGO_SCALE;
  g_object_unref(layout);
  return 0;
}

void Scene::Node::layoutText() {
  fb_measure_request request{};
  request.utf8 = reinterpret_cast<const uint8_t *>(text.data());
  request.byte_len = uint32_t(text.size());
  request.style = props.style;
  request.min_w = 0;
  request.max_w = props.style.content_width > 0 ? props.style.content_width : INFINITY;
  request.min_h = 0;
  request.max_h = props.content_height > 0 ? props.content_height : INFINITY;
  request.scale = props.layout.scale;
  request.runs = runs.data();
  request.run_count = uint32_t(runs.size());
  request.max_lines = props.max_lines;
  request.tail_ellipsis = props.tail_ellipsis;
  request.minimum_font_size = props.minimum_font_size;
  float scale = 1.f;
  auto layout = paragraph(&request, &scale);
  textScale = scale;
  int width;
  pango_layout_get_pixel_size(layout, &width, nullptr);
  singleLine = pango_layout_get_line_count(layout) == 1 && width <= props.style.content_width + 1 / props.layout.scale;
  g_object_unref(layout);
}

std::optional<fb_input> Scene::hit(float x, float y) const {
  auto visit = [&](auto &self, int tag, float u, float v) -> std::optional<fb_input> {
    const auto &node = nodes.at(tag);
    const auto &p = node.props;
    if (p.screen_hidden || p.pointer_events == 1 || p.kind == 13) return {};
    bool inside = false;
    if (tag != 1) {
      auto &a = p.affine;
      auto &l = p.layout;
      float det = a[0] * a[3] - a[1] * a[2];
      if (det == 0) return {};
      float dx = u - l.x - l.width / 2 - a[4], dy = v - l.y - l.height / 2 - a[5];
      u = (a[3] * dx - a[2] * dy) / det + l.width / 2;
      v = (a[0] * dy - a[1] * dx) / det + l.height / 2;
      bool clippedInside = u >= 0 && v >= 0 && u < l.width && v < l.height;
      inside = u >= -p.hit_slop[3] && v >= -p.hit_slop[0] && u < l.width + p.hit_slop[1] &&
               v < l.height + p.hit_slop[2];
      if (!clippedInside && (p.style.clip || p.kind == 5)) return {};
    }
    if (p.pointer_events != 3) {
      auto ordered = orderedChildren(tag);
      for (auto it = ordered.rbegin(); it != ordered.rend(); ++it)
        if (auto target = self(self, *it, u + (p.horizontal ? node.offset : 0), v + (p.horizontal ? 0 : node.offset))) return target;
    }
    if (!inside || p.pointer_events == 2) return {};
    return fb_input{1, tag, 1, p.generation, 0, 0, x, y, u, v};
  };
  return visit(visit, 1, x, y);
}

std::pair<size_t, size_t> Scene::Node::selectionBytes() const {
  auto byte = [&](int offset, bool roundUp) {
    size_t i = 0;
    for (int pos = 0; i < text.size() && pos < offset;) {
      int next = pos + (static_cast<unsigned char>(text[i]) >= 0xf0 ? 2 : 1);
      if (!roundUp && next > offset) break;
      do { ++i; } while (i < text.size() && (text[i] & 0xc0) == 0x80);
      pos = next;
    }
    return i;
  };
  return {byte(start, false), byte(std::max(start, end), true)};
}

namespace {
std::string color(uint32_t rgba) {
  return fmt::format("rgba({},{},{},{:.4f})", rgba >> 24, rgba >> 16 & 255, rgba >> 8 & 255, (rgba & 255) / 255.f);
}

dynamic text(const Scene::Node &node, float cutX, float cutY, bool focused) {
  const auto &p = node.props;
  auto &s = p.style;
  std::string value = node.text;
  auto ink = s.text_rgba;
  size_t first = 0, last = 0;
  if (p.kind == 6) {
    if (focused && !(p.input_flags & 2)) {
      std::tie(first, last) = node.selectionBytes();
      if (!node.preedit.empty()) {
        value.replace(first, last - first, node.preedit);
        last = first + node.preedit.size();
      }
    }
    if (value.empty()) {
      value = node.placeholder;
      ink = p.placeholder_rgba ? p.placeholder_rgba : 0x808080ff;
    } else if (p.input_flags & 2) {
      value.clear();
      for (unsigned char c : node.text) if ((c & 0xc0) != 0x80) value += "•";
    }
  }
  auto font = [&](const fb_text_run &run) {
    float size = (run.size > 0 ? run.size : 14.f) * node.textScale;
    if (node.props.minimum_font_size > 0) size = std::max(node.props.minimum_font_size, size);
    auto css = fmt::format("font-size:{}px;color:{};", size, color(run.rgba));
    if (run.font_id) css += fmt::format("font-family:{};", families.at(run.font_id));
    if (run.bold == 1 || run.bold >= 600) css += "font-weight:bold;";
    if (run.italic) css += "font-style:italic;";
    if (run.line_height > 0) css += fmt::format("line-height:{}px;", run.line_height);
    if (run.letter_spacing) css += fmt::format("letter-spacing:{}px;", run.letter_spacing);
    const auto features = desktop_text::cssFeatures(run.variant);
    if (!features.empty()) css += "font-feature-settings:" + features + ";";
    if (run.shadow_rgba)
      css += fmt::format("text-shadow:{}px {}px {}px {};", run.shadow_x, run.shadow_y, run.shadow_blur,
                         color(run.shadow_rgba));
    return css;
  };
  auto css = fmt::format("position:absolute;left:{}px;top:{}px;width:{}px;", s.content_x - cutX, s.content_y - cutY, s.content_width);
  fb_text_run initial{};
  initial.rgba = ink;
  initial.size = s.font_size;
  initial.line_height = s.line_height;
  if (p.kind == 6) {
    initial.bold = p.input_weight ? p.input_weight : (p.input_bold ? 700u : 0u);
    initial.font_id = p.input_font_id;
    initial.italic = p.input_italic;
    initial.letter_spacing = p.input_letter_spacing;
  } else {
    initial.bold = s.bold_end ? 1u : 0u;
  }
  css += font(initial);
  if (node.singleLine || (p.kind == 6 && !(p.input_flags & 1))) css += "white-space:nowrap;text-overflow:clip;";
  if ((s.alignment & 7) == 2) css += "text-align:center;";
  if ((s.alignment & 7) == 3) css += "text-align:right;";
  auto raw = [](std::string str) { return dynamic::object("kind", "raw-text")("attrs", dynamic::object("text", std::move(str))); };
  auto children = dynamic::array();
  if (first < last) {
    if (first) children.push_back(raw(value.substr(0, first)));
    auto style = node.preedit.empty() ? "background-color:#a4ccff;color:#142536;" : "text-decoration:underline;";
    children.push_back(dynamic::object("kind", "text")("style", style)("attrs", dynamic::object())
        ("children", dynamic::array(raw(value.substr(first, last - first)))));
    if (last < value.size()) children.push_back(raw(value.substr(last)));
  } else if (node.runs.empty()) children.push_back(raw(std::move(value)));
  unsigned start = 0;
  for (auto &run : node.runs) {
    children.push_back(dynamic::object("kind", "text")("style", font(run))("attrs", dynamic::object())
        ("children", dynamic::array(raw(value.substr(start, run.end - start)))));
    start = run.end;
  }
  return dynamic::object("kind", "text")("style", css)("attrs", dynamic::object("text-maxline", p.max_lines))("children", std::move(children));
}
}

std::string clayCommit(Scene &scene, size_t &wireBytes) {
  constexpr size_t limit = 8 * 1024 * 1024;
  bool patch = scene.changes && !scene.changes->empty() && !scene.changes->contains(1);
  std::unordered_set<int> ancestors;
  if (patch) {
    for (int tag : *scene.changes) {
      auto it = scene.nodes.find(tag);
      if (it == scene.nodes.end() || it->second.clayHasAssets) {
        patch = false;
        break;
      }
      while (it != scene.nodes.end() && it->second.parent && ancestors.insert(it->second.parent).second)
        it = scene.nodes.find(it->second.parent);
    }
  }
  size_t assets = 0;
  struct Clip { float left, top, right, bottom; };
  constexpr Clip unbounded{-INFINITY, -INFINITY, INFINITY, INFINITY};
  auto children = [&](auto &self, const Scene::Node &parent, Clip clip, float cutX, float cutY, bool sparse) -> dynamic {
    auto result = dynamic::array();
    for (auto tag : parent.children) {
      auto &node = scene.nodes.at(tag);
      auto previous = std::exchange(node.claySlot, std::nullopt);
      const auto &p = node.props;
      if (p.screen_hidden) continue;
      const auto &l = p.layout;
      float x = l.x - (parent.props.horizontal ? parent.offset : 0);
      float y = l.y - (parent.props.horizontal ? 0 : parent.offset);
      Clip local{clip.left - x, clip.top - y, clip.right - x, clip.bottom - y};
      auto &a = p.affine;
      bool transformed = a[0] != 1 || a[1] || a[2] || a[3] != 1 || a[4] || a[5];
      if (transformed) local = unbounded;
      Clip visible{std::max(0.f, local.left), std::max(0.f, local.top), std::min(l.width, local.right), std::min(l.height, local.bottom)};
      bool clipped = p.style.clip || p.kind == 5 || p.kind == 6;
      bool outside = visible.left >= visible.right || visible.top >= visible.bottom;
      if (outside && (clipped || node.children.empty())) continue;
      if (outside && p.kind == 12 && node.svg) continue;
      if (outside) visible = {0, 0, 0, 0};
      node.claySlot = result.size();
      if (sparse && previous == node.claySlot && !scene.changes->contains(tag)) {
        if (!ancestors.contains(tag)) {
          result.push_back(nullptr);
          continue;
        }
        if (p.kind != 2 && p.kind != 6 && p.kind != 12 && node.imageUri.empty()) {
          result.push_back(self(self, node, clipped ? visible : local, visible.left, visible.top, true));
          continue;
        }
      }
      auto css = fmt::format("position:absolute;box-sizing:border-box;left:{}px;top:{}px;width:{}px;height:{}px;",
          x + visible.left - cutX, y + visible.top - cutY, visible.right - visible.left, visible.bottom - visible.top);
      if (p.style.background_rgba) css += "background-color:" + color(p.style.background_rgba) + ";";
      const float fade = node.imageUri.empty() ? 1.f : scene.imageFadeAlpha(node);
      const float alpha = std::clamp(p.opacity * fade, 0.f, 1.f);
      if (alpha < 1.f) css += fmt::format("opacity:{};", alpha);
      if (clipped) css += "overflow:hidden;clip-path:inset(0px);";
      if (p.style.radius || p.top_right || p.bottom_right || p.bottom_left)
        css += fmt::format("border-radius:{}px {}px {}px {}px;", p.style.radius, p.top_right, p.bottom_right, p.bottom_left);
      if ((p.view_flags & 1u) || p.z_index) css += fmt::format("z-index:{};", p.z_index);
      if ((p.view_flags & 32u)) css += "isolation:isolate;";
      if (p.mix_blend_mode) {
        static constexpr const char *modes[] = {
            "normal", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn",
            "hard-light", "soft-light", "difference", "exclusion", "hue", "saturation", "color", "luminosity",
            "plus-lighter"};
        const auto index = p.mix_blend_mode < std::size(modes) ? p.mix_blend_mode : 0u;
        if (index) css += fmt::format("mix-blend-mode:{};", modes[index]);
      }
      if (p.outline_width > 0) {
        const char *outlineStyle = p.outline_style == 1 ? "dotted" : p.outline_style == 2 ? "dashed" : "solid";
        css += fmt::format("outline-width:{}px;outline-style:{};outline-color:{};",
                           p.outline_width, outlineStyle, color(p.outline_color));
      }
      constexpr const char *edges[] = {"top", "right", "bottom", "left"};
      for (int i = 0; i < 4; ++i) if (p.border_widths[i])
        css += fmt::format("border-{}:{}px solid {};", edges[i], p.border_widths[i], color(p.border_colors[i]));
      if (transformed)
        css += fmt::format("transform:matrix({},{},{},{},{},{});", a[0], a[1], a[2], a[3], a[4], a[5]);
      if (p.kind == 12 && node.svg) {
        auto svg = claySvg(scene, tag, node, visible.left, visible.top, visible.right - visible.left, visible.bottom - visible.top);
        result.push_back(dynamic::object("kind", "svg")("style", std::move(css))
            ("attrs", dynamic::object("content", std::move(svg)))("children", dynamic::array()));
        continue;
      }
      auto before = assets;
      auto nested = self(self, node, clipped ? visible : local, visible.left, visible.top, false);
      if (p.kind == 2 || p.kind == 6) nested.push_back(text(node, visible.left, visible.top, tag == scene.activeInput));
      if (!node.imageUri.empty() && !outside) {
        ++assets;
        const bool caps = p.cap_insets[0] > 0 || p.cap_insets[1] > 0 || p.cap_insets[2] > 0 || p.cap_insets[3] > 0;
        auto bounds = caps ? dynamic::array(l.width, l.height, 0.f, 0.f, l.width, l.height)
                           : dynamic::array(l.width, l.height, visible.left, visible.top, visible.right, visible.bottom);
        dynamic assetNode = dynamic::object("kind", "view")("style", "")("attrs", dynamic::object())
            ("asset", node.imageUri)("resize", int(p.image_mode))("scale", p.image_scale)
            ("bounds", std::move(bounds))("children", dynamic::array());
        if (caps) {
          assetNode["caps"] = dynamic::array(p.cap_insets[0], p.cap_insets[1], p.cap_insets[2], p.cap_insets[3]);
          assetNode["capsOffset"] = dynamic::array(visible.left, visible.top);
        }
        if (p.image_tinted) assetNode["tint"] = int64_t(p.style.text_rgba);
        nested.push_back(std::move(assetNode));
      }
      node.clayHasAssets = assets != before;
      result.push_back(dynamic::object("kind", "view")("style", std::move(css))("attrs", dynamic::object())("children", std::move(nested)));
    }
    return result;
  };
  auto encode = [&](bool sparse) {
    auto tree = children(children, scene.nodes.at(1), unbounded, 0, 0, sparse);
    return folly::toJson(dynamic::object("type", "commit")("patch", sparse)("tree", std::move(tree)));
  };
  if (patch) {
    auto delta = encode(true);
    wireBytes += delta.size() + 1;
    if (!assets && wireBytes <= limit) return delta;
  }
  auto snapshot = encode(false);
  wireBytes = snapshot.size() + 1;
  if (wireBytes > limit) throw std::runtime_error("Clay scene too large");
  return snapshot;
}
