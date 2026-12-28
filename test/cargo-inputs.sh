#!/usr/bin/env bash
set -euo pipefail
root=$(realpath "$(dirname "$0")/..")
dir=$(mktemp -d "${TMPDIR:-/tmp}/unikit-cargo-inputs.XXXXXXXX")
trap 'rm -rf -- "$dir"' EXIT
mkdir -p "$dir/runtime/"{src,.cargo}
cd "$dir/runtime"
cp "$root/runtime/"{cargo-inputs.sh,rust-toolchain.toml} .
touch .cargo/config.toml linker.py
printf '%s\n' '[package]' 'name="unikit-fabric-desktop"' 'version="0.0.0"' 'edition="2024"' '[workspace]' > Cargo.toml
printf '%s\n' 'fn main() { println!("cargo:rustc-env=VALUE=one"); }' > build.rs
printf '%s\n' 'mod word;' 'fn main() { println!("{} {}", env!("VALUE"), word::TEXT); }' > src/main.rs
printf '%s\n' 'pub const TEXT: &str = "red";' > src/word.rs
export CARGO_TARGET_DIR=$dir/.build/cargo
cargo generate-lockfile --offline
build() {
  bash cargo-inputs.sh
  cargo build --quiet --release --locked --offline
  [[ $("$CARGO_TARGET_DIR/release/unikit-fabric-desktop") == "$1" ]]
}
build 'one red'
cp -p build.rs ../original
printf '%s\n' 'fn main() { println!("cargo:rustc-env=VALUE=two"); }' > build.rs
touch -r ../original build.rs
build 'two red'
printf '%s\n' 'pub const TEXT: &str = "tan";' > src/word.rs
touch -r ../original src/word.rs
build 'two tan'
cp -p "$CARGO_TARGET_DIR/release/unikit-fabric-desktop" ../previous
build 'two tan'
[[ ! $CARGO_TARGET_DIR/release/unikit-fabric-desktop -nt ../previous ]]
cp -p ../original build.rs
build 'one tan'
echo CARGO_INPUTS_OK
