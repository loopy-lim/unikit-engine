#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -sm) == 'Linux x86_64' ]] || { echo 'Expected Linux x86_64' >&2; exit 1; }
cache=$(realpath -m "${UNIKIT_ENGINE_CACHE:-$PWD/.build/engines}")
if [[ ! -s $cache/build/lib/libhermesvm_a.a || ! -s $cache/native/glog/lib/libglog.a || ! -d .build/js/node_modules/react-native ]]; then
  bash runtime/bootstrap.sh --hermes-only
fi
mkdir -p .build/rustra runtime/rust/target/debug
exec 9>.build/runtime.lock
flock 9
out=$PWD/runtime/rust/target/debug
codecs=$PWD/.build/rustra
build=$PWD/.build/clay-rn
pkg=$codecs/unikit-bridge-rustra-0.13.0.tgz
if [[ $# -eq 0 ]]; then
  cargo build --locked --manifest-path runtime/portable/core/Cargo.toml --release --target-dir "$codecs/target"
else
  [[ $# -eq 1 && $1 =~ ^[a-f0-9]{64}$ ]] || { echo 'Invalid Rustra plugin key' >&2; exit 1; }
  out=$PWD/.build/rustra-plugins/$1
  codecs=$out/rustra
  build=$out/clay-rn
  cargo build --manifest-path "$out/crate/Cargo.toml" --release --target-dir "$codecs/target"
fi
hash=fdad5d4be558655e519eea1feaaf6f80d618887c3cebd94fac8fe45e4f65c01f
if [[ ! -f $pkg ]]; then
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 \
    https://registry.npmjs.org/@unikit-bridge/rustra/-/rustra-0.13.0.tgz -o "$pkg.tmp"
  echo "$hash  $pkg.tmp" | sha256sum -c -
  mv "$pkg.tmp" "$pkg"
fi
echo "$hash  $pkg" | sha256sum -c -
tar -xzf "$pkg" -C "$codecs" package/native package/dist package/package.json package/LICENSE
node runtime/portable/core/codecs.mjs "$codecs" "$codecs/package"
bash runtime/codegen-reanimated.sh .build/js
hermes=$cache/hermes-hermes-v260318099.0.9
cmake -S runtime -B "$build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=/usr/bin/clang++ \
  -DREANIMATED_ROOT="$PWD/.build/js/node_modules/react-native-reanimated" \
  -DDESKTOP_RUNTIME=ON -DUNIKIT_CLAY=ON -DRN="$PWD/.build/js/node_modules/react-native/ReactCommon" \
  -DDEPS="$cache/native" -DHERMES="$hermes" -DHERMES_BUILD="$cache/build" -DRUSTRA="$codecs"
cmake --build "$build" --target unikit-hermes -j"${JOBS:-8}"
install -m755 "$build/unikit-hermes" "$out/unikit-hermes.tmp"
mv -f "$out/unikit-hermes.tmp" "$out/unikit-hermes"
cp "$hermes/LICENSE" "$out/HERMES-LICENSE"
cp "$codecs/package/LICENSE" "$out/RUSTRA-LICENSE"
cp .build/js/node_modules/react-native/LICENSE "$out/RN-LICENSE"
cp .build/js/node_modules/react-native-reanimated/LICENSE "$out/REANIMATED-LICENSE"
cp .build/js/node_modules/react-native-worklets/LICENSE "$out/WORKLETS-LICENSE"
cargo build --locked --manifest-path runtime/rust/Cargo.toml --target-dir runtime/rust/target \
  -p unikit-fabric
if [[ $# -gt 0 ]]; then
  install -m755 runtime/rust/target/debug/unikit-fabric "$out/unikit-fabric.tmp"
  mv -f "$out/unikit-fabric.tmp" "$out/unikit-fabric"
fi
