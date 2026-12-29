#!/bin/bash
set -euo pipefail

if (( $# > 1 )); then
  echo "usage: $0 [fabric-children.json]" >&2
  exit 2
fi
if (( $# == 1 )) && [[ $1 != /* ]]; then
  set -- "$PWD/$1"
fi

: "${SIMULATOR_UDID:?Set SIMULATOR_UDID to a dedicated booted simulator}"
cd "$(dirname "$0")"
export CARGO_TARGET_DIR="$(cd ../../.. && pwd)/.build/rust-ios"
export IPHONEOS_DEPLOYMENT_TARGET=17.0
target=aarch64-apple-ios-sim
cargo build --locked --target "$target"
xcrun --sdk iphonesimulator swiftc -target arm64-apple-ios17.0-simulator \
  -import-objc-header bridge.h main.swift "$CARGO_TARGET_DIR/$target/debug/libunikit_ios_smoke.a" \
  -o "$CARGO_TARGET_DIR/smoke"
xcrun simctl spawn "$SIMULATOR_UDID" "$CARGO_TARGET_DIR/smoke" "$@"
