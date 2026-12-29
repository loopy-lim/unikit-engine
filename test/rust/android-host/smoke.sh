#!/bin/bash
# Installs the Android host on an arm64 emulator and checks real screen pixels, adb taps,
# the wake/tick timer path and rotation, using logcat from this app only.
#
#   test/rust/android-host/smoke.sh emulator-PORT                    # bundled fixture bridge
#   test/rust/android-host/smoke.sh emulator-PORT INPUT_DIR APP_ID   # any bridge.js + app.bundle.js
# UNIKIT_APK=path skips the build and installs that APK instead.
set -euo pipefail

if [[ ( $# -ne 1 && $# -ne 3 ) || ! $1 =~ ^emulator-[0-9]+$ ]]; then
  echo "usage: $0 emulator-PORT [INPUT_DIR APP_ID]" >&2
  exit 2
fi
emulator=$1
cd "$(dirname "$0")/../../.."
root=$PWD
here=$root/test/rust/android-host
if (( $# == 3 )); then
  input=$2
  [[ $input == /* ]] || input=$root/$input
  app_id=$3
else
  input=$here/fixture
  app_id=dev.unikit.androidhostfixture
fi
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}
adb=("$sdk/platform-tools/adb" -s "$emulator")
if [[ $("${adb[@]}" shell getprop ro.product.cpu.abi | tr -d '\r') != arm64-v8a ]]; then
  echo "Expected an arm64-v8a emulator" >&2
  exit 1
fi
out=$root/.build/android-host/smoke
mkdir -p "$out"
apk=$out/$app_id.apk
activity=$app_id/dev.unikit.host.UnikitActivity
pixel=$here/pixel.mjs
pass=0

ok() { echo "PASS $1"; pass=$((pass + 1)); }
die() { echo "FAIL $1" >&2; exit 1; }
log() { "${adb[@]}" logcat -d -v brief --pid="$pid" -s UnikitHost:* UnikitJS:* 2>/dev/null; }
screencap() { "${adb[@]}" exec-out screencap -p > "$1"; }
sample() { node "$pixel" "$1" "$2" "$3" | sed -n 2p; }
wait_for() {  # wait_for SECONDS REGEX [COUNT]
  local deadline=$((SECONDS + $1)) need=${3:-1}
  until (( $(log | grep -cE "$2") >= need )); do
    if (( SECONDS >= deadline )); then
      log | grep -E 'FAIL|BLOCKED' >&2 || true
      die "timeout waiting for /$2/ x$need"
    fi
    sleep 0.2
  done
}
read_view() {
  local line
  line=$(log | grep -E 'VIEW [0-9]+x[0-9]+ at' | tail -1 | sed -E 's/^[A-Z]\/[A-Za-z]+\([^)]*\): //')
  # VIEW <w>x<h> at <l>,<t> density <d> logical <lw>x<lh>
  read -r vw vh vl vt density lw lh < <(awk '{gsub(/[x,]/, " "); print $2, $3, $5, $6, $8, $10, $11}' <<< "$line")
  [[ -n ${lh:-} && $vw -gt 0 ]] || die "cannot parse VIEW line: $line"
}

if [[ -n ${UNIKIT_APK:-} ]]; then
  apk=$UNIKIT_APK
else
  "$root/runtime/rust/android/build.sh" "$input" "$apk" "$app_id" > "$out/build.log" 2>&1 \
    || { tail -20 "$out/build.log"; exit 1; }
fi
"${adb[@]}" install -r "$apk" | tail -1
permissions=$("${adb[@]}" shell dumpsys package "$app_id" | tr -d '\r' | awk '
  /requested permissions:/ {reading=1; next}
  reading && /^    [^ ]/ {reading=0}
  reading && NF {print $1}' | LC_ALL=C sort)
if [[ -f $input/network.enabled ]]; then
  [[ $permissions == $'android.permission.INTERNET\nandroid.permission.VIBRATE' ]] || die "unexpected online permissions: $permissions"
  ok "install: $app_id requests INTERNET and VIBRATE only"
else
  [[ $permissions == android.permission.VIBRATE ]] || die "unexpected offline permissions: $permissions"
  ok "install: $app_id requests VIBRATE only"
fi

launch=$("${adb[@]}" shell am start -W -S -n "$activity")
[[ $launch == *'Status: ok'* ]] || die "activity did not start: $launch"
pid=$("${adb[@]}" shell pidof "$app_id" | tr -d '\r')
wait_for 30 'FRAME #0'
sleep 0.5
log | grep -q 'FAIL ' && die "host reported: $(log | grep 'FAIL ' | head -1)"
log | grep -q 'BLOCKED navigation' && die "navigation was attempted"
read_view
screencap "$out/before.png"
ok "frame: Rust published ${lw}x${lh} logical pixels into a ${vw}x${vh} view at ${vl},${vt}"

if (( $# == 1 )); then
  top=$(sample "$out/before.png" $((vl + vw / 2)) $((vt + vh / 4)))
  bottom=$(sample "$out/before.png" $((vl + vw / 2)) $((vt + vh * 3 / 4)))
  [[ $top == '#c02020' && $bottom == '#2040c0' ]] || die "expected red/blue halves, got $top/$bottom"
  ok "pixels: top=$top bottom=$bottom match the fixture tree"
  log | grep -q 'fixture bundle evaluated in worker document=absent' || die "bundle scope: $(log | grep bundle || echo missing)"
  ok "worker: app bundle evaluated globally once without window or document"
  log | grep -q 'BLOCKED GET https://unikit.local/not-allowed.js' || die "unknown URL was not refused"
  log | grep -q 'fixture import blocked' || die "fixture did not observe the refusal"
  ok "offline: unknown URL refused by the host, script continued"

  "${adb[@]}" shell input tap $((vl + vw / 2)) $((vt + vh / 4))
  wait_for 10 'fixture layout 2 '
  sleep 0.5
  screencap "$out/tap.png"
  top=$(sample "$out/tap.png" $((vl + vw / 2)) $((vt + vh / 4)))
  [[ $top == '#20a020' ]] || die "tap did not toggle the top half (got $top)"
  ok "tap: adb tap -> Rust hit -> JS click -> new frame ($top)"

  wait_for 15 'fixture timer fired'
  wait_for 10 'fixture layout 3 '
  sleep 0.5
  screencap "$out/timer.png"
  bottom=$(sample "$out/timer.png" $((vl + vw / 2)) $((vt + vh * 3 / 4)))
  [[ $bottom == '#f0a000' ]] || die "wake/tick timer did not repaint the bottom half (got $bottom)"
  ok "timer: __unikitWake -> __unikitTick -> new frame ($bottom)"

  rotation=$("${adb[@]}" shell settings get system user_rotation | tr -d '\r')
  auto=$("${adb[@]}" shell settings get system accelerometer_rotation | tr -d '\r')
  [[ $rotation == 0 && $auto =~ ^[01]$ ]] || die "rotation test requires a portrait emulator"
  restore_rotation() {
    "${adb[@]}" shell settings put system user_rotation "$rotation"
    sleep 1
    "${adb[@]}" shell settings put system accelerometer_rotation "$auto"
  }
  trap restore_rotation EXIT
  frames_before=$(log | grep -c 'FRAME #')
  "${adb[@]}" shell settings put system accelerometer_rotation 0
  "${adb[@]}" shell settings put system user_rotation 1
  wait_for 20 'fixture size ' 1
  wait_for 20 'FRAME #' "$((frames_before + 1))"
  sleep 1.5
  read_view
  screencap "$out/landscape.png"
  (( vw > vh )) || die "rotation did not resize the view (${vw}x${vh})"
  top=$(sample "$out/landscape.png" $((vl + vw / 2)) $((vt + vh / 4)))
  bottom=$(sample "$out/landscape.png" $((vl + vw / 2)) $((vt + vh * 3 / 4)))
  [[ $top == '#20a020' && $bottom == '#f0a000' ]] || die "landscape colors $top/$bottom"
  ok "resize: ${vw}x${vh} landscape, Rust resized first, JS re-committed ($top/$bottom)"
  restore_rotation
  wait_for 20 'fixture size ' 2
  [[ $("${adb[@]}" shell settings get system user_rotation | tr -d '\r') == "$rotation" &&
     $("${adb[@]}" shell settings get system accelerometer_rotation | tr -d '\r') == "$auto" ]] || die "rotation settings not restored"
  trap - EXIT
  ok "resize: back to portrait"
else
  line=$(log | grep -E 'CLICKABLE #[0-9]+ tag=[0-9]+ box=' | head -1)
  re='box=\[([0-9.]+),([0-9.]+),([0-9.]+),([0-9.]+)\]'
  [[ $line =~ $re ]] || die "no clickable box logged"
  bx=${BASH_REMATCH[1]} by=${BASH_REMATCH[2]} bw=${BASH_REMATCH[3]} bh=${BASH_REMATCH[4]}
  cx=$(node -e "console.log(Math.round($vl + ($bx + $bw / 2) * $vw / $lw))")
  cy=$(node -e "console.log(Math.round($vt + ($by + $bh / 2) * $vh / $lh))")
  grid() {  # 5x5 grid of samples inside the box
    local i x y args=()
    for i in 1 2 3 4 5; do
      x=$(node -e "console.log(Math.round($vl + ($bx + $bw * $i / 6) * $vw / $lw))")
      y=$(node -e "console.log(Math.round($vt + ($by + $bh * $i / 6) * $vh / $lh))")
      args+=("$x" "$y")
    done
    node "$pixel" "$1" "${args[@]}" | sed -n '2,6p'
  }
  before_grid=$(grid "$out/before.png")
  "${adb[@]}" shell input tap "$cx" "$cy"
  wait_for 10 'TAP '
  sleep 1
  screencap "$out/tap.png"
  after_grid=$(grid "$out/tap.png")
  [[ $before_grid != "$after_grid" ]] || die "tap at $cx,$cy changed no pixel inside the box"
  ok "tap: adb tap $cx,$cy -> Rust hit -> JS click -> repainted box"

  # Any text shift inside the list area changes the checksum of the region.
  region=("$((vl + vw * 5 / 100))" "$((vt + vh * 35 / 100))" "$((vw * 45 / 100))" "$((vh * 60 / 100))")
  before_sum=$(node "$pixel" "$out/tap.png" --sum "${region[@]}" | sed -n 2p)
  "${adb[@]}" shell input swipe $((vl + vw / 2)) $((vt + vh * 90 / 100)) $((vl + vw / 2)) $((vt + vh * 30 / 100)) 400
  wait_for 10 '"type":"scroll"'
  sleep 1
  screencap "$out/scroll.png"
  after_sum=$(node "$pixel" "$out/scroll.png" --sum "${region[@]}" | sed -n 2p)
  [[ $before_sum != "$after_sum" ]] || die "swipe changed no pixel in the list area"
  ok "drag: adb swipe -> wheel deltas -> scroll event -> list area repainted ($before_sum -> $after_sum)"
fi

echo "PASS $pass checks ($app_id on $emulator, pid $pid)"
