#define _POSIX_C_SOURCE 200809L
#include "pointer.h"
#include <assert.h>
#include <linux/input-event-codes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static struct zwlr_virtual_pointer_manager_v1 *manager;
static void add(void *data, struct wl_registry *registry, uint32_t id, const char *type,
                uint32_t version) {
  (void)data;
  if (version && !strcmp(type, zwlr_virtual_pointer_manager_v1_interface.name))
    manager = wl_registry_bind(registry, id, &zwlr_virtual_pointer_manager_v1_interface, 1);
}
static void remove_id(void *data, struct wl_registry *registry, uint32_t id) {
  (void)data;
  (void)registry;
  (void)id;
}
static const struct wl_registry_listener listener = {add, remove_id};
static uint32_t now(void) {
  struct timespec ts;
  assert(clock_gettime(CLOCK_MONOTONIC, &ts) == 0);
  return (uint32_t)(ts.tv_sec * 1000 + ts.tv_nsec / 1000000);
}
static void pause_frame(struct wl_display *d) {
  assert(wl_display_roundtrip(d) >= 0);
  nanosleep(&(struct timespec){.tv_nsec = 90000000}, NULL);
}
static void button(struct wl_display *d, struct zwlr_virtual_pointer_v1 *p, uint32_t pressed) {
  zwlr_virtual_pointer_v1_button(p, now(), BTN_LEFT, pressed);
  zwlr_virtual_pointer_v1_frame(p);
  pause_frame(d);
}
int main(void) {
  assert(getenv("XDG_RUNTIME_DIR") && !strcmp(getenv("XDG_RUNTIME_DIR"), "/run/private") &&
         access("/dev/dri", F_OK) != 0 && !getenv("DISPLAY"));
  assert(getenv("SWAYSOCK") && !strncmp(getenv("SWAYSOCK"), "/run/private/sway-ipc.", 22));
  assert(getenv("WAYLAND_DISPLAY") && !strncmp(getenv("WAYLAND_DISPLAY"), "wayland-", 8) &&
         !strchr(getenv("WAYLAND_DISPLAY"), '/'));
  struct wl_display *d = wl_display_connect(NULL);
  assert(d);
  struct wl_registry *registry = wl_display_get_registry(d);
  assert(!wl_registry_add_listener(registry, &listener, NULL));
  assert(wl_display_roundtrip(d) >= 0 && manager);
  struct zwlr_virtual_pointer_v1 *p =
      zwlr_virtual_pointer_manager_v1_create_virtual_pointer(manager, NULL);
  pause_frame(d);
  puts("POINTER_READY");
  fflush(stdout);
  unsigned x, y;
  char action[8];
  while (scanf("%u%u%7s", &x, &y, action) == 3) {
    assert(x < 1280 && y < 800);
    int stationary = !strcmp(action, "still");
    int click = stationary || !strcmp(action, "click");
    int down = !strcmp(action, "down");
    int up = !strcmp(action, "up");
    assert(click || down || up || !strcmp(action, "move"));
    if (!stationary) {
      zwlr_virtual_pointer_v1_motion_absolute(p, now(), x, y, 1280, 800);
      zwlr_virtual_pointer_v1_frame(p);
      pause_frame(d);
    }
    if (click || down)
      button(d, p, 1);
    if (click || up)
      button(d, p, 0);
    puts("CLICK");
    fflush(stdout);
  }
  zwlr_virtual_pointer_v1_destroy(p);
  zwlr_virtual_pointer_manager_v1_destroy(manager);
  wl_registry_destroy(registry);
  wl_display_disconnect(d);
}
