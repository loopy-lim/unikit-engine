#!/bin/bash
set -euo pipefail
[[ $(uname -s) == Darwin ]] || { echo 'Requires macOS and Xcode' >&2; exit 1; }
cd "$(dirname "$0")/../.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
if [[ $# == 0 || ( $# == 1 && ${1:-} == --show ) ]]; then
  bun runtime/check-node.mjs "$(node -v)"
  mkdir "$work/app"
  cp runtime/js/{package.json,bun.lock} "$work/app/"
  (cd "$work/app" && bun install --frozen-lockfile --ignore-scripts)
  node test/macos/bundle.mjs "$work/app"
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
cp runtime/Cargo.lock runtime/src/commands.rs "$work/"
{
  awk '/^\[workspace\]/{exit} {print}' runtime/Cargo.toml
  printf '%s\n' 'rust-version="1.88"' '[lib]' 'name="commands"' 'path="lib.rs"' 'crate-type=["staticlib"]' '[dependencies]'
  grep '^unikit-bridge =' runtime/Cargo.toml
} > "$work/Cargo.toml"
printf '%s\n' 'mod commands;' '#[unsafe(no_mangle)]' 'pub extern "C" fn init_commands() { commands::initialize(); }' > "$work/lib.rs"
cargo build --release --manifest-path "$work/Cargo.toml" --target-dir "$work/target"
yoga=()
while IFS= read -r -d '' file; do yoga+=("$file"); done < <(find "$rn/yoga/yoga" -name '*.cpp' -type f -print0)
xcrun clang++ -std=c++20 -O1 -fobjc-arc -Iruntime -I"$rn" -I"$rn/jsi" -I"$rn/yoga" \
  test/macos/window.mm "$rn/jsi/jsi/jsi.cpp" "$rn/jsc/JSCRuntime.cpp" "${yoga[@]}" \
  "$work/target/release/libcommands.a" -framework AppKit -framework JavaScriptCore -framework Security -o "$work/window"
"$work/window" test/macos/host.js "$bundle" "$@"
