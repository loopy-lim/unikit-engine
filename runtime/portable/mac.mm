#include "mac.h"
#include "metal-presentation.h"
#include <include/core/SkColorSpace.h>
#include <include/core/SkCanvas.h>
#include <include/core/SkBitmap.h>
#include <include/core/SkSurface.h>
#include <include/gpu/ganesh/GrBackendSurface.h>
#include <include/gpu/ganesh/GrContextOptions.h>
#include <include/gpu/ganesh/GrDirectContext.h>
#include <include/gpu/ganesh/SkSurfaceGanesh.h>
#include <include/gpu/ganesh/mtl/GrMtlBackendContext.h>
#include <include/gpu/ganesh/mtl/GrMtlBackendSurface.h>
#include <include/gpu/ganesh/mtl/GrMtlDirectContext.h>
#include <algorithm>
#include <stdexcept>

namespace {
float parseMacDim(const char *key, float fallback) {
  const char *raw = getenv(key);
  if (!raw || !*raw) return fallback;
  char *end = nullptr;
  long parsed = strtol(raw, &end, 10);
  if (!end || *end != '\0' || parsed < 200 || parsed > 4096) return fallback;
  return float(parsed);
}
const char *appState(NSWindow *window) {
  if (NSApp.hidden || window.miniaturized) return "background";
  return NSApp.active && window.keyWindow ? "active" : "inactive";
}
std::string storagePath() {
  auto bundle = NSBundle.mainBundle;
  if (![bundle objectForInfoDictionaryKey:@"UniKitApp"]) {
    const char *path = getenv("FB_STORAGE_PATH");
    return path ? path : "";
  }
  NSString *name = bundle.bundleIdentifier;
  if (!name.length || [name containsString:@"/"] || [name isEqualToString:@".."] || [name isEqualToString:@"."])
    throw std::runtime_error("Invalid storage identifier");
  auto support = [NSFileManager.defaultManager URLsForDirectory:NSApplicationSupportDirectory inDomains:NSUserDomainMask].firstObject;
  return [[[support URLByAppendingPathComponent:name] URLByAppendingPathComponent:@"storage.sqlite"] fileSystemRepresentation];
}
}

@implementation DesktopView
- (void)syncAppearance {
  if (!host) return;
  auto mode = [self.effectiveAppearance bestMatchFromAppearancesWithNames:@[NSAppearanceNameAqua, NSAppearanceNameDarkAqua]];
  try { host->appearance([mode isEqualToString:NSAppearanceNameDarkAqua]); }
  catch (const std::exception &e) { [self fail:e.what()]; }
}
- (void)viewDidChangeEffectiveAppearance {
  [super viewDidChangeEffectiveAppearance];
  [self syncAppearance];
}
- (void)activityChanged:(NSNotification *)note {
  if (!host) return;
  try {
    if (!self.window.keyWindow || !NSApp.active || self.window.miniaturized) host->cancelGesture();
    host->appState(appState(self.window));
  }
  catch (const std::exception &e) { [self fail:e.what()]; }
}
- (void)application:(NSApplication *)sender openURLs:(NSArray<NSURL *> *)urls {
  try {
    for (NSURL *url in urls) {
      if (!url.fileURL && url.scheme.length && url.absoluteString.length <= 4096)
        host->openURL(url.absoluteString.UTF8String);
    }
  } catch (const std::exception &e) { [self fail:e.what()]; }
}
- (BOOL)isFlipped { return YES; }
- (void)finish {
  [link invalidate];
  [NSApp stop:nil];
  [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint
      modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:YES];
}
- (void)windowDidResize:(NSNotification *)notification { link.paused = NO; }
- (void)windowDidChangeBackingProperties:(NSNotification *)notification { link.paused = NO; }
- (void)windowDidChangeOcclusionState:(NSNotification *)notification {
  if (host && !benchmark && (self.window.occlusionState & NSWindowOcclusionStateVisible)) {
    host->scene.dirty = true;
    link.paused = NO;
  }
}
- (void)windowWillClose:(NSNotification *)notification { [self finish]; }
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
  [self finish];
  return NSTerminateCancel;
}
- (void)fail:(const char *)message {
  fprintf(stderr, "rn-host: %s\n", message);
  result = 1;
  [self finish];
}
- (void)pointer:(NSEvent *)event down:(bool)down {
  link.paused = NO;
  auto p = [self convertPoint:event.locationInWindow fromView:nil];
  try {
    if (down) [self blurInput];
    host->pointer(p.x, p.y, down);
    if (!down) [self syncInput];
  }
  catch (const std::exception &e) { [self fail:e.what()]; }
}
- (void)mouseDown:(NSEvent *)event { [self pointer:event down:true]; }
- (void)mouseDragged:(NSEvent *)event {
  link.paused = NO;
  auto p = [self convertPoint:event.locationInWindow fromView:nil];
  try { host->drag(p.x, p.y); }
  catch (const std::exception &e) { [self fail:e.what()]; }
}
- (void)mouseUp:(NSEvent *)event { [self pointer:event down:false]; }
- (void)scrollWheel:(NSEvent *)event {
  link.paused = NO;
  auto p = [self convertPoint:event.locationInWindow fromView:nil];
  float step = event.hasPreciseScrollingDeltas ? 1 : 40;
  try { host->scroll(p.x, p.y, -step * event.scrollingDeltaX, -step * event.scrollingDeltaY); }
  catch (const std::exception &e) { [self fail:e.what()]; }
}
- (id<MTLCommandQueue>)renderQueue { return queue; }
- (size_t)glyphCacheBytes { return 1u << 20; }
- (SkIRect)drawableBoundsForSize:(SkISize)size { return SkIRect::MakeSize(size); }
- (BOOL)canSuspend { return !benchmark && !composing && !host->moving(); }
- (void)releaseIdleResources {
  compositor = Compositor{};
  host->scene.layers = LayerCache{};
  context->freeGpuResources();
}
- (void)start {
  for (NSNotificationName name in @[NSApplicationDidBecomeActiveNotification, NSApplicationDidResignActiveNotification,
      NSApplicationDidHideNotification, NSApplicationDidUnhideNotification])
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(activityChanged:) name:name object:NSApp];
  for (NSNotificationName name in @[NSWindowDidBecomeKeyNotification, NSWindowDidResignKeyNotification,
      NSWindowDidMiniaturizeNotification, NSWindowDidDeminiaturizeNotification])
    [NSNotificationCenter.defaultCenter addObserver:self selector:@selector(activityChanged:) name:name object:self.window];
  [self activityChanged:nil];
  metal = [CAMetalLayer layer];
  metal.device = MTLCreateSystemDefaultDevice();
  metal.pixelFormat = MTLPixelFormatBGRA8Unorm;
  metal.framebufferOnly = NO;
  metal.displaySyncEnabled = YES;
  metal.maximumDrawableCount = 2;
  queue = [metal.device newCommandQueue];
  if (!queue) throw std::runtime_error("Metal command queue unavailable");
  GrMtlBackendContext backend;
  backend.fDevice.retain((__bridge const void *)metal.device);
  backend.fQueue.retain((__bridge const void *)[self renderQueue]);
  GrContextOptions options;
  options.fGlyphCacheTextureMaximumBytes = [self glyphCacheBytes];
  context = GrDirectContexts::MakeMetal(backend, options);
  if (!context) throw std::runtime_error("Skia Metal unavailable");
  self.layer = metal;
  self.wantsLayer = YES;
  link = [self displayLinkWithTarget:self selector:@selector(frame:)];
  int hz = self.window.screen.maximumFramesPerSecond;
  if (hz > 0) link.preferredFrameRateRange = CAFrameRateRangeMake(MIN(60, hz), hz, hz);
  fprintf(stderr, "Metal: %s, display maximum=%d Hz, scale=%.1f\n", metal.device.name.UTF8String, hz, self.window.backingScaleFactor);
  if (benchmark) {
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 15 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
      if (self->result != 0) [self fail:"Presentation timeout"];
    });
  }
  [link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
}
- (void)paint:(SkSurface *)surface drawable:(id<CAMetalDrawable>)drawable {
  compositor.compose(host->scene, *surface, metal.contentsScale);
}
- (void)toggleWindowLock:(id)sender {
  windowFixed = !windowFixed;
  if (windowFixed) {
    self.window.styleMask &= ~NSWindowStyleMaskResizable;
    [self.window setContentSize:initialWindowSize];
  } else {
    self.window.styleMask |= NSWindowStyleMaskResizable;
  }
  if ([sender isKindOfClass:NSMenuItem.class]) {
    ((NSMenuItem *)sender).title = windowFixed ? @"Unlock Window Size" : @"Lock Window Size";
  }
}
- (void)frame:(CADisplayLink *)sender {
  try {
    if (benchmark && submitted == 331) {
      if (completed != submitted || presented.size() != submitted) return;
      std::sort(presented.begin(), presented.end());
      auto missing = std::erase_if(presented, [](double t) { return !(t > 0); });
      auto duplicate = presented.end() - std::unique(presented.begin(), presented.end());
      presented.resize(presented.size() - duplicate);
      printf("metal_pixels_changed=1 submitted=%d missing=%zu duplicate=%td displayed=%zu ", submitted, missing, duplicate, presented.size());
      if (presented.size() < 300) throw std::runtime_error("Insufficient distinct Metal presentation timestamps");
      std::vector<double> intervals;
      for (size_t i = 31; i < presented.size(); ++i)
        intervals.push_back((presented[i] - presented[i - 1]) * 1000);
      std::sort(intervals.begin(), intervals.end());
      auto n = intervals.size();
      printf("samples=%zu fps=%.2f p50_ms=%.3f p95_ms=%.3f over_12_5ms=%td\n", n,
             n / (presented.back() - presented[30]), intervals[(n - 1) / 2], intervals[(n * 95 - 1) / 100],
             intervals.end() - std::upper_bound(intervals.begin(), intervals.end(), 12.5));
      result = 0;
      [self finish];
      return;
    }
    auto size = self.bounds.size;
    CGFloat scale = self.window.backingScaleFactor;
    CGSize pixels = CGSizeMake(round(size.width * scale), round(size.height * scale));
    if (pixels.width < 1 || pixels.height < 1) return;
    if (!CGSizeEqualToSize(pixels, viewportPixels) || metal.contentsScale != scale) {
      pacing.reset();
      viewportPixels = pixels;
      drawableBounds = SkIRect::MakeEmpty();
      metal.contentsScale = scale;
      host->resize(size.width, size.height, scale);
    }
    if (field) [self pollComposition];
    host->tick();
    if (host->scene.dirty || host->scene.focusRequest) [self syncInput];
    if (!host->scene.dirty) {
      if (CACurrentMediaTime() - lastRender > 0.35 && [self canSuspend]) {
        __weak CADisplayLink *display = link;
        if (host->suspend([display] {
              dispatch_async(dispatch_get_main_queue(), ^{ display.paused = NO; });
            })) {
          link.paused = YES;
          pacing.reset();
          if (lastRender) {
            [self releaseIdleResources];
            lastRender = 0;
          }
        }
      }
      return;
    }
    if (!lastRender) drawableBounds = SkIRect::MakeEmpty();
    lastRender = CACurrentMediaTime();
    auto viewport = SkISize::Make(pixels.width, pixels.height);
    if (drawableBounds != SkIRect::MakeSize(viewport)) drawableBounds.join([self drawableBoundsForSize:viewport]);
    CGSize drawableSize = CGSizeMake(drawableBounds.width(), drawableBounds.height());
    if (!CGSizeEqualToSize(metal.drawableSize, drawableSize)) metal.drawableSize = drawableSize;
    id<CAMetalDrawable> drawable = [metal nextDrawable];
    if (!drawable) throw std::runtime_error("Missing Metal drawable");
    GrMtlTextureInfo info;
    info.fTexture.retain((__bridge const void *)drawable.texture);
    auto target = GrBackendRenderTargets::MakeMtl(drawable.texture.width, drawable.texture.height, info);
    auto surface = SkSurfaces::WrapBackendRenderTarget(context.get(), target, kTopLeft_GrSurfaceOrigin,
                                                       kBGRA_8888_SkColorType, nullptr, nullptr);
    if (!surface) throw std::runtime_error("Cannot wrap Metal drawable");
    [self paint:surface.get() drawable:drawable];
    if (benchmark && !changed) {
      SkBitmap pixels;
      pixels.allocPixels(surface->imageInfo());
      if (!surface->readPixels(pixels, 0, 0)) throw std::runtime_error("Metal readback failed");
      auto bytes = static_cast<const uint8_t *>(pixels.getPixels());
      auto length = pixels.computeByteSize();
      if (firstPixels.empty()) firstPixels.assign(bytes, bytes + length);
      else if (length != firstPixels.size()) throw std::runtime_error("Window resized during readback");
      else changed = !std::equal(firstPixels.begin(), firstPixels.end(), bytes);
      if (!changed && submitted >= 10) throw std::runtime_error("No visible animation in Metal readback");
    }
    if (!context->flushAndSubmit(surface.get()).fSuccess) throw std::runtime_error("Skia submission failed");
    auto buffer = [queue commandBuffer];
    if (!buffer) throw std::runtime_error("No presentation buffer");
    if (benchmark) {
      ++submitted;
      [drawable addPresentedHandler:^(id<MTLDrawable> d) {
        double timestamp = d.presentedTime;
        dispatch_async(dispatch_get_main_queue(), ^{ self->presented.push_back(timestamp); });
      }];
    } else {
      auto submission = ++presentationID;
      [drawable addPresentedHandler:^(id<MTLDrawable> d) {
        if (d.presentedTime > 0) return;
        dispatch_async(dispatch_get_main_queue(), ^{
          if (submission == self->presentationID && (self.window.occlusionState & NSWindowOcclusionStateVisible)) {
            self->host->scene.dirty = true;
            self->link.paused = NO;
          }
        });
      }];
    }
    [buffer addCompletedHandler:^(id<MTLCommandBuffer> b) {
      bool success = b.status == MTLCommandBufferStatusCompleted;
      dispatch_async(dispatch_get_main_queue(), ^{
        if (!success) [self fail:"Metal presentation failed"];
        else if (self->benchmark) ++self->completed;
      });
    }];
    presentMetalFrame(pacing, sender, buffer, drawable);
    [buffer commit];
    host->scene.dirty = false;
  } catch (const std::exception &e) { [self fail:e.what()]; }
}
@end

NSSize unikitMacWindowSize() {
  float width = 800, height = 600;
  NSDictionary *viewport = [NSBundle.mainBundle objectForInfoDictionaryKey:@"UniKitViewport"];
  if ([viewport isKindOfClass:NSDictionary.class]) {
    NSNumber *w = viewport[@"width"], *h = viewport[@"height"];
    if ([w isKindOfClass:NSNumber.class] && w.floatValue >= 200 && w.floatValue <= 4096) width = w.floatValue;
    if ([h isKindOfClass:NSNumber.class] && h.floatValue >= 200 && h.floatValue <= 4096) height = h.floatValue;
  }
  return NSMakeSize(parseMacDim("UNIKIT_WINDOW_WIDTH", width), parseMacDim("UNIKIT_WINDOW_HEIGHT", height));
}

bool unikitMacWindowFixed() {
  const char *raw = getenv("UNIKIT_WINDOW_FIXED");
  if (raw && *raw) return std::string_view(raw) == "1" || std::string_view(raw) == "true";
  NSDictionary *viewport = [NSBundle.mainBundle objectForInfoDictionaryKey:@"UniKitViewport"];
  if ([viewport isKindOfClass:NSDictionary.class]) {
    NSNumber *fixed = viewport[@"fixed"];
    if ([fixed isKindOfClass:NSNumber.class]) return fixed.boolValue;
  }
  return false;
}

int runMacApp(int argc, const char *const *argv, Class viewClass, WindowFactory create) {
  @autoreleasepool {
    try {
      if (argc != 4 && !(argc == 5 && std::string_view(argv[4]) == "--benchmark"))
        throw std::runtime_error("Usage: rn-host init.js app.bundle.js AppName [--benchmark]");
      [NSApplication sharedApplication];
      if (!NSScreen.screens.count) throw std::runtime_error("A macOS graphical session is required");
      [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
      NSSize initialSize = unikitMacWindowSize();
      bool fixed = unikitMacWindowFixed();
      if (NSScreen *screen = NSScreen.mainScreen) {
        NSRect visible = screen.visibleFrame;
        if (visible.size.width >= 200 && initialSize.width > visible.size.width) initialSize.width = visible.size.width;
        if (visible.size.height >= 200 && initialSize.height > visible.size.height - 28)
          initialSize.height = std::max<CGFloat>(200, visible.size.height - 28);
      }
      NSMenu *menu = [NSMenu new];
      NSMenu *app = [[NSMenu alloc] initWithTitle:@"UniKit"];
      [app addItemWithTitle:@"Close Window" action:@selector(performClose:) keyEquivalent:@"w"];
      [app addItemWithTitle:@"Quit" action:@selector(performClose:) keyEquivalent:@"q"];
      [menu addItemWithTitle:@"UniKit" action:nil keyEquivalent:@""].submenu = app;
      NSMenu *edit = [[NSMenu alloc] initWithTitle:@"Edit"];
      [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
      [edit addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
      [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
      [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
      [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
      [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
      [menu addItemWithTitle:@"Edit" action:nil keyEquivalent:@""].submenu = edit;
      NSMenu *viewMenu = [[NSMenu alloc] initWithTitle:@"View"];
      NSMenuItem *lockItem = [[NSMenuItem alloc] initWithTitle:fixed ? @"Unlock Window Size" : @"Lock Window Size"
          action:@selector(toggleWindowLock:) keyEquivalent:@"L"];
      lockItem.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
      [viewMenu addItem:lockItem];
      [menu addItemWithTitle:@"View" action:nil keyEquivalent:@""].submenu = viewMenu;
      NSApp.mainMenu = menu;
      auto rect = NSMakeRect(0, 0, initialSize.width, initialSize.height);
      NSWindowStyleMask mask = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable;
      if (!fixed) mask |= NSWindowStyleMaskResizable;
      auto window = [[NSWindow alloc] initWithContentRect:rect styleMask:mask backing:NSBackingStoreBuffered defer:NO];
      window.releasedWhenClosed = NO;
      window.title = [NSString stringWithUTF8String:argv[3]];
      DesktopView *view = [[viewClass alloc] initWithFrame:rect];
      view->windowFixed = fixed;
      view->initialWindowSize = initialSize;
      lockItem.target = view;
      view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
      [window.contentView addSubview:view];
      window.delegate = view;
      NSApp.delegate = view;
      [window center];
      view->benchmark = argc == 5;
      view->result = view->benchmark ? 1 : 0;
      view->host = create(argv, window.backingScaleFactor, storagePath(), appState(window));
      [window makeKeyAndOrderFront:nil];
      [view syncAppearance];
      [view start];
      [NSApp run];
      [view->link invalidate];
      [NSNotificationCenter.defaultCenter removeObserver:view];
      NSApp.delegate = nil;
      window.delegate = nil;
      [view blurInput];
      view->host->stop();
      [window close];
      return view->result;
    } catch (const std::exception &e) {
      fprintf(stderr, "rn-host: %s\n", e.what());
      return 1;
    }
  }
}
