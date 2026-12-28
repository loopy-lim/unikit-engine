#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
case $(uname -sm) in
  'Darwin arm64') arch=aarch64; sha=f194c2c97c18cf3b1e55b5be86bcc6f31d8fb614e196da266986df44027e6e67;;
  'Darwin x86_64') arch=x64; sha=02fc11bf84ae4fc0ff8b63e744f4e25599a277109e144f65b0e2f491bc9e29d5;;
  *) echo 'Requires a macOS host' >&2; exit 1;;
esac
cache=$PWD/.build/bun-aot
mkdir -p "$cache"
work=$(mktemp -d "$cache/.stage.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
name=bun-darwin-$arch
if [[ ! -f $cache/$name.zip ]]; then
  curl -fLsS --proto '=https' --proto-redir '=https' --retry 3 "https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/$name.zip" -o "$work/$name.zip"
  echo "$sha  $work/$name.zip" | shasum -a 256 -c -
  mv "$work/$name.zip" "$cache/"
fi
echo "$sha  $cache/$name.zip" | shasum -a 256 -c -
unzip -q "$cache/$name.zip" "$name/bun" -d "$work"
[[ $("$work/$name/bun" --revision) == 1.5.0+9749a871a ]]
mkdir -p "$cache/$name"
mv "$work/$name/bun" "$cache/$name/bun"
"$cache/$name/bun" --revision
