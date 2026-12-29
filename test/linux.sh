#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
ulimit -c 0
unset PYTHONOPTIMIZE DISPLAY WAYLAND_DISPLAY WAYLAND_SOCKET FB_DRM_DEVICE UNIKIT_DESKTOP_HOST DBUS_SESSION_BUS_ADDRESS AT_SPI_BUS_ADDRESS UNIKIT_DESKTOP_RENDERER UNIKIT_DESKTOP_DAMAGE UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT UNIKIT_DESKTOP_XHR_LOOPBACK_PORT UNIKIT_DESKTOP_WS_LOOPBACK_PORT
mkdir -p .build/test-tmp
state=$(mktemp -d "$PWD/.build/test-tmp/s.XXXXXXXX")
trap 'if (( $? == 0 )); then rm -rf -- "$state"; else echo "Failed test files: $state" >&2; fi' EXIT
export TMPDIR="$state" GSETTINGS_BACKEND=memory
export XDG_CONFIG_HOME="$state/config" XDG_CACHE_HOME="$state/cache" XDG_DATA_HOME="$state/data"
export UNIKIT_DESKTOP_HOST="$PWD/.build/runtime/rn-host"
sha256sum .build/runtime/rn-host
for fixture in access appearance clipboard linking notifications editor text-modes pointer gestures gesture-boundary gesture-worklets discrete-errors drop picker overlays menu-path alerts alert-long sheets fonts images remote-images networking websocket navigation keyboard-scroll pull-refresh rich-text typography svg effects list-layouts lists shelves list-focus list-menu viewport windows storage package refresh dev-menu inspector performance layout-animation animated-live animated-scroll reduced-motion worklet-shutdown worklet-restart reanimated renderer; do
  python3 -B "test/$fixture.py"
  echo "$fixture OK"
done
