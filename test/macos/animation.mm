#include "portable/mac.h"
#include <node_api.h>
#include <include/core/SkBitmap.h>
#include <include/core/SkCanvas.h>
#include <cstring>
#include <include/core/SkSurface.h>
#include <atomic>
#include <stdexcept>

namespace {
std::atomic<bool> blocked = false;
napi_value markBusy(napi_env env, napi_callback_info info) {
  size_t count = 1;
  napi_value arg;
  bool busy;
  if (napi_get_cb_info(env, info, &count, &arg, nullptr, nullptr) != napi_ok || count != 1 ||
      napi_get_value_bool(env, arg, &busy) != napi_ok) {
    napi_throw_type_error(env, nullptr, "Expected worker state");
    return nullptr;
  }
  blocked = busy;
  return nullptr;
}
}

void installFrameProbe(napi_env env) {
  napi_value global, fn;
  napi_get_global(env, &global);
  napi_create_function(env, "__markBusy", NAPI_AUTO_LENGTH, markBusy, nullptr, &fn);
  napi_set_named_property(env, global, "__markBusy", fn);
}

@interface AnimationCheck : DesktopView {
  int samples, tickCount, gestureStage, partialFrames;
  Scene reference;
  float presentedOffset;
  float firstX, latestX;
  double lastPresentation;
  uint64_t firstHits, latestHits;
  bool suspended, done;
}
@end

@implementation AnimationCheck
- (void)start {
  result = 1;
  [super start];
  dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 8 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
    if (self->result) [self fail:"Animation or completion callback timed out"];
  });
}
- (void)frame:(CADisplayLink *)sender {
  if (blocked && gestureStage < 3) {
    const NSEventType types[] = {NSEventTypeLeftMouseDown, NSEventTypeLeftMouseDragged, NSEventTypeLeftMouseUp};
    auto point = [self convertPoint:NSMakePoint(70, gestureStage == 0 ? 375 : 310) toView:nil];
    auto event = [NSEvent mouseEventWithType:types[gestureStage] location:point modifierFlags:0
      timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:self.window.windowNumber context:nil
      eventNumber:gestureStage clickCount:1 pressure:1];
    if (gestureStage == 0) [self mouseDown:event];
    if (gestureStage == 1) [self mouseDragged:event];
    if (gestureStage == 2) [self mouseUp:event];
    ++gestureStage;
  }
  [super frame:sender];
  if (sender.paused && presentationID > 0 && !samples) {
    if (host->scene.layers.residentBytes()) [self fail:"Idle layer cache not released"];
    suspended = true;
  }
}
- (void)paint:(SkSurface *)surface drawable:(id<CAMetalDrawable>)drawable {
  [super paint:surface drawable:drawable];
  auto &scene = host->scene;
  bool ended = false;
  float offset = 0;
  std::string phases;
  for (const auto &[tag, node] : scene.nodes) {
    ended |= node.text == "Completed";
    if (node.props.kind == 5) offset = node.offset;
    if (node.text.find("coast-stop:") != std::string::npos) phases = node.text;
  }
  if (ended && (presentedOffset < 130 || std::abs(offset - presentedOffset) > 1 ||
                phases != "cancel-drag-release-coast-stop:" + std::to_string(std::lround(offset)))) {
    fprintf(stderr, "scroll=%f presented=%f phases=%s\n", offset, presentedOffset, phases.c_str());
    throw std::runtime_error("Gesture did not finish independently or did not reach React");
  }
  for (const auto &[tag, node] : scene.nodes) {
    if (node.props.style.background_rgba != 0xff0000ff) continue;
    auto frame = scene.frame(tag);
    if (!frame) throw std::runtime_error("Missing moving layer");
    float x = frame->x;
    bool sample = blocked && (++tickCount % 4 == 0);
    if (!sample && !ended) continue;
    const auto &damage = compositor.lastDamage();
    if (sample && !damage.isEmpty() && !damage.contains(surface->width() - 1, surface->height() - 1)) ++partialFrames;
    auto full = surface->makeSurface(surface->imageInfo());
    if (!full) throw std::runtime_error("Missing reference Metal surface");
    reference.nodes = scene.nodes;
    full->getCanvas()->scale(metal.contentsScale, metal.contentsScale);
    if (reference.layers.recordings == 0) reference.paint(*full->getCanvas());
    reference.paint(*full->getCanvas());
    SkBitmap actual, expected;
    actual.allocPixels(surface->imageInfo());
    expected.allocPixels(surface->imageInfo());
    if (!surface->readPixels(actual, 0, 0) || !full->readPixels(expected, 0, 0))
      throw std::runtime_error("Metal comparison readback failed");
    if (std::memcmp(actual.getPixels(), expected.getPixels(), actual.computeByteSize()))
      throw std::runtime_error("Partial Metal frame differs from full render");
    auto hit = scene.hit(x + 5, 150);
    if (!hit || hit->tag != tag) throw std::runtime_error("Hit test did not follow translation");
    float scale = metal.contentsScale;
    if (x < 6 || (x + 55) * scale >= surface->width()) {
      fprintf(stderr, "x=%f scale=%f width=%d bounds=%f\n", x, scale, surface->width(), self.bounds.size.width);
      throw std::runtime_error("Layer outside display");
    }
    auto pixel = [&](float dx) { return actual.getColor(round((x + dx) * scale), round(190 * scale)); };
    auto center = pixel(50), edge = pixel(5), outside = pixel(-5);
    if (center != (ended ? SK_ColorGREEN : SK_ColorBLUE) || edge != SK_ColorRED || outside != SK_ColorWHITE) {
      fprintf(stderr, "x=%f y=%f center=%08x edge=%08x outside=%08x ended=%d hits=%llu samples=%d\n", x, frame->y,
        center, edge, outside, ended, scene.layers.hits, samples);
      throw std::runtime_error("Stale layer or incorrect Metal pixels");
    }
    if (sample && blocked) {
      if (offset > 130 && actual.getColor(round(70 * scale), round(310 * scale)) != SK_ColorMAGENTA)
        throw std::runtime_error("Scroll did not move pixels");
      auto hits = scene.layers.hits;
      [drawable addPresentedHandler:^(id<MTLDrawable> d) {
        double time = d.presentedTime;
        if (!blocked || time <= 0) return;
        dispatch_async(dispatch_get_main_queue(), ^{
          if (time <= self->lastPresentation) return;
          self->lastPresentation = time;
          if (!self->samples) {
            self->firstX = x;
            self->firstHits = hits;
          }
          self->presentedOffset = offset;
          self->latestX = x;
          self->latestHits = hits;
          ++self->samples;
        });
      }];
    }
    if (!ended || done) return;
    if (!suspended) throw std::runtime_error("Display did not suspend before animation");
    if (partialFrames < 3) throw std::runtime_error("Expected partial Metal redraws");
    if (samples < 3 || latestX - firstX < 60 || std::abs(x - 280) > 1 || latestHits <= firstHits || !scene.layers.recordings)
      throw std::runtime_error("Expected independent animation, layer reuse and final translation");
    done = true;
    [drawable addPresentedHandler:^(id<MTLDrawable> d) {
      double time = d.presentedTime;
      dispatch_async(dispatch_get_main_queue(), ^{
        if (time <= 0) {
          self->done = false;
          return;
        }
        printf("IDLE_SUSPEND TIMER_WAKE PARTIAL_METAL PIXEL_PARITY NATIVE_ANIMATED JS_BLOCKED UI_HIT LAYER_REUSE INVALIDATION DRAG FLING PRESS_CANCEL RN_SCROLL_PHASES METAL_PRESENTED OK\n");
        self->result = 0;
        [self finish];
      });
    }];
  }
}
@end
