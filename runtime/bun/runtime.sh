#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cache=${UNIKIT_ENGINE_CACHE:?}
cd "$cache/bun-bun-v1.5.0"
out="${FB_DESKTOP:?}/bun"
mkdir -p "$out"
copy=$(mktemp -d src/unikit-runtime.XXXXXXXX)
trap 'rm -rf -- "$copy"' EXIT
cp -a src/runtime/. "$copy/"
patch -d "$copy" --fuzz=0 -p3 < "$here/bun-1.5.0.patch"
patch -d "$copy" --fuzz=0 -p3 < "$here/loop.patch"
patch -d "$copy" --fuzz=0 -p3 < "$here/metro.patch"
jq --arg copy "$copy/lib.rs" --arg out "$out" '
  (.output | split("/") | .[:-1] | join("/")) as $old |
  .args |= map(if . == "src/runtime/lib.rs" then $copy elif . == $old then $out elif startswith("--emit=dep-info=") then sub($old; $out) else . end) |
  .output = ($out + "/" + (.output | split("/") | last)) |
  .rmeta = ($out + "/" + (.rmeta | split("/") | last)) |
  .depInfo = ($out + "/runtime.d") | .depfile = ($out + "/runtime.dep") |
  .args |= map(if startswith("--emit=dep-info=") then "--emit=dep-info=" + $out + "/runtime.d,metadata,link" else . end)
' build/release/rust-target/units/bun_runtime-*.json > "$out/unit.json"
"$1" scripts/build/rust/run.ts rustc "$out/unit.json"
