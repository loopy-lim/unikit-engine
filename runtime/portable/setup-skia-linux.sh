#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -sm) == 'Linux x86_64' ]] || { echo 'Expected Linux x86_64' >&2; exit 1; }
version=0.159.0
key=3efd44b091e3bab76a56-x86_64-unknown-linux-gnu-ganesh-jpegd-jpege-pdf-svg-textlayout-vulkan-webpd-webpe
sha=1c4d0f1f53b29b5a802098edd0870014e5ab522fef02fcdb24f676921ddc104e
headers_sha=e2915485131b7dd12343fb7a00266ed0ca689354b1edf7acc06e02d4f6bfb3e4
cache=$(realpath -m "${UNIKIT_SKIA_CACHE:-$PWD/.build/skia-linux}")
registry=("$HOME/.cargo/registry/src/index.crates.io-"*/"skia-bindings-$version/skia")
if [[ -n ${CARGO_HOME:-} ]]; then registry=("$CARGO_HOME/registry/src/index.crates.io-"*/"skia-bindings-$version/skia" "${registry[@]}"); fi
valid_binaries() {
  local dir=$1 built
  [[ -s $dir/libskia.a && -f $dir/key.txt ]] || return 1
  built=$(<"$dir/key.txt")
  [[ $built == *-ganesh-* && $built == *-textlayout-* && $built == *-vulkan-* ]]
}
valid_headers() {
  [[ -f $1/include/core/SkCanvas.h && -d $1/include/third_party/vulkan && -f $1/modules/skcms/skcms.h && -f $1/modules/skparagraph/include/FontCollection.h ]]
}
if [[ -n ${SKIA_LIB_DIR:-} && -n ${SKIA_SRC:-} ]] && valid_binaries "$SKIA_LIB_DIR" && valid_headers "$SKIA_SRC"; then
  echo "Skia: using SKIA_LIB_DIR=$SKIA_LIB_DIR SKIA_SRC=$SKIA_SRC" >&2
  exit 0
fi
binaries= headers=
for dir in "$cache/binaries" .build/cargo/release/build/skia-bindings-*/out/skia .build/cargo/debug/build/skia-bindings-*/out/skia; do
  if valid_binaries "$dir"; then binaries=$dir; break; fi
done
for dir in "$cache/skia-m159.1" "${registry[@]}"; do
  if valid_headers "$dir"; then headers=$dir; break; fi
done
if [[ -n $binaries && -n $headers ]]; then
  echo "Skia: using cached binaries $binaries and headers $headers" >&2
  exit 0
fi
mkdir -p "$cache"
work=$(mktemp -d "$cache/.stage.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
fetch() {
  local file=$cache/$1 sha=$2 url=$3
  if [[ -f $file ]] && echo "$sha  $file" | sha256sum -c - >&2; then return; fi
  rm -f -- "$file"
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 "$url" -o "$work/$1"
  echo "$sha  $work/$1" | sha256sum -c - >&2
  mv "$work/$1" "$file"
}
if [[ -z $binaries ]]; then
  fetch "skia-binaries-$key.tar.gz" "$sha" "https://github.com/rust-skia/skia-binaries/releases/download/$version/skia-binaries-$key.tar.gz"
  tar -xzf "$cache/skia-binaries-$key.tar.gz" -C "$work" skia-binaries
  [[ $(<"$work/skia-binaries/key.txt") == "$key" && $(<"$work/skia-binaries/tag.txt") == "$version" ]] ||
    { echo 'Unexpected Skia binaries key or tag' >&2; exit 1; }
  valid_binaries "$work/skia-binaries" || { echo 'Downloaded Skia binaries lack ganesh, textlayout or vulkan' >&2; exit 1; }
  rm -rf -- "$cache/binaries"
  mv "$work/skia-binaries" "$cache/binaries"
  binaries=$cache/binaries
fi
if [[ -z $headers ]]; then
  fetch skia-m159.1.tar.gz "$headers_sha" https://codeload.github.com/rust-skia/skia/tar.gz/m159.1
  tar -xzf "$cache/skia-m159.1.tar.gz" -C "$work" skia-m159.1/include skia-m159.1/modules/skcms \
    skia-m159.1/modules/skparagraph/include skia-m159.1/modules/skunicode/include skia-m159.1/modules/skshaper/include \
    skia-m159.1/src/core/SkUTF.h
  valid_headers "$work/skia-m159.1" || { echo 'Downloaded Skia headers are incomplete' >&2; exit 1; }
  rm -rf -- "$cache/skia-m159.1"
  mv "$work/skia-m159.1" "$cache/skia-m159.1"
  headers=$cache/skia-m159.1
fi
echo "Skia: using binaries $binaries and headers $headers" >&2

