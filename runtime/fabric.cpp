#include "mount.h"
#include "desktop-unicode-case.h"
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
#include "desktop-components.h"
#include "desktop-svg.h"
#endif
#if defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
void portableFocus(void *, int32_t, bool);
#endif
#ifdef UNIKIT_DESKTOP_COMPONENTS
#include "desktop-overlays.h"
#include <react/renderer/components/root/RootShadowNode.h>
#endif
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
#include "desktop-effects.h"
#endif
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
#include "desktop-gestures.h"
#endif
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
#include <react/renderer/components/scrollview/ScrollViewEventEmitter.h>
#include <react/renderer/components/text/SelectableParagraphShadowNode.h>
#endif
#include <React/RendererCore.h>
#include <bit>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <limits>
#include <react/renderer/components/text/ParagraphComponentDescriptor.h>
#include <react/renderer/components/text/RawTextComponentDescriptor.h>
#include <react/renderer/components/view/TouchEventEmitter.h>
#include <react/renderer/components/view/accessibilityPropsConversions.h>
#include <react/renderer/components/view/ViewComponentDescriptor.h>
#include <react/renderer/mounting/ShadowTree.h>
#include <react/renderer/mounting/ShadowTreeDelegate.h>

using namespace facebook::react;
static_assert(sizeof(fb_input) == 56 && offsetof(fb_input, pointer_flags) == 52);
static_assert(offsetof(fb_mutation, scroll_disabled) == 108);
static_assert(offsetof(fb_mutation, input_bold) == 160);
static_assert(offsetof(fb_mutation, pointer_events) == 180);
static_assert(offsetof(fb_mutation, tab_stop) == 184);
static_assert(sizeof(fb_scroll) == 64 && offsetof(fb_scroll, x) == 20 && offsetof(fb_scroll, phase) == 44);
static_assert(sizeof(fb_scroll_command) == 40 && offsetof(fb_scroll_command, x) == 28);
static_assert(offsetof(fb_mutation, horizontal) == 188 && offsetof(fb_mutation, initial_offset) == 192);
static_assert(offsetof(fb_mutation, snap_interval) == 200 && offsetof(fb_mutation, snap_mode) == 204);
static_assert(offsetof(fb_mutation, snap_offset) == 208 && offsetof(fb_mutation, free_edges) == 216);
static_assert(offsetof(fb_mutation, disable_interval_momentum) == 220);
static_assert(offsetof(fb_mutation, anchor_from) == 224 && offsetof(fb_mutation, autoscroll_threshold) == 228);
static_assert(offsetof(fb_mutation, cursor) == 232 && uint32_t(Cursor::Pointer) == 24 && uint32_t(Cursor::ZoomOut) == 35);
static_assert(offsetof(fb_mutation, image_mode) == 236 && offsetof(fb_mutation, image_scale) == 244);
static_assert(sizeof(fb_text_line) == 40 && sizeof(fb_text_run) == 64 && offsetof(fb_text_run, shadow_x) == 44 &&
              offsetof(fb_text_run, variant) == 60 && offsetof(fb_mutation, run_offset) == 248);
static_assert(offsetof(fb_mutation, border_widths) == 264 && offsetof(fb_mutation, border_colors) == 280);
static_assert(sizeof(fb_mutation) == 520 && offsetof(fb_mutation, minimum_font_size) == 516 && offsetof(fb_mutation, generation) == 32);
static_assert(sizeof(fb_filter) == 20 && offsetof(fb_mutation, filter_offset) == 384);
static_assert(offsetof(fb_mutation, z_index) == 392 && offsetof(fb_mutation, view_flags) == 396);
static_assert(offsetof(fb_mutation, hit_slop) == 400 && offsetof(fb_mutation, outline_width) == 416);
static_assert(offsetof(fb_mutation, image_blur) == 432 && offsetof(fb_mutation, input_font_id) == 436);
static_assert(offsetof(fb_mutation, input_letter_spacing) == 448 && offsetof(fb_mutation, mix_blend_mode) == 452);
static_assert(offsetof(fb_mutation, image_fallback_offset) == 456 && offsetof(fb_mutation, image_headers_len) == 484);
static_assert(offsetof(fb_mutation, image_fade_ms) == 488 && offsetof(fb_mutation, cap_insets) == 492);
static_assert(offsetof(fb_mutation, attachment_offset) == 508 && offsetof(fb_mutation, attachment_count) == 512);

static_assert(uint32_t(FilterType::Blur) == 0 && uint32_t(FilterType::DropShadow) == 9);
static_assert(offsetof(fb_mutation, svg_offset) == 344 && offsetof(fb_mutation, effects_offset) == 352);
static_assert(offsetof(fb_mutation, border_styles) == 360 && offsetof(fb_mutation, vertical_radii) == 368);
static_assert(offsetof(fb_mutation, content_height) == 328 && offsetof(fb_mutation, actions_len) == 340);
static_assert(offsetof(fb_mutation, input_flags) == 296 && offsetof(fb_mutation, role_offset) == 304);
static_assert(offsetof(fb_mutation, keep_image) == 28);
static_assert(sizeof(fb_batch) == 72 && offsetof(fb_batch, payload) == 48);
static_assert(sizeof(fb_image_result) == 8 && offsetof(fb_batch, images) == 64);
static_assert(sizeof(fb_measure_request) == 120 && offsetof(fb_measure_request, runs) == 80 &&
              offsetof(fb_measure_request, minimum_font_size) == 116);

static uint32_t rgba(SharedColor c) { return std::rotl(uint32_t(*c), 8); }

static uint8_t transformKind(const std::optional<TextTransform> &transform) {
  if (!transform)
    return 0;
  switch (*transform) {
    case TextTransform::Uppercase:
      return 1;
    case TextTransform::Lowercase:
      return 2;
    case TextTransform::Capitalize:
      return 3;
    default:
      return 0;
  }
}

static std::string textStyle(const AttributedString &s, fb_style &style,
                             std::vector<fb_text_run> &runs,
                             std::vector<fb_placeholder> *placeholders = nullptr) {
  auto &fragments = s.getFragments();
  const auto &base = s.getBaseTextAttributes();
  runs.clear();
  if (placeholders)
    placeholders->clear();
  std::string text;
  bool hasAttachment = false;
  for (const auto &fragment : fragments) if (fragment.isAttachment()) hasAttachment = true;
  size_t offset = 0;
  for (const auto &fragment : fragments) {
    auto fragmentText = fragment.string;
    if (!fragment.isAttachment()) {
      const auto &transform = fragment.textAttributes.textTransform.has_value()
          ? fragment.textAttributes.textTransform : base.textTransform;
      const auto kind = transformKind(transform);
      if (kind)
        fragmentText = desktop_case::transform(fragmentText, kind);
    }
    const auto end = offset + fragmentText.size();
    if (end > UINT32_MAX)
      throw std::length_error("Text exceeds ABI limit");
    if (fragment.isAttachment()) {
      if (placeholders) {
        const auto &size = fragment.parentShadowView.layoutMetrics.frame.size;
        const float w = std::isfinite(size.width) && size.width > 0 ? std::min(float(size.width), 4096.f) : 0.f;
        const float h = std::isfinite(size.height) && size.height > 0 ? std::min(float(size.height), 4096.f) : 0.f;
        placeholders->push_back({uint32_t(offset), w, h});
      }
    }
    text += fragmentText;
    if (end == offset)
      continue;
    const auto &a = fragment.textAttributes;
    const auto font = a.fontFamily.empty() || a.fontFamily.size() > UINT32_MAX ? 0u :
        fb_font_id(reinterpret_cast<const uint8_t *>(a.fontFamily.data()), a.fontFamily.size());
    const bool italic = a.fontStyle == FontStyle::Italic || a.fontStyle == FontStyle::Oblique;
    const float spacing = std::isnan(a.letterSpacing) ? 0 : a.letterSpacing;
    const auto weightValue = uint32_t(a.fontWeight.value_or(FontWeight::Regular));
    const auto weight = weightValue == uint32_t(FontWeight::Regular) ? 0u : weightValue;
    const bool plainBold = weight == 0 || weight == uint32_t(FontWeight::Bold);
    const auto decoration = uint32_t(a.textDecorationLineType.value_or(TextDecorationLineType::None));
    const auto variant = uint32_t((a.fontVariant.has_value() ? a.fontVariant : base.fontVariant).value_or(FontVariant::Default));
    const auto &shadowOffset = a.textShadowOffset.has_value() ? a.textShadowOffset : base.textShadowOffset;
    const float radius = std::isfinite(a.textShadowRadius) ? a.textShadowRadius : base.textShadowRadius;
    const auto shadowColor = a.textShadowColor ? a.textShadowColor : base.textShadowColor;
    auto finite = [](Float value, float fallback) { return std::isfinite(value) ? float(value) : fallback; };
    const float shadowX = shadowOffset ? std::clamp(finite(shadowOffset->width, 0.f), -4096.f, 4096.f) : 0.f;
    const float shadowY = shadowOffset ? std::clamp(finite(shadowOffset->height, 0.f), -4096.f, 4096.f) : 0.f;
    const float shadowBlur = std::clamp(finite(radius, 0.f), 0.f, 1024.f);
    const uint32_t shadowRgba = shadowColor ? rgba(shadowColor) : 0x000000ffu;
    const uint32_t shadow = ((shadowOffset.has_value() || shadowBlur > 0 || shadowColor) && (shadowRgba >> 24))
                                ? shadowRgba : 0u;
    if (!hasAttachment && fragments.size() == 1 && !font && !italic && !decoration && spacing == 0 && plainBold &&
        !shadow && !variant) {
      style.bold_end = weight ? uint32_t(end) : 0u;
    } else {
      runs.push_back({uint32_t(end), rgba(a.foregroundColor), weight,
                      font, uint32_t(italic), a.fontSize, std::isnan(a.lineHeight) ? 0.f : a.lineHeight,
                      spacing, decoration, uint32_t(a.textDecorationStyle.value_or(TextDecorationStyle::Solid)),
                      rgba(a.textDecorationColor ? a.textDecorationColor : a.foregroundColor),
                      shadowX, shadowY, shadowBlur, shadow, variant});
    }
    offset = end;
  }
  const auto &a = fragments.empty() ? base : fragments.front().textAttributes;
  style.alignment = uint32_t(a.alignment.value_or(TextAlignment::Natural)) |
                    (a.baseWritingDirection == WritingDirection::RightToLeft ? 8u : 0u);
  style.font_size = a.fontSize;
  style.text_rgba = rgba(a.foregroundColor);
  style.line_height = std::isnan(a.lineHeight) ? 0 : a.lineHeight;
  return text;
}

static float minimumFontSize(const ParagraphAttributes &attrs, const AttributedString &s) {
  if (!attrs.adjustsFontSizeToFit)
    return 0.f;
  float largest = 0.f;
  auto consider = [&](float size) { if (std::isfinite(size) && size > 0) largest = std::max(largest, size); };
  consider(s.getBaseTextAttributes().fontSize);
  for (const auto &fragment : s.getFragments())
    consider(fragment.textAttributes.fontSize);
  if (largest <= 0)
    largest = 14.f;
  if (std::isfinite(attrs.minimumFontSize))
    return std::max(float(attrs.minimumFontSize), 1.f);
  const float scale = attrs.minimumFontScale;
  return std::isfinite(scale) ? std::max(scale * largest, 4.f) : 4.f;
}

TextLayoutManager::TextLayoutManager(const std::shared_ptr<const ContextContainer> &context)
    : contextContainer_(context), textMeasureCache_(kSimpleThreadSafeCacheSizeCap) {}

static auto measureParagraph(const AttributedStringBox &box, const ParagraphAttributes &attrs,
                             Float scale, const LayoutConstraints &limits, auto consume) {
  auto &s = box.getValue();
  fb_style style{};
  std::vector<fb_text_run> runs;
  std::vector<fb_placeholder> placeholders;
  auto text = textStyle(s, style, runs, &placeholders);
  if (text.size() > UINT32_MAX)
    throw std::length_error("Text exceeds ABI limit");
  fb_measure_request request{reinterpret_cast<const uint8_t *>(text.data()),
                             uint32_t(text.size()),
                             style,
                             limits.minimumSize.width,
                             limits.maximumSize.width,
                             limits.minimumSize.height,
                             limits.maximumSize.height,
                             scale, nullptr, 0,
                             uint32_t(std::max(0, attrs.maximumNumberOfLines)),
                             uint32_t(attrs.ellipsizeMode == EllipsizeMode::Clip ? 0u :
                               attrs.ellipsizeMode == EllipsizeMode::Tail ? 1u :
                               attrs.ellipsizeMode == EllipsizeMode::Middle ? 2u : 3u),
                             nullptr, 0, minimumFontSize(attrs, s)};
  request.runs = runs.data();
  request.run_count = runs.size();
  request.placeholders = placeholders.data();
  request.placeholder_count = placeholders.size();
  return consume(request);
}

TextMeasurement TextLayoutManager::measure(const AttributedStringBox &box, const ParagraphAttributes &attrs,
                                           const TextLayoutContext &layout,
                                           const LayoutConstraints &limits) const {
  return measureParagraph(box, attrs, layout.pointScaleFactor, limits, [](const fb_measure_request &request) {
    fb_measure_result result{};
    if (fb_measure(&request, &result))
      throw std::runtime_error("Text measurement failed");
    TextMeasurement measurement{.size = {result.width, result.height}};
#if defined(UNIKIT_PORTABLE)
    if (request.placeholder_count) {
      std::vector<fb_placeholder_rect> rects(request.placeholder_count);
      uint32_t count = 0;
      if (request.placeholder_count > 64 ||
          fb_measure_attachments(&request, rects.data(), uint32_t(rects.size()), &count) || count > rects.size())
        throw std::runtime_error("Text attachment measurement failed");
      measurement.attachments.reserve(count);
      for (uint32_t i = 0; i < count; ++i) {
        const auto &rect = rects[i];
        const bool clipped = !(rect.width > 0 && rect.height > 0) || rect.y >= result.height ||
                             rect.y + rect.height <= 0 || rect.x >= result.width || rect.x + rect.width <= 0;
        measurement.attachments.push_back({
            .frame = Rect{{rect.x, rect.y}, {rect.width, rect.height}},
            .isClipped = clipped,
        });
      }
    }
#endif
    return measurement;
  });
}

#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
LinesMeasurements TextLayoutManager::measureLines(const AttributedStringBox &box, const ParagraphAttributes &attrs,
                                                  const Size &size) const {
  const Size bounded{std::max(0.f, size.width), std::max(0.f, size.height)};
  return measureParagraph(box, attrs, 1, {{0.f, 0.f}, bounded}, [](const fb_measure_request &request) {
    struct Output {
      const fb_measure_request &request;
      LinesMeasurements lines;
    } output{request, {}};
    auto sink = [](void *context, const fb_text_line *lines, uint32_t count) noexcept -> int32_t {
      auto &out = *static_cast<Output *>(context);
      try {
        out.lines.reserve(count);
        for (uint32_t i = 0; i < count; ++i) {
          const auto &line = lines[i];
          if (line.start > line.end || line.end > out.request.byte_len)
            return 1;
          std::string text(reinterpret_cast<const char *>(out.request.utf8) + line.start, line.end - line.start);
          out.lines.emplace_back(std::move(text), Rect{{line.x, line.y}, {line.width, line.height}},
                                 line.descender, line.cap_height, line.ascender, line.x_height);
        }
        return 0;
      } catch (...) {
        return 1;
      }
    };
    if (fb_measure_lines(&request, &output, sink))
      throw std::runtime_error("Text line measurement failed");
    return std::move(output.lines);
  });
}
#endif

namespace {
void accessibility(const BaseViewProps &props, fb_mutation &item, std::string &bytes) {
  auto field = [&](std::string_view value, uint32_t &offset, uint32_t &size) {
    if (value.empty())
      return;
    if (value.size() > UINT32_MAX - bytes.size())
      throw std::length_error("Accessibility text exceeds ABI limit");
    offset = uint32_t(bytes.size());
    size = uint32_t(value.size());
    bytes.append(value);
  };
  field(props.role ? toString(*props.role) : props.accessibilityRole, item.role_offset, item.role_len);
  field(props.accessibilityLabel, item.label_offset, item.label_len);
  if (auto &value = props.accessibilityValue; value.text || value.now)
    field(value.text ? *value.text : std::to_string(*value.now), item.value_offset, item.value_len);
  const auto hidden = props.accessibilityElementsHidden ||
                      props.importantForAccessibility == ImportantForAccessibility::NoHideDescendants;
  item.accessibility = uint32_t(hidden) | (uint32_t(props.accessible) << 1);
  if (const auto &state = props.accessibilityState) {
    auto flag = [](std::optional<bool> value) { return value ? 1u + *value : 0u; };
    item.accessibility |= uint32_t(state->disabled) << 2 | uint32_t(state->busy) << 3 |
                          flag(state->selected) << 4 | flag(state->expanded) << 6;
    if (state->checked != AccessibilityState::None)
      item.accessibility |= (uint32_t(state->checked) + 1) << 8;
  }
}

struct Mount {
  void *ctx;
  uint64_t epoch;
  std::unordered_map<Tag, uint64_t> generations;
  uint64_t serial = 0;
  std::unordered_map<Tag, std::shared_ptr<const EventEmitter>> emitters;
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
  struct ScrollRegistration {
    ScrollViewShadowNode::ConcreteState::Shared state;
    double interval = 0;
    std::optional<double> last;
    bool active = false;
    bool pending = false;

    void update(const ShadowView &view, double milliseconds) {
      state = std::static_pointer_cast<const ScrollViewShadowNode::ConcreteState>(view.state);
      interval = milliseconds < 0 ? std::numeric_limits<double>::infinity()
                 : milliseconds > 1000. / 60 ? milliseconds / 1000. : 0.;
    }
    void dispatch(const ScrollViewEventEmitter &emitter, const ScrollEvent &event, double now) {
      pending = active && last && interval > 0 && now - *last <= interval;
      if (!pending) {
        emitter.onScroll(event);
        last = now;
      }
    }
    void boundary(const ScrollViewEventEmitter &emitter, const ScrollEvent &event, bool begin) {
      if (pending)
        emitter.onScroll(event);
      pending = false;
      active = begin;
      last.reset();
    }
  };
  std::unordered_map<Tag, ScrollRegistration> scrollStates;
  std::unordered_map<Tag, std::pair<uint64_t, std::string>> remote;
#ifdef UNIKIT_DESKTOP_COMPONENTS
  std::unordered_map<Tag, DesktopModalShadowNode::ConcreteState::Shared> modalStates;
  struct MenuRegistration {
    uint64_t changed;
    uint64_t mounted;
    std::shared_ptr<const ContextMenuProps> props;
  };
  std::unordered_map<Tag, MenuRegistration> menus;
#endif

  static void finishImage(const ImageEventEmitter &emitter, const std::string &uri, int width, int height) {
    if (width > 0 && height > 0) {
      ImageSource source;
      source.uri = uri;
      source.scale = 1;
      source.size = {float(width), float(height)};
      emitter.onLoad(source);
    } else {
      emitter.onError({.error = "Unsupported or invalid image"});
    }
    emitter.onLoadEnd();
  }

  static bool supported(const ImageSource &source) {
    if (source.uri.empty() || source.method.size() > 16 || source.body.size() > (1u << 20) ||
        source.headers.size() > 64 || source.method.find('\0') != std::string::npos ||
        source.body.find('\0') != std::string::npos)
      return false;
    size_t total = 0;
    for (const auto &[name, value] : source.headers) {
      if (name.empty() || name.size() > 256 || value.size() > 4096 || name.find('\0') != std::string::npos ||
          value.find('\0') != std::string::npos)
        return false;
      total += name.size() + value.size();
      if (total > 16384) return false;
    }
    return true;
  }

  static const ImageSource *selectedImage(const ImageProps &image, const LayoutMetrics &layout) {
    const auto &sources = image.sources;
    if (sources.empty()) return nullptr;
    if (sources.size() == 1) return &sources.front();
    const auto size = layout.getContentFrame().size;
    const auto target = size.width * size.height * layout.pointScaleFactor * layout.pointScaleFactor;
    if (!(target > 0)) return &sources.front();
    const ImageSource *best = nullptr;
    auto bestFit = std::numeric_limits<Float>::infinity();
    for (const auto &source : sources) {
      const auto scale = source.scale == 0 ? layout.pointScaleFactor : source.scale;
      const auto area = source.size.width * source.size.height * scale * scale;
      const auto fit = std::abs(1 - area / target);
      if (fit < bestFit) {
        bestFit = fit;
        best = &source;
      }
    }
    return best ? best : &sources.front();
  }
#endif

#if !defined(UNIKIT_PORTABLE) && !defined(UNIKIT_SKIA)
  std::vector<std::weak_ptr<const EventEmitter>> observed;
#endif
  void apply(const MountingTransaction &transaction, void *frameContext = nullptr) {
    std::vector<fb_mutation> items;
    std::vector<size_t> imageUpdates;
    std::string bytes;
    auto append = [&](fb_mutation &item, std::string_view text) {
      if (text.size() > UINT32_MAX - bytes.size())
        throw std::length_error("Batch text exceeds ABI limit");
      item.text_offset = static_cast<uint32_t>(bytes.size());
      item.text_len = static_cast<uint32_t>(text.size());
      bytes.append(text);
    };
    if (transaction.getMutations().size() > UINT32_MAX)
      throw std::length_error("Too many mutations");
    items.reserve(transaction.getMutations().size());
    for (const auto &change : transaction.getMutations()) {
      using M = ShadowViewMutation;
      const auto &view = change.type == M::Remove || change.type == M::Delete ? change.oldChildShadowView
                                                                              : change.newChildShadowView;
      if (view.tag == 1 && change.type == M::Update && view.componentHandle == RootShadowNode::Handle()) {
        auto frame = view.layoutMetrics.frame;
        items.push_back({.op = uint32_t(M::Update),
                         .kind = 3,
                         .tag = 1,
                         .generation = epoch,
                         .layout = {frame.origin.x, frame.origin.y, frame.size.width, frame.size.height,
                                    view.layoutMetrics.pointScaleFactor}});
        continue;
      }
      if (change.type == M::Create && !generations.emplace(view.tag, ++serial).second)
        throw std::runtime_error("Duplicate tag");
      fb_mutation item{.op = uint32_t(change.type),
                       .tag = view.tag,
                       .parent = change.parentTag,
                       .index = change.index,
                       .generation = generations.at(view.tag)};
      if (view.componentHandle == ViewShadowNode::Handle())
        item.kind = 1;
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
      else if (isDesktopGestureComponent(view.componentHandle))
        item.kind = 1;
#endif
#if defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
      else if (view.componentHandle == DesktopStack::Handle() || view.componentHandle == DesktopContent::Handle())
        item.kind = 1;
      else if (view.componentHandle == DesktopStackHeader::Handle()) {
        item.kind = 1;
        item.screen_hidden = true;
      }
#endif
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
      else if (view.componentHandle == DesktopScreen::Handle())
        item.kind = 8;
      else if (view.componentHandle == DesktopRefresh::Handle())
        item.kind = 14;
      else if (view.componentHandle == DesktopNavigation::Handle() ||
               view.componentHandle == DesktopScreenContainer::Handle())
        item.kind = 1;
      else if (view.componentHandle == DesktopSpinner::Handle())
        item.kind = 7;
      else if (auto kind = desktopSvgKind(view.componentHandle))
        item.kind = kind;
#endif
#ifdef UNIKIT_DESKTOP_COMPONENTS
      else if (view.componentHandle == DesktopDrop::Handle())
        item.kind = 11;
      else if (view.componentHandle == DesktopModalShadowNode::Handle())
        item.kind = 9;
      else if (view.componentHandle == DesktopContextMenu::Handle())
        item.kind = 10;
#endif
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
      else if (view.componentHandle == SelectableParagraphShadowNode::Handle())
        item.kind = 2;
      else if (view.componentHandle == ScrollContentViewShadowNode::Handle() ||
               view.componentHandle == DesktopSafeView::Handle() ||
               view.componentHandle == DesktopSystemSafeView::Handle() ||
               view.componentHandle == DesktopProvider::Handle())
        item.kind = 1;
      else if (view.componentHandle == TextInputShadowNode::Handle())
        item.kind = 6;
      else if (view.componentHandle == DesktopImage::Handle())
        item.kind = 4;
      else if (view.componentHandle == ScrollViewShadowNode::Handle())
        item.kind = 5;
#endif
      else if (view.componentHandle == ParagraphShadowNode::Handle())
        item.kind = 2;
      else
        throw std::runtime_error(view.componentName);
      if (change.type == M::Create || change.type == M::Update) {
#if !defined(UNIKIT_PORTABLE) && !defined(UNIKIT_SKIA)
        if (change.type == M::Create)
          observed.emplace_back(view.eventEmitter);
#endif
        emitters[view.tag] = view.eventEmitter;
        auto &l = view.layoutMetrics;
        item.layout = {l.frame.origin.x, l.frame.origin.y, l.frame.size.width, l.frame.size.height,
                       l.pointScaleFactor};
        auto &props = static_cast<const BaseViewProps &>(*view.props);
        item.style.background_rgba = rgba(props.backgroundColor);
        item.opacity = std::clamp(props.opacity, 0.f, 1.f);
        const auto matrix = props.resolveTransform(l).matrix;
        item.affine[0] = matrix[0];
        item.affine[1] = matrix[1];
        item.affine[2] = matrix[4];
        item.affine[3] = matrix[5];
        item.affine[4] = matrix[12];
        item.affine[5] = matrix[13];
        item.style.clip = props.getClipsContentToBounds() || !props.filter.empty();
        if (!props.filter.empty() && item.kind != 13) {
          if (props.filter.size() > 32 || bytes.size() + sizeof(fb_filter) * props.filter.size() > 16 * 1024 * 1024)
            throw std::length_error("View filter budget exceeded");
          item.filter_offset = bytes.size();
          item.filter_count = props.filter.size();
          for (const auto &filter : props.filter) {
            fb_filter pass{.kind = uint32_t(filter.type)};
            if (const auto *drop = std::get_if<DropShadowParams>(&filter.parameters)) {
              pass.x = std::clamp(drop->offsetX, -1e6f, 1e6f);
              pass.y = std::clamp(drop->offsetY, -1e6f, 1e6f);
              pass.value = std::clamp(drop->standardDeviation, 0.f, 256.f);
              pass.rgba = drop->color ? rgba(drop->color) : 0x000000ff;
            } else {
              const Float value = std::get<Float>(filter.parameters);
              pass.value = filter.type == FilterType::HueRotate ? std::fmod(value, 360.f) :
                  std::clamp(value, 0.f, filter.type == FilterType::Blur ? 256.f : 1e6f);
            }
            bytes.append(reinterpret_cast<const char *>(&pass), sizeof(pass));
          }
        }
        item.pointer_events = static_cast<uint32_t>(props.pointerEvents);
        item.cursor = static_cast<uint32_t>(props.cursor);
        if (props.zIndex) {
          item.z_index = *props.zIndex;
          item.view_flags |= 1u;
        }
        if (props.accessibilityViewIsModal)
          item.view_flags |= 2u;
        if (props.isolation == Isolation::Isolate)
          item.view_flags |= 32u;
        item.mix_blend_mode = static_cast<uint32_t>(props.mixBlendMode);
        if (props.accessibilityLiveRegion == AccessibilityLiveRegion::Polite)
          item.view_flags |= 4u;
        else if (props.accessibilityLiveRegion == AccessibilityLiveRegion::Assertive)
          item.view_flags |= 8u;
        auto clampSlop = [](Float v) { return std::isfinite(v) && v > 0 ? std::min(float(v), 65536.f) : 0.f; };
        item.hit_slop[0] = clampSlop(props.hitSlop.top);
        item.hit_slop[1] = clampSlop(props.hitSlop.right);
        item.hit_slop[2] = clampSlop(props.hitSlop.bottom);
        item.hit_slop[3] = clampSlop(props.hitSlop.left);
        if (std::isfinite(props.outlineWidth) && props.outlineWidth > 0) {
          item.outline_width = std::min(float(props.outlineWidth), 65536.f);
          item.outline_offset = std::isfinite(props.outlineOffset) ? std::clamp(float(props.outlineOffset), -65536.f, 65536.f) : 0.f;
          item.outline_color = props.outlineColor ? rgba(props.outlineColor) : 0x000000ff;
          item.outline_style = static_cast<uint32_t>(props.outlineStyle);
        }
        accessibility(props, item, bytes);
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
        auto payload = [&](uint32_t &offset, uint32_t &length, auto write) {
          const size_t start = bytes.size();
          write();
          if (bytes.size() > 16 * 1024 * 1024)
            throw std::length_error("Mount payload exceeds 16 MiB");
          if (bytes.size() != start) {
            offset = start;
            length = bytes.size() - start;
          }
        };
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_SKIA)
        if (item.kind == 12 || item.kind == 13)
          payload(item.svg_offset, item.svg_len, [&] { appendDesktopSvg(view, bytes); });
#endif
        if (item.kind != 13 && item.kind != 14)
          payload(item.effects_offset, item.effects_len, [&] { appendDesktopEffects(props, l, bytes); });
        if (view.componentHandle == ViewShadowNode::Handle() || item.kind == 5 || item.kind == 6) {
          if constexpr (requires(const ViewProps &v) { v.focusable; }) {
            const auto &platform = static_cast<const ViewProps &>(props);
            item.tab_stop = platform.focusable && !(props.accessibilityState && props.accessibilityState->disabled);
          }
        }
#endif
        const auto borders = props.resolveBorderMetrics(l);
        auto edge = [&](size_t i, float width, SharedColor color, BorderStyle style) {
          if (width > 0) {
            item.border_styles[i] = uint8_t(style);
            item.border_widths[i] = width;
            item.border_colors[i] = color ? rgba(color) : 0x000000ff;
          }
        };
        const auto &w = borders.borderWidths;
        const auto &c = borders.borderColors;
        const auto &bs = borders.borderStyles;
        edge(0, w.top, c.top, bs.top);
        edge(1, w.right, c.right, bs.right);
        edge(2, w.bottom, c.bottom, bs.bottom);
        edge(3, w.left, c.left, bs.left);
        const auto &radii = borders.borderRadii;
        item.vertical_radii[0] = radii.topLeft.vertical;
        item.vertical_radii[1] = radii.topRight.vertical;
        item.vertical_radii[2] = radii.bottomRight.vertical;
        item.vertical_radii[3] = radii.bottomLeft.vertical;
        item.top_right = radii.topRight.horizontal;
        item.bottom_right = radii.bottomRight.horizontal;
        item.bottom_left = radii.bottomLeft.horizontal;
        item.style.radius = radii.topLeft.horizontal;
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
        if (item.kind == 14) {
          const auto &refresh = static_cast<const RefreshProps &>(*view.props);
          item.overlay_flags = refresh.refreshing;
          item.indicator_rgba = refresh.tintColor ? rgba(refresh.tintColor) : 0x2670f0ff;
          item.style.content_y = refresh.progressViewOffset;
        }
#endif
#ifdef UNIKIT_DESKTOP_COMPONENTS
        if (item.kind == 11)
          item.overlay_flags = static_cast<const DropProps &>(*view.props).acceptsFiles();
        if (item.kind == 9) {
          auto &modal = static_cast<const DesktopModalProps &>(*view.props);
          item.overlay_flags = uint32_t(modal.visible) | uint32_t(modal.transparent) << 1;
          modalStates[view.tag] = std::static_pointer_cast<const DesktopModalShadowNode::ConcreteState>(view.state);
        }
        if (item.kind == 10) {
          auto menu = std::static_pointer_cast<const ContextMenuProps>(view.props);
          auto &registration = menus[view.tag];
          registration.mounted = uint64_t(transaction.getNumber());
          const auto &previous = registration.props;
          if (!previous || previous->disabled != menu->disabled || previous->actions != menu->actions)
            registration.changed = registration.mounted;
          registration.props = menu;
          item.overlay_flags = !menu->disabled;
          item.actions_offset = bytes.size();
          for (const auto &action : menu->actions.roots)
            action.append(bytes);
          item.actions_len = bytes.size() - item.actions_offset;
        }
#endif
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
        if (item.kind == 8) {
          const auto active = static_cast<const ScreenProps &>(*view.props).activityState;
          if (active != 0 && active != 1 && active != 2)
            throw std::runtime_error("Invalid native screen activity state");
          item.screen_hidden = active == 0;
          if (std::getenv("FB_TRACE_MOUNT"))
            std::fprintf(stderr, "Screen tag=%d activity=%g opacity=%g\n", view.tag, active, item.opacity);
        }
        if (item.kind == 7) {
          const auto &spinner = static_cast<const SpinnerProps &>(*view.props);
          item.style.text_rgba = spinner.animating ? rgba(spinner.color) : 0;
        }
#endif
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
        if (item.kind == 6) {
          const auto &input = static_cast<const TextInputProps &>(*view.props);
          if (input.text.size() > FB_MAX_INPUT_BYTES)
            throw std::length_error("TextInput exceeds 1 MiB");
          const auto submit = input.getNonDefaultSubmitBehavior();
          item.input_flags = uint32_t(input.multiline && !input.traits.secureTextEntry) |
                             (uint32_t(input.traits.secureTextEntry) << 1) |
                             (uint32_t(submit == SubmitBehavior::Submit) << 2) |
                             (uint32_t(submit == SubmitBehavior::BlurAndSubmit) << 3);
          const auto attr = input.getEffectiveTextAttributes(1);
          item.style.font_size = attr.fontSize;
          item.style.text_rgba = rgba(attr.foregroundColor);
          item.style.line_height = std::isnan(attr.lineHeight) ? 0.f : attr.lineHeight;
          item.style.alignment = uint32_t(attr.alignment.value_or(TextAlignment::Natural)) |
                                 (attr.baseWritingDirection == WritingDirection::RightToLeft ? 8u : 0u);
          item.style.content_width = std::max(0.f, l.getContentFrame().size.width);
          item.content_height = std::max(0.f, l.getContentFrame().size.height);
          item.style.content_x = l.contentInsets.left;
          item.style.content_y = l.contentInsets.top;
          item.event_count = input.mostRecentEventCount;
          item.input_limit = input.editable && !input.readOnly ? std::max(0, input.maxLength) : 0;
          if (input.autoFocus && item.input_limit > 0) item.view_flags |= 16u;
          item.placeholder_rgba = rgba(input.placeholderTextColor);
          append(item, input.placeholder);
          item.placeholder_offset = item.text_offset;
          item.placeholder_len = item.text_len;
          if (change.type == M::Update &&
              static_cast<const TextInputProps &>(*change.oldChildShadowView.props).text == input.text) {
            item.input_flags |= 16;
            append(item, {});
          } else {
            append(item, input.text);
          }
          const auto weightVal = uint32_t(attr.fontWeight.value_or(FontWeight::Regular));
          item.input_bold = weightVal >= uint32_t(FontWeight::Weight600) ? 1u : 0u;
          item.input_weight = weightVal;
          item.input_italic = attr.fontStyle == FontStyle::Italic || attr.fontStyle == FontStyle::Oblique ? 1u : 0u;
          item.input_letter_spacing = std::isnan(attr.letterSpacing) ? 0.f : attr.letterSpacing;
          item.input_font_id = attr.fontFamily.empty() || attr.fontFamily.size() > UINT32_MAX ? 0u :
              fb_font_id(reinterpret_cast<const uint8_t *>(attr.fontFamily.data()), attr.fontFamily.size());
        }
        if (item.kind == 5) {
          const auto &scroll = static_cast<const ScrollViewProps &>(*view.props);
          item.horizontal = scroll.horizontal;
          item.disable_interval_momentum = scroll.disableIntervalMomentum;
          if (const auto &anchor = scroll.maintainVisibleContentPosition) {
            item.anchor_from = uint32_t(std::max(0, anchor->minIndexForVisible)) + 1;
            if (auto threshold = anchor->autoscrollToTopThreshold; threshold && *threshold >= 0)
              item.autoscroll_threshold = uint32_t(*threshold) + 1;
          }
          item.initial_offset = scroll.horizontal ? scroll.contentOffset.x : scroll.contentOffset.y;
          item.scroll_disabled = !scroll.scrollEnabled;
          if (!scroll.snapToOffsets.empty()) {
            if (scroll.snapToOffsets.size() > (UINT32_MAX - bytes.size()) / sizeof(float))
              throw std::length_error("Scroll offsets exceed batch capacity");
            item.snap_mode = 5;
            item.free_edges = (!scroll.snapToStart ? 1u : 0u) | (!scroll.snapToEnd ? 2u : 0u);
            item.snap_offset = static_cast<uint32_t>(bytes.size());
            item.snap_count = static_cast<uint32_t>(scroll.snapToOffsets.size());
            for (float offset : scroll.snapToOffsets)
              bytes.append(reinterpret_cast<const char *>(&offset), sizeof(offset));
          } else {
            if (scroll.snapToInterval > 0) {
              item.snap_interval = scroll.snapToInterval;
              item.snap_mode = scroll.snapToAlignment == ScrollViewSnapToAlignment::Center ? 2 :
                               scroll.snapToAlignment == ScrollViewSnapToAlignment::End ? 3 : 1;
            } else if (scroll.pagingEnabled) {
              item.snap_mode = 4;
            }
          }
          if (scroll.horizontal ? scroll.showsHorizontalScrollIndicator : scroll.showsVerticalScrollIndicator)
            item.indicator_rgba = scroll.indicatorStyle == ScrollViewIndicatorStyle::White ? 0xffffffad : 0x00000088;
          scrollStates[view.tag].update(view, scroll.scrollEventThrottle);
        }
        if (item.kind == 4) {
          const auto &image = static_cast<const ImageProps &>(*view.props);
          const auto *source = selectedImage(image, l);
          const auto &fallback = image.defaultSource.uri.empty() ? image.loadingIndicatorSource.uri : image.defaultSource.uri;
          if (change.type == M::Update) {
            const auto &old = static_cast<const ImageProps &>(*change.oldChildShadowView.props);
            const auto *previous = selectedImage(old, change.oldChildShadowView.layoutMetrics);
            const auto &oldFallback = old.defaultSource.uri.empty() ? old.loadingIndicatorSource.uri : old.defaultSource.uri;
            item.keep_image = previous && source && previous->uri == source->uri &&
                              previous->headers == source->headers && previous->body == source->body &&
                              previous->method == source->method && supported(*previous) == supported(*source) &&
                              oldFallback == fallback;
          }
          if (!item.keep_image) {
            remote.erase(view.tag);
            imageUpdates.push_back(items.size());
          }
          item.image_mode = static_cast<uint32_t>(image.resizeMode);
          item.image_scale = source && source->scale > 0 ? source->scale : 1;
          item.image_blur = std::isfinite(image.blurRadius) && image.blurRadius > 0 ? std::min(float(image.blurRadius), 256.f) : 0.f;
          item.image_fade_ms = image.fadeDuration && std::isfinite(*image.fadeDuration) && *image.fadeDuration > 0
              ? std::min(float(*image.fadeDuration), 60000.f) : 0.f;
          auto capValue = [](float value) {
            return std::isfinite(value) && value > 0 ? std::min(value, 65536.f) : 0.f;
          };
          item.cap_insets[0] = capValue(image.capInsets.top);
          item.cap_insets[1] = capValue(image.capInsets.left);
          item.cap_insets[2] = capValue(image.capInsets.bottom);
          item.cap_insets[3] = capValue(image.capInsets.right);
          if (image.tintColor) {
            item.image_tinted = 1;
            item.style.text_rgba = rgba(*image.tintColor);
          }
          auto appendImage = [&](std::string_view value, uint32_t &offset, uint32_t &length) {
            if (value.empty()) return;
            if (value.size() > UINT32_MAX || bytes.size() + value.size() > 16 * 1024 * 1024)
              throw std::length_error("Image payload exceeds 16 MiB");
            offset = uint32_t(bytes.size());
            length = uint32_t(value.size());
            bytes.append(value);
          };
          appendImage(fallback, item.image_fallback_offset, item.image_fallback_len);
          if (source && supported(*source)) {
            appendImage(source->method, item.image_method_offset, item.image_method_len);
            appendImage(source->body, item.image_body_offset, item.image_body_len);
            if (!source->headers.empty()) {
              if (bytes.size() + 4 > 16 * 1024 * 1024)
                throw std::length_error("Image payload exceeds 16 MiB");
              const size_t start = bytes.size();
              const uint32_t count = uint32_t(source->headers.size());
              bytes.append(reinterpret_cast<const char *>(&count), sizeof count);
              for (const auto &[name, value] : source->headers) {
                const uint32_t sizes[2] = {uint32_t(name.size()), uint32_t(value.size())};
                if (bytes.size() + sizeof sizes + name.size() + value.size() > 16 * 1024 * 1024)
                  throw std::length_error("Image payload exceeds 16 MiB");
                bytes.append(reinterpret_cast<const char *>(sizes), sizeof sizes);
                bytes.append(name);
                bytes.append(value);
              }
              item.image_headers_offset = start;
              item.image_headers_len = bytes.size() - start;
            }
          }
        }
#endif
        if (item.kind == 2) {
          item.selectable = static_cast<const ParagraphProps &>(props).isSelectable;
          auto &data = static_cast<const ParagraphShadowNode::ConcreteState &>(*view.state).getData();
          item.max_lines = std::max(0, data.paragraphAttributes.maximumNumberOfLines);
          const auto mode = data.paragraphAttributes.ellipsizeMode;
          item.tail_ellipsis = mode == EllipsizeMode::Clip ? 0u :
                               mode == EllipsizeMode::Tail ? 1u :
                               mode == EllipsizeMode::Middle ? 2u : 3u;
          std::vector<fb_placeholder> placeholders;
          std::vector<fb_text_run> runs;
          item.minimum_font_size = minimumFontSize(data.paragraphAttributes, data.attributedString);
          auto text = textStyle(data.attributedString, item.style, runs, &placeholders);
          if (!runs.empty()) {
            if (runs.size() > (UINT32_MAX - bytes.size()) / sizeof(fb_text_run))
              throw std::length_error("Text runs exceed ABI limit");
            item.run_offset = bytes.size();
            item.run_count = runs.size();
            bytes.append(reinterpret_cast<const char *>(runs.data()), runs.size() * sizeof(fb_text_run));
          }
          if (!placeholders.empty()) {
            if (placeholders.size() > 64 ||
                placeholders.size() > (UINT32_MAX - bytes.size()) / sizeof(fb_placeholder))
              throw std::length_error("Text attachments exceed ABI limit");
            item.attachment_offset = bytes.size();
            item.attachment_count = placeholders.size();
            bytes.append(reinterpret_cast<const char *>(placeholders.data()), placeholders.size() * sizeof(fb_placeholder));
          }
          const auto content = l.getContentFrame();
          item.style.content_x = content.origin.x;
          item.style.content_y = content.origin.y;
          item.style.content_width = std::max(0.f, content.size.width);
          item.content_height = std::max(0.f, content.size.height);
          append(item, text);
        }
      }
      items.push_back(item);
      if (change.type == M::Delete) {
        generations.erase(view.tag);
        emitters.erase(view.tag);
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
        scrollStates.erase(view.tag);
        remote.erase(view.tag);
#endif
#ifdef UNIKIT_DESKTOP_COMPONENTS
        modalStates.erase(view.tag);
        menus.erase(view.tag);
#endif
      }
    }
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
    std::unordered_map<std::string_view, uint32_t> offsets;
    for (auto index : imageUpdates) {
      const auto &view = transaction.getMutations()[index].newChildShadowView;
      const auto &image = static_cast<const ImageProps &>(*view.props);
      const auto *source = selectedImage(image, view.layoutMetrics);
      if (!source || source->uri.empty() || !supported(*source))
        continue;
      const auto &uri = source->uri;
      auto &item = items[index];
      if (auto found = offsets.find(uri); found != offsets.end()) {
        item.text_offset = found->second;
        item.text_len = uint32_t(uri.size());
      } else if (bytes.size() + uri.size() <= 16 * 1024 * 1024) {
        offsets.emplace(uri, uint32_t(bytes.size()));
        append(item, uri);
      }
    }
#endif
    std::vector<fb_image_result> results(imageUpdates.size());
    fb_batch batch{24,
                   sizeof(fb_batch),
                   transaction.getSurfaceId(),
                   1,
                   epoch,
                   uint64_t(transaction.getNumber()),
                   items.data(),
                   uint32_t(items.size()),
                   reinterpret_cast<const uint8_t *>(bytes.data()),
                   uint32_t(bytes.size()),
                   uint32_t(results.size()),
                   results.data()};
    if (fb_mount(frameContext ? frameContext : ctx, &batch))
      throw std::runtime_error("Rust rejected mounting transaction");
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
    for (size_t i = 0; i < results.size(); ++i) {
      const auto &change = transaction.getMutations()[imageUpdates[i]];
      const auto &view = change.newChildShadowView;
      const auto &image = static_cast<const ImageProps &>(*view.props);
      const auto *source = selectedImage(image, view.layoutMetrics);
      const auto [width, height] = results[i];
      if (width == -1 || !source || (image.sources.size() == 1 && source->uri.empty()))
        continue;
      auto emitter = std::static_pointer_cast<const ImageEventEmitter>(view.eventEmitter);
      emitter->onLoadStart();
      if (width == -2 && height == -2)
        remote[view.tag] = {batch.transaction, source->uri};
      else
        finishImage(*emitter, source->uri, width, height);
    }
#endif
  }
};

class Probe final : public ShadowTreeDelegate {
  mutable Mount mount;
  mutable std::exception_ptr error;
  std::shared_ptr<ContextContainer> context = std::make_shared<ContextContainer>();
  ComponentDescriptorParameters params{.contextContainer = context};
  ViewComponentDescriptor view{params};
  ParagraphComponentDescriptor paragraph{params};
  RawTextComponentDescriptor raw{params};
  ShadowTree tree{1, {.minimumSize = {800, 600}, .maximumSize = {800, 600}}, {}, *this, *context};

  RootShadowNode::Unshared shadowTreeWillCommit(const ShadowTree &, const RootShadowNode::Shared &,
                                                const RootShadowNode::Unshared &root,
                                                const ShadowTreeCommitOptions &) const override {
    return root;
  }
  void shadowTreeDidFinishTransaction(std::shared_ptr<const MountingCoordinator> coordinator,
                                      bool) const override {
    try {
      if (auto transaction = coordinator->pullTransaction())
        mount.apply(*transaction);
    } catch (...) {
      error = std::current_exception();
    }
  }
  void shadowTreeDidFinishReactCommit(const ShadowTree &) const override {
    throw std::logic_error("Unexpected React commit in native layout probe");
  }
  auto node(const ComponentDescriptor &d, Tag tag, folly::dynamic values) {
    auto family = d.createFamily({tag, 1, nullptr});
    auto props = d.cloneProps({1, *context}, nullptr, RawProps(std::move(values)));
    auto state = d.createInitialState(props, family);
    return d.createShadowNode({.props = props, .state = state}, family);
  }
  using Children = std::vector<std::shared_ptr<const ShadowNode>>;
  void commit(const Children &children) {
    tree.commit(
        [&](const RootShadowNode &old) {
          return std::make_shared<RootShadowNode>(
              old, ShadowNodeFragment{.children = std::make_shared<const Children>(children)});
        },
        {});
    if (error)
      std::rethrow_exception(error);
  }

public:
  Probe(void *ctx, uint64_t epoch) : mount{ctx, epoch} {}
  void run() {
    Children children;
    for (int i = 0; i < 100; i++) {
      int tag = 2 + i * 3;
      auto cell = node(view, tag,
                       folly::dynamic::object("position", "absolute")("left", 4 + i % 10 * 80)(
                           "top", 4 + i / 10 * 60)("width", 72)("height", 52)("borderRadius", 10)(
                           "overflow", "hidden")("backgroundColor", int32_t(0xff23486b)));
      auto text = node(paragraph, tag + 1,
                       folly::dynamic::object("fontSize", 15)("color", int32_t(0xffffffff))("width", 68)(
                           "marginLeft", 6)("marginTop", 6));
      auto content = node(raw, tag + 2, folly::dynamic::object("text", "Fabric item " + std::to_string(i)));
      paragraph.appendChild(text, content);
      view.appendChild(cell, text);
      children.push_back(cell);
    }
    commit(children);
    std::swap(children[0], children[1]);
    auto props = view.cloneProps({1, *context}, children[0]->getProps(),
                                 RawProps(folly::dynamic::object("backgroundColor", int32_t(0xff007f61))));
    children[0] = view.cloneShadowNode(*children[0], {.props = props});
    commit(children);
    commit({});
    if (!mount.generations.empty() || !mount.emitters.empty())
      throw std::runtime_error("Retained mount tags");
  }
};
} // namespace

MountSink makeMount(void *ctx, uint64_t epoch) {
  auto mount = std::make_shared<Mount>(Mount{ctx, epoch});
  return {
      [mount](const MountingTransaction &tx) { mount->apply(tx); },
      [mount](const MountingTransaction &tx, void *frameContext) { mount->apply(tx, frameContext); },
      [mount](const fb_input &input) {
        if (input.surface != 1 || input.epoch != mount->epoch || !mount->generations.contains(input.tag) ||
            mount->generations.at(input.tag) != input.generation)
          return false;
        if (input.phase == FB_GESTURE_MOVE)
          return true;
        if (input.phase >= 4 && input.phase <= 6) {
          const char *name = input.phase == 4 ? "focus" : input.phase == 5 ? "blur" : "click";
          mount->emitters.at(input.tag)->dispatchEvent(name, folly::dynamic::object("target", input.tag));
          return true;
        }
        auto emitter = std::dynamic_pointer_cast<const TouchEventEmitter>(mount->emitters.at(input.tag));
        if (!emitter)
          throw std::runtime_error("Expected touch emitter");
        if (input.phase >= 7) {
          PointerEvent event{};
          event.pointerId = 0;
          event.shiftKey = input.pointer_flags & 1;
          event.ctrlKey = input.pointer_flags & 2;
          event.altKey = input.pointer_flags & 4;
          event.metaKey = input.pointer_flags & 8;
          event.buttons = (input.pointer_flags >> 4) & 1;
          event.pressure = event.buttons ? 0.5f : 0.f;
          event.pointerType = "mouse";
          event.isPrimary = true;
          event.button = input.phase >= 9 ? 0 : -1;
          event.width = event.height = 1;
          event.clientPoint = event.screenPoint = {input.surface_x, input.surface_y};
          event.offsetPoint = {input.local_x, input.local_y};
          event.timeStamp = HighResTimeStamp::now();
          switch (input.phase) {
          case 7: emitter->onPointerMove(std::move(event)); break;
          case 8: emitter->onPointerLeave(std::move(event)); break;
          case 9: emitter->onPointerDown(std::move(event)); break;
          case 10: emitter->onPointerUp(std::move(event)); break;
          case 11: emitter->onPointerCancel(std::move(event)); break;
          }
          return true;
        }
        Touch touch{};
        touch.target = input.tag;
        touch.pagePoint = touch.screenPoint = {input.surface_x, input.surface_y};
        touch.offsetPoint = {input.local_x, input.local_y};
        touch.timeStamp = HighResTimeStamp::fromDOMHighResTimeStamp(input.time_ns / 1e6);
        TouchEvent event{};
        event.changedTouches.insert(touch);
        if (input.phase == 1) {
          event.touches.insert(touch);
          event.targetTouches.insert(touch);
          emitter->onTouchStart(event);
        } else if (input.phase == 2)
          emitter->onTouchEnd(event);
        else
          emitter->onTouchCancel(event);
        return true;
      },
#if defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
      {}
#else
      [mount]() -> size_t {
        if (!mount->generations.empty() || !mount->emitters.empty())
          throw std::runtime_error("Mount not drained");
        return std::count_if(mount->observed.begin(), mount->observed.end(),
                             [](auto &ref) { return !ref.expired(); });
      }
#endif
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
      ,
      [mount](const fb_scroll &s) -> std::optional<ScrollEvent> {
        if (s.epoch != mount->epoch || !mount->generations.contains(s.tag) ||
            mount->generations.at(s.tag) != s.generation)
          return std::nullopt;
        auto emitter = std::dynamic_pointer_cast<const ScrollViewEventEmitter>(mount->emitters.at(s.tag));
        if (!emitter)
          throw std::runtime_error("Expected ScrollView emitter");
        auto &registration = mount->scrollStates.at(s.tag);
        auto state = registration.state;
        if (!state)
          throw std::runtime_error("Missing ScrollView state");
        Point offset{s.x, s.y};
        state->updateState([offset](const ScrollViewState &previous) -> StateData::Shared {
          if (previous.contentOffset == offset)
            return nullptr;
          auto next = std::make_shared<ScrollViewState>(previous);
          next->contentOffset = offset;
          return next;
        });
        ScrollEvent event{};
        event.contentOffset = offset;
        event.contentSize = {s.content_width, s.content_height};
        event.containerSize = {s.width, s.height};
        event.zoomScale = 1;
        double now = std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
        event.timestamp = now;
        if (s.phase == 0) {
          registration.dispatch(*emitter, event, now);
          return event;
        }
        registration.boundary(*emitter, event, s.phase == 1 || s.phase == 3);
        switch (s.phase) {
        case 1: emitter->onScrollBeginDrag(event); break;
        case 2: emitter->onScrollEndDrag(scrollEndDrag(event, s)); break;
        case 3: emitter->onMomentumScrollBegin(event); break;
        case 4: emitter->onMomentumScrollEnd(event); break;
        default: throw std::runtime_error("Invalid scroll phase");
        }
        return event;
      },
      [mount](const DesktopCommands::Entry &entry, const std::shared_ptr<const EventEmitter> &emitter) {
        if (const auto *focus = std::get_if<DesktopCommands::Focus>(&entry.command)) {
#if defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
          auto it = mount->emitters.find(focus->tag);
          if (it != mount->emitters.end() && it->second == emitter &&
              std::dynamic_pointer_cast<const TextInputEventEmitter>(emitter))
            portableFocus(mount->ctx, focus->tag, focus->active);
#endif
          return;
        }
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA)
        if (const auto *refresh = std::get_if<DesktopCommands::Refresh>(&entry.command)) {
          auto it = mount->emitters.find(refresh->tag);
          if (it == mount->emitters.end() || it->second != emitter ||
              !std::dynamic_pointer_cast<const RefreshEmitter>(emitter))
            return;
          if (fb_set_refreshing(mount->ctx, mount->epoch, mount->generations.at(refresh->tag),
                                refresh->tag, refresh->refreshing))
            throw std::runtime_error("Refresh command delivery failed");
          return;
        }
#endif
        if (const auto *text = std::get_if<DesktopCommands::Text>(&entry.command)) {
          auto it = mount->emitters.find(text->tag);
          if (it == mount->emitters.end() || it->second != emitter ||
              !std::dynamic_pointer_cast<const TextInputEventEmitter>(emitter))
            return;
          if (fb_set_text(mount->ctx, mount->epoch, mount->generations.at(text->tag), text->tag,
                          text->count, text->start, text->end,
                          text->value ? reinterpret_cast<const uint8_t *>(text->value->data()) : nullptr,
                          text->value ? text->value->size() : 0))
            throw std::runtime_error("Text command delivery failed");
          return;
        }
#if defined(UNIKIT_DESKTOP_COMPONENTS) || defined(UNIKIT_CLAY) || defined(UNIKIT_SKIA)
        if (!std::holds_alternative<fb_scroll_command>(entry.command)) return;
        auto command = std::get<fb_scroll_command>(entry.command);
        if (!mount->scrollStates.contains(command.tag) || mount->emitters.at(command.tag) != emitter)
          return;
        command.epoch = mount->epoch;
        command.generation = mount->generations.at(command.tag);
        if (fb_scroll_to(mount->ctx, &command))
          throw std::runtime_error("Scroll command delivery failed");
#endif
      },
      [mount](const fb_input &input, const std::string &text, int32_t count, int32_t start, int32_t end) {
        if (input.epoch != mount->epoch || !mount->generations.contains(input.tag) ||
            mount->generations.at(input.tag) != input.generation)
          return;
        auto emitter = std::dynamic_pointer_cast<const TextInputEventEmitter>(mount->emitters.at(input.tag));
        if (!emitter)
          throw std::runtime_error("Expected TextInput emitter");
        if (input.phase == 6) {
          emitter->onKeyPress({text, count});
          return;
        }
        TextInputEventEmitter::Metrics metrics{};
        metrics.target = input.tag;
        metrics.text = text;
        metrics.eventCount = count;
        metrics.selectionRange.location = start;
        metrics.selectionRange.length = end - start;
        switch (input.phase) {
        case 1:
          emitter->onFocus(metrics);
          break;
        case 2:
          emitter->onChange(metrics);
          [[fallthrough]];
        case 5:
          emitter->onSelectionChange(metrics);
          break;
        case 3:
          emitter->onSubmitEditing(metrics);
          break;
        case 4:
          emitter->onEndEditing(metrics);
          emitter->onBlur(metrics);
          break;
        }
      },
      [mount](const fb_image_ready &image) {
        auto it = mount->remote.find(image.tag);
        if (mount->epoch != image.epoch || it == mount->remote.end() ||
            it->second.first != image.transaction || mount->generations.at(image.tag) != image.generation)
          return;
        auto emitter = std::static_pointer_cast<const ImageEventEmitter>(mount->emitters.at(image.tag));
        Mount::finishImage(*emitter, it->second.second, image.width, image.height);
        mount->remote.erase(it);
      },
#if !defined(UNIKIT_DESKTOP_COMPONENTS) && (defined(UNIKIT_PORTABLE) || defined(UNIKIT_SKIA))
      [mount](const fb_input &event, int32_t, const std::string &) {
        if (mount->epoch != event.epoch || !mount->generations.contains(event.tag) ||
            mount->generations.at(event.tag) != event.generation)
          return;
        if (event.phase == 10) {
          if (auto refresh = std::dynamic_pointer_cast<const RefreshEmitter>(mount->emitters.at(event.tag)))
            refresh->onRefresh();
        }
      },
      {}
#endif
#endif
#ifdef UNIKIT_DESKTOP_COMPONENTS
      [mount](const fb_input &event, int32_t index, const std::string &data) {
        if (mount->epoch != event.epoch || !mount->generations.contains(event.tag) ||
            mount->generations.at(event.tag) != event.generation)
          return;
        auto emitter = mount->emitters.at(event.tag);
        if (event.phase == 10) {
          if (auto refresh = std::dynamic_pointer_cast<const RefreshEmitter>(emitter))
            refresh->onRefresh();
          return;
        }
        if (event.phase <= 3) {
          if (auto modal = std::dynamic_pointer_cast<const DesktopModalEventEmitter>(emitter)) {
            if (event.phase == 1) modal->onShow();
            if (event.phase == 2) modal->onRequestClose();
            if (event.phase == 3) modal->onDismiss();
          }
          return;
        }
        if (event.phase <= 5) {
          if (auto menu = std::dynamic_pointer_cast<const ContextMenuEventEmitter>(emitter)) {
            if (event.phase == 5) {
              menu->onCancel();
              return;
            }
            const auto &[changed, mounted, props] = mount->menus.at(event.tag);
            uint64_t revision;
            if (props->disabled || data.size() < sizeof(revision))
              return;
            std::memcpy(&revision, data.data(), sizeof(revision));
            if (revision < changed || revision > mounted)
              return;
            auto parents = data.substr(sizeof(revision));
            if (auto item = props->actions.leaf(parents, index))
              menu->onPress(index, parents, item->title);
          }
          return;
        }
        if (!std::dynamic_pointer_cast<const DropEmitter>(emitter))
          return;
        folly::dynamic payload = folly::dynamic::object("target", event.tag);
        if (event.phase == 7) {
          payload["offsetX"] = event.local_x;
          payload["offsetY"] = event.local_y;
        } else if (event.phase == 9) {
          auto items = folly::dynamic::array();
          for (size_t i = 0; i < data.size();) {
            const auto end = data.find('\0', i);
            if (end == std::string::npos || data.compare(i, 8, "file:///") || items.size() >= 128)
              return;
            items.push_back(folly::dynamic::object("value", data.substr(i, end - i))("type", "public.file-url"));
            i = end + 1;
          }
          payload["items"] = std::move(items);
        }
        constexpr const char *names[] = {"dragEnter", "dragOver", "dragLeave", "drop"};
        emitter->dispatchEvent(names[event.phase - 6], std::move(payload));
      },
      [mount](Size size) { desktopModalResizeStates(size, mount->modalStates); }
#endif
  };
}

extern "C" int32_t fb_run_layout_probe(void *ctx, uint64_t epoch) {
  if (!ctx || !epoch)
    return 1;
  try {
    Probe(ctx, epoch).run();
    return 0;
  } catch (const std::exception &e) {
    std::fprintf(stderr, "Fabric: %s\n", e.what());
  } catch (...) {
    std::fputs("Fabric: unknown error\n", stderr);
  }
  return 3;
}
