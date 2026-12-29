#!/bin/bash
set -euo pipefail
: "${SIMULATOR_UDID:?Set SIMULATOR_UDID to a dedicated booted simulator}"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
IOS_DIR="$REPO_ROOT/runtime/rust/ios"
OUT_DIR="$REPO_ROOT/.build/ios-host"

export CARGO_TARGET_DIR="${UNIKIT_IOS_TARGET_DIR:-$OUT_DIR/cargo-target}"
export IPHONEOS_DEPLOYMENT_TARGET=17.0
TARGET="aarch64-apple-ios-sim"

cargo build --manifest-path "$IOS_DIR/Cargo.toml" --target "$TARGET"

mkdir -p "$OUT_DIR"
BIN="$OUT_DIR/ios-host-verify"

xcrun --sdk iphonesimulator swiftc \
  -target arm64-apple-ios17.0-simulator \
  -import-objc-header "$IOS_DIR/bridge.h" \
  "$IOS_DIR/Sources/HostBridge.swift" \
  "$IOS_DIR/Sources/HostViewController.swift" \
  "$SCRIPT_DIR/main.swift" \
  "$CARGO_TARGET_DIR/$TARGET/debug/libunikit_ios_host.a" \
  -framework UIKit \
  -framework AudioToolbox \
  -framework Foundation \
  -framework CoreGraphics \
  -framework QuartzCore \
  -framework JavaScriptCore \
  -o "$BIN"

SYNTH_DIR="${1:-$OUT_DIR/synthetic-input}"
RN_DIR="${2:-$REPO_ROOT/.build/mobile-app}"

args=("$SYNTH_DIR" "$OUT_DIR")
if [[ -d "$RN_DIR" ]]; then args+=("$RN_DIR"); fi
xcrun simctl spawn "$SIMULATOR_UDID" "$BIN" "${args[@]}"
