#pragma once
#include <stdint.h>
#define FB_MAX_INPUT_BYTES 1048576u
#define FB_POINTER_DETACHED 12u
#define FB_GESTURE_MOVE 13u
#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
  float x, y, width, height, scale;
} fb_layout;
typedef struct {
  uint32_t background_rgba, text_rgba;
  float radius, font_size, line_height;
  uint32_t clip, alignment, bold_start, bold_end;
  float content_x, content_y, content_width;
} fb_style;
typedef struct {
  uint32_t end, rgba, bold, font_id, italic;
  float size, line_height, letter_spacing;
  uint32_t decoration, decoration_style, decoration_rgba;
  float shadow_x, shadow_y, shadow_blur;
  uint32_t shadow_rgba, variant;
} fb_text_run;
typedef struct {
  uint32_t kind;
  float value, x, y;
  uint32_t rgba;
} fb_filter;
typedef struct {
  uint32_t offset;
  float width, height;
} fb_placeholder;
typedef struct {
  float x, y, width, height;
} fb_placeholder_rect;
typedef struct {
  uint32_t op, kind;
  int32_t tag, parent, index;
  uint32_t text_offset, text_len, keep_image;
  uint64_t generation;
  fb_layout layout;
  fb_style style;
  uint32_t scroll_disabled;
  float affine[6], opacity;
  int32_t event_count;
  uint32_t placeholder_offset, placeholder_len, placeholder_rgba, input_limit, input_bold;
  uint32_t screen_hidden;
  float top_right, bottom_right, bottom_left;
  uint32_t pointer_events, tab_stop, horizontal;
  float initial_offset;
  uint32_t indicator_rgba;
  float snap_interval;
  uint32_t snap_mode, snap_offset, snap_count, free_edges, disable_interval_momentum;
  uint32_t anchor_from, autoscroll_threshold, cursor;
  uint32_t image_mode, image_tinted;
  float image_scale;
  uint32_t run_offset, run_count, max_lines, tail_ellipsis;
  float border_widths[4];
  uint32_t border_colors[4];
  uint32_t input_flags, accessibility;
  uint32_t role_offset, role_len, label_offset, label_len, value_offset, value_len;
  float content_height;
  uint32_t overlay_flags, actions_offset, actions_len;
  uint32_t svg_offset, svg_len, effects_offset, effects_len;
  uint8_t border_styles[4];
  uint32_t selectable;
  float vertical_radii[4];
  uint32_t filter_offset, filter_count;
  int32_t z_index;
  uint32_t view_flags;
  float hit_slop[4];
  float outline_width, outline_offset;
  uint32_t outline_color, outline_style;
  float image_blur;
  uint32_t input_font_id, input_weight, input_italic;
  float input_letter_spacing;
  uint32_t mix_blend_mode;
  uint32_t image_fallback_offset, image_fallback_len;
  uint32_t image_method_offset, image_method_len;
  uint32_t image_body_offset, image_body_len;
  uint32_t image_headers_offset, image_headers_len;
  float image_fade_ms;
  float cap_insets[4];
  uint32_t attachment_offset, attachment_count;
  float minimum_font_size;
} fb_mutation;
typedef struct {
  int32_t width, height;
} fb_image_result;
typedef struct {
  uint32_t abi_version, struct_size;
  int32_t surface, root_tag;
  uint64_t epoch, transaction;
  const fb_mutation *items;
  uint32_t count;
  const uint8_t *payload;
  uint32_t byte_len, image_count;
  fb_image_result *images;
} fb_batch;
typedef struct {
  const uint8_t *utf8;
  uint32_t byte_len;
  fb_style style;
  float min_w, max_w, min_h, max_h, scale;
  const fb_text_run *runs;
  uint32_t run_count, max_lines, tail_ellipsis;
  const fb_placeholder *placeholders;
  uint32_t placeholder_count;
  float minimum_font_size;
} fb_measure_request;
typedef struct {
  float width, height, baseline;
} fb_measure_result;
typedef struct {
  uint32_t start, end;
  float x, y, width, height, descender, cap_height, ascender, x_height;
} fb_text_line;
typedef int32_t (*fb_line_sink)(void *, const fb_text_line *, uint32_t);
int32_t fb_measure_lines(const fb_measure_request *, void *, fb_line_sink);
uint32_t fb_font_id(const uint8_t *name, uint32_t length);
int32_t fb_measure(const fb_measure_request *, fb_measure_result *);
int32_t fb_measure_attachments(const fb_measure_request *, fb_placeholder_rect *, uint32_t, uint32_t *);
int32_t fb_image_size(const uint8_t *uri, uint32_t length, int32_t *width, int32_t *height);
int32_t fb_mount(void *, const fb_batch *);
typedef struct {
  uint64_t epoch, generation, transaction;
  int32_t tag, width, height;
} fb_image_ready;
int32_t fb_image_complete(const fb_image_ready *result);
int32_t fb_image_query(void *context, uint64_t token, const uint8_t *uri, uint32_t length);
typedef struct {
  int32_t surface, tag;
  uint64_t epoch, generation, time_ns;
  uint32_t phase;
  float surface_x, surface_y, local_x, local_y;
  uint32_t pointer_flags;
} fb_input;
int32_t fb_link_listen(uint64_t session);
void fb_link_stop(void);
int32_t fb_link_enqueue(uint64_t session, const uint8_t *bytes, uint32_t length);
int32_t fb_clipboard_read(uint8_t *out, uint32_t capacity);
int32_t fb_clipboard_write(const uint8_t *bytes, uint32_t len);
int32_t fb_host_add(int32_t input, int32_t *output);
int32_t fb_static_run(int32_t argc, const char *const *argv);
int32_t fb_set_desktop_context(void *);
typedef struct {
  uint64_t epoch, generation;
  int32_t tag;
  float x, y, width, height, content_width, content_height;
  uint32_t phase;
  float velocity_x, velocity_y, target_x, target_y;
} fb_scroll;
typedef struct {
  uint64_t epoch, generation;
  int32_t tag;
  uint32_t action, animated;
  float x, y;
} fb_scroll_command;
int32_t fb_scroll_to(void *, const fb_scroll_command *);
int32_t fb_set_refreshing(void *, uint64_t epoch, uint64_t generation, int32_t tag, uint32_t refreshing);
int32_t fb_set_text(void *, uint64_t epoch, uint64_t generation, int32_t tag, int32_t count,
                    int32_t start, int32_t end, const uint8_t *text, uint32_t length);
int32_t fb_dispatch_scroll(const fb_scroll *);
int32_t fb_dispatch_input(const fb_input *);
int32_t fb_dispatch_component(const fb_input *, int32_t index, const uint8_t *bytes, uint32_t length);
uint32_t fb_picker_parent(void);
int32_t fb_show_alert(void *context, uint64_t epoch, uint64_t request, const uint8_t *bytes, uint32_t length);
int32_t fb_dismiss_sheet(void *context, uint64_t epoch, uint64_t request);
int32_t fb_alert_response(uint64_t epoch, uint64_t request, uint32_t index);
int32_t fb_dispatch_edit(const fb_input *, const uint8_t *, uint32_t, int32_t, int32_t start, int32_t end);
int32_t fb_request_redraw(void *context, uint64_t epoch);
int32_t fb_js_redraw(uint64_t epoch);
int32_t fb_dev_shortcut(uint32_t function_key);
typedef struct {
  uint32_t width, height, screen_width, screen_height;
  double scale;
} fb_viewport;
int32_t fb_open_window(void *context, fb_viewport *initial);
int32_t fb_window_resize(fb_viewport viewport);
int32_t fb_layout_ready(void *context);
int32_t fb_window_focus(int32_t active);
int32_t fb_request_stop(int32_t status);
int32_t fb_motion_frame(uint32_t id, void *frame_context, int32_t *tag);
struct tracker;
struct wl_display;
struct wl_surface;
struct tracker *fb_present_create(struct wl_display *, struct wl_surface *);
int32_t fb_present_finish(struct tracker *);
int32_t fb_present_pending(struct tracker *);
int32_t fb_present_begin(struct tracker *, uint32_t id);
int32_t fb_present_request(struct tracker *, uint32_t id);
void fb_present_destroy(struct tracker *);
int32_t fb_restart_surface(void);
int32_t fb_reset_scene(void *, uint64_t epoch);
int32_t fb_run_layout_probe(void *, uint64_t);
#ifdef __cplusplus
}
#endif
