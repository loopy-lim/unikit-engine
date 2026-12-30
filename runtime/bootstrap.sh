#!/usr/bin/env bash
set -euo pipefail
umask 022
source "$(dirname "$0")/paths.sh"
tools=(curl bsdtar sha256sum cmake ninja node bun patch pkg-config /usr/bin/clang++)
if [[ ${1:-} != --hermes-only ]]; then
  tools+=(rustup llvm-ar llvm-nm jq python3 diff gsettings wayland-scanner)
fi
for tool in "${tools[@]}"; do
  command -v "$tool" >/dev/null || { echo "Missing tool: $tool" >&2; exit 1; }
done
bun check-node.mjs "$(node -v)"
if [[ ${1:-} == --hermes-only ]]; then
  pkg-config --print-errors --exists icu-uc icu-i18n sqlite3 fmt double-conversion 'pangocairo >= 1.50'
else
pkg-config --print-errors --exists 'icu-uc >= 78' 'icu-uc < 79' libdrm wayland-client wayland-protocols sqlite3 'gio-2.0 >= 2.76' fmt double-conversion
for schema in org.gnome.desktop.a11y.applications:screen-reader-enabled org.gnome.desktop.interface:enable-animations org.gnome.desktop.interface:color-scheme; do
  GSETTINGS_BACKEND=memory gsettings list-keys "${schema%:*}" | grep -Fx "${schema#*:}" >/dev/null || {
    echo "Missing GSettings key $schema (gsettings-desktop-schemas)" >&2
    exit 1
  }
done
fi
mkdir -p "$cache"
lock_engines
if [[ ! -f $cache/.unikit-v1 ]]; then
  [[ -z $(find "$cache" -mindepth 1 -maxdepth 1 -print -quit) ]] || { echo 'Bootstrap requires an empty or UniKit-managed engine directory' >&2; exit 1; }
  touch "$cache/.unikit-v1"
fi
mkdir -p "$cache/downloads" "$cache/native"
work=$(mktemp -d "$cache/.stage.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
fetch() {
  local name=$1 sha=$2 url=$3 dest=$4
  local file="$cache/downloads/$name"
  if [[ ! -f $file ]]; then
    echo "Downloading $name"
    curl -fsSL --proto '=https' --proto-redir '=https' --retry 3 --connect-timeout 20 "$url" -o "$work/$name"
    file="$work/$name"
  fi
  echo "$sha  $file" | sha256sum -c - || { echo "Invalid $name; remove the corrupt archive and retry" >&2; exit 1; }
  if [[ $file == "$work/$name" ]]; then
    mv "$file" "$cache/downloads/$name"
    file="$cache/downloads/$name"
  fi
  if [[ ! -d $cache/$dest ]]; then
    mkdir "$work/src"
    if [[ $dest == native/usr ]]; then
      bsdtar -xf "$file" -C "$work/src" usr/include/boost
    else
      bsdtar -xf "$file" -C "$work/src"
    fi
    mv -T "$work/src/${dest##*/}" "$cache/$dest"
    rmdir "$work/src"
  fi
}
if [[ ${1:-} != --hermes-only ]]; then
case $arch in
  x86_64) bun_sha=a88270d43012c3dd0bf41f1977af753851c383b179c889ae1dba822c43533b8e;;
  aarch64) bun_sha=24f0230bcb70747cf48920197a22ba4e057d67636381a3a764b6a77f7062f159;;
esac
fetch bun.zip "$bun_sha" "https://github.com/oven-sh/bun/releases/download/bun-v1.5.0/$bun_dir.zip" "$bun_dir"
fetch bun-src.tgz be9dd039f54e742b026598a6e2a7de29cdf6760505301261b61b94edd3f07355 https://codeload.github.com/oven-sh/bun/tar.gz/refs/tags/bun-v1.5.0 bun-bun-v1.5.0
[[ $("$bun_bin" --revision) == 1.5.0+9749a871a ]]
for version in 1.95.0 nightly-2026-11-14; do
  if ! rustup toolchain list | cut -d' ' -f1 | grep -Fx "$version-$rust_target" >/dev/null; then
    rustup toolchain install "$version" --profile minimal
  fi
done
rustup component add --toolchain nightly-2026-11-14 rust-src
rustup component add --toolchain 1.95.0 rustfmt clippy
source ./toolchain.sh
(
  cd "$cache/bun-bun-v1.5.0"
  "$bun_bin" scripts/build.ts --profile=release -j"${JOBS:-10}" --target=bun-profile
  [[ $(build/release/bun-profile --revision) == 1.5.0-canary.1+9749a871a ]]
  test -s build/release/bun-profile.rsp
  test -s build/release/bun-profile.lazy.rsp
  test -s "$webkit/include/JavaScriptCore/JSContextRef.h"
)
fi
fetch hermes.tgz cfc5fcad5febbf4ab44aa8f647002722d965e7f80dbe9b503631610b85bf01f5 https://codeload.github.com/facebook/hermes/tar.gz/refs/tags/hermes-v260318099.0.9 hermes-hermes-v260318099.0.9
fetch folly.tgz b2c6879ba8ba625218d1ab9eefcc1611a9003d05bc2cb1a38f3bae21892e5167 https://codeload.github.com/facebook/folly/tar.gz/refs/tags/v2024.11.18.00 native/folly-2024.11.18.00
fetch glog.tgz 00e4a87e87b7e7612f519a41e491f16623b12423620006f59f5688bfd8d13b08 https://codeload.github.com/google/glog/tar.gz/refs/tags/v0.7.1 native/glog-0.7.1
fetch fast_float.tgz f312f2dc34c61e665f4b132c0307d6f70ad9420185fa831911bc24408acf625d https://codeload.github.com/fastfloat/fast_float/tar.gz/refs/tags/v8.0.0 native/fast_float-8.0.0
fetch boost.pkg.tar.zst 0d795c6401c8bfa16012ada7e2e7f34934fb268f9174470edac1b389056f79bb https://archive.archlinux.org/packages/b/boost/boost-1.92.0-1-x86_64.pkg.tar.zst native/usr
source ./install-js.sh
if [[ ${1:-} != --hermes-only ]]; then
  cargo fetch --locked --target "$rust_target"
  python3 -B winit-x11.py
fi
common=(-G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=/usr/bin/clang++)
cmake -S "$cache/hermes-hermes-v260318099.0.9" -B "$cache/build" "${common[@]}" \
  -DCMAKE_POLICY_VERSION_MINIMUM=3.5 -DCMAKE_POSITION_INDEPENDENT_CODE=ON \
  -DHERMES_ENABLE_INTL=ON -DHERMES_ENABLE_TEST_SUITE=OFF -DJSI_DIR="$js/node_modules/react-native/ReactCommon/jsi"
cmake --build "$cache/build" --target hermesvm_a jsi boost_context -j"${JOBS:-10}"
touch "$cache/build/.unikit-hermes-intl"
native=$cache/native
cmake -S "$native/glog-0.7.1" -B "$native/log-build" "${common[@]}" -DCMAKE_INSTALL_LIBDIR=lib \
  -DWITH_GFLAGS=OFF -DWITH_GTEST=OFF -DBUILD_TESTING=OFF -DBUILD_SHARED_LIBS=OFF -DWITH_UNWIND=OFF
cmake --build "$native/log-build" -j"${JOBS:-10}"
cmake --install "$native/log-build" --prefix "$native/glog"
for file in build/lib/libhermesvm_a.a build/jsi/libjsi.a build/external/boost/boost_1_86_0/libs/context/libboost_context.a \
  native/glog/lib/libglog.a native/usr/include/boost/version.hpp native/folly-2024.11.18.00/folly/Portability.h \
  native/fast_float-8.0.0/include/fast_float/fast_float.h; do
  [[ -s $cache/$file ]] || { echo "Missing engine input: $file" >&2; exit 1; }
done
echo "Engine dependencies ready: $cache"
