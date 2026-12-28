#!/bin/bash
set -euo pipefail
[[ $(uname -s) == Darwin ]] || { echo 'Requires macOS and Xcode' >&2; exit 1; }
cd "$(dirname "$0")/../.."
bun runtime/check-node.mjs "$(node -v)"
cache=$PWD/.build/skia
js=$PWD/.build/portable-js
mkdir -p "$cache" "$js"
cp runtime/js/{package.json,bun.lock} "$js/"
(cd "$js" && bun install --ignore-scripts --frozen-lockfile)
work=$(mktemp -d "$cache/.stage.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
fetch() {
  local file=$cache/$1 sha=$2 url=$3
  if [[ ! -f $file ]]; then
    curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 "$url" -o "$work/$1"
    echo "$sha  $work/$1" | shasum -a 256 -c -
    mv "$work/$1" "$file"
  else
    echo "$sha  $file" | shasum -a 256 -c -
  fi
}
case $(uname -m) in
  arm64) arch=aarch64; sha=409bb435bf1a86d8644e30c2250291a6b2c253c4337542a932020289ccc7e54b;;
  x86_64) arch=x86_64; sha=9cc917727679388af11681a8a08169870b2c99e02add8c5232cf60c9e2ccd014;;
  *) echo 'Unsupported Mac architecture' >&2; exit 1;;
esac
fetch "$arch.tar.gz" "$sha" "https://github.com/rust-skia/skia-binaries/releases/download/0.159.0/skia-binaries-3efd44b091e3bab76a56-$arch-apple-darwin-ganesh-jpegd-jpege-metal-pdf-textlayout.tar.gz"
fetch headers.tar.gz e2915485131b7dd12343fb7a00266ed0ca689354b1edf7acc06e02d4f6bfb3e4 https://codeload.github.com/rust-skia/skia/tar.gz/m159.1
fetch fast.tgz f312f2dc34c61e665f4b132c0307d6f70ad9420185fa831911bc24408acf625d https://codeload.github.com/fastfloat/fast_float/tar.gz/refs/tags/v8.0.0
if [[ ! -f $cache/skia-m159.1/src/core/SkUTF.h ]]; then
  tar -xzf "$cache/headers.tar.gz" -C "$cache" skia-m159.1/include skia-m159.1/modules/skcms \
    skia-m159.1/modules/skparagraph/include skia-m159.1/modules/skunicode/include skia-m159.1/modules/skshaper/include \
    skia-m159.1/src/core/SkUTF.h
fi
if [[ ! -d $cache/fast_float-8.0.0 ]]; then
  tar -xzf "$cache/fast.tgz" -C "$work"
  mv "$work/fast_float-8.0.0" "$cache/"
fi
if [[ ! -f $cache/skia-binaries/key.txt ]] || ! grep -q "$arch-apple-darwin" "$cache/skia-binaries/key.txt"; then
  tar -xzf "$cache/$arch.tar.gz" -C "$cache"
fi
cmake -S runtime -B .build/portable -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=/usr/bin/clang++ \
  -DCMAKE_OBJCXX_COMPILER=/usr/bin/clang++ -DCMAKE_PREFIX_PATH="$(brew --prefix)" \
  -DRN="$js/node_modules/react-native/ReactCommon" -DDEPS="$cache" -DSKIA="$cache"
cmake --build .build/portable --target rn-host unikit_bun bun-app-test fabric-test mac-app-test mac-remote-test -j"${JOBS:-6}"
if [[ ${UNIKIT_BASE_ONLY:-0} != 1 ]]; then bash runtime/portable/setup-hermes.sh; fi
