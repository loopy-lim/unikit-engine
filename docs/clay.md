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

Linux x64에서는 기본 호스트와 `--standalone`이 서로 다른 번들과 캐시를 사용한다. `doctor`가 `runtime: hermes-fabric`과 `bridge: rustra`를 보고하면 새 경로다. 직접 준비하려면 `bun run clay:hermes`로 호스트를, `bun run clay:build`로 SDK와 비교용 호스트를 빌드한다. 기본 호스트는 Bun(빌드 도구), Rust, Clang++, CMake, Ninja, bsdtar, patch, pkg-config, ICU, PangoCairo 1.50 이상, SQLite, fmt, double-conversion 개발 파일이 필요하다. `runtime/bootstrap.sh --hermes-only`는 기존 Linux 엔진 캐시를 사용하지만 Bun 런타임을 컴파일하지 않는다.

Linux x64 기본 빌드는 `unikit-fabric`과 `unikit-hermes`를 모두 Release로 빌드한다. CLI가 이전처럼 SDK와 호스트를 찾도록 일반 빌드는 `runtime/rust/target/debug/`에, Rustra 플러그인 빌드는 조합별 디렉터리에 실행 파일을 복사한다. 기존 패키지에 적용하려면 `package`를 다시 실행한다.

첫 화면과 크기 변경 때는 전체 장면을 보낸다. 창 호스트가 첫 `size` 메시지에서 `patches`를 요청하면, 이후에는 변경된 하위 트리만 보낼 수 있다. 이전 위치를 유지하는 슬롯은 `null`, 자식만 바뀐 슬롯은 배열, 교체할 슬롯은 전체 노드다. Rust는 대기 중인 변경을 순서대로 병합한다. 이미지 검증 예산을 다시 계산해야 하거나 누적 전송량이 8 MiB를 넘으면 전체 장면으로 갱신한다. 이는 Linux 호스트 사이의 전송 형식이며, RN 이벤트나 모바일 커밋 확인 방식은 바뀌지 않는다.

독립 호스트(macOS·Windows의 Clay 경로, Linux·모바일 `--standalone`)에서 `doctor`의 `nativePackages`는 직접 선언한 의존성을 상위 `node_modules`까지 탐색한다. `adapter`는 엔진 내장 연결 이름이며 해당 패키지 전체 API가 동작한다는 뜻은 아니다. 현재 AsyncStorage, Safe Area의 초기 창 크기와 0 인셋, 데스크톱 Clipboard의 문자열, Clay SVG의 일부 도형과 그라데이션, `react-native-screens`의 비활성 탭 숨김을 지원한다. Linux에서 UzRatesApp의 Converter → Settings → Rates 전환 후 첫 화면과 동일한 픽셀을 확인했다. 환율 데이터 로드와 네이티브 스택 전환 전체를 검증한 것은 아니다. 임의의 Pod·Gradle 모듈을 컴파일하지 않는다. 앱 이름이 다르고 `--app`을 지정하지 않았다면 `LogBox` 외 등록 키가 하나일 때만 그 키로 실행한다.

수동 빌드 명령 `bun run clay:build`는 `unikit-clay`, `unikit-network`와 호스트용 SDK를 빌드한다. 첫 빌드에는 Git, curl, Python(venv·pip 포함, 검증 버전 3.12), 플랫폼 개발 도구(macOS는 Xcode, Windows는 Visual Studio C++와 PowerShell 7), 네트워크와 그래픽 세션이 필요하다. Linux의 화면 없는 환경에서는 `xvfb-run -a bun run clay:build`를 사용한다. SDK와 도구는 앱이 아니라 엔진의 전용 작업 디렉터리 `.build/clay-build-src`에 받는다. 신뢰하는 경로만 사용한다.

- `src/clay-source.mjs`가 Lynx 커밋 `d2e1ad34870e694e823666276824ead235e904bf`를 확인하고 SHA-256으로 검증한 Habitat 0.3.150으로 `clay` 의존성을 동기화한다. 외부 의존성의 다운로드·빌드 스크립트는 해당 Lynx 커밋에 따른다.
- `runtime/rust/clay/shutdown.patch`는 서비스가 작업 스레드보다 먼저 해제되도록 하고, 종료 시점까지 도착한 콜백을 처리하면서 후속 대기 객체도 해제한다. SDK 진단 메시지를 걸러내지 않는다.
- Linux x64에서는 Clay와 Skia의 시스템 글꼴 대체 기능을 켠다. `runtime/rust/clay/fontconfig.gn`이 Lynx 소스에 없는 GN 타깃을 제공한다. 빌드에는 Fontconfig 개발 패키지(Ubuntu의 `libfontconfig1-dev`)가 필요하다. 설치와 패키지 복사 때 `fontconfig.gn`의 SHA-256을 확인한다. 이 파일이 없는 이전 Linux 패치 SDK는 `--rebuild`로 다시 빌드한다.
- GN·Ninja의 `package_sdk` 결과를 임시 경로에 풀고, 빈 창·커밋 대기·편집 중 종료 검사를 통과한 경우만 `runtime/rust/target/debug/clay-sdk/`에 설치한다. 다음 빌드부터 설치된 파일 해시와 종료 동작을 다시 확인한다. 직접 빌드한 SDK의 `clay-sdk.json`에는 소스 커밋과 로컬 산출물 해시가 있다. 패키지에도 `shutdown.patch`와 `UNIKIT-CHANGES`를 포함한다.
- 작업 경로·동시 작업 수·Python을 지정하거나 캐시된 SDK를 다시 빌드하려면 `bun run clay:source -- --rebuild --work-dir /path/to/empty-work --jobs 6 --python python3.12`를 쓴다. `--rebuild`는 해당 작업 경로의 Ninja 증분 빌드를 사용한다.
- 비교용 `bun run clay:prebuilt`는 설치된 SDK를 공식 릴리스로 **교체**한다. `src/clay-sdk.mjs`에 고정한 ZIP 크기와 SHA-256을 검증하지만 종료 패치는 없다. `bun run test:clay:installed`는 현재 설치된 SDK를 바꾸지 않는다. `bun run clay:build`로 패치 빌드에 복귀한다.

`build`는 Metro 번들과 에셋을 엔진별 캐시에 저장한다. `run`은 같은 엔진으로 빌드한 결과만 연다. Linux x64 기본 `package`는 `unikit-fabric`, `unikit-hermes`, 번들, SDK, 라이선스와 `start`를 포함한다. Node.js를 동봉하거나 앱 JS 실행에 사용하지 않는다. 실행 환경에는 빌드한 시스템과 호환되는 Pango, ICU, SQLite, fmt, double-conversion 공유 라이브러리 등이 필요하다. 독립 호스트의 `package`는 SDK, 라이선스, Rust 바이너리, 공식 Node 배포판과 JS 브리지를 포함한 폴더를 만든다. 같은 OS와 아키텍처에서 `Notes/start` 또는 `Notes\start.cmd`를 실행한다. Linux에서는 창 시스템과 글꼴 외에 `libepoxy.so.0`, `libexpat.so.1`, 패치 SDK의 경우 `libfontconfig.so.1`이 필요하다. 한글 표시는 `fonts-noto-cjk` 같은 시스템 글꼴이 필요하다. 서명된 설치 프로그램은 아니다.

## 모바일 RN 프로젝트 통합

> **종료한 실험** — 이 절부터 iOS Simulator 절까지는 과거 구현 기록이다. 현재 UniKit CLI는 Android·iOS 대상을 받지 않는다. 모바일 앱은 기존 React Native 도구로 빌드하고 실행한다. [중단 이유](../STATUS.md#모바일-clay-실험-종료)

모바일에서 `--engine clay`는 앱의 RN 런타임, Fabric, TurboModule, autolinking, codegen을 그대로 사용한다. `src/fabric-mobile.mjs`가 설치된 의존성까지 임시 폴더에 복사해 그 안에서만 빌드한다. 앱 자체의 빌드 스크립트와 모듈을 실행하므로 신뢰하는 프로젝트에서만 사용한다. 앱 밖을 가리키는 심볼릭 링크, 커스텀 진입 Activity 등은 지원하지 않는다. 앱의 네이티브 프로젝트가 없으면 실패한다. 앱을 통째로 대체하는 비교용 호스트는 명시적으로 `--standalone`을 지정해야 한다.

앱의 JS 엔진 설정은 바꾸지 않는다. Hermes를 쓰는 앱에서는 Hermes가 JS를 실행하고 RN과 Fabric이 이벤트·접근성·Yoga 레이아웃·스크롤·애니메이션을 담당한다. Android와 iOS의 `renderer` 빌드는 이미 배치된 `view`·`text`·`raw-text` 트리(`commit`)와 프레임 처리 요청(`tick`)만 받는다. `runtime/rust/clay/src/fabric.lynxml`은 그리기 명령을 반영하고 커밋 번호를 돌려준다. 입력·키보드·스크롤 명령, 독립 애니메이션과 이미지 로더, 네트워크·저장소는 이 브리지에 포함하지 않는다. `TextInput`과 이미지는 앱의 네이티브 뷰를 사용한다.

Android의 `runtime/fabric/android/ClayRoot.java`는 RN의 `ReactRootView`를 그대로 유지하고 Fabric `UIManagerListener`와 그리기 직전의 마운트 상태를 읽는다. `MountedTree.java`는 RN이 계산한 좌표·크기와 텍스트·색·변환을 Lynx 노드로 변환한다. 화면 캡처를 보내지 않는다. 별도 스레드에서 Rust JNI → Lynx Embedder → Clay가 그린 픽셀을 표시한다. 모든 RN 네이티브 뷰 생성을 없애는 방식은 아니다.

현재 Android는 표준 `android/app` 모듈과 `ReactActivity`를 사용하는 단일 화면 루트가 대상이다. `TextInput`, 이미지 등 네이티브 위젯은 Clay 프레임 위에 합성한다. 뒤에서 그리는 불투명한 직사각형이 위젯을 덮는 부분은 잘라 낸다. 반투명·둥근 영역을 포함하는 임의의 교차 순서, 복합 텍스트 스타일, 커스텀 그리기, 모달·다중 표면과 모든 변환을 지원하지 않는다. `build`와 `package --output PATH`는 기본적으로 앱의 원래 ID를 유지한다. 별도 ID가 필요하면 `--id`를 지정한다. APK는 테스트 서명이며 배포용이 아니다. `doctor`의 `nativeProject`와 `autolinking`은 경로와 빌드 방식을 나타내며 개별 라이브러리의 호환성 검증 결과는 아니다.

## Android ARM64

Android용 공식 4.3.0 AAR에는 `lynx_windowless_renderer_*`가 없다. 그래서 Android는 별도 [Lynx 커밋](https://github.com/lynx-family/lynx/tree/efcad1ae9d18fc2f773763b7090826d943290bbb)과 Habitat 0.3.151을 쓴다. `runtime/rust/clay-mobile/android.patch`가 소프트웨어 출력용 GN 타깃, NDK 메시지 루프, 네이티브 서비스와 NAPI를 연결한다. 데스크톱과 같은 종료 순서 패치도 적용한다. 기존 Android `LynxView`가 아니다.

소스 체크아웃에서 macOS ARM64·x64 또는 Linux x64로 Android APK를 만들면 Clay를 기본 선택한다. 앱의 Gradle wrapper와 프로젝트에서 요구하는 SDK·NDK(검증한 RN 템플릿은 SDK 37, NDK 28.2.13676358), build-tools, JDK, NDK 27.1.12297006(Clay), NDK 29.0.14206865(JNI), Rust `aarch64-linux-android` 타깃을 준비한다. `ANDROID_HOME` 또는 `ANDROID_SDK_ROOT`가 없으면 macOS에서는 `~/Library/Android/sdk`, Linux에서는 `~/Android/Sdk`를 확인한다. `JAVA_HOME`이 없으면 Gradle wrapper가 PATH의 Java를 사용한다. 진입점은 기존 RN Gradle plugin이 정한다. `ENTRY_FILE`, 앱의 `react.entryFile`, `index.android.js`, `index.js` 순서를 유지하며 `--entry`를 지정한 경우에만 명시적으로 바꾼다. `doctor`의 `entry: null`은 Gradle에 맡긴다는 뜻이다. 데스크톱 호스트의 Metro 버전 조건을 앱의 네이티브 빌드에 강제하지 않는다.

```sh
bun run clay:android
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

`ANDROID_SERIAL=emulator-5554 node test/clay/android-shutdown.mjs`는 ARM64 에뮬레이터에서 렌더러 전용 빌드와 독립 호스트 빌드를 각각 실행한다. 두 빌드 모두 같은 프로세스에서 빈 표면, 커밋 대기, 픽셀 변경 뒤 종료를 3회 반복한다. 렌더러는 입력 명령을 거부하고 독립 호스트는 클릭을 처리해야 한다. `ANDROID_SERIAL=emulator-5554 node test/clay/android.mjs`는 전용 ARM64 1080×2400, 420 dpi 에뮬레이터에서 고유 ID로 APK를 설치한다. 카운터 색상, `Train` 입력, 마지막 행, 프로세스 재시작 후 저장값을 스크린샷으로 확인하고 테스트 앱만 제거한다. 네트워크는 `ANDROID_SERIAL=emulator-5554 node test/macos/network.mjs --android --clay --https`로 별도 검사한다.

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

`--lifecycle`은 네이티브 표면의 생성·커밋·픽셀 변경·종료와 렌더러의 입력 명령 거부를 검사한다. `fabric-ios-tree.sh`는 UIKit 테스트 뷰로 텍스트와 좌표, 네이티브 입력 영역을 검사한다. 둘 다 RN 앱 실행 검사는 아니다. `fabric-ios.mjs`는 Hermes·AsyncStorage가 설치된 표준 RN 프로젝트 사본에서 서명, 설치, Clay 프레임 로그와 준비 화면의 픽셀을 검사한다. `--ui`는 CocoaPods의 `xcodeproj` Ruby gem으로 임시 XCTest 타깃을 만들어 탭·애니메이션·스크롤·입력 필드와 겹친 사각형·저장 복원을 검사한다. iOS 26 Intel 시뮬레이터의 실행 결과와 ARM64 빌드 검증은 [검증 범위](../STATUS.md)에 구분해 기록했다.

## 데스크톱 렌더링 경로

### Linux x64 기본 경로

1. `src/portable-bundle.mjs`가 원래 앱 진입점을 Hermes용 Metro 번들로 만든다. `runtime/portable/clay.cpp`가 Hermes에서 번들을 실행하고 Rustra의 JSI 바인딩과 RN TurboModule을 설치한다.
2. `runtime/rust/fabric/`의 Rust 창이 OS 이벤트를 논리 좌표로 변환해 호스트에 보낸다. 호스트가 대상과 스크롤 오프셋을 계산하고 RN 이벤트를 전달한다. RN은 React 상태 변경과 네이티브 애니메이션을 처리한다. Rust 코어는 네트워크와 문자소 경계 계산을 맡는다.
3. `runtime/portable/host.cpp`가 Fabric 커밋을 적용한다. Yoga가 Pango 텍스트 측정값을 사용해 배치하고 `clay-tree.cpp`가 장면을 절대 좌표의 뷰·텍스트로 변환한다. Rust 창은 대기 중인 최신 장면만 유지한다. `fabric.lynxml`은 데스크톱에서 입력이나 레이아웃을 회신하지 않는다. Clay의 소프트웨어 픽셀을 `softbuffer`로 표시한다.

모바일 프로젝트에서 `unikit doctor`로 버전과 `nativePackages`를 확인한 뒤 `unikit dev`를 실행한다. 기존 `AppRegistry` 진입점을 사용하며 APK나 IPA를 실행하지 않는다. Linux는 Metro의 `ios` 분기를 사용하므로 `.ios.*` 파일과 그 파일의 네이티브 의존성도 확인해야 한다. `partial`은 일부 API에 대한 어댑터가 있다는 뜻이다. `version-mismatch`는 지원 호환 범위 밖의 버전이고, `no-adapter`는 구현이 연결되지 않은 패키지다. hermes-fabric 어댑터의 호환 범위는 `react-native-gesture-handler >=3.0.0 <4.0.0`, `react-native-svg >=15.0.0 <16.0.0`, `react-native-screens >=4.0.0 <5.0.0`, `react-native-reanimated >=4.0.0 <5.0.0`, `react-native-worklets >=0.14.1 <0.15.0`이다. 선언된 의존성 목록만으로 앱 전체의 실행 가능성을 판정할 수 없다.

- RN 0.89.1, Reanimated 4.8.1, Worklets 0.14.1을 사용한다. 앱이 기존에 사용하는 `react-native-worklets/plugin` Babel 변환을 유지한다. 호스트가 Worklets의 UI 런타임과 Reanimated의 Fabric 업데이트를 연결한다. UI 런타임은 앱 JS와 같은 호스트 스레드에서 실행한다. Metro가 고정 버전과 다른 Reanimated, Worklets, Gesture Handler, Screens 또는 SVG를 가져오면 번들을 만들지 않는다.
- `react-native-gesture-handler@3.5.1`의 단일 마우스 포인터로 탭·팬·롱프레스와 수동 활성화를 지원한다. 먼저 활성화한 팬은 기본 스크롤을 취소하고, 스크롤이 먼저 시작하면 대기 중인 제스처를 취소한다. `@react-navigation/native@7.5.3`, `native-stack@7.21.2`, `react-native-screens@4.31.0`에서는 `@react-navigation/elements`로 기본 헤더를 그린다. 어댑터는 패키지 버전 대신 해석된 `views/NativeStackView.native.*` 경로로 연결하며 7.21.3·7.22.0 번들에서도 같은 어댑터가 적용된다. 기본·사용자 지정·숨김 헤더와 Reanimated 동작 중 `navigate`, `goBack` 후 상태 유지를 검사했다. 스택 전환 효과는 `animation: 'none'`으로 껐다. 시스템 헤더와 멀티터치는 검증 범위 밖이다.
- Linux Hermes는 ICU로 `Intl.NumberFormat`의 숫자·퍼센트·통화, 자릿수, `formatToParts`와 `Number.prototype.toLocaleString`을 처리한다. 유효 숫자·축약 표기 등 모든 ECMA-402 옵션을 구현한 것은 아니다. 이전 호스트는 `bun run clay:hermes`로 다시 빌드한다.
- Rust는 번들 및 HTTPS PNG·JPEG·정적 WebP를 검증하고 잘림과 `tintColor`를 적용해 인라인으로 전달한다. WebP는 PNG로 변환하며 애니메이션이 있거나 변환 결과가 4 MiB를 넘으면 거부한다. Clay에 URL을 넘기지 않는다. 원격 이미지는 단일 URL의 GET만 지원하며 리디렉션을 따라가지 않는다. 응답은 4 MiB, 한 변은 4096픽셀, 전체는 8,388,608픽셀까지다. 같은 요청을 합치며 동시 다운로드는 8개다. 활성 이미지를 포함해 최대 64개, 압축 바이트 합계 32 MiB를 보관한다. 디코딩 버퍼는 별도다. `Cache-Control: max-age`에서 `Age`를 뺀 시간과 5분 중 짧은 쪽을 쓰고 `no-store`, `no-cache`이거나 유효 시간이 없으면 재사용하지 않는다. `Image.getSize`, `onLoad`, `onError`, `onLoadEnd`를 검사한다.
- `react-native-svg@15.16.2`의 그룹·사각형·원·타원·선·경로는 Fabric 속성에서 SVG를 생성한다. `Defs`의 선형·방사형 그라데이션을 같은 SVG 안에서 참조할 수 있다. 스톱은 최대 256개다. 타원형은 두 반경의 단위가 같아야 하며 사용자 좌표계의 백분율 중심점, 외부 SVG 참조 및 복잡한 변환과 잘림 조합은 지원 범위 밖이다. Metro의 TTF·OTF와 `assets/fonts`는 두 프로세스의 Fontconfig에 등록한다. 텍스트는 파일명에서 확장자를 뺀 별칭이나 글꼴 패밀리로 선택한다.
- `bun run test:clay:compat`는 Xvfb·XTest, Bun과 Liberation Mono가 필요하다. 실제 앱에서 제스처, 애니메이션 취소와 완료, 스크롤 경쟁, 화면 복귀 후 상태, SVG 잘림과 글꼴 픽셀을 검사한다.
- 네이티브 클립보드는 텍스트만 지원한다. `TextInput`에서 Shift 선택, Ctrl+A/C/X/V와 IME 조합 표시를 지원한다. 접근성과 마우스 드래그 선택은 아직 이전하지 않았다.
- `bun run test:clay:hermes`는 Xvfb와 XTest가 필요하다. `XVFB`로 실행 파일을 지정한다. `-- --ime`을 붙이면 격리된 D-Bus 세션에서 Fcitx5와 한글 입력기로 조합·확정을 검사한다. `--https`는 외부 PNG의 크기와 픽셀까지 확인한다. `--standalone` 패키지는 `run --standalone`으로만 연다.
- `bun run test:clay:originals -- <HelloWorld> <RiderApp> <UzRatesApp> --cycles 2 --round-trips 100`은 Xvfb·XTest, ImageMagick 7, 영어 Tesseract와 CBU API 접속이 필요하다. 원본 입력 해시를 검사하고 패키지를 이동해 실행한다. `--cycles`는 새 데이터 경로에서 검사를 반복한다. `--round-trips`는 RiderApp 탭 왕복마다 화면 문구와 JFK Airport 진입을 확인한다. 대신 `--tab-stress 1200`을 쓰면 매번 탭 선택 픽셀을 확인하고 25회마다 Activity 목록과 메모리를 검사한다. 호스트와 Hermes의 RSS·PSS는 `/proc`에서 따로 읽는다. `smaps_rollup`을 읽을 수 없으면 RSS만 기록한다. RSS에는 공유 페이지가 중복되며 증가만으로 누수를 판정할 수 없다.

#### 원본 앱 회귀 검사

[기본 세 프로젝트의 버전](linux.md#검사)과 아래 프로젝트를 별도 디렉터리에 준비한다. 원본 저장소와 잠금 파일을 검토한 뒤 추가 프로젝트마다 `npm ci --ignore-scripts`를 실행한다. Metro는 앱의 설정 코드를 실행하므로 신뢰하는 프로젝트만 사용한다. 외부 소스와 앱 번들은 이 저장소에 포함하지 않는다.

```sh
bun run test:clay:originals -- "$HELLO" "$RIDER" "$RATES" \
  --additional "$SHOP" "$PAYMENTS" "$GALLERY" "$VIDEO" "$PEER" "$ASSIGNMENT" "$VOICE" "$FIELD" --app-plugins
```

`--additional` 뒤에는 필요한 앱 경로만 나열할 수 있다. `--app-plugins`는 앱 사본에 [Gallery·Peer·Notes 플러그인](rustra-plugins.md#앱별-바인딩)을 설치한다. FieldVisit에는 앱 이름이나 소스 치환에 의존하지 않는 NetInfo 플러그인을 연결한다. PeerCall과 AssignmentApp을 모두 지정해야 모드 선택 화면 외에 두 앱 간 통화도 검사한다. 통화에는 격리된 두 Xvfb와 공통 비공개 런타임 디렉터리, 합성 미디어를 쓴다. `--notes-plugin`은 VoiceNote 사본에만 [Notes 플러그인](rustra-plugins.md)을 설치한다. 원본 진입점으로 빈 목록을 확인하고 테스트 진입점에서 저장한 뒤 원본 진입점으로 재실행한다. 옵션이 없으면 `Notes`가 연결되지 않는다. 실행 전후에 `test/original_inputs.py`가 진입점·설정·잠금 파일과 `src` 등 지정한 입력의 해시를 대조한다. HelloWorld는 `App.tsx`, `app.json`, `index.js`만 검사한다. 실패해도 나머지 앱을 검사하고 마지막에 0이 아닌 상태로 종료한다.

| 변수 | 원본 | 검사 대상 |
| --- | --- | --- |
| `FIELD` | [FieldVisit](https://github.com/karanthakur4999/FieldVisit/tree/e7d29fd09c5f5949eb57f613f79e2eb6f392b9b9) | `sunmarket` 입력, 방문 결과 선택, 스크롤·저장, 앱 재실행 후 매장명과 건수 확인. 서버 동기화 검증은 아님 |
| `SHOP` | [ReactNativeBootcamp](https://github.com/cespanag/react-native-bootcamp/tree/d8b00b715c7d27d7fff2f5ef39b87396175a5969) | 첫 상품의 원격 WebP 썸네일 픽셀과 `chanel` 입력 후 목록 필터링 |
| `PAYMENTS` | [PaymentTrackerApp](https://github.com/shubhtiwariup72-hash/PaymentTrackerrontend/tree/b111d214f5fcf874268b39d02da5291e2dfe3808) | 대시보드와 거래 내역 이동, 쓰기 요청 없음 |
| `GALLERY` | [AdFreeGallery](https://github.com/code240/AdFreeGallery/tree/e313eb59764110c62b5eab04ef238290850711af) | 권한 거부 → 앱 전용 Photos 폴더에 샘플 추가 → 앨범 픽셀·사진 탭 확인 |
| `VIDEO` | [videoCallApp](https://github.com/SanjayKumar515/TaskLocalVideoCallWebRTC/tree/563ef65c17ec52713394b83c96c7f37e9ff71de6) | 호스트 설정 화면 이동만 검사. 서버 시작·카메라·통화 제외 |
| `PEER` | [PeerCall](https://github.com/devanshudahiyadev/PeerCall/tree/8561becff51c731c1894b1c64234c677198e7fb0) | 자동 탐색과 IP·포트·방 코드 직접 입력으로 각각 참가, 발신, 거절 후 재발신, 상대 영상 중지·재개와 종료 확인 |
| `ASSIGNMENT` | [AssignmentApp](https://github.com/dibenduCfcs/AssignmentApp/tree/9628a77807482c87c4032a02a674af6139774247) | 서버 시작·정지, 수신 거절·수락, 양쪽의 디코딩된 음과 영상 픽셀, 통화 종료 |
| `VOICE` | [VoiceNote](https://github.com/rosjerry/voice-note-android/tree/f7ebb502397a8047e29c9243582392a638e2b02b) | 빈 목록, 저장·잘못된 JSON 거부, 재실행 후 메모 복원. 녹음 제외 |

장시간 검사에는 `--soak-seconds 28800`을 사용한다. `--tab-stress`, `--round-trips`와 동시에 지정할 수 없고 상한은 86,400초다. RiderApp에서 탭 왕복 사이에 2초씩 대기하고, 매 전환의 픽셀과 첫 회·25회마다·마지막 회에 목록 문구와 두 프로세스의 RSS/PSS를 확인한다. 전체 명령이 끝난 뒤 종료 코드와 원본 해시를 확인해야 한다.

`--round-trips`를 지정하면 XTest 탭 입력부터 선택 표시 픽셀이 바뀔 때까지의 시간도 기록한다. 800×600 Xvfb에서 약 2 ms 간격으로 확인한다. 뒤이어 OCR로 전환 결과를 검증하지만 OCR 시간은 포함하지 않는다. 애니메이션 완료 시각이나 물리 디스플레이 지연은 측정하지 않는다.

RiderApp의 Ride·Activity 탭을 반복 전환해 메모리를 조사했다. Linux x64, 800×600 Xvfb에서 매 전환마다 탭 표시 픽셀을 검사했다. 별도 진단 빌드에서 1,200회 왕복 중 Hermes 힙 용량이 100회 시점 28 MiB에서 200회 시점 12 MiB로 줄었고 마지막에도 12 MiB였다. 다른 실행에서 100회마다 강제로 GC를 수행하자 600회까지 수집 직후 할당량이 약 2 MiB로 유지됐다. 이 진단용 GC는 제품에는 넣지 않았다.

`runtime/rust/clay/no-bts-cache.patch`는 백그라운드 JS가 꺼지면 갱신 기록 전달을 생략하고, 사라진 뷰를 커서 캐시에서 제거한다. 노출 관찰자가 없는 뷰는 노출 추적 집합에 넣지 않는다. `bun run clay:build -- --rebuild`로 데스크톱 SDK를 갱신한다. Linux x64에서 glibc 할당 호출자를 기록한 별도 진단 실행 중 `MouseCursorManager::AddCursorHolder`의 미해제 항목은 수정 전 6,335개에서 43,581개로 늘었다. 수정 후에는 활성 화면에 따라 137~207개였다. 진단 코드는 SDK와 호스트에 포함하지 않는다.

같은 RiderApp 번들·호스트·Hermes에서 백그라운드 JS 수정만 적용한 SDK와 커서·노출 추적까지 수정한 SDK를 바꿔 가며 각 5회씩 250회 왕복했다. 100회부터 종료 직전까지 호스트 RSS 증가 중앙값은 기존 1,260 KiB(1,148~1,284), 수정 후 448 KiB(388~544)였다. 800×600 Xvfb에서 매 전환 탭 픽셀과 100회마다 현재 화면 문구를 확인했다. 별도 4,000회 왕복 검사에서 1,500회와 4,000회 시점의 호스트 RSS는 기존 84,988 → 92,220 KiB, 수정 후 75,444 → 75,452 KiB였다. 25회마다 측정한 수정 후 같은 구간의 범위는 74,548~75,452 KiB였다. 빌드·다른 검사를 병행했으며 모든 앱의 메모리 상한이나 장시간 누수 부재를 입증하는 결과는 아니다.

#### 추가 원본 앱 19개

[원본 목록](../test/clay/originals.json)에 저장소, 커밋, 프로젝트 하위 경로, 입력 해시와 시나리오를 기록한다. 테스트 앱과 재현 프로젝트가 포함돼 있다. 30개는 기존 11개와 이 19개에서 지정한 동작이 통과한 수다. 앱의 모든 기능이나 임의 RN 앱의 호환율을 뜻하지 않는다.

Python 3.11 이상에서 검토한 원본을 별도로 준비하고 기존 잠금 파일로 의존성을 설치한다. 앱 코드나 설정에 패치를 적용하지 않는다. JSON 파일에 목록 키와 해당 앱 루트를 지정한다. 상대 경로는 이 파일 기준이다. 예를 들어 `{"fintrack":"./FinTrack", "fieldmmkv":"./FieldVisitTracker"}`로 두 앱만 실행할 수 있다. 19개 전체를 검사하려면 모든 키를 지정한다. 재현 프로젝트 `displaycontents`는 기존 `yarn.lock`을 유지한다. 소스 트리에 생성된 다른 잠금 파일이나 빌드 출력이 있으면 해시가 달라진다.

```sh
bun run test:clay:originals -- --corpus /path/to/roots.json --app-plugins
```

`--corpus`는 위 11개 검사 명령에도 추가할 수 있다. 테스트는 `.git`과 `node_modules` 외의 모든 파일을 시작과 종료 시 대조한다. 플러그인 선택은 앱 사본에서만 한다. `--app-plugins`는 목록에 지정한 예제의 네이티브 빌드도 허용한다. 제3자 앱의 Metro·Babel 설정과 앱 코드가 실행되므로 신뢰할 수 있는 소스만 준비한다.

| 앱 키 | 확인한 동작 |
| --- | --- |
| `arroderead`, `mybusiness`, `namazsilent`, `ludo` | 테마 선택 화면, 스페인어 온보딩 이동, 설정 화면, 게임 인원 선택 화면 |
| `fintrack`, `githubexplorer` | 지출 추가 및 복원, 다크 테마 변경 및 복원. SMS 수집이나 GitHub API 성공 검사는 아니다. |
| `fieldlog`, `fieldmmkv`, `workswithoutsignal` | 독립된 세 프로젝트에서 각각 SQLite Storage, MMKV 호환 저장소, OP-SQLite로 방문 기록 작성·재실행 복원. 실제 서버 동기화는 확인하지 않았다. |
| `shiftfeel`, `spotshield` | 엔진 시동 후 RPM 변경, 테마·CSS 설정 이동. Spotify 로그인이나 오디오 재생은 검사하지 않는다. |
| `ipadinput`, `password`, `displaycontents` | 재현 앱에서 입력·삭제, 암호 가림, `display: contents` 1,000개 마운트·해제 완료 표시 |
| `chatter`, `cove` | 게스트 모드 전환·입력, 사용자 이름 변경 후 카메라·마이크 권한 거부. 계정 생성·실제 통화는 하지 않는다. |
| `apollorun`, `nestgst`, `wishlist` | 로컬 예제의 로그인 상태 전환, 가입 화면 이동, 로그인 화면 이동. 외부 계정을 사용하지 않는다. |

#### Rustra로 기존 RN 모듈 연결하기: 클립보드

Linux의 텍스트 클립보드는 내장 어댑터 예시다. 앱은 기존 `Clipboard` 또는 `@react-native-clipboard/clipboard` API를 그대로 사용한다. 앱에서 Rustra를 직접 호출하거나 새 진입점을 만들 필요는 없다.

1. `runtime/portable/core/src/clipboard.rs`에서 요청과 결과 타입을 정의하고 `#[command]`로 `clipboard_read`와 `clipboard_write`를 선언한다. `register_commands`가 두 명령을 같은 `PackageBuilder`에 등록한다.
2. `runtime/portable/core/src/lib.rs`는 Linux에서만 해당 명령을 포함한다. `bun run clay:hermes`가 이 패키지의 스키마로 JSI 코덱을 생성한다.
3. `runtime/portable/init.js`는 앱이 호출하는 `getString()`과 `setString(text)`을 Rustra의 `clipboardRead`와 `clipboardWrite`에 연결한다. 키보드 단축키는 앱 JS를 거치지 않고 같은 Rust 구현을 호출한다. 변경 구독은 지원하지 않으며 호출하면 오류를 반환한다.
4. `test/clay/hermes-app.js`와 `test/clay/hermes.py`에서 실제 RN 패키지, Rustra 명령, X11 입력이 같은 클립보드 값을 사용하는지 확인한다.

클립보드는 내장 등록이다. 외부 패키지는 [Rustra 플러그인 개발 가이드](rustra-plugins.md)에 따라 `--rustra-plugin 패키지명`으로 선택한다. 설치만으로는 빌드하지 않는다. `bun run test:clay:plugins`는 실제 RN 패키지와 예제 플러그인을 별도 호스트로 빌드해 Hermes에서 호출한다.

### macOS·Windows의 RN 마운트 브리지 (개발 중)

기존 앱과 설치된 `node_modules`를 그대로 두고, 빌드에 사용할 마운트 소스 사본만 `.build/mount-*/`에 만든다. 앱 루트의 `node_modules`에서 아래 조합을 확인한다. Windows 배포본은 RN `^0.85.0`을 허용하지만 실험은 `0.85.3`에 고정했다. RN `0.89.1` 앱을 자동으로 변환하지 않는다.

| 플랫폼 | 실험 조합 | 관찰 지점 |
| --- | --- | --- |
| macOS | `react-native-macos@0.83.2` + RN `0.83.10` | `RCTMountingManager.mm`의 마운트 완료 콜백 |
| Windows | `react-native-windows@0.85.4` + RN `0.85.3` | `FabricUIManagerModule.cpp`의 마운트 완료 콜백 |

```sh
bun run clay:desktop-mount -- macos /path/to/mac-app
bun run clay:desktop-mount -- windows /path/to/windows-app
cargo build --locked --manifest-path runtime/rust/Cargo.toml -p unikit-fabric-desktop
```

이 명령은 앱을 빌드하거나 실행하지 않는다. 네이티브 빌드에 연결할 때는 출력된 `files`의 각 `original` 대신 해당 `replacement`만 컴파일하고 원본 디렉터리를 헤더 검색 경로에 넣는다. Windows는 `FabricUIManagerModule.cpp`와 `ReactNativeIsland.cpp` 두 파일을 모두 교체 대상으로 지정한다. macOS는 `React-RCTFabric` 소스 타깃, Windows는 `Shared/Shared.vcxitems`를 사용하는 RNW 소스 타깃이 필요하다. 미리 빌드한 프레임워크·NuGet 바이너리에는 적용되지 않는다. 해당 아키텍처의 `libunikit_fabric_desktop.a` 또는 `unikit_fabric_desktop.lib`를 링크해야 한다. [네이티브 빌드 훅](desktop-fabric.md)은 이 교체와 링크를 위한 CocoaPods·MSBuild 설정, UI 타이머와 오프스크린 픽셀 콜백을 생성한다. 빌드 훅 생성 시 `--present`를 명시하면 RN 루트와 ARGB 레이어를 연결하는 코드도 넣는다. Apple Silicon에서는 `--present`로 RN 앱의 Retina 화면 표시와 입력란 합성을 검사했다. Windows의 실제 RNW 빌드·합성은 미검증이다.

`runtime/fabric/desktop/UniKitMount.h`는 RN의 기존 트랜잭션을 다시 소비하지 않고 변경된 뷰 정보만 Rust로 보낸다. `unikit_desktop_snapshot`은 마운트 관리자와 surface ID로 지정한 장면을 콜백에 UTF-8 `commit`으로 전달한다. 바이트는 콜백 안에서만 유효하다. `View`·`Paragraph`·`ScrollView`와 `BaseViewProps` 기반 미지원 컨테이너를 그리고, `DebuggingOverlay`는 투명 통과, 자식이 없는 미지원 `BaseViewProps` 컴포넌트와 `ModalHostView`·`InputAccessoryView`·`RNSVGSvgView`는 네이티브 영역으로 비운다. 그 밖의 미지원 컴포넌트는 하위 트리를 그리지 않는다. `Paragraph`는 첫 조각의 크기·색·굵기(100~900)·기울기·가운데/오른쪽 정렬과 내용 높이 한 줄에 대한 줄바꿈 방지를 반영한다. 반투명 콘텐츠는 흰색 배경에 합성되어 알파가 유지되지 않고, `DebuggingOverlay`는 투명 통과하므로 DevTools 요소 하이라이트가 표시되지 않는다. 움직이는 네이티브 위젯과 변환, 글꼴 패밀리·행간·자간·여러 조각 서식·텍스트 내부 패딩은 구현하지 않았다. 스크롤 오프셋과 클리핑, 네이티브 위젯 영역의 투명 처리는 Linux 공통 브리지에서 검사했다. Mac의 화면 밖 RN 창에서는 위젯이 없는 `Animated.timing`의 중간 픽셀과 `--present` HelloWorld 앱 레이어(1716×2086 중 99.3% 불투명, 80×80 로고 `Image`만 네이티브 영역)를 확인했다. 움직이는 위젯 위로 반투명 콘텐츠를 겹치는 경우와 Windows는 검증하지 않았다.

Linux x64에서 SDK와 `bun run clay:hermes` 빌드를 준비한 뒤 `bun run test:clay:desktop-mount`로 공통 부분을 검사한다. RN C++ 테스트 트랜잭션의 뷰 추가·갱신·삭제를 Rust로 전달하고 Xvfb에서 Clay의 실제 픽셀을 읽는다. 이 검사는 macOS·Windows 앱의 Hermes 실행이나 입력을 검증하지 않는다.

`python3 test/clay/windows-color.py /path/to/windows-app`은 Linux에서 RN의 `Color.cpp`와 RNW의 `HostPlatformColor.h`를 함께 컴파일해 색상 채널 변환을 검사한다. WinRT 색상 타입과 시스템 색상 조회는 테스트 대역이다. Windows 오류 종료로 `stopSurface()`를 건너뛸 때는 `ReactNativeIsland::UninitRootView()`가 해당 장면만 분리한다. `FabricUIManager` 소멸자는 그 관리자에 남은 모든 장면을 정리한다. `python3 -B test/clay/windows-island.py /path/to/windows-app`은 Linux에서 생성된 `UninitRootView()`와 실제 Rust 라이브러리를 연결해 오류 분리, 다른 화면 유지, 재부착, 정상 종료를 검사한다. WinRT 컨텍스트와 관리자는 테스트 대역이다.

### 독립 호스트

macOS·Windows의 소스 체크아웃 Clay 경로와 Linux x64 `--standalone`은 앱 JS를 Node.js의 V8에서 실행한다. `bridge.lynxml`과 Clay가 레이아웃과 입력도 일부 처리한다.

1. `src/rust.mjs`에서 기존 iOS용 Metro 번들을 Node에서 실행한다. React Native의 ReactFabric JS 렌더러가 `src/rust-fabric.mjs`에 트리를 커밋한다. React 핸들은 이 프로세스 안에 남는다.
2. `src/clay-tree.mjs`가 RN 속성을 허용된 Lynx 노드와 스타일로 바꾼다. 앱 데이터는 JSON으로만 전달한다. 앱의 문자열을 스크립트로 삽입하지 않는다.
3. `runtime/rust/clay/src/sdk.rs`가 공식 라이브러리를 동적으로 로드한다. `lynx_windowless_renderer_create_with_finalizer`와 `lynx_view_create`로 렌더러를 만들고 `lynx_view_load_lynx_ml`로 고정된 `bridge.lynxml`을 한 번 로드한다. 이후 `lynx_view_update_data`로 갱신한다. 별도 Lynx 백그라운드 JS 런타임은 끄지만 Lynx의 메인 스레드 스크립트와 레이아웃 엔진은 사용한다.
4. `bridge.lynxml`은 태그별 노드를 유지하고 변경된 스타일·속성·자식 순서를 반영한다. `boundingClientRect`, `getScrollInfo` 결과와 탭·입력·스크롤 이벤트가 SDK의 네이티브 모듈을 거쳐 RN으로 돌아간다.
5. [공식 windowless 구현](https://github.com/lynx-family/lynx/blob/4.3.0/platform/embedder/windowless/lynx_ui_renderer_windowless.cc)은 `ClayHeadlessEngine`과 `UIDelegateClay`를 생성한다. 실제 픽셀은 Clay의 소프트웨어 출력 콜백에서 온다. Rust는 채널 순서를 변환하고 `winit` 창에 `softbuffer`로 표시한다. GPU 직접 합성은 사용하지 않는다.

`cargo tree --locked --manifest-path runtime/rust/Cargo.toml -p unikit-clay -p unikit-network`에서 두 바이너리 모두 `unikit-renderer`, Taffy, tiny-skia, cosmic-text에 의존하지 않는 것을 확인할 수 있다. 공통 `unikit-assets`가 번들 경로와 원격 이미지 토큰을 검증한다. 원격 이미지는 기존 RN 네트워크 정책을 거쳐 받고 PNG·JPEG 데이터만 Clay에 전달한다. 한 커밋의 이미지 예산은 압축 데이터 32 MiB와 디코딩 후 16,777,216픽셀이다. 이미지가 준비되면 전체 화면을 다시 커밋하지 않고 해당 태그의 로드 결과만 RN에 보낸다.

## 독립 호스트 검증과 한계

`bun run test:clay`에는 Bun과 그래픽 세션이 필요하다. Linux에서는 `xvfb-run -a bun run test:clay`로 실행할 수 있다. `test/clay/desktop.mjs`는 실제 RN 번들, Clay 출력 픽셀, `Pressable` 상태 변경, `ScrollView.scrollTo`, 로컬·원격 PNG 로드, 크기 변경, 제어형 `TextInput`의 한글·이모지 입력과 삭제, 전체 선택·복사·잘라내기·붙여넣기와 제출을 검사한다. 앱 바깥으로 이동한 패키지에서는 RN 뷰 측정과 이미지 70개 로드, POSIX에서는 `start`와 CLI `run`의 SIGTERM·SIGINT 종료 코드(143·130)와 저장값 복원도 확인한다. `test/clay/scroll.mjs`는 휠, 끝으로 이동, 자식 재정렬, 애니메이션 중간 위치, 빈 트리·재마운트, 세로 스크롤 안의 가로 휠 이동과 부모 `scrollTo`를 검사한다. `test/clay/editor.mjs`는 비밀번호 복사·잘라내기 차단, 초점 이동 뒤 늦게 도착한 붙여넣기 무시, 여러 줄 입력의 줄바꿈, 제출 뒤 포커스 유지도 검사한다. 포인터와 키는 호스트에 주입하고 클립보드는 테스트 대역을 쓴다.

- Linux x64에서는 Winit의 조합 문자열을 Clay 편집기에 미리 표시하고 확정할 때만 RN 변경 이벤트를 보낸다. 비밀번호는 미리 표시하지 않는다. `test/clay/editor.mjs`에서 조합 픽셀, 취소·선택 복원, 확정, `maxLength`, 결합 문자와 이모지 삭제를 확인했다. 실제 Fcitx5 두벌식 검사는 [Linux 개발 인계](linux-handoff.md)를 참고한다.
- macOS ARM64와 Debian x64 컨테이너(Xvfb, Apple Silicon에서 에뮬레이션)에서는 기존 RN 통합 검사를 통과했다. macOS에서는 원본 RouteWishlist 앱도 실행해 `Nike` 검색과 장바구니 수량 변경을 확인했다. AdFreeGallery·fooddeliverylex·UzRatesApp·videoCallApp은 초기 화면 픽셀까지만 확인했다. VoiceNote·AssignmentApp·PeerCall은 각각 앱 전용 `Notes`·`LocalPeerCall`·`PeerCall` 모듈이 없어 정상 사용으로 판정하지 않았다. SVG와 네이티브 Animated를 포함한 앱 전체 호환성을 보증하지 않는다.
- Windows x64는 실행 파일 교차 빌드와 SDK 공개 심볼만 확인했다. macOS x64도 SDK 검사만 했다. GPU, Linux XIM 외의 실제 IME 조합 표시, OS 클립보드 연동, 같은 축의 중첩 제스처, 화면 읽기, 장시간 메모리 사용량은 미검증이다. 공식 배포본에서는 `UNIKIT_CLAY_TRACE=1`로 종료 시 `destroyed thread host` 경고를 재현했다. macOS ARM64의 패치 빌드에서는 `node test/clay/shutdown.mjs`를 5회 반복해 세 경우 모두 경고 없이 종료했다. 이는 장시간의 누수 검사가 아니며, Lynx의 다른 진단 로그가 전혀 없다는 뜻도 아니다.
- `NativeAnimatedModule`은 Rust에서 시간·스프링·감쇠 값을 계산하고 Clay 스타일을 갱신한다. Linux에서는 RN `Animated.timing`의 투명도와 이동을 중간·종료 픽셀로 확인했다. 모든 노드와 이벤트를 지원하지는 않는다. `react-native-svg` 15.16.0에서 원·사각형·경로와 선형 그라데이션을 확인했다. 외부 SVG 리소스는 로드하지 않는다. `bun run audit:clay -- --strict`는 데스크톱 JS 브리지의 등록 여부와 시그니처를 검사하며 현재 통과하지 않는다.
- Linux ARM64에는 공식 데스크톱 SDK가 없다. iOS CocoaPods와 Explorer에도 이 임베더가 없어 별도 소스 빌드와 호스트 검증이 필요하다. iOS의 Rust 테스트는 Clay 실행 근거가 아니다.
- LynxML 로더는 실험용 API다. 앱별 네이티브 모듈과 RN 서비스 구현은 SDK가 대신하지 않는다. [Rust 호스트의 RN 호환성 감사](rust.md)는 별도 검사다.
