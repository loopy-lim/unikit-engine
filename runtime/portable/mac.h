#pragma once
#import <AppKit/AppKit.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#include "host.h"
#include "compositor.h"
#include "frame-pacing.h"
#include <include/gpu/ganesh/GrDirectContext.h>

@interface DesktopView : NSView <NSApplicationDelegate, NSWindowDelegate, NSTextFieldDelegate> {
@public
  std::unique_ptr<WindowHost> host;
  CAMetalLayer *metal;
  CGSize viewportPixels;
  SkIRect drawableBounds;
  id<MTLCommandQueue> queue;
  sk_sp<GrDirectContext> context;
  Compositor compositor;
  CADisplayLink *link;
  FramePacing pacing;
  int result;
  bool benchmark;
  double lastRender;
  int submitted, completed;
  uint64_t presentationID;
  std::vector<double> presented;
  std::vector<uint8_t> firstPixels;
  bool changed;
  NSTextField *field;
  uint64_t fieldGeneration;
  bool updating, composing;
  bool windowFixed;
  NSSize initialWindowSize;
}
- (id<MTLCommandQueue>)renderQueue;
- (BOOL)canSuspend;
- (void)releaseIdleResources;
- (size_t)glyphCacheBytes;
- (SkIRect)drawableBoundsForSize:(SkISize)size;
- (void)start;
- (void)finish;
- (void)fail:(const char *)message;
- (void)frame:(CADisplayLink *)sender;
- (void)paint:(SkSurface *)surface drawable:(id<CAMetalDrawable>)drawable;
- (void)toggleWindowLock:(id)sender;
@end

@interface HermesView : DesktopView
@end

@interface DesktopView (TextInput)
- (void)pollComposition;
- (void)syncInput;
- (void)blurInput;
@end

NSSize unikitMacWindowSize();
bool unikitMacWindowFixed();

using WindowFactory = std::unique_ptr<WindowHost> (*)(const char *const *, float, std::string, const char *);
int runMacApp(int argc, const char *const *argv, Class viewClass, WindowFactory create);
inline int runMacApp(int argc, const char *const *argv, Class viewClass) {
  return runMacApp(argc, argv, viewClass, [](const char *const *args, float scale, std::string storage,
                                             const char *state) -> std::unique_ptr<WindowHost> {
    auto size = unikitMacWindowSize();
    return std::make_unique<Host>(args[1], args[2], args[3], float(size.width), float(size.height), scale,
                                  std::move(storage), state);
  });
}
