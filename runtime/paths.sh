case $(uname -sm) in
  'Linux x86_64') arch=x86_64; bun_dir=bun-linux-x64; webkit_arch=;;
  'Linux aarch64') arch=aarch64; bun_dir=bun-linux-aarch64; webkit_arch=-arm64;;
  *) echo 'Expected Linux x86_64 or aarch64' >&2; exit 1;;
esac
rust_target=$arch-unknown-linux-gnu
root=$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")
cache=$(realpath -m "${UNIKIT_ENGINE_CACHE:-$root/.build/engines}")
BUN_BUILD_CACHE_DIR=$(realpath -m "${BUN_BUILD_CACHE_DIR:-${BUN_INSTALL:-$HOME/.bun}/build-cache}")
export BUN_BUILD_CACHE_DIR
webkit=$(realpath -m "${UNIKIT_WEBKIT:-$BUN_BUILD_CACHE_DIR/webkit-98ba5155977261a0fdb17431816ab17b7fff031b$webkit_arch-lto}")
bun_bin=$cache/$bun_dir/bun
cd "$(dirname "${BASH_SOURCE[0]}")"
FB_DESKTOP=$(realpath ../.build)
if [[ $FB_DESKTOP =~ [[:space:]] || $cache =~ [[:space:]] || $webkit =~ [[:space:]] ]]; then
  echo 'LLVM archive paths must not contain whitespace' >&2
  exit 1
fi
export FB_DESKTOP UNIKIT_ENGINE_CACHE="$cache" UNIKIT_WEBKIT="$webkit"
export CARGO_TARGET_DIR="$FB_DESKTOP/cargo"
export "CARGO_TARGET_${arch^^}_UNKNOWN_LINUX_GNU_LINKER=/usr/bin/clang++"
export PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
mkdir -p "$FB_DESKTOP"
exec 9>"$FB_DESKTOP/runtime.lock"
flock -n 9 || { echo 'Runtime build already running' >&2; exit 1; }
lock_engines() {
  exec 8<"$cache"
  flock -n 8 || { echo 'Engine cache is busy' >&2; exit 1; }
}
