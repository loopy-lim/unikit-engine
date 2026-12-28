#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/configure.sh"
source ./toolchain.sh
python3 -B winit-x11.py
out=$FB_DESKTOP/runtime
(
  cd "$cache/bun-bun-v1.5.0"
  "$bun_bin" scripts/build.ts --profile=release -t commands bun-profile > "$out/link.command"
)
bash bun/runtime.sh "$bun_bin"
ninja -C "$FB_DESKTOP/cmake" -j"${JOBS:-10}" native_runtime fabric modules desktop_glue presentation
python3 bun/archive.py "$cache" "$FB_DESKTOP"
bash cargo-inputs.sh
cargo build --release --locked --offline --features runtime --bin unikit-launcher
cargo rustc --release --locked --offline --features runtime --bin rn-host -- -C linker="$PWD/linker.py" -C prefer-dynamic -C 'link-arg=-Wl,-rpath,$ORIGIN/host-lib'
host=$CARGO_TARGET_DIR/release/rn-host
LC_ALL=C readelf -d "$host" > "$out/dynamic.log"
if grep -F 'NEEDED' "$out/dynamic.log" | grep -F 'libstdc++'; then exit 1; fi
grep -Fq 'Library runpath: [$ORIGIN/host-lib]' "$out/dynamic.log"
std=$(grep -oE 'libstd-[0-9a-f]{16}\.so' "$out/dynamic.log")
[[ $std =~ ^libstd-[0-9a-f]{16}\.so$ ]]
mkdir -p "$out/host-lib"
install -m 644 "$(rustc --print target-libdir)/$std" "$out/host-lib/$std.tmp"
mv -T "$out/host-lib/$std.tmp" "$out/host-lib/$std"
install -m 755 "$host" "$out/rn-host.tmp"
[[ $(env -i LC_ALL=C "$out/rn-host.tmp" --revision) == 1.5.0-canary.1+9749a871a ]] || { echo 'Unexpected host revision' >&2; exit 1; }
install -m 755 "$CARGO_TARGET_DIR/release/unikit-launcher" "$out/unikit-launcher.tmp"
mv -T "$out/unikit-launcher.tmp" "$out/unikit-launcher"
mv -T "$out/rn-host.tmp" "$out/rn-host"
(
  cd "$out"
  sha256sum rn-host unikit-launcher "host-lib/$std" > runtime.sha256.tmp
  mv -T runtime.sha256.tmp runtime.sha256
  sha256sum -c runtime.sha256
)
