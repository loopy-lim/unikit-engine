#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
[[ $CARGO_TARGET_DIR == "$(realpath -m ../.build)/cargo" && ! -L $CARGO_TARGET_DIR ]]
mkdir -p "$CARGO_TARGET_DIR"
inputs=$CARGO_TARGET_DIR/desktop-release.sha256
snapshot=$(mktemp "$CARGO_TARGET_DIR/desktop-release.XXXXXXXX")
trap 'rm -f -- "$snapshot"' EXIT
{
  sha256sum "$PWD"/{build.rs,Cargo.toml,Cargo.lock,rust-toolchain.toml,.cargo/config.toml,linker.py}
  find "$PWD/src" -name '*.rs' -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum
} > "$snapshot"
if ! cmp -s "$snapshot" "$inputs"; then
  cargo clean --release --locked --offline -p unikit-fabric-desktop
  mv -T "$snapshot" "$inputs"
fi
