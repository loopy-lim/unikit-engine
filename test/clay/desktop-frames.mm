#import <AppKit/AppKit.h>
#include "UniKitScene.h"
#include "UniKitFramePump.h"
#include <cstdio>

static uint32_t pixel = UINT32_MAX;
static size_t frames = 0;
static size_t expectedWidth = 160;

static void receive(int32_t surface, const uint32_t *pixels, size_t width, size_t height) {
  ++frames;
  if ([NSThread isMainThread] && surface == 11 && width == expectedWidth && height == 120 && pixels[0] == 0xffffff)
    pixel = pixels[40 * width + 40];
}

static bool waitFor(uint32_t expected) {
  NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:5];
  while (pixel != expected && [deadline timeIntervalSinceNow] > 0)
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
  std::printf("AppKit frame: %#x (expected %#x)\n", pixel, expected);
  return pixel == expected;
}

int main() {
  @autoreleasepool {
    [NSApplication sharedApplication];
    std::printf("AppKit screens: %zu\n", (size_t)NSScreen.screens.count);
    UniKitDesktopSetFrameHandler(receive);
    using namespace unikit;
    struct Owner {
      ~Owner() {
        unikit_desktop_release(this);
        UniKitDesktopSetFrameHandler(nullptr);
      }
    } owner;
    for (int pass = 0; pass < 2; ++pass) {
      expectedWidth = 160;
      pixel = UINT32_MAX;
      unikit_desktop_attach(&owner, 11);
      unikit_desktop_viewport(&owner, 11, 160, 120, 1);
      Change changes[] = {{.op = 1, .tag = 2}, {4, 2, 11, 0, 1, 10, 20, 100, 80, 1, 0, 0xf01e50ff}};
      if (!unikit_desktop_mount(&owner, 11, changes, 2)) return 1;
      scheduleFrames(&owner, 11);
      if (!waitFor(0xf01e50)) return 2;
      auto update = [&](uint32_t rgba) {
        changes[1].op = 16;
        changes[1].background = rgba;
        if (!unikit_desktop_mount(&owner, 11, changes + 1, 1)) return false;
        scheduleFrames(&owner, 11);
        return true;
      };
      if (!update(0x0a1e50ff) || !waitFor(0x0a1e50)) return 3;
      if (!update(0xff0000ff) || !update(0x10a050ff) || !waitFor(0x10a050)) return 4;
      expectedWidth = 180;
      unikit_desktop_viewport(&owner, 11, 180, 120, 1);
      if (!update(0x7020a0ff) || !waitFor(0x7020a0)) return 5;
      Change remove{.op = 8, .tag = 2, .parent = 11, .index = 0};
      if (!unikit_desktop_mount(&owner, 11, &remove, 1) || !waitFor(0xffffff)) return 6;
      unikit_desktop_detach(&owner, 11);
    }
    const auto detached = frames;
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
    if (frames != detached) return 7;
  }
}
