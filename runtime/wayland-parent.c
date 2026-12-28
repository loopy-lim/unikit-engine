#include "foreign.h"
#include <stdlib.h>
#include <string.h>
#include <wayland-client.h>

struct window_export {
  struct wl_display *display;
  struct wl_surface *surface;
  struct wl_event_queue *queue;
  struct wl_registry *registry;
  struct zxdg_exporter_v2 *exporter;
  uint32_t name;
  struct zxdg_exported_v2 *exported;
  char handle[256];
  int ready;
};

static void handle(void *data, struct zxdg_exported_v2 *exported, const char *value) {
  struct window_export *parent = data;
  if (exported != parent->exported || parent->ready)
    return;
  parent->ready = 1;
  for (size_t i = 0; i < sizeof(parent->handle); ++i) {
    if (!value[i]) {
      memcpy(parent->handle, value, i);
      return;
    }
    if ((unsigned char)value[i] < 33 || (unsigned char)value[i] > 126)
      return;
  }
}

static const struct zxdg_exported_v2_listener exported_listener = {handle};

static void global(void *data, struct wl_registry *registry, uint32_t name, const char *interface,
                   uint32_t version) {
  struct window_export *parent = data;
  if (parent->exporter || !version || strcmp(interface, zxdg_exporter_v2_interface.name))
    return;
  parent->name = name;
  parent->exporter = wl_registry_bind(registry, name, &zxdg_exporter_v2_interface, 1);
}

static void removed(void *data, struct wl_registry *registry, uint32_t name) {
  (void)registry;
  struct window_export *parent = data;
  if (parent->exporter && name == parent->name) {
    zxdg_exporter_v2_destroy(parent->exporter);
    parent->exporter = NULL;
  }
}

static const struct wl_registry_listener registry_listener = {global, removed};

void desktop_parent_release(struct window_export *parent) {
  if (parent->exported)
    zxdg_exported_v2_destroy(parent->exported);
  parent->exported = NULL;
  parent->ready = 0;
  memset(parent->handle, 0, sizeof(parent->handle));
}

void desktop_parent_destroy(struct window_export *parent) {
  desktop_parent_release(parent);
  if (parent->exporter)
    zxdg_exporter_v2_destroy(parent->exporter);
  if (parent->registry)
    wl_registry_destroy(parent->registry);
  if (parent->queue)
    wl_event_queue_destroy(parent->queue);
  free(parent);
}

struct window_export *desktop_parent_create(struct wl_display *display, struct wl_surface *surface) {
  struct window_export *parent = calloc(1, sizeof(*parent));
  if (!parent)
    return NULL;
  parent->display = display;
  parent->surface = surface;
  parent->queue = wl_display_create_queue(display);
  struct wl_display *wrapper = parent->queue ? wl_proxy_create_wrapper(display) : NULL;
  if (wrapper) {
    wl_proxy_set_queue((struct wl_proxy *)wrapper, parent->queue);
    parent->registry = wl_display_get_registry(wrapper);
    wl_proxy_wrapper_destroy(wrapper);
    if (parent->registry && !wl_registry_add_listener(parent->registry, &registry_listener, parent))
      return parent;
  }
  desktop_parent_destroy(parent);
  return NULL;
}

const char *desktop_parent_poll(struct window_export *parent, int requested) {
  if (wl_display_dispatch_queue_pending(parent->display, parent->queue) < 0)
    return "";
  if (!requested)
    return NULL;
  if (!parent->exported && parent->exporter) {
    parent->exported = zxdg_exporter_v2_export_toplevel(parent->exporter, parent->surface);
    if (!parent->exported || zxdg_exported_v2_add_listener(parent->exported, &exported_listener, parent))
      return "";
  }
  return parent->ready ? parent->handle : NULL;
}
