#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct UnikitHost UnikitHost;

typedef struct {
  void (*wake)(void *ctx);
  void (*request_redraw)(void *ctx);
  void (*set_ime_allowed)(void *ctx, bool allowed);
  void (*set_cursor)(void *ctx, uint32_t cursor);
  void (*request_image)(void *ctx, uint64_t id, const char *uri, size_t len);
  void (*set_title)(void *ctx, const char *utf8, size_t len);
  void (*set_fullscreen)(void *ctx, bool enabled);
  void (*set_always_on_top)(void *ctx, bool enabled);
  void (*set_decorated)(void *ctx, bool enabled);
  void (*set_visible)(void *ctx, bool visible);
  void (*set_size)(void *ctx, uint32_t width, uint32_t height);
  void (*focus_window)(void *ctx);
} UnikitHostCallbacks;

UnikitHost *unikit_host_create(
    const char *app,
    const char *bundle_dir,
    const char *storage_path,
    float width,
    float height,
    float scale,
    bool dark,
    const UnikitHostCallbacks *callbacks,
    void *callback_ctx);

void unikit_host_destroy(UnikitHost *host);

void unikit_host_drain(UnikitHost *host);
void unikit_host_tick(UnikitHost *host);
int64_t unikit_host_next_deadline_ms(const UnikitHost *host);

void unikit_host_resize(UnikitHost *host, float width, float height, float scale);
void unikit_host_set_refresh_rate(UnikitHost *host, uint32_t millihertz);
void unikit_host_focus(UnikitHost *host, bool active);
void unikit_host_appearance(UnikitHost *host, bool dark);
void unikit_host_pointer(UnikitHost *host, uint32_t phase, float x, float y);
void unikit_host_wheel(UnikitHost *host, float x, float y, float dx, float dy);
void unikit_host_preedit(UnikitHost *host, const char *utf8, size_t len);
void unikit_host_key(UnikitHost *host, const char *key, size_t key_len, const char *text, size_t text_len, bool shift, bool ime);
void unikit_host_image_ready(UnikitHost *host, uint64_t id, const uint8_t *bytes, size_t len);

bool unikit_host_render_xrgb(UnikitHost *host, uint32_t *out_pixels, uint32_t width, uint32_t height, float scale);
bool unikit_host_gpu_active(const UnikitHost *host);
bool unikit_host_needs_redraw(const UnikitHost *host);

bool unikit_host_reload(UnikitHost *host);
void unikit_host_pointer_modifiers(UnikitHost *host, bool shift);

typedef void (*UnikitStringCallback)(void *ctx, const char *utf8, size_t len);
bool unikit_host_accessibility_json(const UnikitHost *host, UnikitStringCallback cb, void *ctx);
bool unikit_host_accessibility_action(UnikitHost *host, uint64_t node_id, uint32_t action);
uint64_t unikit_host_accessibility_revision(const UnikitHost *host);

int unikit_skia_window_run(const char *app, const char *bundle_dir, const char *storage_path);

bool unikit_host_attach_surface(UnikitHost *host, uint32_t surface_kind, void *display, uintptr_t window);
bool unikit_host_present_gpu(UnikitHost *host, uint32_t width, uint32_t height, float scale);

#ifdef __cplusplus
}
#endif
