#!/usr/bin/env bash
set -euo pipefail
ulimit -c 0
umask 077
cd "$(dirname "$0")/.."
root=$(pwd -P)
host=$(realpath "${UNIKIT_DESKTOP_HOST:-$root/.build/runtime/rn-host}")
node=$(realpath "$(command -v node)")
runtime_lib=$(dirname "$host")/host-lib
prefix=$(realpath "${UNIKIT_TEST_SWAY_PREFIX:-/usr}")
[[ -x $host && -x $prefix/bin/sway && -x $prefix/bin/swaymsg && -d $prefix/lib ]]
for cmd in bwrap dbus-run-session wayland-scanner wtype gdbus; do command -v "$cmd" >/dev/null; done
xml=${CARGO_HOME:-$HOME/.cargo}/registry/src/index.crates.io-1949cf8c6b5b557f/wayland-protocols-wlr-0.3.12/wlr-protocols/unstable/wlr-virtual-pointer-unstable-v1.xml
printf '3ff6d540be0bc5228195bf072bde42117ea17945a5c2061add5d3cf97d6bb524  %s\n' "$xml" | sha256sum --quiet -c -
mkdir -p .build/test-tmp
export TMPDIR=$root/.build/test-tmp
[[ $(realpath "$TMPDIR") == "$TMPDIR" ]]
work=$(mktemp -d "$TMPDIR/wayland.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
wayland-scanner client-header "$xml" "$work/pointer.h"
wayland-scanner private-code "$xml" "$work/pointer.c"
/usr/bin/clang -std=c17 -Wall -Wextra -Werror -I"$work" test/wayland/click.c "$work/pointer.c" -lwayland-client -o "$work/click"
mkdir "$work/app"
cp test/picker/{package.json,bun.lock} "$work/app/"
printf '%s\n' "module.exports = {presets:['module:@react-native/babel-preset']};" > "$work/app/babel.config.js"
(cd "$work/app" && bun install --ignore-scripts --frozen-lockfile --backend=copyfile >/dev/null)
cmp test/picker/bun.lock "$work/app/bun.lock"
if (( !$# )); then set -- legacy dev aot run restart keys-dev keys-aot keys-run; fi
for mode in "$@"; do
  app=Picker
  case $mode in
    legacy) entry=test/picker/index.js ;;
    dev|aot|run|restart) entry=test/picker/modern.js ;;
    keys-dev|keys-aot|keys-run) app=Editor; entry=test/editor/index.js ;;
    *) exit 2 ;;
  esac
  printf '{"name":"%s"}\n' "$app" > "$work/app/app.json"
  cp "$entry" "$work/app/index.js"
  bwrap --ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib /lib64 --symlink usr/bin /bin \
    --ro-bind /etc/ld.so.cache /etc/ld.so.cache --ro-bind /etc/fonts /etc/fonts \
    --ro-bind /etc/passwd /etc/passwd --ro-bind /etc/group /etc/group \
    --dev /dev --tmpfs /tmp --tmpfs /run --unshare-all --proc /proc --die-with-parent --new-session --clearenv \
    --ro-bind "$prefix/bin" /sway/bin --ro-bind "$prefix/lib" /sway/lib --ro-bind "$runtime_lib" /host-lib \
    --ro-bind "$host" /host --ro-bind "$node" /cli/node --ro-bind "$work" /inputs --ro-bind "$root/test/wayland" /test \
    --ro-bind "$root/src" /kit/src --ro-bind "$root/bin" /kit/bin --ro-bind "$root/package.json" /kit/package.json \
    --setenv HOME /tmp/home --dir /tmp/home --chdir /tmp/home --setenv USER "$(id -un)" --setenv LANG C.UTF-8 \
    --setenv PATH /sway/bin:/cli:/usr/bin --setenv LD_LIBRARY_PATH /sway/lib \
    --setenv XDG_RUNTIME_DIR /run/private --perms 0700 --dir /run/private --remount-ro / \
    -- /usr/bin/timeout -k 2 75 bash /test/session.sh "$mode"
done
