#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/paths.sh"
d=$FB_DESKTOP
[[ -x $d/runtime/rn-host ]] || { echo 'Run bun run runtime:build first' >&2; exit 1; }
lock_engines
python3 -B winit-x11.py
bash ../test/native-inputs.sh
bash ../test/cargo-inputs.sh
bash cargo-inputs.sh
cargo fmt --check
/usr/bin/clang++ -x c -std=c17 -Wall -Werror -I. ../test/preferences.c accessibility.c \
  $(pkg-config --cflags --libs gio-2.0) -o "$d/test-prefs"
GSETTINGS_BACKEND=memory G_DEBUG=fatal-warnings timeout 12s "$d/test-prefs"
for probe in response export parent; do
  flags=()
  case "$probe" in
    export) flags=(-Wl,--wrap=fsync,--wrap=g_close);;
    parent) flags=(-I"$d/cmake" "$d/cmake/foreign.c" -lwayland-client);;
  esac
  /usr/bin/clang -std=c17 -Wall -Wextra -Werror -I. "../test/picker/$probe.c" \
    -fsanitize=address,undefined -fno-omit-frame-pointer "${flags[@]}" \
    $(pkg-config --cflags --libs gio-2.0) -o "$d/test-picker-$probe"
  bwrap --dev /dev --proc /proc --ro-bind /usr /usr --ro-bind /etc /etc --symlink usr/lib /lib \
    --symlink usr/lib /lib64 --symlink usr/bin /bin --tmpfs /tmp --size 73728 --tmpfs /run --chdir /tmp \
    --unshare-pid --unshare-ipc --unshare-net --die-with-parent --clearenv --setenv PATH /usr/bin \
    --setenv ASAN_OPTIONS detect_leaks=1:halt_on_error=1 --setenv UBSAN_OPTIONS halt_on_error=1 \
    --setenv HOME /tmp --setenv G_DEBUG fatal-warnings --ro-bind "$d/test-picker-$probe" /test \
    -- timeout 12s /test
done
/usr/bin/clang -std=c17 -Wall -Wextra -Werror -I. ../test/notifications/transport.c desktop-notifications.c \
  $(pkg-config --cflags --libs gio-2.0) -o "$d/test-notification-transport"
bwrap --dev /dev --proc /proc --ro-bind /usr /usr --ro-bind /etc /etc --symlink usr/lib /lib \
  --symlink usr/lib /lib64 --symlink usr/bin /bin --tmpfs /tmp --tmpfs /run --chdir /tmp \
  --unshare-pid --unshare-ipc --unshare-net --die-with-parent --clearenv --setenv PATH /usr/bin \
  --setenv HOME /tmp --setenv G_DEBUG fatal-warnings --ro-bind "$d/test-notification-transport" /test \
  -- timeout 40s /test
cmake -S . -B "$d/probe" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_COMPILER=/usr/bin/clang++ \
  -DDESKTOP_RUNTIME=OFF -DRN="$d/js/node_modules/react-native/ReactCommon" -DDEPS="$cache/native" \
  -DHERMES="$cache/hermes-hermes-v260318099.0.9" \
  -DWEBKIT="$webkit"
ninja -C "$d/probe" -j"${JOBS:-10}" fabric native_runtime
llvm-ar -M <<EOF
create $d/libfabric_bridge.tmp
addlib $d/probe/libfabric.a
addlib $d/probe/engine/libnative_runtime.a
addlib $cache/native/glog/lib/libglog.a
addlib $cache/build/jsi/libjsi.a
save
end
EOF
mv "$d/libfabric_bridge.tmp" "$d/libfabric_bridge.a"
cargo clippy --release --locked --offline --all-targets -- -D warnings
cargo clippy --release --locked --offline --features runtime --bin rn-host --bin unikit-launcher -- -D warnings
cargo test --release --locked --offline --lib --no-run --message-format=json > "$d/tests.json"
test_bin=$(jq -r 'select(.executable!=null)|.executable' "$d/tests.json")
asan=$(/usr/bin/clang++ -print-file-name=libclang_rt.asan-$arch.so)
test -f "$asan"
LD_PRELOAD="$asan" ASAN_OPTIONS=detect_leaks=1:halt_on_error=1 "$test_bin" --test-threads=1
