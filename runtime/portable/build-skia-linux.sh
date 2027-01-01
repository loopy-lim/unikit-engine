#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -sm) == 'Linux x86_64' ]] || { echo 'Expected Linux x86_64' >&2; exit 1; }
cache=$(realpath -m "${UNIKIT_ENGINE_CACHE:-$PWD/.build/engines}")
if [[ ! -s $cache/build/lib/libhermesvm_a.a || ! -s $cache/native/glog/lib/libglog.a || ! -d .build/js/node_modules/react-native ||
      ! -f $cache/build/.unikit-hermes-intl || $cache/build/lib/libhermesvm_a.a -nt $cache/build/.unikit-hermes-intl ]]; then
  bash runtime/bootstrap.sh --hermes-only
fi
mkdir -p .build/rustra runtime/rust/target/debug
exec 9>.build/runtime.lock
flock 9
out=$PWD/runtime/rust/target/debug
codecs=$PWD/.build/rustra
build=$PWD/.build/skia-rn
libraries=
if [[ $# -eq 0 ]]; then
  cargo build --locked --manifest-path runtime/portable/core/Cargo.toml --release --target-dir "$codecs/target"
else
  [[ $# -eq 1 && $1 =~ ^[a-f0-9]{64}$ ]] || { echo 'Invalid Rustra plugin key' >&2; exit 1; }
  out=$PWD/.build/rustra-plugins/$1
  libraries=$(<"$out/crate/linux-libraries")
  codecs=$out/rustra
  build=$out/skia-rn
  cargo build --manifest-path "$out/crate/Cargo.toml" --release --target-dir "$codecs/target"
fi
bash runtime/portable/setup-rustra.sh "$codecs"
bash runtime/codegen-reanimated.sh .build/js
cargo build --locked --release --manifest-path runtime/rust/Cargo.toml --target-dir runtime/rust/target \
  -p unikit-skia-window
bash runtime/portable/setup-skia-linux.sh
hermes=$cache/hermes-hermes-v260318099.0.9
cmake -S runtime -B "$build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=/usr/bin/clang++ \
  -DREANIMATED_ROOT="$PWD/.build/js/node_modules/react-native-reanimated" \
  -DDESKTOP_RUNTIME=ON -DUNIKIT_SKIA=ON -DRN="$PWD/.build/js/node_modules/react-native/ReactCommon" \
  -DDEPS="$cache/native" -DHERMES="$hermes" -DHERMES_BUILD="$cache/build" -DRUSTRA="$codecs" \
  -DUNIKIT_WINDOW_LIB="$PWD/runtime/rust/target/release/libunikit_skia_window.a" \
  -DUNIKIT_PLUGIN_LIBRARIES="$libraries"
cmake --build "$build" --target unikit-skia -j"${JOBS:-8}"
install -m755 "$build/unikit-skia" "$out/unikit-skia.tmp"
mv -f "$out/unikit-skia.tmp" "$out/unikit-skia"
if [[ $# -eq 0 ]]; then
  install -m755 "$build/unikit-skia" "$PWD/runtime/rust/target/release/unikit-skia"
fi
cp "$hermes/LICENSE" "$out/HERMES-LICENSE"
cp "$codecs/package/LICENSE" "$out/RUSTRA-LICENSE"
cp .build/js/node_modules/react-native/LICENSE "$out/RN-LICENSE"
cp .build/js/node_modules/react-native-reanimated/LICENSE "$out/REANIMATED-LICENSE"
cp .build/js/node_modules/react-native-worklets/LICENSE "$out/WORKLETS-LICENSE"
cp "$(<"$build/skia-libraries.txt")/LICENSE_SKIA" "$out/SKIA-LICENSE"
