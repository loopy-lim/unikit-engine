#!/bin/bash
set -eu
cd "$(dirname "$0")/../.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT

case "${1:-}" in
  ios)
    xcrun --sdk iphoneos clang++ -arch arm64 -miphoneos-version-min=15.0 -std=c++20 -Wall -Werror \
      -fobjc-arc -Iruntime/portable -dynamiclib -framework Foundation -framework Metal -framework QuartzCore \
      -x objective-c++ - -o "$out/presentation.dylib" <<'EOF'
#include "metal-presentation.h"
void present(FramePacing &clock, CADisplayLink *link, id<MTLCommandBuffer> buffer, id<MTLDrawable> drawable) {
  presentMetalFrame(clock, link, buffer, drawable);
}
EOF
    ;;
  android)
    "${ANDROID_CXX:-aarch64-linux-android33-clang++}" -std=c++20 -Wall -Werror -Iruntime/portable \
      -shared -fPIC -Wl,-z,defs -x c++ - -landroid -o "$out/presentation.so" <<'EOF'
#include "android-presentation.h"
void present(FramePacing &clock, const AChoreographerFrameCallbackData *data, int64_t period, ASurfaceTransaction *transaction) {
  paceAndroidFrame(clock, data, period, transaction);
}
EOF
    ;;
  *) echo 'Usage: bash test/mobile/presentation.sh ios|android' >&2; exit 1 ;;
esac
echo "$1 PRESENTATION_COMPILE_LINK OK"
