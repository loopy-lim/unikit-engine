#import <AppKit/AppKit.h>
#include "UniKitScene.h"
#include "UniKitFramePump.h"
#include <cstdio>
#include <cstring>

static uint32_t pixel = UINT32_MAX;

static void receive(int32_t surface, const uint32_t *pixels, size_t width, size_t height) {
  if ([NSThread isMainThread] && surface == 11 && width == 160 && height == 120 && pixels[0] == 0xffffff)
    pixel = pixels[40 * width + 40];
}

static bool waitFor(uint32_t expected) {
  NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:5];
  while (pixel != expected && [deadline timeIntervalSinceNow] > 0)
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
  std::printf("AppKit frame: %#x (expected %#x)\n", pixel, expected);
  return pixel == expected;
}

int main(int argc, char **argv) {
  @autoreleasepool {
    [NSApplication sharedApplication];
    const bool initialOnly = argc == 2 && !std::strcmp(argv[1], "--initial-only");
    if (argc != 1 && !initialOnly) return 5;
    if (initialOnly) std::puts("Initial frames only; skipping display-link updates");
    UniKitDesktopSetFrameHandler(receive);
    using namespace unikit;
    struct Owner {
      ~Owner() {
        unikit_desktop_release(this);
        UniKitDesktopSetFrameHandler(nullptr);
      }
    } owner;
    for (int pass = 0; pass < 2; ++pass) {
      pixel = UINT32_MAX;
      unikit_desktop_attach(&owner, 11);
      unikit_desktop_viewport(&owner, 11, 160, 120, 1);
      Change changes[] = {{.op = 1, .tag = 2}, {4, 2, 11, 0, 1, 10, 20, 100, 80, 1, 0, 0xf01e50ff}};
      if (!unikit_desktop_mount(&owner, 11, changes, 2)) return 1;
      scheduleFrames(&owner, 11);
      if (!waitFor(0xf01e50)) return 2;
      if (!initialOnly) {
        changes[1].op = 16;
        changes[1].background = 0x0a1e50ff;
        if (!unikit_desktop_mount(&owner, 11, changes + 1, 1)) return 3;
        scheduleFrames(&owner, 11);
        if (!waitFor(0x0a1e50)) return 4;
      }
      unikit_desktop_detach(&owner, 11);
    }
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
  }
}
