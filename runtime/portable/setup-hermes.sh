#!/bin/bash
set -euo pipefail
[[ $(uname -s) == Darwin ]] || { echo 'Requires macOS and Xcode' >&2; exit 1; }
case $(uname -m) in arm64|x86_64) ;; *) echo 'Unsupported Mac architecture' >&2; exit 1;; esac
targets=(hermes-host hermes-app-test rustra-host rustra-app-test)
if [[ $# == 3 ]]; then
  bridge=$(cd "$1/packages/rustra/native/cpp" && pwd -P)
  library=$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")
  codecs=$(cd "$3" && pwd -P)
  for file in "$bridge/UnikitJSIBridge.cpp" "$library" "$codecs/unikit-generated-codecs.cpp" "$codecs/unikit-generated-codecs.hpp"; do
    [[ -f $file ]] || { echo "Missing Rustra input: $file" >&2; exit 1; }
  done
elif [[ $# != 0 ]]; then
  echo 'Usage: setup-hermes.sh [RUSTRA_ROOT STATIC_LIBRARY GENERATED_CODECS_DIR]' >&2
  exit 1
fi
cd "$(dirname "$0")/../.."
cache=$PWD/.build/hermes
mkdir -p "$cache"
version=260318099.0.9
sha=41d2afb0a90a6c2acdf70951323ff95251bfdbfdee2165b5bd907dad2e9b2219
work=$(mktemp -d "$cache/.stage.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
archive=$cache/hermes-ios-$version-release.tgz
if [[ ! -f $archive ]]; then
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 \
    "https://repo.maven.apache.org/maven2/com/facebook/hermes/hermes-ios/$version/hermes-ios-$version-hermes-ios-release.tar.gz" -o "$work/hermes.tgz"
  echo "$sha  $work/hermes.tgz" | shasum -a 256 -c -
  mv "$work/hermes.tgz" "$archive"
fi
echo "$sha  $archive" | shasum -a 256 -c -
tar -xzf "$archive" -C "$cache" ./LICENSE ./destroot/include ./destroot/Library/Frameworks/macosx
core=$PWD/.build/rustra/target
MACOSX_DEPLOYMENT_TARGET=26.0 cargo build --manifest-path runtime/portable/core/Cargo.toml --workspace --release --locked --target-dir "$core"
network=$core/release/libunikit_engine_network.a
if [[ $# == 0 ]]; then
  codecs=$PWD/.build/rustra
  mkdir -p "$codecs"
  pkg=$codecs/unikit-bridge-rustra-0.13.0.tgz
  hash=fdad5d4be558655e519eea1feaaf6f80d618887c3cebd94fac8fe45e4f65c01f
  if [[ ! -f $pkg ]]; then
    curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 \
      https://registry.npmjs.org/@unikit-bridge/rustra/-/rustra-0.13.0.tgz -o "$work/bridge.tgz"
    echo "$hash  $work/bridge.tgz" | shasum -a 256 -c -
    mv "$work/bridge.tgz" "$pkg"
  fi
  echo "$hash  $pkg" | shasum -a 256 -c -
  tar -xzf "$pkg" -C "$codecs" package/native package/dist package/package.json package/LICENSE
  bridge=$codecs/package/native/cpp
  library=$core/release/libunikit_engine_core.a
  node runtime/portable/core/codecs.mjs "$codecs" "$codecs/package"
fi
lib=$cache/libhermesvm.dylib
lipo -thin "$(uname -m)" "$cache/destroot/Library/Frameworks/macosx/hermesvm.framework/hermesvm" -output "$work/libhermesvm.dylib"
install_name_tool -id "$lib" "$work/libhermesvm.dylib"
codesign --force --sign - "$work/libhermesvm.dylib"
mv "$work/libhermesvm.dylib" "$lib"
if [[ ! -f .build/portable/CMakeCache.txt ]]; then UNIKIT_BASE_ONLY=1 bash runtime/portable/build-macos.sh; fi
cmake -S runtime -B .build/portable -DUNIKIT_HERMES="$cache" -DUNIKIT_NETWORK_LIB="$network" \
  -DUNIKIT_RUSTRA="$bridge" -DUNIKIT_RUSTRA_LIB="$library" -DUNIKIT_RUSTRA_CODECS="$codecs"
cmake --build .build/portable --target "${targets[@]}" -j"${JOBS:-6}"
