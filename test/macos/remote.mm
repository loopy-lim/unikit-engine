#include "portable/mac.h"
#include <include/core/SkBitmap.h>
#include <include/core/SkSurface.h>

@interface RemoteCheck : DesktopView {
  bool https, denied, ready, presentedFrame;
  double loaded;
  int stage;
}
@end

@implementation RemoteCheck
- (void)start {
  result = 1;
  https = [self.window.title isEqualToString:@"HTTPS"];
  denied = !https && !getenv("UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT");
  self.window.contentMinSize = NSMakeSize(640, 260);
  [super start];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 20 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    [self fail:"Remote image check timed out"];
  });
}
- (void)paint:(SkSurface *)surface drawable:(id<CAMetalDrawable>)drawable {
  [super paint:surface drawable:drawable];
  if (!ready) return;
  SkBitmap pixels;
  pixels.allocPixels(surface->imageInfo());
  if (!surface->readPixels(pixels, 0, 0)) throw std::runtime_error("Remote Metal readback failed");
  auto check = [&](int x, int y, SkColor color) {
    if (x >= self.bounds.size.width || y >= self.bounds.size.height) throw std::runtime_error("Window too small for readback");
    auto actual = pixels.getColor(x * metal.contentsScale, y * metal.contentsScale);
    if (actual != color) {
      fprintf(stderr, "Pixel at %d,%d: got %08x expected %08x\n", x, y, actual, color);
      throw std::runtime_error("Wrong remote image pixel");
    }
  };
  if (https) check(144, 144, 0xff61dafb);
  else {
    int x = 45;
    for (SkColor color : {SK_ColorGREEN, SK_ColorGREEN, 0xffff9900u, 0xffff9900u, 0xffff9900u, SK_ColorBLUE, SK_ColorWHITE}) {
      check(x, 120, color);
      x += 90;
    }
  }
  [drawable addPresentedHandler:^(id<MTLDrawable> d) {
    if (d.presentedTime > 0) dispatch_async(dispatch_get_main_queue(), ^{ self->presentedFrame = true; });
  }];
}
- (void)frame:(CADisplayLink *)sender {
  [super frame:sender];
  if (presentedFrame) {
    puts(https ? "HTTPS GET_SIZE LOAD METAL_PRESENTED OK" : "REMOTE EVENTS REPLACE REMOVE CACHE METAL_PRESENTED OK");
    result = 0;
    [self finish];
    return;
  }
  if (ready) {
    host->scene.dirty = true;
    return;
  }
  auto label = [&](std::string_view text) {
    for (auto &[tag, node] : host->scene.nodes) if (node.text == text) return true;
    return false;
  };
  if (denied) {
    if (label("A Remote error/error SEF/SEF/SEF/SEF/SEF/SEF/SEF 0")) {
      puts("HTTP DENIED OK");
      result = 0;
      [self finish];
    }
    return;
  }
  if (https) {
    ready = label("288x288 SLF");
    return;
  }
  if (stage == 0 && label("A Remote 30x20/error SLF/SLF/SEF/SEF/SEF/S/S 0")) {
    if (!loaded) loaded = CACurrentMediaTime();
    if (CACurrentMediaTime() - loaded < 0.3) return;
    stage = 1;
  } else if (stage == 1 && label("A Remote 30x20/error SLF/SLF/SEF/SEF/SEF/SSLF/S 0")) stage = 2;
  else {
    ready = stage == 2 && label("A Remote 30x20/error SLF/SLF/SEF/SEF/SEF/SSLF/S 1");
    return;
  }
  try {
    host->pointer(60, 200, true);
    host->pointer(60, 200, false);
  } catch (const std::exception &e) { [self fail:e.what()]; }
}
@end

#ifndef UNIKIT_APP_CHECK
int main(int argc, char **argv) {
  return runMacApp(argc, argv, RemoteCheck.class);
}
#endif
