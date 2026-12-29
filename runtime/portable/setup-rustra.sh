#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
codecs=${1:?Expected Rustra build directory}
version=0.17.0
hash=a65ca25288bd2ed55b2f257f1a225ff53db0ae2a8a3a61224068b23f65520e61
pkg=$PWD/.build/rustra/unikit-bridge-rustra-$version.tgz
work=$(mktemp -d "$codecs/.rustra.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
check=(sha256sum)
if [[ $(uname -s) == Darwin ]]; then check=(shasum -a 256); fi
if [[ ! -f $pkg ]]; then
  curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 \
    "https://registry.npmjs.org/@unikit-bridge/rustra/-/rustra-$version.tgz" -o "$work/bridge.tgz"
  echo "$hash  $work/bridge.tgz" | "${check[@]}" -c -
  mv "$work/bridge.tgz" "$pkg"
fi
echo "$hash  $pkg" | "${check[@]}" -c -
tar -xzf "$pkg" -C "$work" package/native/cpp package/dist package/package.json package/LICENSE
node runtime/portable/core/codecs.mjs "$codecs" "$work/package"
mkdir -p "$codecs/package/native/cpp"
for file in "$work/package/native/cpp/"* "$work/package/"{LICENSE,package.json}; do
  dest=$codecs/${file#"$work/"}
  cmp -s "$file" "$dest" || cp "$file" "$dest"
done
