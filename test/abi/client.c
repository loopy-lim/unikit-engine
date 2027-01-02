#include "fabric_bridge.h"
#include "desktop-network-api.h"
#include "desktop-picker-api.h"

#ifdef __cplusplus
extern "C" {
#else
#define static_assert _Static_assert
#define alignof _Alignof
#endif

#if defined(_WIN32) && defined(_M_X64)
int _fltused = 1;
#endif

#ifdef __APPLE__
#define WIRE_SECTION "__TEXT,__wire"
#else
#define WIRE_SECTION ".wire"
#endif

__attribute__((used, section(WIRE_SECTION))) static const size_t layout[] = {
    sizeof(fb_batch), alignof(fb_batch), offsetof(fb_batch, items), offsetof(fb_batch, images),
    sizeof(fb_layout), offsetof(fb_layout, scale), sizeof(fb_style), offsetof(fb_style, bold_end),
    sizeof(fb_mutation), alignof(fb_mutation), offsetof(fb_mutation, layout), offsetof(fb_mutation, style),
    offsetof(fb_mutation, event_count), offsetof(fb_mutation, run_count),
    offsetof(fb_mutation, overlay_flags), offsetof(fb_mutation, filter_count),
    sizeof(fb_input), alignof(fb_input), offsetof(fb_input, phase), offsetof(fb_input, pointer_flags),
    sizeof(fb_scroll_command), offsetof(fb_scroll_command, x),
    offsetof(fb_scroll_command, action), offsetof(fb_scroll_command, animated),
    sizeof(fb_image_result), offsetof(fb_image_result, height), sizeof(fb_text_run), offsetof(fb_text_run, variant),
    sizeof(fb_measure_request), offsetof(fb_measure_request, runs), sizeof(fb_measure_result), offsetof(fb_measure_result, baseline),
};

static_assert(sizeof(void *) == 8 && sizeof(size_t) == 8, "64-bit target");
static_assert(sizeof(fb_batch) == 72 && offsetof(fb_batch, payload) == 48, "batch");
static_assert(sizeof(fb_mutation) == 520 && offsetof(fb_mutation, input_letter_spacing) == 448 && offsetof(fb_mutation, image_headers_len) == 484 && offsetof(fb_mutation, cap_insets) == 492 && offsetof(fb_mutation, attachment_offset) == 508 && offsetof(fb_mutation, minimum_font_size) == 516, "mutation");
static_assert(sizeof(fb_text_run) == 64 && offsetof(fb_text_run, shadow_x) == 44 && offsetof(fb_text_run, variant) == 60 && sizeof(fb_text_line) == 40, "text");
static_assert(sizeof(fb_measure_request) == 120 && offsetof(fb_measure_request, minimum_font_size) == 116 && sizeof(fb_measure_result) == 12 && sizeof(fb_placeholder) == 12, "measurement");
static_assert(sizeof(fb_filter) == 20 && sizeof(fb_image_ready) == 40, "resources");
static_assert(sizeof(fb_input) == 56 && sizeof(fb_scroll_command) == 40, "input");
static_assert(sizeof(fb_viewport) == 24 && sizeof(fb_scroll) == 64, "viewport");
static_assert(sizeof(fb_http_request) == 88 && sizeof(fb_http_event) == 48, "HTTP");
static_assert(sizeof(fb_ws_request) == 48 && sizeof(fb_http_header) == 32, "socket");
static_assert(sizeof(desktop_picker_file) == 48 && sizeof(desktop_picker_result) == 32, "picker");

int32_t abi_probe(const fb_batch *, const fb_measure_request *, const fb_input *,
                  const fb_scroll_command *, fb_measure_result *);

static const uint8_t payload[] = {0xed, 0x95, 0x9c, 0xf0, 0x9f, 0x98, 0x83, 'x'};
static uint8_t oversized[16777217];
static fb_mutation items[3];
static fb_image_result image;
static fb_batch batch;
static fb_measure_request request;
static fb_measure_result result;
static fb_text_run runs[2];
static fb_input input;
static fb_scroll_command scroll;

static int32_t check(int32_t expected) {
  int32_t code = abi_probe(&batch, &request, &input, &scroll, &result);
  return code == expected && image.width == -1 && image.height == -1 &&
         result.width == -1 && result.height == -1 && result.baseline == -1;
}

int32_t exercise(void) {
  batch.abi_version = 24;
  batch.struct_size = sizeof(batch);
  batch.surface = batch.root_tag = 1;
  batch.epoch = input.epoch = scroll.epoch = UINT64_C(0xfeedbeef10000001);
  batch.transaction = UINT64_C(0x1000000000000042);
  batch.items = items;
  batch.count = 3;
  batch.payload = request.utf8 = payload;
  batch.byte_len = request.byte_len = sizeof(payload);
  batch.image_count = 1;
  batch.images = &image;
  image.width = image.height = -1;
  result.width = result.height = result.baseline = -1;
  items[0].op = items[1].op = 1;
  items[0].tag = input.tag = scroll.tag = 11;
  items[0].kind = 2;
  items[0].generation = input.generation = scroll.generation = UINT64_C(0xcafebeef00000002);
  items[0].layout.scale = 1.5f;
  items[0].style.text_rgba = 0x1100aa55;
  items[0].style.bold_start = 3;
  items[0].style.bold_end = 7;
  items[0].input_bold = 1;
  items[0].event_count = -9;
  items[0].border_styles[1] = items[0].border_styles[3] = 1;
  items[0].border_styles[2] = 2;
  items[0].vertical_radii[3] = 4.5f;
  items[0].filter_count = 7;
  items[0].z_index = -3;
  items[0].view_flags = 3;
  items[0].hit_slop[2] = 6.5f;
  items[0].outline_width = 2.5f;
  items[0].image_blur = 4.25f;
  items[0].input_weight = 600;
  items[0].input_letter_spacing = 1.25f;
  items[0].mix_blend_mode = 5;
  items[0].image_fallback_len = 3;
  items[0].image_method_len = 3;
  items[0].image_body_len = 2;
  items[0].image_headers_len = 4;
  items[0].image_fade_ms = 12.5f;
  items[0].cap_insets[1] = 3.25f;
  items[0].attachment_count = 2;
  items[0].minimum_font_size = 12.5f;
  items[1].kind = items[2].kind = 4;
  items[1].tag = 12;
  items[1].layout.width = 61;
  items[1].layout.height = 37;
  items[2].op = 16;
  items[2].keep_image = 1;
  request.style.font_size = 12;
  request.max_w = 320.5f;
  request.min_h = 19.75f;
  request.scale = 1.25f;
  request.runs = runs;
  request.run_count = 2;
  request.minimum_font_size = 9.5f;
  runs[0].end = 3;
  runs[1].end = 8;
  runs[1].decoration_rgba = 0x1234abcd;
  runs[1].letter_spacing = -0.25f;
  runs[1].size = 16;
  runs[1].shadow_x = 1.5f;
  runs[1].shadow_y = -2.5f;
  runs[1].shadow_blur = 3.5f;
  runs[1].shadow_rgba = 0x11223344u;
  runs[1].variant = 0x12u;
  input.pointer_flags = 0x80000010;
  input.local_y = -12.5f;
  scroll.x = 100.25f;
  batch.abi_version = 22;
  if (!check(1)) return 11;
  batch.abi_version = 23;
  batch.struct_size = sizeof(batch);
  if (!check(1)) return 12;
  batch.abi_version = 24;
  batch.struct_size = 64;
  if (!check(1)) return 12;
  batch.struct_size = sizeof(batch);
  batch.items = NULL;
  if (!check(2)) return 13;
  batch.items = items;
  batch.payload = oversized;
  batch.byte_len = sizeof(oversized);
  if (!check(2)) return 14;
  batch.payload = payload;
  batch.byte_len = sizeof(payload);
  batch.images = NULL;
  if (!check(2)) return 15;
  batch.images = &image;
  items[2].keep_image = 0;
  if (!check(2)) return 16;
  items[2].keep_image = 1;
  items[0].style.bold_end = 5;
  if (!check(4)) return 17;
  items[0].style.bold_end = 7;
  request.style.font_size = __builtin_nanf("");
  if (!check(5)) return 18;
  request.style.font_size = 12;
  scroll.generation ^= UINT64_C(1) << 56;
  if (!check(6)) return 19;
  scroll.generation = input.generation;
  scroll.epoch--;
  if (!check(6)) return 20;
  scroll.epoch = input.epoch;
  scroll.action = 2;
  if (!check(6)) return 21;
  scroll.action = 0;
  if (abi_probe(&batch, &request, &input, &scroll, &result)) return 22;
  if (image.width != 61 || image.height != 37) return 23;
  if (result.width != 320.5f || result.height != 19.75f || result.baseline != 20) return 24;
  return 73;
}

#ifdef __cplusplus
}
#endif
