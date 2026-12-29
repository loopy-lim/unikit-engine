# React Native 앱을 Clay로 실행하기

소스 체크아웃에서 macOS ARM64·x64, Linux x64, Windows x64의 `doctor`, `dev`, `build`, `run`, `package`는 [Lynx 4.3.0](https://github.com/lynx-family/lynx/releases/tag/4.3.0)의 Clay를 기본으로 사용한다. 앱에 Lynx 패키지를 설치하거나 화면을 다시 작성할 필요는 없다.

`--engine clay`는 Clay를 명시적으로 선택한다. SDK가 없거나 호스트를 지원하지 않으면 오류가 나며 다른 렌더러로 재시도하지 않는다. `--engine rust`는 자체 Rust 렌더러, `--engine legacy`는 macOS Hermes + Rustra 또는 기존 Linux 호스트를 선택한다. macOS 로컬 npm 패키지, Linux ARM64, OTA·AOT·네이티브 모듈·링크·다중 창 등 기존 호스트 전용 옵션은 기존 경로를 유지한다. 기존 호스트에서 빌드한 앱을 열 때도 `run --engine legacy`를 사용한다.

## 실행

저장소 루트에서 stable Rust와 `package.json`의 `engines`에 맞는 Node.js를 사용한다. 앱의 기존 의존성은 먼저 설치해야 한다. 검증한 조합은 Node.js 22.21.1, React 19.3.0, RN 0.89.1, Metro 0.88.2, `@react-native/metro-config` 0.89.1이다.

```sh
npm run clay:build
node bin/unikit-engine.mjs doctor /path/to/app
node bin/unikit-engine.mjs dev /path/to/app
node bin/unikit-engine.mjs build /path/to/app
node bin/unikit-engine.mjs run /path/to/app
node bin/unikit-engine.mjs package /path/to/app --id dev.example.notes --output ./Notes
```

`clay:build`는 `unikit-clay`, `unikit-network`와 호스트용 SDK를 빌드한다. 첫 빌드에는 Git, curl, Python(venv·pip 포함, 검증 버전 3.12), 플랫폼 개발 도구(macOS는 Xcode, Windows는 Visual Studio C++와 PowerShell 7), 네트워크와 그래픽 세션이 필요하다. Linux의 화면 없는 환경에서는 `xvfb-run -a npm run clay:build`를 사용한다. SDK와 도구는 앱이 아니라 엔진의 전용 작업 디렉터리 `.build/clay-build-src`에 받는다. 신뢰하는 경로만 사용한다.

- `src/clay-source.mjs`가 Lynx 커밋 `d2e1ad34870e694e823666276824ead235e904bf`를 확인하고 SHA-256으로 검증한 Habitat 0.3.150으로 `clay` 의존성을 동기화한다. 외부 의존성의 다운로드·빌드 스크립트는 해당 Lynx 커밋에 따른다.
- `runtime/rust/clay/shutdown.patch`는 서비스가 작업 스레드보다 먼저 해제되도록 하고, 종료 시점까지 도착한 콜백을 처리하면서 후속 대기 객체도 해제한다. SDK 진단 메시지를 걸러내지 않는다.
- GN·Ninja의 `package_sdk` 결과를 임시 경로에 풀고, 빈 창·커밋 대기·편집 중 종료 검사를 통과한 경우만 `runtime/rust/target/debug/clay-sdk/`에 설치한다. 다음 빌드부터 설치된 파일 해시와 종료 동작을 다시 확인한다. 직접 빌드한 SDK의 `clay-sdk.json`에는 소스 커밋과 로컬 산출물 해시가 있다. 패키지에도 `shutdown.patch`와 `UNIKIT-CHANGES`를 포함한다.
- 작업 경로·동시 작업 수·Python을 지정하거나 캐시된 SDK를 다시 빌드하려면 `npm run clay:source -- --rebuild --work-dir /path/to/empty-work --jobs 6 --python python3.12`를 쓴다. `--rebuild`는 해당 작업 경로의 Ninja 증분 빌드를 사용한다.
- 비교용 `npm run clay:prebuilt`는 설치된 SDK를 공식 릴리스로 **교체**한다. `src/clay-sdk.mjs`에 고정한 ZIP 크기와 SHA-256을 검증하지만 종료 패치는 없다. `npm run test:clay:installed`는 현재 설치된 SDK를 바꾸지 않는다. `npm run clay:build`로 패치 빌드에 복귀한다.

`build`는 Metro 번들과 에셋을 엔진별 캐시에 저장한다. `run`은 같은 엔진으로 빌드한 결과만 연다. `package`는 SDK, 라이선스, Rust 바이너리, 공식 Node 배포판과 JS 브리지를 포함한 폴더를 만든다. 같은 OS와 아키텍처에서 `Notes/start` 또는 `Notes\start.cmd`를 실행한다. Linux에서는 창 시스템과 글꼴 외에 `libepoxy.so.0`, `libexpat.so.1`이 필요하다. 서명된 설치 프로그램은 아니다.

## Android ARM64

Android용 공식 4.3.0 AAR에는 `lynx_windowless_renderer_*`가 없다. 그래서 Android는 별도 [Lynx 커밋](https://github.com/lynx-family/lynx/tree/efcad1ae9d18fc2f773763b7090826d943290bbb)과 Habitat 0.3.151을 쓴다. `runtime/rust/clay-mobile/android.patch`가 소프트웨어 출력용 GN 타깃, NDK 메시지 루프, 네이티브 서비스와 NAPI를 연결한다. 데스크톱과 같은 종료 순서 패치도 적용한다. 기존 Android `LynxView`가 아니다.

소스 체크아웃에서 macOS ARM64·x64 또는 Linux x64로 Android APK를 만들면 Clay를 기본 선택한다. 빌드 호스트에서 Android SDK 35, build-tools, JDK, NDK 27.1.12297006(Clay), NDK 29.0.14206865(JNI), Rust `aarch64-linux-android` 타깃을 준비한다. macOS 기본 경로를 쓰지 않으면 `ANDROID_HOME`을 지정한다.

```sh
npm run clay:android
node bin/unikit-engine.mjs doctor /path/to/app --platform android
node bin/unikit-engine.mjs package /path/to/app --platform android --id dev.example.notes --output ./Notes.apk
ANDROID_SERIAL=emulator-5554 node bin/unikit-engine.mjs run /path/to/app --platform android --id dev.example.notes --output ./Notes.apk
```

`src/clay-android.mjs`는 ARM64 ELF, 16 KiB 페이지 정렬, Rust가 호출하는 심볼을 검사한다. `.build/clay-mobile-sdk/android-arm64/`에 라이브러리·ICU·변경 기록과 해시를 보관한다. 소스와 APK의 엔진이 다르면 실행을 거부한다. 이전 렌더러는 빌드와 실행 양쪽 모두에 `--engine rust`를 지정한다.

`src/mobile.mjs`가 WebView Worker의 RN Fabric 커밋을 Clay 트리로 변환한다. 화면은 WebView가 아니라 Rust가 받은 Clay 픽셀을 `UnikitView`가 표시한다. `unikit-clay-mobile`은 데스크톱과 FFI·LynxML·이미지 검증 코드를 공유한다. 네트워크·저장소는 기존 Rust 서비스를 사용한다. 프로세스당 동시에 한 표면만 허용한다. 같은 스레드에서 기존 표면을 해제한 뒤 새 표면을 만들 수 있으며 논리 픽셀로 렌더링한다. IME 확정 문자열은 처리하지만 조합 중 표시, 여러 Activity, 실기기·스토어 서명은 검증하지 않았다.

`ANDROID_SERIAL=emulator-5554 node test/clay/android-shutdown.mjs`는 한 프로세스에서 빈 표면, 커밋 대기, 클릭과 재렌더링 후 종료를 각각 3회 검사한다. `ANDROID_SERIAL=emulator-5554 node test/clay/android.mjs`는 전용 ARM64 1080×2400, 420 dpi 에뮬레이터에서 고유 ID로 APK를 설치한다. 카운터 색상, `Train` 입력, 마지막 행, 프로세스 재시작 후 저장값을 스크린샷으로 확인하고 테스트 앱만 제거한다. 네트워크는 `ANDROID_SERIAL=emulator-5554 node test/macos/network.mjs --android --clay --https`로 별도 검사한다.

## iOS Simulator 실험 인계

Apple Silicon과 Xcode의 ARM64 Simulator에서 `libLynxClayWindowless.dylib` 링크, ABI 39개 심볼과 `lifecycle` 프로브를 확인했다. 같은 프로세스에서 빈 표면·커밋 대기·렌더링 후 종료를 각각 3회 반복했다. 320×240 프레임의 150×80 요소 측정, 클릭, 색상 변경과 `CLAY_LIFECYCLE_OK`를 확인했다. `destroyed thread host`는 없었지만 `Set duplicated timing_key` 등 다른 로그는 남았다. 이 검사는 RN 앱이나 SpringBoard를 실행하지 않는다.

`runtime/rust/clay-mobile/ios-simulator.patch`는 **모바일 커밋에 `android.patch`와 `shutdown.patch`를 먼저 적용한 상태**에 대한 추가 diff다. Android 작업 디렉터리에서 직접 적용하지 않는다. 실험에는 4.3.0의 일부 동기화된 외부 의존성과 PrimJS `1617842c64d6901494fa0363f8fcd2690fd57446`을 사용했다. 새 체크아웃에서의 재현은 미검증이다. 다음은 macOS에서 별도 작업 디렉터리를 준비했을 때의 재개 절차다.

```sh
ROOT=$PWD
# 별도 모바일 체크아웃과 의존성 준비. Android SDK·NDK 필요.
npm run clay:android -- --work-dir "$ROOT/.build/ios-experiment"
cd "$ROOT/.build/ios-experiment/mobile"
git apply --check "$ROOT/runtime/rust/clay-mobile/ios-simulator.patch"
git apply "$ROOT/runtime/rust/clay-mobile/ios-simulator.patch"
OUT="$PWD/out/UniKitIOS"
mkdir -p "$OUT"
cp "$ROOT/runtime/rust/clay-mobile/ios-simulator.gn" "$OUT/args.gn"
bash tools/env.sh -- buildtools/gn/gn gen out/UniKitIOS --root-target=//platform/darwin/ios/clay_windowless:lynx_clay_windowless
bash tools/env.sh -- buildtools/ninja/ninja -C out/UniKitIOS lynx_clay_windowless
cp third_party/icu/flutter/icudtl.dat "$OUT/"
cd "$ROOT"
python3 runtime/rust/clay/mobile-build/verify_abi.py --platform ios-sim-arm64 --library "$OUT/libLynxClayWindowless.dylib" --include-dir "$OUT/include"
cargo build --locked --manifest-path runtime/rust/Cargo.toml -p unikit-clay-mobile --target aarch64-apple-ios-sim --example lifecycle
SIMCTL_CHILD_UNIKIT_CLAY_TRACE=1 xcrun simctl spawn "${SIMULATOR_UDID:?}" "$ROOT/runtime/rust/target/aarch64-apple-ios-sim/debug/examples/lifecycle" "$OUT"
```

`runtime/rust/ios`의 `clay` Cargo 기능과 Swift 연결은 컴파일까지만 확인했다. `.app`에 `Frameworks/libLynxClayWindowless.dylib`와 `clay/icudtl.dat`를 넣고 서명·실행하는 경로는 남아 있다. iOS CLI는 계속 Rust를 사용한다.

## 데스크톱 렌더링 경로

1. `src/rust.mjs`에서 기존 iOS용 Metro 번들을 Node에서 실행한다. React Native의 ReactFabric JS 렌더러가 `src/rust-fabric.mjs`에 트리를 커밋한다. React 핸들은 이 프로세스 안에 남는다.
2. `src/clay-tree.mjs`가 RN 속성을 허용된 Lynx 노드와 스타일로 바꾼다. 앱 데이터는 JSON으로만 전달한다. 앱의 문자열을 스크립트로 삽입하지 않는다.
3. `runtime/rust/clay/src/sdk.rs`가 공식 라이브러리를 동적으로 로드한다. `lynx_windowless_renderer_create_with_finalizer`와 `lynx_view_create`로 렌더러를 만들고 `lynx_view_load_lynx_ml`로 고정된 `bridge.lynxml`을 한 번 로드한다. 이후 `lynx_view_update_data`로 갱신한다. 별도 Lynx 백그라운드 JS 런타임은 끄지만 Lynx의 메인 스레드 스크립트와 레이아웃 엔진은 사용한다.
4. `bridge.lynxml`은 태그별 노드를 유지하고 변경된 스타일·속성·자식 순서를 반영한다. `boundingClientRect`, `getScrollInfo` 결과와 탭·입력·스크롤 이벤트가 SDK의 네이티브 모듈을 거쳐 RN으로 돌아간다.
5. [공식 windowless 구현](https://github.com/lynx-family/lynx/blob/4.3.0/platform/embedder/windowless/lynx_ui_renderer_windowless.cc)은 `ClayHeadlessEngine`과 `UIDelegateClay`를 생성한다. 실제 픽셀은 Clay의 소프트웨어 출력 콜백에서 온다. Rust는 채널 순서를 변환하고 `winit` 창에 `softbuffer`로 표시한다. GPU 직접 합성은 사용하지 않는다.

`cargo tree --locked --manifest-path runtime/rust/Cargo.toml -p unikit-clay -p unikit-network`에서 두 바이너리 모두 `unikit-renderer`, Taffy, tiny-skia, cosmic-text에 의존하지 않는 것을 확인할 수 있다. 공통 `unikit-assets`가 번들 경로와 원격 이미지 토큰을 검증한다. 원격 이미지는 기존 RN 네트워크 정책을 거쳐 받고 PNG·JPEG 데이터만 Clay에 전달한다. 한 커밋의 이미지 예산은 압축 데이터 32 MiB와 디코딩 후 16,777,216픽셀이다. 이미지가 준비되면 전체 화면을 다시 커밋하지 않고 해당 태그의 로드 결과만 RN에 보낸다.

## 검증과 한계

`npm run test:clay`에는 Bun과 그래픽 세션이 필요하다. Linux에서는 `xvfb-run -a npm run test:clay`로 실행할 수 있다. `test/clay/desktop.mjs`는 실제 RN 번들, Clay 출력 픽셀, `Pressable` 상태 변경, `ScrollView.scrollTo`, 로컬·원격 PNG 로드, 크기 변경, 제어형 `TextInput`의 한글·이모지 입력과 삭제, 전체 선택·복사·잘라내기·붙여넣기와 제출을 검사한다. 이동한 패키지에서는 RN 뷰 측정과 이미지 70개 로드, POSIX에서는 `start`와 CLI `run`의 SIGTERM·SIGINT 종료 코드(143·130)도 확인한다. `test/clay/scroll.mjs`는 휠, 끝으로 이동, 자식 재정렬, 애니메이션 중간 위치, 빈 트리·재마운트를 검사한다. `test/clay/editor.mjs`는 비밀번호 복사·잘라내기 차단, 초점 이동 뒤 늦게 도착한 붙여넣기 무시, 여러 줄 입력의 줄바꿈, 제출 뒤 포커스 유지도 검사한다. 포인터와 키는 호스트에 주입하고 클립보드는 테스트 대역을 쓴다.

- macOS ARM64와 Debian x64 컨테이너(Xvfb, Apple Silicon에서 에뮬레이션)에서 위 동작을 확인했다. macOS에서는 원본 RouteWishlist 앱도 실행해 `Nike` 검색과 장바구니 수량 변경을 확인했다. AdFreeGallery·fooddeliverylex·UzRatesApp·videoCallApp은 초기 화면 픽셀까지만 확인했다. VoiceNote·AssignmentApp·PeerCall은 각각 앱 전용 `Notes`·`LocalPeerCall`·`PeerCall` 모듈이 없어 정상 사용으로 판정하지 않았다. SVG와 네이티브 Animated를 포함한 앱 전체 호환성을 보증하지 않는다.
- Windows x64는 실행 파일 교차 빌드와 SDK 공개 심볼만 확인했다. macOS x64도 SDK 검사만 했다. GPU, 실제 IME 조합 중 표시, OS 클립보드 연동, 중첩 제스처, 화면 읽기, 장시간 메모리 사용량은 미검증이다. 공식 배포본에서는 `UNIKIT_CLAY_TRACE=1`로 종료 시 `destroyed thread host` 경고를 재현했다. macOS ARM64의 패치 빌드에서는 `node test/clay/shutdown.mjs`를 5회 반복해 세 경우 모두 경고 없이 종료했다. 이는 장시간의 누수 검사가 아니며, Lynx의 다른 진단 로그가 전혀 없다는 뜻도 아니다.
- Linux ARM64에는 공식 데스크톱 SDK가 없다. iOS CocoaPods와 Explorer에도 이 임베더가 없어 별도 소스 빌드와 호스트 검증이 필요하다. iOS의 Rust 테스트는 Clay 실행 근거가 아니다.
- LynxML 로더는 실험용 API다. 앱별 네이티브 모듈과 RN 서비스 구현은 SDK가 대신하지 않는다. [Rust 호스트의 RN 호환성 감사](rust.md)는 별도 검사다.
