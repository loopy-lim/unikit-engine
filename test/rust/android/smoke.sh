#!/bin/bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || ! $1 =~ ^emulator-[0-9]+$ ]]; then
  echo "usage: $0 emulator-PORT [fabric-children.json]" >&2
  exit 2
fi
if (( $# == 2 )) && [[ $2 != /* ]]; then
  set -- "$1" "$PWD/$2"
fi
cd "$(dirname "$0")/../../.."
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
ndk=${ANDROID_NDK_HOME:-$sdk/ndk/29.0.14206865}
adb=("$sdk/platform-tools/adb" -s "$1")
if [[ $("${adb[@]}" shell getprop ro.product.cpu.abi) != arm64-v8a ]]; then
  echo "Expected an arm64-v8a emulator" >&2
  exit 1
fi

export CARGO_TARGET_DIR="$PWD/.build/rust-android"
target=aarch64-linux-android
host=$(uname -s | tr '[:upper:]' '[:lower:]')-x86_64
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$ndk/toolchains/llvm/prebuilt/$host/bin/aarch64-linux-android24-clang"
cargo build --locked --manifest-path test/rust/android/Cargo.toml --target "$target"

remote=$("${adb[@]}" shell mktemp -d /data/local/tmp/unikit-smoke.XXXXXXXX)
[[ $remote =~ ^/data/local/tmp/unikit-smoke\.[[:alnum:]]{8}$ ]] || exit 1
trap '"${adb[@]}" shell rm -rf "$remote"' EXIT
"${adb[@]}" push "$CARGO_TARGET_DIR/$target/debug/unikit-android-smoke" "$remote/smoke"
"${adb[@]}" shell chmod 700 "$remote/smoke"
if (( $# == 2 )); then
  "${adb[@]}" push "$2" "$remote/commit.json"
  "${adb[@]}" shell "$remote/smoke" "$remote/commit.json"
else
  "${adb[@]}" shell "$remote/smoke"
fi
