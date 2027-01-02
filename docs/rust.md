# RN + Rust 실행 경로

> 현재 UniKit CLI는 데스크톱 전용이다. 아래 Android·iOS 빌드와 설치 설명은 종료한 실험의 기록이며 모바일 명령은 더 이상 동작하지 않는다.

이 문서는 `--engine rust`의 자체 렌더러를 설명한다. 공식 SDK를 쓰는 [Clay 실행 경로](clay.md)는 RN 브리지와 서비스를 공유하지만 렌더러는 다르다.

기존 앱의 `react-native` import와 `AppRegistry.registerComponent()`를 그대로 사용한다. UniKit이 직접 작성한 C++·Objective-C++ 호스트를 빌드하거나 로드하지 않는다. Node.js/V8과 React Native의 JS 렌더러 등 외부 런타임을 Rust로 다시 만든 것은 아니다. 기존 macOS Hermes + Rustra와 Linux 엔진은 `--engine legacy`로 선택한다. 소스 체크아웃에서 macOS ARM64·x64, Linux x64, Windows x64는 Clay가 기본이다.

## 실행

소스 저장소 루트에서 현재 stable Rust와 Node.js를 사용한다. 앱에는 React 19.3.0, RN 0.89.1, Metro 0.88.2, `@react-native/metro-config` 0.89.1 및 앱 의존성이 설치되어 있어야 한다.

```sh
bun run rust:build
node bin/unikit-engine.mjs doctor /path/to/app --engine rust
node bin/unikit-engine.mjs dev /path/to/app --engine rust
```

`--entry`와 `--app`으로 진입점과 등록명을 바꿀 수 있다. 이 엔진은 기존 macOS 배포용 `.tgz`에 포함되지 않는다. 신뢰하는 프로젝트와 빌드만 연다. Metro 설정은 호스트에서 실행되며 Node `vm`은 보안 격리 수단이 아니다.

## 빌드와 설치

```sh
node bin/unikit-engine.mjs build /path/to/app --engine rust
node bin/unikit-engine.mjs run /path/to/app --engine rust
node bin/unikit-engine.mjs package /path/to/app --engine rust --id dev.example.notes --output ./Notes
node bin/unikit-engine.mjs package /path/to/app --platform ios --id dev.example.notes --output ./Notes.app
node bin/unikit-engine.mjs package /path/to/app --platform android --engine rust --id dev.example.notes --output ./Notes.apk
node bin/unikit-engine.mjs run /path/to/app --platform android --engine rust --id dev.example.notes --output ./Notes.apk
```

- `build`를 출력 경로 없이 실행하면 프로젝트별 캐시에 저장한다. `run`은 Metro 번들링을 반복하지 않는다. `--output`을 지정한 빌드는 `run`에도 같은 경로와 모바일 앱 ID를 전달한다. 새 출력 경로를 사용해야 한다.
- 데스크톱 `package`는 현재 OS·CPU용 Node 실행 파일과 라이선스, Rust 창·네트워크 실행 파일, 번들·에셋을 복사한다. Node 공식 배포본이 필요하다. Unix에서는 `./Notes/start`, Windows에서는 `Notes\\start.cmd`를 실행한다. 설치 관리자·서명·공증·의존성 라이선스 전수 검토·OTA를 포함하지 않는 로컬 검사 폴더다.
- `ios`는 Xcode와 Apple Silicon의 `aarch64-apple-ios-sim` 또는 Intel Mac의 `x86_64-apple-ios` 대상이 필요하다. `dev`와 `run`에는 부팅한 전용 시뮬레이터의 `SIMULATOR_UDID`를 지정한다. Swift UIKit과 JavaScriptCore를 쓴다. iPhone 실기기용 서명이나 App Store 배포는 지원하지 않는다.
- `android`는 JDK, Android SDK 35와 빌드 도구, NDK 29, `aarch64-linux-android`, `adb`가 필요하다. `ANDROID_SERIAL`로 에뮬레이터를 선택한다. [Android 호스트](../runtime/rust/android/README.md)는 네이티브 View에 Rust 픽셀을 표시하고 WebView Worker에서 JS만 실행한다. CLI의 디버그 APK는 Rust 네트워크에 `INTERNET` 권한을 사용한다. WebView의 네트워크 로드와 탐색은 계속 차단한다. 오프라인 호스트 픽스처는 이 권한도 요청하지 않는다.
- macOS의 iOS Simulator와 지원되는 macOS·Linux 소스 체크아웃의 Android는 Clay가 기본이다. 자체 Rust 렌더러를 쓰려면 빌드와 실행에 `--engine rust`를 지정한다. `dev`는 임시 빌드를 설치하고 실행한다. Android는 `ANDROID_SERIAL`로 전용 ARM64 기기를 지정해야 한다. 이 문서의 독립 실행 호스트에서는 앱 전용 네이티브 모듈에 별도 구현이 필요하다. [기본 모바일 Clay 경로](clay.md#모바일-rn-프로젝트-통합)는 기존 RN 앱의 네이티브 모듈을 사용한다. 독립 Clay 호스트와 비교할 때만 `--engine clay --standalone`을 쓴다.

## 어디를 수정할까?

| 작업 | 파일 |
| --- | --- |
| RN 컴포넌트 | `src/rn/Switch.tsx`, `Modal.tsx` |
| 알림과 버튼 콜백 | `src/rn/install.tsx` |
| 모달의 React Context를 유지하면서 화면 위에 배치 | `src/rn/layers.ts` |
| 앱 Metro 설정 유지, RN 파일 교체 | `src/portable-bundle.mjs` |
| React가 생성한 뷰와 이벤트 연결 | `src/rust-fabric.mjs` |
| 앱 실행, 프레임·수명 관리 | `src/rust.mjs`, `src/mobile.mjs` |
| 빌드·패키징·설치 | `src/rust-package.mjs`, `runtime/rust/{android,ios}/build.sh` |
| 네트워크·저장소 | `src/rust-{network,storage,images}.mjs`, `runtime/rust/network`, `runtime/rust/mobile/src/storage.rs` |
| 창·입력·픽셀 표시 | `runtime/rust/desktop/src/window.rs` |
| 장면 유지·레이어 배치·부분 갱신 | `runtime/rust/renderer/src/{scene,compositor}.rs` |
| 중첩 스크롤·이동 애니메이션·누르기 취소 | `runtime/rust/renderer/src/scroll.rs` |
| 레이아웃·그리기·텍스트·이미지 | `runtime/rust/renderer/src/{style,paint,text,assets}.rs` |

`src/rn`은 기존 macOS 호스트와 새 Rust 호스트에서 공유한다. 기존 Linux 개발 서버는 자체 네이티브 구현을 유지한다. 데스크톱은 앱의 iOS용 Metro 프로덕션 번들을 Node에서 실행한다. RN이 생성한 Fabric 트리에서 JS 객체 핸들은 남겨 두고 태그·이름·속성·자식 노드만 표준 입출력으로 Rust에 보낸다. 한 번에 한 프레임을 전송하고 그 사이의 갱신은 최신 트리로 합친다. Rust가 레이아웃과 클릭 대상을 돌려주면 JS가 같은 태그의 RN 이벤트를 전달한다.

레이아웃은 Yoga 대신 Taffy, 그리기는 `tiny-skia`, 텍스트는 `cosmic-text`, 창과 표시는 `winit`과 `softbuffer`를 사용한다. React Native Skia 패키지나 GPU 가속 경로가 아니다. 화면은 논리 픽셀 단위로 그린 뒤 창 크기에 맞춘다.

## Clay를 참고한 프레임 처리

[Lynx Clay `efcad1ae`의 LayerTree](https://github.com/lynx-family/lynx/blob/efcad1ae9d18fc2f773763b7090826d943290bbb/clay/flow/layers/layer_tree.cc)처럼 화면에 무엇이 보일지 계산하는 단계와 픽셀을 그리는 단계를 분리한다. Lynx나 Clay를 앱에 설치하지 않는다. `render()`는 단일 프레임용이고, 데스크톱은 창마다 `Renderer` 하나를 유지한다.

1. **커밋** — JS는 여전히 전체 스냅샷을 보낸다. Rust `Scene`은 태그별 Taffy 노드와 문단을 재사용한다. 레이아웃 순서는 RN의 자식 순서, 그리기 순서는 `zIndex` 기준이다. 트리에서 빠진 노드와 스크롤 상태를 폐기한다.
2. **배치와 입력** — `Preroll`이 부모의 스크롤 위치와 사각형 클립을 적용한다. 화면 좌표와 클릭·휠 대상은 이 단계에서 함께 결정한다. `overflow: hidden` 바깥의 자식은 클릭할 수 없다.
3. **합성** — `Compositor`가 이전과 현재 배치에서 달라진 영역을 하나의 사각형으로 합친다. 이 영역에 겹치는 레이어를 창 좌표로 다시 그리고, 해당 영역의 픽셀만 출력 프레임에 복사한다. 변경이 없으면 그리기를 건너뛴다. 문단 변경은 클립 전체, 창 크기 변경은 화면 전체를 갱신할 수 있다. `softbuffer`로 창에 제출할 때는 여전히 전체 버퍼를 복사한다.
4. **스크롤** — 휠 이동량은 가장 안쪽에서 먼저 소비하고 남은 만큼만 부모로 넘긴다. `scrollTo`와 `scrollToEnd`는 즉시 또는 애니메이션으로 이동한다. 애니메이션 중에는 데스크톱 창 이벤트 루프나 모바일 `requestAnimationFrame`이 다음 프레임을 예약한다. Rust가 경과 시간을 기준으로 이동량을 계산하고 다시 합성한다. 드래그나 새 명령은 해당 스크롤의 이전 애니메이션을 중단한다. JS는 `onScroll`을 보내기 전에 `scrollTop`·`scrollLeft`와 화면 좌표를 갱신한다.
5. **이미지** — `Image`와 `Image.getSize`가 같은 창의 디코딩 캐시를 공유한다. 최대 128개·32 MiB이며 가장 오래 사용하지 않은 항목부터 제거한다. 경로를 매번 안전하게 열고 파일 정보를 대조한다. 창 이벤트 루프에서 메모리 경고를 받으면 캐시를 비운다. 이 한도는 현재 장면과 디코딩에 쓰는 전체 메모리 한도가 아니다.

## 현재 범위

- 기본 Flexbox, 배경색, 균일한 테두리와 둥근 모서리, 중첩 텍스트, `Pressable` 클릭, 창 크기와 포커스 변경, `onLayout` 및 비동기 `measure`를 처리한다.
- `Switch`는 제어형 값·색·비활성화와 변경 콜백을 처리한다. `SafeAreaView`는 별도 JS 대체 없이 RN 컴포넌트를 사용하며 safe-area inset이 있으면 패딩으로 반영한다. `Modal`은 루트 오버레이이며 별도 OS 창이 아니다. `Alert.alert`는 버튼과 대기열을 제공한다. 데스크톱은 `Alert.prompt` 입력과 버튼식 `ActionSheetIOS`, `Share.share`의 복사·취소를 제공한다. 네이티브 공유 패널이나 시스템 닫기 제스처는 아니다.
- `Image`와 `Image.getSize`는 앱 번들의 `file:///assets/` 아래 단일 PNG·JPEG를 읽는다. 번들 파일에는 사용자 지정 헤더, 심볼릭 링크, 경로 이탈을 허용하지 않는다. 데스크톱과 모바일은 HTTPS GET·헤더·`getSizeWithHeaders`·`prefetch`·`queryCache`를 지원한다. 이미지 다운로드에 세션 쿠키를 사용하지 않는다. 받은 바이트는 데스크톱의 창별 임시 폴더나 모바일의 메모리에 보관한다(32 MiB·128개). 별도 대기자가 없는 이미지의 다운로드는 언마운트할 때 취소한다. 파일당 8 MiB, 한 변 4096, 이미지당 8 Mi픽셀, 프레임당 파일 64개·입력 32 MiB·16 Mi픽셀 제한이다.
- 휠·Shift+휠과 RN 스크롤 명령, 초기 `contentOffset`, 중첩 스크롤을 처리한다. 드래그·휠·포커스 이탈 시 진행 중인 클릭을 취소한다. RN 고정 헤더의 스크롤 값을 JS 애니메이션에 전달한다. 숫자 `translateX`·`translateY`를 그리기와 적중 검사에 반영한다. 터치 관성, 스냅, 스크롤바 드래그, 복합 제스처는 미지원이다.
- 하나의 메시지는 최대 8 MiB, 트리는 8192노드·깊이 64, 원시 텍스트는 총 64 KiB로 제한한다. 고해상도 품질과 Yoga 레이아웃 일치 여부는 앱마다 확인해야 한다.
- `Appearance`와 `useColorScheme()`은 데스크톱 창의 테마(호스트가 제공하는 경우), Android `uiMode`, iOS `UITraitUserInterfaceStyle`을 읽고 변경 이벤트를 전달한다. 앱에서 지정한 테마는 `auto`로 되돌리기 전까지 유지한다.
- `TextInput`의 편집 상태와 UTF-16 이벤트는 Rust가 관리한다. 방향키·삭제는 결합 문자와 이모지 묶음 단위로 이동한다. 데스크톱에서 단일·여러 줄, 선택, 비밀번호 마스킹, 조합·확정, Tab 포커스, 제출과 Cmd/Ctrl+C·X·V를 처리한다. 비밀번호를 복사하거나 잘라내지 않는다. Android는 `InputConnection`과 키 이벤트, iOS는 `UIKeyInput`을 사용한다. 물리 키보드·복합 문자 경계·실제 입력기별 호환은 미검증이다. `Clipboard`는 macOS 시스템 명령, Windows PowerShell, Linux의 `wl-copy`/`wl-paste` 또는 X11 클립보드 도구를 이용한다.
- `Networking`·WebSocket은 공통 Rust 전송 계층을 사용한다. 데스크톱은 별도 프로세스, 모바일은 앱 내부의 세션에서 처리하며 모바일 JS는 요청이나 소켓이 남아 있을 때만 결과를 조회한다. HTTPS/WSS 기본, 루프백 테스트 포트만 HTTP/WS 허용, 요청 1 MiB·응답 4 MiB·최대 동시 8건이다. Blob, FileReader, FormData, 세션 쿠키를 지원한다. 디스크 쿠키와 리디렉션은 지원하지 않는다.
- `RNCAsyncStorage`는 데스크톱에서 `node:sqlite`를 사용하고 모바일은 앱 내부 디렉터리에 최대 6 MiB의 JSON을 원자적으로 교체한다. 모바일은 한 번에 최대 8192개 키, JS 메시지 2 Mi 문자로 제한한다. SQLite와 모바일 파일 간 이전은 제공하지 않는다. 데스크톱 설정과 RTL 플래그는 별도로 보관한다. RTL 레이아웃 전반을 지원하지는 않는다.
- 성능 API는 mark·measure·관찰자와 데스크톱 힙 조회를 제공한다. 이벤트·장기 작업·리소스 관찰은 미지원이다. 접근성 트리, SVG, 네이티브 Animated, LayoutAnimation, 모바일 입력기별 조합·선택 및 실기기 동작, 서명 배포·OTA가 남아 있다. 알 수 없는 뷰는 일반 컨테이너로 배치될 수 있다.

## 검증

`bun run audit:rust`는 잠금 파일의 RN 0.89.1을 임시 설치하고, 데스크톱용 Metro 번들을 실행해 공개 속성과 TurboModule 명세를 대조한다. `absent`는 미등록, `missing`은 등록됐지만 함수가 없는 경우다. 이름 끝의 `?`는 선택 메서드다. iOS와 Android가 같은 이름의 명세를 제공하면 현재 번들과 같은 iOS 명세를 쓴다. 플랫폼 전용·개발용 명세도 집계하며 호출 결과나 UI 동작은 검사하지 않는다. `bun run audit:rust -- --strict`는 접근 예외나 누락이 하나라도 있으면 실패한다.

```sh
node --test test/rust-*.test.mjs test/timers.test.mjs
bun run test:rust
bun run test:rust:network -- --https
```

데스크톱 통합 검사는 Bun과 그래픽 세션이 필요하다. 임시 앱을 설치하고 Metro 진입점별 초기화, 번들 PNG 크기와 로드 이벤트, 한글 카운터, 클릭, 상태 변경, 모달 위치와 Context, 알림 콜백, 창 크기 변경을 검사한다. `ScrollView`에서 `scrollTo` → 휠 → 애니메이션 `scrollToEnd` → 마지막 행 클릭을 실행하며 DOM 좌표를 대조한다. 고정 높이 `FlatList`는 `scrollToIndex({index: 16})` 뒤의 `scrollTop`이 800인지 확인한다. 클릭과 휠은 호스트 메시지로 주입하며 물리 장치 입력 검사가 아니다. Linux에서는 `xvfb-run -a bun run test:rust`를 쓸 수 있다.

설치형 카운터와 iOS JavaScriptCore 호스트 검사는 아래 명령으로 실행한다. `--install`은 설치와 시작을 요청한다. 카운터 증가·스크롤·프로세스 재시작 후 값 복원은 기기에서 확인한다. `host.sh`는 별도 시뮬레이터 프로세스에서 같은 브리지에 입력을 주입하며 SpringBoard나 OS 터치 경로를 통과하지 않는다.

```sh
mkdir -p .build
node test/rust/mobile.mjs android .build/Counter.apk --install
node test/rust/mobile.mjs ios .build/Counter.app --install
export SIMULATOR_UDID='전용으로-부팅한-시뮬레이터-UDID'
test/rust/ios/host.sh
node test/macos/network.mjs --ios --https
ANDROID_SERIAL=emulator-5554 node test/macos/network.mjs --android --https
```

네트워크 검사는 RN 자체의 fetch·XHR·Blob·FileReader·FormData·쿠키·타임아웃·취소·WebSocket과 모바일 원격 이미지의 크기·로드 이벤트 및 중복 요청 방지를 검사한다. `--https`는 추가로 `https://example.com/`에 요청한다. Android 검사는 `dev.unikit.networktest` 전용 APK에서만 지정한 루프백 포트를 에뮬레이터의 호스트 별칭 `10.0.2.2`의 같은 포트로 연결한다. `adb reverse`를 변경하지 않으며 일반 APK에는 이 코드나 테스트용 포트가 없다. Android의 종료 검사는 프로세스 강제 중단, iOS는 별도 하네스의 브리지 종료다.

다음 메모리 버퍼 검사는 데스크톱에서 만든 트리를 별도로 전달한다. 출력 경로는 기존 파일을 덮어쓰지 않는다. 각 테스트는 인자 없이도 자체 도형과 텍스트를 확인한다(Android는 에뮬레이터 이름 필수).

```sh
mkdir -p .build
bun run test:rust -- .build/counter-tree.json
rustup target add aarch64-apple-ios-sim aarch64-linux-android
SIMULATOR_UDID='전용으로-부팅한-시뮬레이터-UDID' test/rust/ios/smoke.sh .build/counter-tree.json
test/rust/android/smoke.sh emulator-5554 .build/counter-tree.json
```

iOS는 Apple Silicon과 부팅된 시뮬레이터, Android는 ARM64 에뮬레이터와 SDK·NDK가 필요하다. Android 스크립트는 `ANDROID_HOME`, `ANDROID_NDK_HOME`을 읽는다. 모바일에서는 동일한 Rust 렌더러로 메모리 버퍼의 픽셀·시스템 글꼴·클릭 위치를 검사한다. `test/rust/scroll_smoke.rs`는 스크롤 후 클립·클릭 대상과 다음 커밋에서의 위치 유지를 검사한다. 앱 설치, 터치, 모바일 JS 런타임, 네이티브 화면 표시, 번들 에셋 전달은 이 검사의 범위가 아니다.
