#!/bin/bash
set -euo pipefail

if (( $# != 3 )); then
  echo "usage: $0 INPUT_DIR OUTPUT.app APP_ID" >&2
  exit 2
fi

resolve_path() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *)  printf '%s/%s\n' "$PWD" "$1" ;;
  esac
}

INPUT_DIR="$(resolve_path "$1")"
OUTPUT_APP="$(resolve_path "$2")"
APP_ID="$3"

if [[ ! -d "$INPUT_DIR" ]]; then
  echo "error: INPUT_DIR does not exist: $INPUT_DIR" >&2
  exit 1
fi
if [[ ! -f "$INPUT_DIR/bridge.js" ]]; then
  echo "error: missing bridge.js in $INPUT_DIR" >&2
  exit 1
fi
if [[ ! -f "$INPUT_DIR/app.bundle.js" ]]; then
  echo "error: missing app.bundle.js in $INPUT_DIR" >&2
  exit 1
fi
if [[ ! "$APP_ID" =~ ^[A-Za-z0-9.-]+$ ]]; then
  echo "error: invalid APP_ID: $APP_ID" >&2
  exit 1
fi
if [[ "$OUTPUT_APP" != *.app ]]; then
  echo "error: OUTPUT.app must end with .app: $OUTPUT_APP" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"

export CARGO_TARGET_DIR="${UNIKIT_IOS_TARGET_DIR:-$REPO_ROOT/.build/ios-host/cargo-target}"
export IPHONEOS_DEPLOYMENT_TARGET=17.0
TARGET="aarch64-apple-ios-sim"
EXEC_NAME="UniKitHost"

cargo build --locked --manifest-path "$SCRIPT_DIR/Cargo.toml" --target "$TARGET"

LIB_PATH="$CARGO_TARGET_DIR/$TARGET/debug/libunikit_ios_host.a"
if [[ ! -f "$LIB_PATH" ]]; then
  echo "error: missing staticlib: $LIB_PATH" >&2
  exit 1
fi

mkdir -p "$(dirname "$OUTPUT_APP")"
mkdir "$OUTPUT_APP"

xcrun --sdk iphonesimulator swiftc \
  -target arm64-apple-ios17.0-simulator \
  -parse-as-library \
  -import-objc-header "$SCRIPT_DIR/bridge.h" \
  "$SCRIPT_DIR/Sources/HostBridge.swift" \
  "$SCRIPT_DIR/Sources/HostViewController.swift" \
  "$SCRIPT_DIR/Sources/AppDelegate.swift" \
  "$LIB_PATH" \
  -framework UIKit \
  -framework Foundation \
  -framework CoreGraphics \
  -framework QuartzCore \
  -framework JavaScriptCore \
  -o "$OUTPUT_APP/$EXEC_NAME"

cp "$INPUT_DIR/bridge.js" "$OUTPUT_APP/bridge.js"
cp "$INPUT_DIR/app.bundle.js" "$OUTPUT_APP/app.bundle.js"
if [[ -d "$INPUT_DIR/assets" ]]; then
  cp -R "$INPUT_DIR/assets" "$OUTPUT_APP/assets"
fi

cat > "$OUTPUT_APP/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>${EXEC_NAME}</string>
  <key>CFBundleIdentifier</key>
  <string>${APP_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${EXEC_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>1.0</string>
  <key>CFBundleSupportedPlatforms</key>
  <array>
    <string>iPhoneSimulator</string>
  </array>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSRequiresIPhoneOS</key>
  <true/>
  <key>MinimumOSVersion</key>
  <string>17.0</string>
  <key>UIDeviceFamily</key>
  <array>
    <integer>1</integer>
    <integer>2</integer>
  </array>
  <key>UIApplicationSceneManifest</key>
  <dict>
    <key>UIApplicationSupportsMultipleScenes</key>
    <false/>
    <key>UISceneConfigurations</key>
    <dict>
      <key>UIWindowSceneSessionRoleApplication</key>
      <array>
        <dict>
          <key>UISceneConfigurationName</key>
          <string>Default Configuration</string>
          <key>UISceneDelegateClassName</key>
          <string>UniKitSceneDelegate</string>
        </dict>
      </array>
    </dict>
  </dict>
  <key>UILaunchScreen</key>
  <dict/>
  <key>UISupportedInterfaceOrientations</key>
  <array>
    <string>UIInterfaceOrientationPortrait</string>
    <string>UIInterfaceOrientationLandscapeLeft</string>
    <string>UIInterfaceOrientationLandscapeRight</string>
  </array>
</dict>
</plist>
EOF

codesign --force --sign - "$OUTPUT_APP"
printf '%s\n' "$OUTPUT_APP"
