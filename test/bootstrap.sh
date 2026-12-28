#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/runtime"
cp package.json "$work/"
cp runtime/{paths,bootstrap}.sh runtime/{check-node.mjs,winit-x11.py} "$work/runtime/"
for version in v22.13.0 v24.3.0 v26.0.0; do bun runtime/check-node.mjs "$version"; done
for version in v22.12.0 v23.0.0 v24.2.0 v25.0.0; do
  if bun runtime/check-node.mjs "$version" >"$work/log" 2>&1; then exit 1; fi
  grep -F "got $version" "$work/log" >/dev/null
done
cd "$work"
export UNIKIT_ENGINE_CACHE=./external
check_paths() (
  unset UNIKIT_WEBKIT
  platform=$1
  uname() { echo "Linux $platform"; }
  source runtime/paths.sh
  [[ $rust_target == "$platform-unknown-linux-gnu" ]]
  [[ $bun_bin == "$work/external/bun-linux-$2/bun" ]]
  [[ $webkit == "$BUN_BUILD_CACHE_DIR/webkit-98ba5155977261a0fdb17431816ab17b7fff031b$3-lto" ]]
  linker=CARGO_TARGET_${platform^^}_UNKNOWN_LINUX_GNU_LINKER
  [[ ${!linker} == /usr/bin/clang++ ]]
)
check_paths x86_64 x64 ''
check_paths aarch64 aarch64 -arm64
if check_paths riscv64 riscv64 '' >log 2>&1; then exit 1; fi
grep -F 'Expected Linux x86_64 or aarch64' log
reject() {
  if bash runtime/bootstrap.sh >log 2>&1; then echo 'Unexpected bootstrap success' >&2; exit 1; fi
  grep -F "$1" log || { cat log >&2; exit 1; }
}
mkdir external
touch external/keep
reject 'empty or UniKit-managed'
[[ $(ls -A external) == keep ]]
(
  exec 7<external
  flock -n 7
  reject 'Engine cache is busy'
)
touch external/.unikit-v1
mkdir external/downloads
printf 'incomplete' >external/downloads/bun.zip
reject 'Invalid bun.zip'
[[ ! -e external/bun-linux-x64 && ! -e external/bun-linux-aarch64 && -f external/keep && -z $(find external -name '.stage.*' -print -quit) ]]
UNIKIT_WEBKIT='./invalid path' reject 'must not contain whitespace'
export CARGO_HOME=$work/cargo
mkdir -p "$CARGO_HOME/registry/cache/test"
for kind in missing invalid; do
  if [[ $kind == invalid ]]; then printf 'incomplete' > "$CARGO_HOME/registry/cache/test/winit-0.30.13.crate"; fi
  if python3 -B runtime/winit-x11.py >log 2>&1; then echo 'Unexpected winit success' >&2; exit 1; fi
  grep -F 'Missing or invalid winit' log
  [[ ! -e .build/winit-linux ]]
done
echo 'Bootstrap failure checks passed'
