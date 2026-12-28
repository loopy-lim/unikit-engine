#include "view.h"
#include <include/core/SkBitmap.h>
#include <include/core/SkCanvas.h>
#include <algorithm>
#include <cstring>
#include <stdexcept>

@interface RenderProbe : NSObject {
@public
  id<MTLCommandQueue> target;
  NSMutableArray<id<MTLCommandBuffer>> *buffers;
}
@end

@implementation RenderProbe
- (id)forwardingTargetForSelector:(SEL)sel { return target; }
- (id<MTLCommandBuffer>)track:(id<MTLCommandBuffer>)buffer {
  if (buffer) [buffers addObject:buffer];
  return buffer;
}
- (id<MTLCommandBuffer>)commandBuffer { return [self track:[target commandBuffer]]; }
- (id<MTLCommandBuffer>)commandBufferWithUnretainedReferences {
  return [self track:[target commandBufferWithUnretainedReferences]];
}
- (id<MTLCommandBuffer>)commandBufferWithDescriptor:(MTLCommandBufferDescriptor *)descriptor {
  return [self track:[target commandBufferWithDescriptor:descriptor]];
}
@end

@interface MotionCheck : TestView {
  RenderProbe *probe;
  bool partial;
  int movingTag, moves, ticks, damaged, skipped;
  float previousX;
  double paintStart;
  std::vector<double> paint, submit, gpu;
}
@end

@implementation MotionCheck
- (id<MTLCommandQueue>)renderQueue {
  probe = [RenderProbe new];
  probe->target = queue;
  probe->buffers = [NSMutableArray new];
  return (id<MTLCommandQueue>)probe;
}
- (void)start {
  self.window.contentMinSize = self.window.contentMaxSize = NSMakeSize(800, 600);
  [self.window setContentSize:NSMakeSize(800, 600)];
  [self.window center];
  benchmark = true;
  result = 1;
  NSString *mode = NSProcessInfo.processInfo.environment[@"UNIKIT_TEST_RENDER"];
  partial = [mode isEqualToString:@"partial"];
  if (!partial && ![mode isEqualToString:@"full"]) throw std::runtime_error("Expected full or partial render");
  [super start];
}
- (void)paint:(SkSurface *)surface drawable:(id<CAMetalDrawable>)drawable {
  auto &scene = host->scene;
  if (self.bounds.size.width != 800 || self.bounds.size.height != 600) {
    fprintf(stderr, "Unexpected Motion size %.0fx%.0f\n", self.bounds.size.width, self.bounds.size.height);
    throw std::runtime_error("Motion requires an 800x600 window");
  }
  if (submitted == 20) {
    int cells = 0;
    for (const auto &[tag, node] : scene.nodes) {
      if (node.paragraph) ++cells;
      if (node.props.style.background_rgba == 0xffcc44ff) movingTag = tag;
    }
    if (cells != 100 || !movingTag) throw std::runtime_error("Missing Motion cells or moving view");
  }
  if (movingTag) {
    auto x = scene.nodes.at(movingTag).props.layout.x;
    if (submitted >= 31 && x != previousX) {
      ++moves;
      if (x != std::fmod(previousX + 5, 760)) ++skipped;
    }
    previousX = x;
  }
  auto full = [&](SkSurface *output) {
    SkAutoCanvasRestore restore(output->getCanvas(), true);
    output->getCanvas()->scale(metal.contentsScale, metal.contentsScale);
    scene.paint(*output->getCanvas());
  };
  paintStart = CACurrentMediaTime();
#ifdef UNIKIT_HERMES_CHECK
  [super paint:surface drawable:drawable];
#else
  if (partial) [super paint:surface drawable:drawable];
  else full(surface);
#endif
  if (submitted >= 31) {
    paint.push_back((CACurrentMediaTime() - paintStart) * 1000);
    const auto &damage = compositor.lastDamage();
    if (!damage.isEmpty() && !damage.contains(surface->imageInfo().bounds())) ++damaged;
  }
  if (submitted == 20) {
    auto reference = surface->makeSurface(surface->imageInfo());
    if (!reference) throw std::runtime_error("Missing Motion reference surface");
    full(reference.get());
    SkBitmap actual, expected;
    actual.allocPixels(surface->imageInfo());
    expected.allocPixels(surface->imageInfo());
    if (!surface->readPixels(actual, 0, 0) || !reference->readPixels(expected, 0, 0) ||
        actual.getColor((previousX + 20) * metal.contentsScale, 300 * metal.contentsScale) != 0xffffcc44 ||
        std::memcmp(actual.getPixels(), expected.getPixels(), actual.computeByteSize()))
      throw std::runtime_error("Motion Metal pixel mismatch");
  }
}
- (void)frame:(CADisplayLink *)sender {
  int before = submitted;
  [super frame:sender];
  if (before >= 31 && before < 331) {
    ++ticks;
    if (submitted > before) submit.push_back((CACurrentMediaTime() - paintStart) * 1000);
  }
  if (before == submitted) return;
  if (before < 31) {
    while (probe->buffers.count && probe->buffers.firstObject.status >= MTLCommandBufferStatusCommitted)
      [probe->buffers removeObjectAtIndex:0];
  } else if (probe->buffers.count < submit.size() || probe->buffers[submit.size() - 1].status < MTLCommandBufferStatusCommitted) {
    [self fail:"Missing Skia command buffer"];
  }
}
- (void)finish {
  if (!result) {
    for (id<MTLCommandBuffer> buffer in probe->buffers) {
      if (buffer.status < MTLCommandBufferStatusCommitted) continue;
      if (buffer.status != MTLCommandBufferStatusCompleted || !(buffer.GPUEndTime > buffer.GPUStartTime && buffer.GPUStartTime > 0)) {
        result = 1;
        break;
      }
      gpu.push_back((buffer.GPUEndTime - buffer.GPUStartTime) * 1000);
    }
    printf("mode=%s ticks=%d moves=%d jumps=%d partial_frames=%d gpu_buffers=%zu ", partial ? "partial" : "full", ticks, moves, skipped, damaged, gpu.size());
    if (gpu.size() != 300 || paint.size() != 300 || submit.size() != 300 || moves < 290 || (partial && damaged < 290)) result = 1;
    if (!result) {
      auto stats = [](const char *name, std::vector<double> &times) {
        std::sort(times.begin(), times.end());
        printf("%s_p50_ms=%.4f %s_p95_ms=%.4f ", name, times[149], name, times[284]);
      };
      stats("paint", paint);
      stats("submit", submit);
      stats("gpu", gpu);
      printf("MOTION_PIXEL_PARITY OK\n");
    } else fprintf(stderr, "Incomplete Motion samples\n");
  }
  [super finish];
}
@end
