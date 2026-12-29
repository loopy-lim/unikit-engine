#!/bin/bash
set -euo pipefail
: "${SIMULATOR_UDID:?Set SIMULATOR_UDID to a dedicated booted simulator}"
cd "$(dirname "$0")/../../.."
work=$(mktemp -d "$PWD/.build/ios-counter.XXXXXX")
trap 'rm -rf "$work"' EXIT
node test/rust/mobile.mjs ios "$work/Counter.app"
ios=runtime/rust/ios
lib=${UNIKIT_IOS_TARGET_DIR:-$PWD/.build/ios-host/cargo-target}/aarch64-apple-ios-sim/debug/libunikit_ios_host.a
xcrun --sdk iphonesimulator swiftc -parse-as-library -target arm64-apple-ios17.0-simulator \
  -import-objc-header "$ios/bridge.h" "$ios/Sources/HostBridge.swift" test/rust/ios/host.swift "$lib" \
  -framework UIKit -framework AudioToolbox -framework JavaScriptCore -o "$work/counter"
xcrun simctl spawn "$SIMULATOR_UDID" "$work/counter" "$work/Counter.app"
