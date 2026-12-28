#!/bin/bash
set -euo pipefail
[[ $(uname -s) == Darwin ]] || { echo 'Requires macOS and Xcode' >&2; exit 1; }
cd "$(dirname "$0")/../.."
source test/counter/build.sh
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
if [[ $# == 0 || ( $# == 1 && ${1:-} == --show ) ]]; then
  build_bundle
  rn=$work/app/node_modules/react-native/ReactCommon
  bundle=$work/app/app.bundle.js
elif [[ $# == 2 ]]; then
  rn=$1
  bundle=$2
  shift 2
else
  echo 'Usage: check.sh [--show | ReactCommon app.bundle.js]' >&2
  exit 2
fi
[[ -f $rn/jsc/JSCRuntime.cpp && -s $bundle ]] || { echo 'Expected ReactCommon and Metro bundle' >&2; exit 1; }
build_commands staticlib
yoga=()
while IFS= read -r -d '' file; do yoga+=("$file"); done < <(find "$rn/yoga/yoga" -name '*.cpp' -type f -print0)
xcrun clang++ -std=c++20 -O1 -fobjc-arc -Iruntime -I"$rn" -I"$rn/jsi" -I"$rn/yoga" \
  test/macos/window.mm "$rn/jsi/jsi/jsi.cpp" "$rn/jsc/JSCRuntime.cpp" "${yoga[@]}" \
  "$work/target/release/libcommands.a" -framework AppKit -framework JavaScriptCore -framework Security -o "$work/window"
"$work/window" test/counter/host.js "$bundle" "$@"
