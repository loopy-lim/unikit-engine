# iOS 페르소나 · 휴대폰 뷰포트 고정/해제 · macOS Swift 모듈 자동 연결

기존 모바일 React Native 앱을 소스 수정 없이 데스크톱에서 실행할 때 생기는 화면·동작 차이를 줄이기 위한 방향과 구현 명세다. OS 자체를 에뮬레이션하지 않고, **단일 RN 런타임 위에서 일관된 iOS 플랫폼 계약 + 선택적 휴대폰 고정 뷰포트 + 네이티브 Swift/Rustra 모듈 자동 연결**을 조합한다.

## 배경: 모바일 RN 앱이 데스크톱에서 달라지는 지점

1. **뷰포트 · SafeArea · StatusBar · Keyboard:** 기본 800×600 가로 창에서는 360~430pt 세로 화면을 전제한 레이아웃이 늘어나거나 하단이 잘린다. SafeArea/StatusBar가 0이고 소프트 키보드 높이 이벤트가 없어 상단 여백이나 `KeyboardAvoidingView` 동작이 달라진다.
2. **플랫폼 정체성 불일치:** Metro 번들은 데스크톱에서도 `platform: 'ios'`로 묶지만, 기존 `PlatformConstants`는 `systemName: 'Linux'|'macOS'`, `interfaceIdiom: 'desktop'|'mac'`, 호스트 OS 버전을 그대로 내려주어 `Platform.OS === 'ios'` 분기와 어긋났다.
3. **폰트 · 텍스트 메트릭 · TextInput:** SF Pro/Roboto 대신 OS 시스템 폰트를 쓰므로 자폭·줄바꿈·말줄임 지점이 달라질 수 있다. `textTransform`, `textShadow*`, `adjustsFontSizeToFit`, `fontVariant`는 공통 텍스트 계층에서 처리하고, 동적 텍스트 색(`PlatformColor`/`DynamicColorIOS`)과 macOS `editor.mm` 세부 타이포그래피는 아직 격차가 남아 있다.
4. **스타일 · 네이티브 UI:** `Modal`, `Switch`, `Alert`, `ActionSheet`, `native-stack` 헤더는 JS 구현을 사용한다. Android `elevation` 그림자, 3D `perspective`/`rotateX`/`rotateY` 변환, ScrollView 바운스/감속 물리감도 모바일과 차이가 있다.
5. **입력 · 네이티브 모듈:** 단일 마우스 포인터 중심이며 `BackHandler`는 iOS 번들에서 no-op이다. 카메라·생체인증·권한·센서 등은 플랫폼 브리지 없이는 동작하지 않는다.

## 채택한 방향

- **OS/VM 에뮬레이션이 아니라 RN/JS 계층의 일관된 iOS 페르소나**를 사용한다. 이미 Metro 번들(`platform: 'ios'`)과 Fabric `iostextinput`이 iOS 기준이므로, `PlatformConstants`·`SafeArea`·`Modal`·`Linking` 계약을 일관화하는 편이 구현 비용 대비 호환성이 높다.
- **휴대폰 뷰포트 고정 모드는 선택·전환 가능하게 둔다.** `--viewport phone`은 기본 고정(390×844)이지만 `--resizable`이나 실행 중 단축키(`Cmd+Shift+L` / `Ctrl+Shift+L`)로 언제든 자유 리사이즈로 풀 수 있다.
- **macOS에서는 Apple 프레임워크(`AVFoundation` 등)와 Swift 모듈을 직접 자동 연결한다.** 앱이 `react-native-vision-camera`를 의존성에 넣거나 `ios/*.swift` 모듈을 추가하면 `unikit doctor`가 정적으로 탐색하고, `dev`/`build`/`package` 시 자동 컴파일·로드한다.

## 1. 뷰포트 고정/해제 모드와 프로파일

구현 위치: [src/viewport.mjs](../src/viewport.mjs), [bin/unikit-engine.mjs](../bin/unikit-engine.mjs), [src/rust-package.mjs](../src/rust-package.mjs), [src/rust-start.mjs](../src/rust-start.mjs), [src/macos.mjs](../src/macos.mjs).

### CLI 옵션

| 옵션 | 값 | 동작 |
| --- | --- | --- |
| `--viewport` | `phone`, `iphone` (390×844), `phone-se` (375×667), `phone-max` (430×932), `tablet`, `ipad` (768×1024), `desktop` (800×600), `WxH` (200~4096) | 초기 논리 창 크기 지정. `phone*` 계열은 기본 고정, 그 외는 기본 리사이즈 가능 |
| `--fixed` / `--resizable` | 플래그(상호 배타) | 창 크기 고정 여부를 강제 지정 |
| `--profile` | `desktop`, `ios`, `ios-phone`, `ios-pad` | `ios*`는 `Platform.constants`를 `systemName: 'iOS'`, `osVersion: '18.0'`으로 통일. `ios-phone`은 `--viewport phone` 포함 |
| `--safe-area` | `none`, `iphone` (`47,0,34,0`), `iphone-se` (`20,0,0,0`), `T,R,B,L` (0~256) | `RNCSafeAreaProvider`, `RNCSafeAreaContext`, `StatusBarManager.HEIGHT`에 같은 inset 전달 |

```sh
unikit dev --profile ios-phone
unikit dev --profile ios-phone --resizable
unikit dev --profile ios-phone --safe-area iphone
unikit build --viewport 412x915 --fixed
unikit run
```

### 실행 중 잠금 전환과 패키징 유지

- **실행 중 전환:** Linux Skia([window.rs](../runtime/rust/skia-window/src/window.rs)), Linux Clay([linux.rs](../runtime/rust/fabric/src/linux.rs)), Clay 독립 호스트([main.rs](../runtime/rust/clay/src/main.rs)), Rust 엔진([window.rs](../runtime/rust/desktop/src/window.rs))에서 `Ctrl+Shift+L`(macOS는 `Cmd+Shift+L`), macOS Portable([mac.mm](../runtime/portable/mac.mm))에서는 `View → Unlock/Lock Window Size` (`Cmd+Shift+L`)로 고정↔자유 리사이즈를 전환한다. 다시 잠그면 초기 크기로 복귀한다.
- **환경 변수:** `UNIKIT_WINDOW_WIDTH`, `UNIKIT_WINDOW_HEIGHT`, `UNIKIT_WINDOW_FIXED` (`1`/`0`), `UNIKIT_IOS_PROFILE` (`ios`), `UNIKIT_INTERFACE_IDIOM` (`phone`/`pad`/`desktop`/`mac`), `UNIKIT_SAFE_AREA_INSETS` (`T,R,B,L`).
- **패키징/재실행 유지:** `build`/`package`가 설정을 `runtime.json`, `start`/`start.cmd`, macOS `.app`의 `Info.plist`(`UniKitViewport`)에 저장한다. `run`에서 새 옵션을 주지 않으면 빌드 시 설정을 유지하고, 명시하면 덮어쓴다.
- **제약:** Linux `--engine legacy`(C++ 호스트)는 해당 옵션을 지원하지 않으며 지정 시 명시적으로 오류를 반환한다.

## 2. iOS 페르소나 및 호환성 보완

- **PlatformConstants 분리 ([init.js](../runtime/portable/init.js), [host.cpp](../runtime/portable/host.cpp)):** 내부 OS 판별(`hostSystem`)과 앱에 노출하는 `PlatformConstants`를 분리했다. `--profile ios`에서도 Linux의 Rustra `Clipboard`·`Linking` 브리지가 계속 동작한다. 기본(옵션 미지정) 실행에서는 기존 호스트 OS 값을 유지한다.
- **macOS `Linking` ([platform.mm](../runtime/portable/platform.mm)):** `NSWorkspace`로 `canOpenURL`, `openURL`, `openSettings`를 연결했다. `file:`, `javascript:`, `data:`, `blob:`, 제어문자, 공백, 자격증명 포함 URL은 차단한다.
- **SafeArea · Modal · 그림자:**
  - `bin/unikit-engine.mjs`의 macOS legacy 경로에서도 `nativePackages`를 계산해 `__unikitLink`와 `RNCSafeAreaContext`가 연결되도록 했다.
  - [Modal.tsx](../src/rn/Modal.tsx)는 뷰포트 폭이 500px 이하일 때 `pageSheet`/`formSheet`를 하단 시트 형태로 표시한다.
  - [desktop-effects.h](../runtime/desktop-effects.h)는 `boxShadow`와 iOS `shadow*`가 없을 때 Android `elevation`을 그림자로 변환한다.

### SafeAreaView·텍스트 변환 공통 보완

- 코어 RN `SafeAreaView`와 `react-native-safe-area-context`의 `RNCSafeAreaView`가 `--safe-area` 값을 실제 Fabric 레이아웃 패딩/마진에 반영하도록 공통 `desktop-safe-area.h` 디스크립터를 추가했다. `src/rn/SafeAreaView.tsx`의 no-op 대체는 제거했다. Skia·Clay·macOS Portable C++ 호스트와 `rust-fabric.mjs` Node 브리지가 같은 `edges`/`mode` 계약을 따른다.

  전역 창 inset을 모든 대상 뷰에 적용하므로 뷰가 이미 안전 영역 안에 있을 때 위치만큼 깎는 계산, 퍼센트·`auto` 패딩, `cornerAdaptation`은 지원하지 않는다.
- `Text`의 `textTransform`(`uppercase`/`lowercase`/`capitalize`)을 `fabric.cpp`의 공통 텍스트 준비 단계에서 fragment별로 적용해 측정·그리기·`onTextLayout` 결과를 일치시켰다. 1:1 유니코드 케이스 매핑이며 길이가 변하는 케이스 매핑은 지원하지 않는다.

## 3. macOS Swift 모듈 자동 연결과 `AVFoundation` 카메라

구현 위치: [src/swift-modules.mjs](../src/swift-modules.mjs), [src/rust-swift.mjs](../src/rust-swift.mjs), [runtime/portable/swift/](../runtime/portable/swift/), [runtime/portable/swift-bridge.mm](../runtime/portable/swift-bridge.mm), [src/rn/adapters/vision-camera.js](../src/rn/adapters/vision-camera.js).

### 탐색 규칙 (`unikit doctor`는 읽기 전용)

macOS에서 다음 세 경로를 자동 탐색하며 `doctor`는 코드를 실행하거나 컴파일하지 않는다.

1. **내장 브리지 자동 연결:** 앱 의존성에 `react-native-vision-camera`가 있으면 [UniKitCamera.swift](../runtime/portable/swift/UniKitCamera.swift)와 [vision-camera.js](../src/rn/adapters/vision-camera.js) 어댑터를 자동 연결한다.
2. **앱 내부 Swift 모듈:** 앱의 `ios/`(깊이 2 이하, `Pods`/`build`/심볼릭 링크 제외)와 `unikit-swift/`에서 `func unikitRegisterSwiftModule()`를 선언한 `.swift` 파일을 찾아 `import` 문에서 허용된 Apple 프레임워크를 추론한다.
3. **패키지 메타데이터(`unikitSwift`):** 직접 의존성의 `package.json`에 `platforms`, `module`, `sources`, `frameworks`, 선택적 `packageEntry`를 선언할 수 있다. 모든 경로는 `realpathSync` + `inside()`로 패키지 루트 내부인지 검증하고, 핵심 내장 모듈 이름(`PlatformConstants`, `Clipboard` 등)과의 충돌을 거부한다.

### Swift 모듈 작성 형식

```swift
import Foundation

public func unikitRegisterSwiftModule() -> UniKitSwiftModule {
  let mod = UniKitSwiftModule(name: "MyDeviceBridge")
  mod.method("ping") { args in
    let name = (args["name"] as? String) ?? "unikit"
    return "pong:\(name)"
  }
  mod.asyncMethod("slowWork") { _ in
    return ["ok": true]
  }
  return mod
}
```

- `method`는 동기 호출, `asyncMethod`는 백그라운드에서 실행되는 Promise 호출이다.
- 컴파일 결과는 내용 SHA-256 기준으로 `.build/swift-modules/<hash>/lib<Module>.dylib`에 캐시한다.
- **실행 경로:**
  - 기본 macOS Clay/Rust 경로(`src/rust.mjs`): [unikit-swift-runner.c](../runtime/portable/swift/unikit-swift-runner.c)를 통해 동기(`execFileSync`)·비동기(`execFile`) 호출.
  - macOS Portable 경로(`--engine legacy`): [swift-bridge.mm](../runtime/portable/swift-bridge.mm)가 `dlopen`으로 로드해 JSI `nativeModuleProxy`에 등록하고, `asyncMethod`는 `dispatch_async` + `CallInvoker`로 JS 스레드를 막지 않는다.
- **카메라 미리보기와 서명 업데이트:**
  - `UniKitCamera`는 실제 `AVFoundation`으로 `getCameraPermissionStatus`, `requestCameraPermission`(비동기), `getAvailableCameraDevices`, `capturePhoto`(비동기)를 제공한다. 권한이 없거나 장치가 없으면 가짜 성공 없이 오류를 반환한다.
  - 촬영 결과의 미리보기 JPEG는 4 MiB 이하(초과 시 `ImageIO` 1600px 축소)의 `dataUri`로 반환되며, [src/rust-images.mjs](../src/rust-images.mjs)가 유효한 `data:image/(png|jpeg);base64,...`를 `unikit-image:<token>`으로 스테이징해 Clay·Rust·macOS Portable 모두에서 표시한다.
  - `.app` 빌드 시 `Frameworks/SwiftModules/`에 동봉하고 `NSCameraUsageDescription`을 `Info.plist`에 기록한다. 서명 업데이트(`UniKitRuntime`) 지문에 Swift dylib 해시를 포함하고, `patchMacApp`은 Swift 구성이 바뀌면 새 앱 빌드를 요구한다.

## 검증 현황

### 통과한 자동 검사

- `bun run test` — 통과(플랫폼 스킵 포함) ([test/viewport-profile.test.mjs](../test/viewport-profile.test.mjs), [test/swift-modules.test.mjs](../test/swift-modules.test.mjs) 포함: 실제 `swiftc` 컴파일, `AVFoundation` 권한/장치 조회, 동기·비동기 커스텀 Swift 모듈, 예약명/경로 탈출/잘못된 base64 차단, `dataUri`→`unikit-image`→`clayTree` 통과)
- `cargo test --locked --manifest-path runtime/rust/Cargo.toml --workspace`
- `cargo check --locked --manifest-path runtime/rust/Cargo.toml --workspace --all-features`
- `xcrun clang++ -std=c++20 -fobjc-arc -fsyntax-only` (`runtime/portable/platform.mm`, `runtime/portable/swift-bridge.mm`)

### 미검증 (`BLOCKED`) 및 다음 세션 할 일

1. **macOS 네이티브 호스트 전체 빌드·실화면 검증:** `bash runtime/portable/build-macos.sh`로 `app_host`·`rustra-host` 전체 링크를 확인하고, 실제 창에서 `--profile ios-phone`, `Cmd+Shift+L` 잠금 전환, `Info.plist` `UniKitViewport` 기반 `.app` 실행 및 `patchMacApp` Swift 변경 거부를 확인한다.
2. **실물 카메라 검증 및 라이브 프리뷰 스트리밍:** 현재 `UniKitCamera`는 사진 촬영(`capturePhoto`) 후 스냅샷 미리보기까지 구현되어 있다. 다음 세션에서 실물 Mac 카메라로 TCC 권한 요청·촬영을 검증하고, `AVCaptureVideoDataOutput` 기반 실시간 프리뷰 프레임 스트리밍을 연결한다.
3. **추가 iOS/Swift 자동 연결 모듈 확장:** `react-native-vision-camera`와 같은 패턴으로 자주 쓰이는 모바일 패키지(`react-native-image-picker`의 `launchCamera`, `react-native-permissions`, `expo-haptics`/`react-native-haptic-feedback`, `react-native-biometrics`, `react-native-share`, 위치/알림 등)를 macOS Swift 내장 모듈 및 Linux Rustra 플러그인으로 확장한다.
4. **모바일 RN 시각·입력 잔여 격차 축소:** Linux Xvfb/Windows 실화면에서 뷰포트 고정·전환을 검증하고, 동적 텍스트 색(`PlatformColor`/`DynamicColorIOS`), macOS `editor.mm` 세부 타이포그래피, 기본 폰트 메트릭 정렬을 보완한다.
5. **표준 Swift/ObjC RN 패키지 호환성 확대:** 현재 앱/패키지 Swift 모듈은 `unikitRegisterSwiftModule()` 진입점을 사용한다. 기존 iOS RN 패키지의 `RCT_EXPORT_MODULE` / `@objc` / TurboModule 스펙을 더 적은 보일러플레이트로 자동 래핑하는 코드젠 또는 브리지 레이어를 설계한다.
