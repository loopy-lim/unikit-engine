#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${SIMULATOR_UDID:?Set SIMULATOR_UDID to a dedicated booted simulator}"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
src=runtime/fabric/ios/Sources
xcrun --sdk iphonesimulator clang++ -target "$(uname -m)-apple-ios15.1-simulator" \
  -std=c++20 -fobjc-arc -fmodules -Wall -Werror -I"$src" test/clay/fabric-ios-tree.mm \
  "$src/UniKitClayCSS.mm" "$src/UniKitClayTree.mm" -framework UIKit -framework QuartzCore \
  -framework Foundation -framework CoreGraphics -o "$work/tree-test"
xcrun simctl spawn "$SIMULATOR_UDID" "$work/tree-test"
