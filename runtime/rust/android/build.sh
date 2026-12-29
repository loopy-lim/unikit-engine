#!/bin/bash
# Builds an installable debug-signed ARM64 APK around an unmodified RN bundle.
#
#   runtime/rust/android/build.sh INPUT_DIR OUTPUT.apk APP_ID
#
# INPUT_DIR holds bridge.js, app.bundle.js and an optional assets/ directory.
# Uses only the local SDK/NDK (ANDROID_HOME, ANDROID_NDK_HOME), a JDK and cargo.
set -euo pipefail

if [[ $# -ne 3 || ! -d $1 ]]; then
  echo "usage: $0 INPUT_DIR OUTPUT.apk APP_ID" >&2
  exit 2
fi
if [[ $2 != /* ]]; then
  set -- "$1" "$PWD/$2" "$3"
fi
if [[ ! $3 =~ ^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$ ]]; then
  echo "APP_ID must look like com.example.app: $3" >&2
  exit 2
fi
cd "$(dirname "$0")/../../.."
root=$PWD
input=$(cd "$1" && pwd)
output=$2
app_id=$3
host=$root/runtime/rust/android
out=$root/.build/android-host
mkdir -p "$out"
work=$(mktemp -d "$out/apk.XXXXXX")
trap 'rm -rf "$work"' EXIT
target=aarch64-linux-android

for file in bridge.js app.bundle.js; do
  [[ -f $input/$file ]] || { echo "Missing $input/$file" >&2; exit 2; }
done
default_sdk=$HOME/Android/Sdk
if [[ $(uname -s) == Darwin ]]; then default_sdk=$HOME/Library/Android/sdk; fi
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$default_sdk}}
ndk=${ANDROID_NDK_HOME:-$sdk/ndk/29.0.14206865}
api=35
android_jar=$sdk/platforms/android-$api/android.jar
tools=
while IFS= read -r candidate; do
  [[ -x $candidate/aapt2 && -x $candidate/d8 && -x $candidate/apksigner && -x $candidate/zipalign ]] && tools=${candidate%/}
done < <(printf '%s\n' "$sdk"/build-tools/*/ | sort -t. -k1,1n -k2,2n -k3,3n)
[[ -f $android_jar && -d $tools ]] || { echo "Missing SDK platform $api or build-tools under $sdk" >&2; exit 1; }
[[ -d $ndk ]] || { echo "Missing NDK $ndk (set ANDROID_NDK_HOME)" >&2; exit 1; }
ndk_host=$(uname -s | tr '[:upper:]' '[:lower:]')-x86_64
linker=$ndk/toolchains/llvm/prebuilt/$ndk_host/bin/aarch64-linux-android24-clang
[[ -x $linker ]] || { echo "Missing NDK linker $linker" >&2; exit 1; }
if [[ -z ${JAVA_HOME:-} ]]; then
  JAVA_HOME=$(javac -J-XshowSettings:properties -version 2>&1 | awk '/^[[:space:]]*java.home = / {sub(/^.*java.home = /, ""); print}' || true)
  if [[ -z $JAVA_HOME && -x /usr/libexec/java_home ]]; then JAVA_HOME=$(/usr/libexec/java_home); fi
fi
export JAVA_HOME
[[ -n $JAVA_HOME && -x $JAVA_HOME/bin/javac ]] || { echo "javac not found; set JAVA_HOME" >&2; exit 1; }
export PATH=$JAVA_HOME/bin:$PATH

mkdir -p "$work/assets/unikit" "$work/classes" "$work/dex" "$work/lib/arm64-v8a" "$(dirname "$output")"

echo "[1/6] assets"
cp "$host"/web/* "$work/assets/unikit/"
cp "$input/bridge.js" "$input/app.bundle.js" "$work/assets/unikit/"
if [[ -d $input/assets ]]; then
  cp -R "$input/assets" "$work/assets/unikit/assets"
fi
features=()
if [[ -f $input/clay.enabled ]]; then
  clay=$root/.build/clay-mobile-sdk/android-arm64
  mkdir -p "$work/assets/clay"
  cp "$clay/icudtl.dat" "$work/assets/clay/"
  cp "$clay/liblynx_clay_windowless.so" "$work/lib/arm64-v8a/"
  cp "$(dirname "$linker")/../sysroot/usr/lib/aarch64-linux-android/libc++_shared.so" "$work/lib/arm64-v8a/"
  cp "$root"/runtime/rust/clay/{LYNX-LICENSE,LYNX-NOTICE,CLAY-LICENSE,CLAY-LICENSE.flutter} "$work/assets/clay/"
  cp "$clay/UNIKIT-CHANGES" "$work/assets/clay/"
  features=(--no-default-features --features clay)
fi
permission=''
if [[ -f $input/network.enabled ]]; then
  permission='<uses-permission android:name="android.permission.INTERNET" />'
fi
application='<application'
test_sources=()
if [[ $app_id == dev.unikit.networktest && -n ${UNIKIT_ANDROID_TEST_PORT:-} ]]; then
  [[ $UNIKIT_ANDROID_TEST_PORT =~ ^[1-9][0-9]{0,4}$ && $UNIKIT_ANDROID_TEST_PORT -le 65535 ]] || exit 2
  application='<application android:name="dev.unikit.test.Loopback"'
  sed "s/__PORT__/$UNIKIT_ANDROID_TEST_PORT/g" "$root/test/rust/android-host/Loopback.java" > "$work/Loopback.java"
  test_sources+=("$work/Loopback.java")
fi
sed -e "s/__APP_ID__/$app_id/g" -e "s|<!-- NETWORK -->|$permission|" -e "s|<application|$application|" "$host/AndroidManifest.xml" > "$work/AndroidManifest.xml"

echo "[2/6] resources"
"$tools/aapt2" link -o "$work/base.apk" --manifest "$work/AndroidManifest.xml" -I "$android_jar" -A "$work/assets"

echo "[3/6] java"
sources=$(find "$host/java" -name '*.java')
# shellcheck disable=SC2086
javac --release 8 -encoding UTF-8 -Xlint:-options -classpath "$android_jar" -d "$work/classes" $sources ${test_sources[@]+"${test_sources[@]}"}
classes=$(find "$work/classes" -name '*.class')
# shellcheck disable=SC2086
"$tools/d8" --release --min-api 24 --lib "$android_jar" --output "$work/dex" $classes

echo "[4/6] rust"
export CARGO_TARGET_DIR=$out/cargo
export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$linker
export CC_aarch64_linux_android=$linker
export AR_aarch64_linux_android="$(dirname "$linker")/llvm-ar"
locked=()
[[ -f $host/Cargo.lock ]] && locked=(--locked)
cargo build --release "${locked[@]}" ${features[@]+"${features[@]}"} --manifest-path "$host/Cargo.toml" --target "$target" || {
  echo "Rust build failed; if the lock file is stale run: cargo update --manifest-path $host/Cargo.toml" >&2
  exit 1
}
cp "$CARGO_TARGET_DIR/$target/release/libunikit_android.so" "$work/lib/arm64-v8a/"

echo "[5/6] package"
cp "$work/dex/classes.dex" "$work/classes.dex"
(cd "$work" && zip -q -r base.apk classes.dex lib)

echo "[6/6] sign"
keystore=$out/debug.keystore
if [[ ! -f $keystore ]]; then
  "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$keystore" -storepass android -keypass android \
    -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug,O=Android,C=US" >/dev/null 2>&1
fi
"$tools/zipalign" -f -p 4 "$work/base.apk" "$work/aligned.apk"
"$tools/apksigner" sign --ks "$keystore" --ks-pass pass:android --key-pass pass:android \
  --ks-key-alias androiddebugkey --out "$output" "$work/aligned.apk"
"$tools/apksigner" verify "$output"

"$tools/aapt2" dump badging "$output" | grep -E "^(package|sdkVersion|targetSdkVersion|application-label|native-code|uses-permission)" || true
ls -la "$output"
