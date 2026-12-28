#!/usr/bin/env bash
set -euo pipefail
[[ $HOME == /tmp/home && $XDG_RUNTIME_DIR == /run/private && ! -e /dev/dri && ! -e /dev/input ]]
[[ -z ${DISPLAY:-}${WAYLAND_DISPLAY:-}${WAYLAND_SOCKET:-}${DBUS_SESSION_BUS_ADDRESS:-}${SWAYSOCK:-} ]]
export WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_HEADLESS_OUTPUTS=1 WLR_LIBINPUT_NO_DEVICES=1
export XDG_CURRENT_DESKTOP=sway XDG_SESSION_TYPE=wayland GDK_BACKEND=wayland
export XDG_CONFIG_HOME=$HOME/config XDG_CACHE_HOME=$HOME/cache XDG_DATA_HOME=$HOME/data
export GSETTINGS_BACKEND=memory GIO_USE_VFS=local NO_AT_BRIDGE=1
export LIBGL_ALWAYS_SOFTWARE=1 GALLIUM_DRIVER=llvmpipe __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/50_mesa.json
export VK_DRIVER_FILES=/dev/null VK_ICD_FILENAMES=/dev/null VK_LOADER_LAYERS_DISABLE='~implicit~'
export UNIKIT_DESKTOP_HOST=/host UNIKIT_DESKTOP_TRACE_FIXTURE=1
mkdir -p "$XDG_CONFIG_HOME/xdg-desktop-portal" "$XDG_CACHE_HOME" "$XDG_DATA_HOME"
printf '[preferred]\ndefault=gtk\n' > "$XDG_CONFIG_HOME/xdg-desktop-portal/portals.conf"
printf '%s\n' 'xwayland disable' 'swaybg_command -' 'output HEADLESS-1 mode 1280x800' 'default_border none' \
  'seat seat0 fallback true' 'for_window [app_id=".*"] floating enable' > "$HOME/sway.conf"
printf '%s\n' '<busconfig><type>session</type><listen>unix:tmpdir=/run/private</listen>' \
  '<policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy></busconfig>' > /tmp/bus.conf
exec dbus-run-session --config-file=/tmp/bus.conf -- bash -euc '
  sway -c "$HOME/sway.conf" >/tmp/sway.log 2>&1 & server=$!
  trap '\''kill -TERM "$server" 2>/dev/null || :; wait "$server" || :'\'' EXIT
  export SWAYSOCK=/run/private/sway-ipc.$(id -u).$server.sock
  for i in {1..70}; do
    kill -0 "$server" 2>/dev/null || exit 1
    for sock in /run/private/wayland-*; do
      if [[ -S $sock && -S $SWAYSOCK ]]; then
        export WAYLAND_DISPLAY=${sock##*/}
        python3 -B /test/picker.py "$1" 1>&3 2>&4
        exit 0
      fi
    done
    sleep .07
  done
  exit 2
' -- "$1" 3>&1 4>&2 >/tmp/session.log 2>&1
