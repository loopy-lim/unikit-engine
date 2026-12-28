#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/paths.sh"
mkdir -p "$FB_DESKTOP"/{runtime,bun}
if [[ -d $cache ]]; then lock_engines; fi
if [[ ! -x $bun_bin || ! -x $cache/bun-bun-v1.5.0/build/release/bun-profile ]]; then
  echo 'Missing engines: run bun run bootstrap first' >&2
  exit 1
fi
if [[ $("$bun_bin" --revision) != 1.5.0+9749a871a ||
      $("$cache/bun-bun-v1.5.0/build/release/bun-profile" --revision) != 1.5.0-canary.1+9749a871a ]]; then
  echo 'Expected the prepared Bun 1.5.0 engine cache (9749a871a)' >&2
  exit 1
fi
source ./install-js.sh
(
  cd "$js"
  node node_modules/@react-native/codegen/lib/cli/combine/combine-js-to-schema-cli.js schema.json node_modules/react-native-reanimated/src/specs
  node node_modules/react-native/scripts/generate-specs-cli.js -p ios -s schema.json -o generated -n rnreanimated -t components
)
cmake -S . -B "$FB_DESKTOP/cmake" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=/usr/bin/clang++ \
  -DDESKTOP_RUNTIME=ON -DREANIMATED_ROOT="$js/node_modules/react-native-reanimated" \
  -DRN="$js/node_modules/react-native/ReactCommon" -DDEPS="$cache/native" \
  -DHERMES="$cache/hermes-hermes-v260318099.0.9" \
  -DWEBKIT="$webkit"
