#pragma once
#include <stddef.h>
#include <stdint.h>

namespace unikit {
struct Change {
  int32_t op, tag, parent, index, kind;
  float x, y, width, height, opacity, fontSize;
  uint32_t background, foreground;
  const char *text;
  size_t length;
  float offsetX, offsetY;
  uint32_t clip;
};

extern "C" {
void unikit_desktop_attach(const void *owner, int32_t surface);
void unikit_desktop_detach(const void *owner, int32_t surface);
void unikit_desktop_release(const void *owner);
void unikit_desktop_viewport(const void *owner, int32_t surface, float width, float height, float scale);
bool unikit_desktop_mount_v2(const void *owner, int32_t surface, const Change *changes, size_t count);
bool unikit_desktop_snapshot(const void *owner, int32_t surface, void *context,
                             void (*receive)(void *, const char *, size_t));
}

inline bool unikit_desktop_mount(const void *owner, int32_t surface, const Change *changes, size_t count) {
  return unikit_desktop_mount_v2(owner, surface, changes, count);
}
}
