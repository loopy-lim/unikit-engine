#import <AppKit/AppKit.h>
#include "UniKitScene.h"
#define UNIKIT_PRESENT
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

static bool checkLayer() {
  UniKitAppKitLayer *overlay = [[UniKitAppKitLayer alloc] initWithFrame:NSMakeRect(0, 0, 2, 2)];
  [overlay setFrameSize:[overlay convertRectFromBacking:NSMakeRect(0, 0, 2, 2)].size];
  uint32_t data[] = {0xff1234ab, 0, 0, 0xffc04020};
  if (![overlay presentPixels:data width:2 height:2] || [overlay hitTest:NSMakePoint(1, 1)] ||
      overlay.acceptsFirstResponder) return false;
  data[0] = 0;
  CGImageRef image = [overlay.image CGImageForProposedRect:nullptr context:nil hints:nil];
  if (!image) return false;
  uint32_t output[4] = {};
  CGColorSpaceRef colors = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
  CGContextRef context = CGBitmapContextCreate(output, 2, 2, 8, 8, colors,
      (CGBitmapInfo)kCGBitmapByteOrder32Little | (CGBitmapInfo)kCGImageAlphaPremultipliedFirst);
  CGColorSpaceRelease(colors);
  if (!context) return false;
  CGContextDrawImage(context, CGRectMake(0, 0, 2, 2), image);
  CGContextRelease(context);
  [overlay setFrameSize:NSMakeSize(3, 2)];
  return output[0] == 0xff1234ab && output[1] == 0 && output[2] == 0 && output[3] == 0xffc04020 &&
      !overlay.image && ![overlay presentPixels:data width:2 height:2];
}

int main() {
  @autoreleasepool {
    [NSApplication sharedApplication];
    if (!checkLayer()) return 8;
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
    NSView *container = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, 160, 120)];
    [container setFrameSize:[container convertRectFromBacking:NSMakeRect(0, 0, 160, 120)].size];
    NSView *root = [[NSView alloc] initWithFrame:container.bounds];
    [container addSubview:root];
    unikit_desktop_attach(&owner, 11);
    unikit_desktop_viewport(&owner, 11, 160, 120, 1);
    Change scene[] = {{.op = 1, .tag = 3}, {4, 3, 11, 0, 1, 0, 0, 160, 120, 1, 0, 0x10a050ff}};
    if (!unikit_desktop_mount(&owner, 11, scene, 2)) return 9;
    scheduleFrames(&owner, 11, root);
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:5];
    while (container.subviews.count == 1 && deadline.timeIntervalSinceNow > 0)
      [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.01]];
    if (container.subviews.count != 2 || ![container.subviews.lastObject isKindOfClass:UniKitAppKitLayer.class] ||
        ![(UniKitAppKitLayer *)container.subviews.lastObject image] ||
        [container hitTest:NSMakePoint(20, 20)] != root || frames != detached) return 10;
    unikit_desktop_detach(&owner, 11);
    removeSurfaceLayer(root);
    [root removeFromSuperview];
    if (container.subviews.count != 0) return 11;
    [container addSubview:root];
    [[NSRunLoop mainRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.1]];
    if (container.subviews.count != 1 || container.subviews.firstObject != root) return 12;
  }
}
