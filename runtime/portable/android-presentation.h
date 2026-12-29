#pragma once
#include "frame-pacing.h"
#include <android/choreographer.h>
#include <android/surface_control.h>

__INTRODUCED_IN(33)
inline void paceAndroidFrame(FramePacing &pacing, const AChoreographerFrameCallbackData *data,
                             int64_t periodNanos, ASurfaceTransaction *transaction) {
  size_t index = AChoreographerFrameCallbackData_getPreferredFrameTimelineIndex(data);
  int64_t target = AChoreographerFrameCallbackData_getFrameTimelineExpectedPresentationTimeNanos(data, index);
  if (pacing.minimumDuration(target * 1e-9, periodNanos * 1e-9) > 0) {
    ASurfaceTransaction_setFrameTimeline(transaction, AChoreographerFrameCallbackData_getFrameTimelineVsyncId(data, index));
  }
}
