#pragma once
#include "frame-pacing.h"
#import <Metal/Metal.h>
#import <QuartzCore/CADisplayLink.h>

inline void presentMetalFrame(FramePacing &pacing, CADisplayLink *link, id<MTLCommandBuffer> buffer,
                              id<MTLDrawable> drawable) {
  double target = link.targetTimestamp;
  double duration = pacing.minimumDuration(target, target - link.timestamp);
  if (duration > 0) [buffer presentDrawable:drawable afterMinimumDuration:duration];
  else [buffer presentDrawable:drawable];
}
