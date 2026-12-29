# React Native 앱을 Clay로 실행하기

소스 체크아웃에서 macOS ARM64·x64, Linux x64, Windows x64의 `doctor`, `dev`, `build`, `run`, `package`는 [Lynx 4.3.0](https://github.com/lynx-family/lynx/releases/tag/4.3.0)의 Clay를 기본으로 사용한다. 앱에 Lynx 패키지를 설치하거나 화면을 다시 작성할 필요는 없다.

`--engine clay`는 Clay를 명시적으로 선택한다. SDK 준비에 실패하거나 호스트를 지원하지 않으면 오류를 내며 다른 렌더러로 재시도하지 않는다. `--engine rust`는 자체 Rust 렌더러, `--engine legacy`는 macOS Hermes + Rustra 또는 기존 Linux 호스트를 선택한다. macOS 로컬 npm 패키지, Linux ARM64, OTA·AOT·네이티브 모듈·링크·다중 창 등 기존 호스트 전용 옵션은 기존 경로를 유지한다. 기존 호스트에서 빌드한 앱을 열 때도 `run --engine legacy`를 사용한다.

## 실행

저장소 루트에서 stable Rust와 `package.json`의 `engines`에 맞는 Node.js를 사용한다. 앱의 기존 의존성은 먼저 설치해야 한다. 검증한 조합은 Node.js 22.21.1, React 19.3.0, RN 0.89.1, Metro 0.88.2, `@react-native/metro-config` 0.89.1이다.

```sh
export PATH="$PWD/bin:$PATH"
cd /path/to/app
unikit dev
unikit doctor
unikit build
unikit run
unikit package --id dev.example.notes --output ./Notes
```

`dev`, `build`, `package`는 엔진 저장소에서 Rust 호스트를 준비하고, SDK가 없거나 관리 중인 파일의 해시가 다르면 소스에서 다시 빌드한다. 이전 설치본은 새 SDK 검증이 끝날 때까지 보존한다. 매니페스트가 없는 디렉터리는 덮어쓰지 않는다. Linux에서 디스플레이가 없으면 SDK 종료 검사에 `xvfb-run`을 사용한다. 앱 창을 열려면 디스플레이가 필요하다. `doctor`는 설치하지 않는다.

데스크톱과 모바일 `--standalone`에서 `doctor`의 `nativePackages`는 직접 선언한 의존성을 상위 `node_modules`까지 탐색한다. `adapter`는 엔진 내장 연결 이름이며 해당 패키지 전체 API가 동작한다는 뜻은 아니다. 현재 AsyncStorage, Safe Area의 초기 창 크기와 0 인셋, 데스크톱 Clipboard의 문자열, Clay SVG의 일부 도형과 그라데이션, `react-native-screens`의 비활성 탭 숨김을 지원한다. Linux에서 UzRatesApp의 Converter → Settings → Rates 전환 후 첫 화면과 동일한 픽셀을 확인했다. 환율 데이터 로드와 네이티브 스택 전환 전체를 검증한 것은 아니다. 임의의 Pod·Gradle 모듈을 컴파일하지 않는다. 앱 이름이 다르고 `--app`을 지정하지 않았다면 `LogBox` 외 등록 키가 하나일 때만 그 키로 실행한다.

수동 빌드 명령 `npm run clay:build`는 `unikit-clay`, `unikit-network`와 호스트용 SDK를 빌드한다. 첫 빌드에는 Git, curl, Python(venv·pip 포함, 검증 버전 3.12), 플랫폼 개발 도구(macOS는 Xcode, Windows는 Visual Studio C++와 PowerShell 7), 네트워크와 그래픽 세션이 필요하다. Linux의 화면 없는 환경에서는 `xvfb-run -a npm run clay:build`를 사용한다. SDK와 도구는 앱이 아니라 엔진의 전용 작업 디렉터리 `.build/clay-build-src`에 받는다. 신뢰하는 경로만 사용한다.

- `src/clay-source.mjs`가 Lynx 커밋 `d2e1ad34870e694e823666276824ead235e904bf`를 확인하고 SHA-256으로 검증한 Habitat 0.3.150으로 `clay` 의존성을 동기화한다. 외부 의존성의 다운로드·빌드 스크립트는 해당 Lynx 커밋에 따른다.
- `runtime/rust/clay/shutdown.patch`는 서비스가 작업 스레드보다 먼저 해제되도록 하고, 종료 시점까지 도착한 콜백을 처리하면서 후속 대기 객체도 해제한다. SDK 진단 메시지를 걸러내지 않는다.
- Linux x64에서는 Clay와 Skia의 시스템 글꼴 대체 기능을 켠다. `runtime/rust/clay/fontconfig.gn`이 Lynx 소스에 없는 GN 타깃을 제공한다. 빌드에는 Fontconfig 개발 패키지(Ubuntu의 `libfontconfig1-dev`)가 필요하다. 설치와 패키지 복사 때 `fontconfig.gn`의 SHA-256을 확인한다. 이 파일이 없는 이전 Linux 패치 SDK는 `--rebuild`로 다시 빌드한다.
- GN·Ninja의 `package_sdk` 결과를 임시 경로에 풀고, 빈 창·커밋 대기·편집 중 종료 검사를 통과한 경우만 `runtime/rust/target/debug/clay-sdk/`에 설치한다. 다음 빌드부터 설치된 파일 해시와 종료 동작을 다시 확인한다. 직접 빌드한 SDK의 `clay-sdk.json`에는 소스 커밋과 로컬 산출물 해시가 있다. 패키지에도 `shutdown.patch`와 `UNIKIT-CHANGES`를 포함한다.
- 작업 경로·동시 작업 수·Python을 지정하거나 캐시된 SDK를 다시 빌드하려면 `npm run clay:source -- --rebuild --work-dir /path/to/empty-work --jobs 6 --python python3.12`를 쓴다. `--rebuild`는 해당 작업 경로의 Ninja 증분 빌드를 사용한다.
- 비교용 `npm run clay:prebuilt`는 설치된 SDK를 공식 릴리스로 **교체**한다. `src/clay-sdk.mjs`에 고정한 ZIP 크기와 SHA-256을 검증하지만 종료 패치는 없다. `npm run test:clay:installed`는 현재 설치된 SDK를 바꾸지 않는다. `npm run clay:build`로 패치 빌드에 복귀한다.

`build`는 Metro 번들과 에셋을 엔진별 캐시에 저장한다. `run`은 같은 엔진으로 빌드한 결과만 연다. `package`는 SDK, 라이선스, Rust 바이너리, 공식 Node 배포판과 JS 브리지를 포함한 폴더를 만든다. 같은 OS와 아키텍처에서 `Notes/start` 또는 `Notes\start.cmd`를 실행한다. Linux에서는 창 시스템과 글꼴 외에 `libepoxy.so.0`, `libexpat.so.1`, 패치 SDK의 경우 `libfontconfig.so.1`이 필요하다. 한글 표시는 `fonts-noto-cjk` 같은 시스템 글꼴이 필요하다. 서명된 설치 프로그램은 아니다.

## 모바일 RN 프로젝트 통합

모바일에서 `--engine clay`는 앱의 RN 런타임, Fabric, TurboModule, autolinking, codegen을 그대로 사용한다. `src/fabric-mobile.mjs`가 설치된 의존성까지 임시 폴더에 복사해 그 안에서만 빌드한다. 앱 자체의 빌드 스크립트와 모듈을 실행하므로 신뢰하는 프로젝트에서만 사용한다. 앱 밖을 가리키는 심볼릭 링크, 커스텀 진입 Activity 등은 지원하지 않는다. 앱의 네이티브 프로젝트가 없으면 실패한다. 앱을 통째로 대체하는 비교용 호스트는 명시적으로 `--standalone`을 지정해야 한다.

Android의 `runtime/fabric/android/ClayRoot.java`는 RN의 `ReactRootView`를 그대로 유지하고 Fabric `UIManagerListener`와 그리기 직전의 마운트 상태를 읽는다. `MountedTree.java`는 RN이 계산한 좌표·크기와 텍스트·색·변환을 Lynx 노드로 변환한다. 화면 캡처를 보내지 않는다. 별도 스레드에서 Rust JNI → Lynx Embedder → Clay가 그린 픽셀을 표시한다. `renderer` 빌드에서는 독립 호스트용 네트워크와 저장소를 연결하지 않는다. RN이 이벤트, 접근성, Yoga 레이아웃, 스크롤과 네이티브 애니메이션을 계속 처리한다. 모든 RN 네이티브 뷰 생성을 없애는 방식은 아니다.

현재 Android는 표준 `android/app` 모듈과 `ReactActivity`를 사용하는 단일 화면 루트가 대상이다. `TextInput`, 이미지 등 네이티브 위젯은 Clay 프레임 위에 합성한다. 뒤에서 그리는 불투명한 직사각형이 위젯을 덮는 부분은 잘라 낸다. 반투명·둥근 영역을 포함하는 임의의 교차 순서, 복합 텍스트 스타일, 커스텀 그리기, 모달·다중 표면과 모든 변환을 지원하지 않는다. `build`와 `package --output PATH`는 기본적으로 앱의 원래 ID를 유지한다. 별도 ID가 필요하면 `--id`를 지정한다. APK는 테스트 서명이며 배포용이 아니다. `doctor`의 `nativeProject`와 `autolinking`은 경로와 빌드 방식을 나타내며 개별 라이브러리의 호환성 검증 결과는 아니다.

## Android ARM64

Android용 공식 4.3.0 AAR에는 `lynx_windowless_renderer_*`가 없다. 그래서 Android는 별도 [Lynx 커밋](https://github.com/lynx-family/lynx/tree/efcad1ae9d18fc2f773763b7090826d943290bbb)과 Habitat 0.3.151을 쓴다. `runtime/rust/clay-mobile/android.patch`가 소프트웨어 출력용 GN 타깃, NDK 메시지 루프, 네이티브 서비스와 NAPI를 연결한다. 데스크톱과 같은 종료 순서 패치도 적용한다. 기존 Android `LynxView`가 아니다.

소스 체크아웃에서 macOS ARM64·x64 또는 Linux x64로 Android APK를 만들면 Clay를 기본 선택한다. 앱의 Gradle wrapper와 프로젝트에서 요구하는 SDK·NDK(검증한 RN 템플릿은 SDK 37, NDK 28.2.13676358), build-tools, JDK, NDK 27.1.12297006(Clay), NDK 29.0.14206865(JNI), Rust `aarch64-linux-android` 타깃을 준비한다. `ANDROID_HOME` 또는 `ANDROID_SDK_ROOT`가 없으면 macOS에서는 `~/Library/Android/sdk`, Linux에서는 `~/Android/Sdk`를 확인한다. `JAVA_HOME`이 없으면 Gradle wrapper가 PATH의 Java를 사용한다. 진입점은 기존 RN Gradle plugin이 정한다. `ENTRY_FILE`, 앱의 `react.entryFile`, `index.android.js`, `index.js` 순서를 유지하며 `--entry`를 지정한 경우에만 명시적으로 바꾼다. `doctor`의 `entry: null`은 Gradle에 맡긴다는 뜻이다. 데스크톱 호스트의 Metro 버전 조건을 앱의 네이티브 빌드에 강제하지 않는다.

```sh
npm run clay:android
node bin/unikit-engine.mjs doctor /path/to/app --platform android
node bin/unikit-engine.mjs package /path/to/app --platform android --id dev.example.notes --output ./Notes.apk
node test/clay/android-apk.mjs ./Notes.apk
ANDROID_SERIAL=emulator-5554 node bin/unikit-engine.mjs run /path/to/app --platform android --id dev.example.notes --output ./Notes.apk
```

`src/clay-android.mjs`는 ARM64 ELF, 16 KiB 페이지 정렬, Rust가 호출하는 심볼을 검사한다. `.build/clay-mobile-sdk/android-arm64/`에 라이브러리·ICU·변경 기록과 해시를 보관한다. 소스와 APK의 엔진이 다르면 실행을 거부한다. 이전 렌더러는 빌드와 실행 양쪽 모두에 `--engine rust`를 지정한다.

기기 없이 `node test/rust/mobile.mjs android ./Counter.apk --clay`로 픽스처를 빌드하고 `node test/clay/android-apk.mjs ./Counter.apk`로 검사할 수 있다. 검사기는 `unzip`과 NDK 도구로 SDK·ICU·변경 고지 일치, DEX·RN 번들, ARM64 라이브러리의 LOAD 정렬과 JNI 심볼을 확인한다. 설치·입력·재실행은 검사하지 않는다.

Hermes와 AsyncStorage가 설치된 표준 앱 및 잠금 해제된 전용 에뮬레이터에서 `ANDROID_SERIAL=emulator-5554 node test/clay/fabric-android.mjs /path/to/app`으로 RN 통합을 검사한다. 임시 사본에 테스트 진입점을 추가한다. ARM64 변환을 지원하는 x86_64 AVD 실행은 ARM64 하드웨어 검증이 아니다.

### Android 독립 호스트 비교 (`--standalone`)

이 경로에서만 `src/mobile.mjs`가 WebView Worker의 RN Fabric 커밋을 Clay 트리로 변환한다. 화면은 WebView가 아니라 Rust가 받은 Clay 픽셀을 `UnikitView`가 표시한다. `unikit-clay-mobile`은 데스크톱과 FFI·LynxML·이미지 검증 코드를 공유한다. 네트워크·저장소는 기존 Rust 서비스를 사용한다. 프로세스당 동시에 한 표면만 허용한다. 같은 스레드에서 기존 표면을 해제한 뒤 새 표면을 만들 수 있으며 논리 픽셀로 렌더링한다. Android의 `setComposingText`와 `commitText`는 편집 중인 태그에 전달한다. `deleteSurroundingText`는 선택 범위 양쪽의 UTF-16 길이를 한 번에 전달한다. 이 동작은 Linux Clay 편집기에 같은 메시지를 주입해 검사했다. 최신 APK의 IME 조합·삭제, 여러 Activity, 실기기·스토어 서명은 검증하지 않았다.

`ANDROID_SERIAL=emulator-5554 node test/clay/android-shutdown.mjs`는 한 프로세스에서 빈 표면, 커밋 대기, 클릭과 재렌더링 후 종료를 각각 3회 검사한다. `ANDROID_SERIAL=emulator-5554 node test/clay/android.mjs`는 전용 ARM64 1080×2400, 420 dpi 에뮬레이터에서 고유 ID로 APK를 설치한다. 카운터 색상, `Train` 입력, 마지막 행, 프로세스 재시작 후 저장값을 스크린샷으로 확인하고 테스트 앱만 제거한다. 네트워크는 `ANDROID_SERIAL=emulator-5554 node test/macos/network.mjs --android --clay --https`로 별도 검사한다.

## iOS Simulator 실험 인계

`src/fabric-ios.mjs`는 임시 사본의 앱 타깃에만 로컬 Pod `UniKitClay`를 추가한다. 단일 `.xcodeproj`와 같은 이름의 앱 타깃·스킴, `use_react_native!`가 있는 Podfile을 사용한다. 앱의 CocoaPods autolinking·codegen과 Xcode 번들 빌드 단계를 사용한다. Gemfile이 있으면 설치된 번들의 `bundle exec pod install`을 사용하며, 실패하면 다른 버전으로 재시도하지 않는다. `--entry`를 생략하면 Xcode의 기존 진입점 설정을 유지한다.

`runtime/fabric/ios/Sources/UniKitClayMountHook.mm`은 RN 0.89.1의 `RCTContentDidAppearNotification`에서 마운트한 루트를 얻는다. UIKit의 실제 좌표, 스크롤, 텍스트 속성, 색상과 변환을 `CADisplayLink`에서 읽어 변경된 장면만 Rust `renderer`로 보낸다. `UniKitClayRenderer`가 반환된 픽셀을 터치를 받지 않는 레이어에 표시한다. 입력기·이미지·그 밖의 네이티브 컴포넌트 영역은 마스크로 비워 원래 UIKit 뷰를 노출한다. 프로세스당 한 표면만 지원한다. 매 프레임 트리 비교 비용, 마스크와 다른 뷰의 교차 순서, 모달, 커스텀 화면, 모든 글꼴·레이아웃의 일치를 보장하지 않는다.

Xcode와 CocoaPods, Python 3.10 이상, Apple Silicon은 Rust `aarch64-apple-ios-sim`, Intel은 `x86_64-apple-ios`가 필요하다. 소스 체크아웃은 두 아키텍처에서 기본적으로 RN과 Clay를 연결한다. `dev`와 `run`에는 전용 `SIMULATOR_UDID`를 지정한다. `--standalone` Clay 비교 호스트는 Apple Silicon만 지원한다. 실제 iPhone용 빌드나 배포 서명은 아니다.

```sh
export SIMULATOR_UDID='전용으로-부팅한-시뮬레이터-UDID'
node src/clay-ios.mjs --python python3.12 --lifecycle
node bin/unikit-engine.mjs build /path/to/app --platform ios --output ./Notes.app
node bin/unikit-engine.mjs run /path/to/app --platform ios --output ./Notes.app
bash test/clay/fabric-ios-tree.sh
node test/clay/fabric-ios.mjs /path/to/app --ui
```

SDK 자동 준비는 Android APK나 NDK를 거치지 않는다. `.build/clay-ios-src`의 고정 모바일 소스에 Android windowless·종료 순서·iOS 패치를 차례로 적용한다. 기존 빌드 출력은 `UNIKIT_IOS_CLAY_OUT`으로 지정한다. Mach-O 아키텍처와 Simulator 플랫폼, 심볼과 C++ 링크를 검증하고 `.build/clay-mobile-sdk/ios-sim-{arm64,x64}`에 설치한다. 앱에는 `Frameworks/libLynxClayWindowless.dylib`와 `clay/icudtl.dat`를 넣고 라이브러리와 앱 순서로 임시 서명한다.

`--lifecycle`은 네이티브 표면의 생성·커밋·픽셀·클릭·종료를 검사한다. `fabric-ios-tree.sh`는 UIKit 테스트 뷰로 텍스트와 좌표, 네이티브 입력 영역을 검사한다. 둘 다 RN 앱 실행 검사는 아니다. `fabric-ios.mjs`는 Hermes·AsyncStorage가 설치된 표준 RN 프로젝트 사본에서 서명, 설치, Clay 프레임 로그와 준비 화면의 픽셀을 검사한다. `--ui`는 CocoaPods의 `xcodeproj` Ruby gem으로 임시 XCTest 타깃을 만들어 탭·애니메이션·스크롤·입력 필드와 겹친 사각형·저장 복원을 검사한다. iOS 26 Intel 시뮬레이터의 실행 결과와 ARM64 빌드 검증은 [검증 범위](../STATUS.md)에 구분해 기록했다.

## 데스크톱 렌더링 경로

1. `src/rust.mjs`에서 기존 iOS용 Metro 번들을 Node에서 실행한다. React Native의 ReactFabric JS 렌더러가 `src/rust-fabric.mjs`에 트리를 커밋한다. React 핸들은 이 프로세스 안에 남는다.
2. `src/clay-tree.mjs`가 RN 속성을 허용된 Lynx 노드와 스타일로 바꾼다. 앱 데이터는 JSON으로만 전달한다. 앱의 문자열을 스크립트로 삽입하지 않는다.
3. `runtime/rust/clay/src/sdk.rs`가 공식 라이브러리를 동적으로 로드한다. `lynx_windowless_renderer_create_with_finalizer`와 `lynx_view_create`로 렌더러를 만들고 `lynx_view_load_lynx_ml`로 고정된 `bridge.lynxml`을 한 번 로드한다. 이후 `lynx_view_update_data`로 갱신한다. 별도 Lynx 백그라운드 JS 런타임은 끄지만 Lynx의 메인 스레드 스크립트와 레이아웃 엔진은 사용한다.
4. `bridge.lynxml`은 태그별 노드를 유지하고 변경된 스타일·속성·자식 순서를 반영한다. `boundingClientRect`, `getScrollInfo` 결과와 탭·입력·스크롤 이벤트가 SDK의 네이티브 모듈을 거쳐 RN으로 돌아간다.
5. [공식 windowless 구현](https://github.com/lynx-family/lynx/blob/4.3.0/platform/embedder/windowless/lynx_ui_renderer_windowless.cc)은 `ClayHeadlessEngine`과 `UIDelegateClay`를 생성한다. 실제 픽셀은 Clay의 소프트웨어 출력 콜백에서 온다. Rust는 채널 순서를 변환하고 `winit` 창에 `softbuffer`로 표시한다. GPU 직접 합성은 사용하지 않는다.

`cargo tree --locked --manifest-path runtime/rust/Cargo.toml -p unikit-clay -p unikit-network`에서 두 바이너리 모두 `unikit-renderer`, Taffy, tiny-skia, cosmic-text에 의존하지 않는 것을 확인할 수 있다. 공통 `unikit-assets`가 번들 경로와 원격 이미지 토큰을 검증한다. 원격 이미지는 기존 RN 네트워크 정책을 거쳐 받고 PNG·JPEG 데이터만 Clay에 전달한다. 한 커밋의 이미지 예산은 압축 데이터 32 MiB와 디코딩 후 16,777,216픽셀이다. 이미지가 준비되면 전체 화면을 다시 커밋하지 않고 해당 태그의 로드 결과만 RN에 보낸다.

## 검증과 한계

`npm run test:clay`에는 Bun과 그래픽 세션이 필요하다. Linux에서는 `xvfb-run -a npm run test:clay`로 실행할 수 있다. `test/clay/desktop.mjs`는 실제 RN 번들, Clay 출력 픽셀, `Pressable` 상태 변경, `ScrollView.scrollTo`, 로컬·원격 PNG 로드, 크기 변경, 제어형 `TextInput`의 한글·이모지 입력과 삭제, 전체 선택·복사·잘라내기·붙여넣기와 제출을 검사한다. 앱 바깥으로 이동한 패키지에서는 RN 뷰 측정과 이미지 70개 로드, POSIX에서는 `start`와 CLI `run`의 SIGTERM·SIGINT 종료 코드(143·130)와 저장값 복원도 확인한다. `test/clay/scroll.mjs`는 휠, 끝으로 이동, 자식 재정렬, 애니메이션 중간 위치, 빈 트리·재마운트, 세로 스크롤 안의 가로 휠 이동과 부모 `scrollTo`를 검사한다. `test/clay/editor.mjs`는 비밀번호 복사·잘라내기 차단, 초점 이동 뒤 늦게 도착한 붙여넣기 무시, 여러 줄 입력의 줄바꿈, 제출 뒤 포커스 유지도 검사한다. 포인터와 키는 호스트에 주입하고 클립보드는 테스트 대역을 쓴다.

- Linux x64에서는 Winit의 조합 문자열을 Clay 편집기에 미리 표시하고 확정할 때만 RN 변경 이벤트를 보낸다. 비밀번호는 미리 표시하지 않는다. `test/clay/editor.mjs`에서 조합 픽셀, 취소·선택 복원, 확정, `maxLength`, 결합 문자와 이모지 삭제를 확인했다. 실제 Fcitx5 두벌식 검사는 [Linux 개발 인계](linux-handoff.md)를 참고한다.
- macOS ARM64와 Debian x64 컨테이너(Xvfb, Apple Silicon에서 에뮬레이션)에서는 기존 RN 통합 검사를 통과했다. macOS에서는 원본 RouteWishlist 앱도 실행해 `Nike` 검색과 장바구니 수량 변경을 확인했다. AdFreeGallery·fooddeliverylex·UzRatesApp·videoCallApp은 초기 화면 픽셀까지만 확인했다. VoiceNote·AssignmentApp·PeerCall은 각각 앱 전용 `Notes`·`LocalPeerCall`·`PeerCall` 모듈이 없어 정상 사용으로 판정하지 않았다. SVG와 네이티브 Animated를 포함한 앱 전체 호환성을 보증하지 않는다.
- Windows x64는 실행 파일 교차 빌드와 SDK 공개 심볼만 확인했다. macOS x64도 SDK 검사만 했다. GPU, Linux XIM 외의 실제 IME 조합 표시, OS 클립보드 연동, 같은 축의 중첩 제스처, 화면 읽기, 장시간 메모리 사용량은 미검증이다. 공식 배포본에서는 `UNIKIT_CLAY_TRACE=1`로 종료 시 `destroyed thread host` 경고를 재현했다. macOS ARM64의 패치 빌드에서는 `node test/clay/shutdown.mjs`를 5회 반복해 세 경우 모두 경고 없이 종료했다. 이는 장시간의 누수 검사가 아니며, Lynx의 다른 진단 로그가 전혀 없다는 뜻도 아니다.
- `NativeAnimatedModule`은 Rust에서 시간·스프링·감쇠 값을 계산하고 Clay 스타일을 갱신한다. Linux에서는 RN `Animated.timing`의 투명도와 이동을 중간·종료 픽셀로 확인했다. 모든 노드와 이벤트를 지원하지는 않는다. `react-native-svg` 15.16.0에서 원·사각형·경로와 선형 그라데이션을 확인했다. 외부 SVG 리소스는 로드하지 않는다. `npm run audit:clay -- --strict`는 데스크톱 JS 브리지의 등록 여부와 시그니처를 검사하며 현재 통과하지 않는다.
- Linux ARM64에는 공식 데스크톱 SDK가 없다. iOS CocoaPods와 Explorer에도 이 임베더가 없어 별도 소스 빌드와 호스트 검증이 필요하다. iOS의 Rust 테스트는 Clay 실행 근거가 아니다.
- LynxML 로더는 실험용 API다. 앱별 네이티브 모듈과 RN 서비스 구현은 SDK가 대신하지 않는다. [Rust 호스트의 RN 호환성 감사](rust.md)는 별도 검사다.
