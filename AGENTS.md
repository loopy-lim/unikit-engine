# UniKit Engine 작업 규칙

이 저장소 전체에 적용한다. 제품명은 **UniKit Engine**, 기본 CLI는 `unikit`과 `unikit-engine`이다. 기존 `unikit-desktop` 명령, 데이터·캐시 경로, 서명 네임스페이스와 `UNIKIT_DESKTOP_*` 환경 변수는 호환성을 위해 유지한다.

## 제품 목표와 플러그인 원칙

1. **먼저, 대부분의 모바일 RN 앱이 소스 수정 없이 데스크톱에서 동작하게 한다.** 대표 앱의 실행·탐색·입력·저장·재실행을 검사하고, 여러 앱의 핵심 기능을 막는 문제부터 해결한다. 지원 패키지 수나 첫 화면 표시만으로 호환성을 판단하지 않는다.
2. **장기적으로는 외부 개발자가 엔진을 수정하지 않고 네이티브 기능을 추가할 수 있게 한다.** 새 네이티브 서비스와 기존 모듈의 대체 구현은 Rustra 기반 플러그인을 기본으로 설계한다. 엔진이 제공하는 기능도 같은 확장 방식을 먼저 사용한다.

앱이 사용하는 패키지 이름과 JS API는 유지한다. 데스크톱 구현이 없는 모듈은 어댑터가 기존 호출을 Rustra의 타입 있는 명령으로 연결하고, Rust가 필요한 OS API를 호출한다. Reanimated·Worklets의 C++ 코어나 플랫폼 RN의 네이티브 뷰처럼 전용 런타임·마운트 연결이 필요한 기능은 기존 구현을 재사용한다.

플러그인 개발 경험의 완료 기준은 외부 패키지 하나로 지원 플랫폼·대상 모듈·호환 버전을 선언하고, 엔진 소스나 내장 목록 수정 없이 빌드에 연결해 `unikit doctor`와 실제 앱에서 확인할 수 있는 것이다. Linux x64의 `--rustra-plugin`은 명시적으로 선택한 직접 의존성만 빌드한다. `doctor`에서 패키지 코드를 실행하지 않는다. 앱과 플러그인 조합별로 생성 코드·호스트·캐시를 분리하고 `run` 시 조합을 확인한다. 현재 지원 범위는 [STATUS.md](STATUS.md)를 따른다.

### 우선 개발할 다섯 영역

- **Reanimated·Worklets:** 애니메이션 중 입력, 프레임 갱신, 완료 콜백과 종료를 실제 앱에서 검사한다.
- **Gesture Handler·React Navigation:** 탭·드래그·스크롤 간 충돌과 화면 이동·뒤로 가기를 함께 검사한다.
- **이미지·SVG·폰트:** 원본 앱의 에셋, 배율, 잘림, 글꼴 선택을 실제 출력 픽셀로 확인한다.
- **macOS·Windows:** 각 플랫폼의 RN 호스트에 Clay를 연결하고 네이티브 위젯과 입력을 보존한다.
- **Rustra 플러그인:** 위 기능을 추가할 때도 엔진 내부에 패키지별 분기를 늘리기보다 외부에서 재사용할 연결 방식을 우선한다. 첫 예제는 기존 RN 패키지의 호출을 그대로 쓰는 작은 네이티브 서비스로 검증한다.

## 역할과 경계

**Clay는 화면만 그린다.** 앱의 동작은 기존 React Native(RN) 프로젝트가 결정한다. Hermes는 JavaScript를 실행하며 픽셀을 그리지 않는다. `--engine clay`는 앱의 JS 엔진을 교체하라는 뜻이 아니다.

| 구성 요소 | 담당하는 일 | 맡기지 않는 일 |
| --- | --- | --- |
| 앱과 React | 컴포넌트, 상태, 화면 전환, 이벤트에 대한 반응 | Clay 전용 화면이나 별도 앱 진입점 작성 |
| Hermes | 앱의 JS 번들·바이트코드 실행, JS 객체와 메모리 관리 | 레이아웃, 입력 판정, 화면 그리기 |
| React Native | 이벤트 전달, 제스처 처리, 입력·스크롤·애니메이션 동작 | Clay 이벤트로 RN 이벤트를 중복 발생시키기 |
| Fabric | 섀도 트리 커밋, 레이아웃 결과 반영, 네이티브 뷰 마운트 | Clay 트리를 원본 뷰 트리로 사용 |
| Yoga | RN 스타일과 측정값을 바탕으로 크기와 위치 계산 | Clay가 계산한 좌표로 RN 레이아웃 덮어쓰기 |
| 네이티브 모듈과 OS | 키보드·IME, 접근성, 네트워크, 저장소, 권한, 앱 생명주기 | 같은 기능을 렌더러 안에 중복 구현 |
| UniKit CLI | 프로젝트 사본 준비, 빌드, 패키징, 실행 | 원본 앱 수정, 앱의 JS 엔진 교체 |
| UniKit 네이티브 브리지 | 마운트된 장면 변환, 렌더러 수명 관리, 네이티브 위젯과 프레임 합성 | 앱 상태 복제, 앱 JS를 위한 별도 런타임 시작 |
| Rust | 창과 OS 이벤트, 프레임 전달, 버퍼 관리, 비용이 큰 연산과 네이티브 서비스 | React 상태, Yoga 레이아웃, RN 이벤트 체계 재구현 |
| Rustra | Hermes의 JSI와 Rust 명령 연결, 타입이 있는 인자와 반환값 전달 | 별도 JS 엔진 실행, 프레임마다 전체 장면을 JS로 왕복시키기 |
| Lynx Embedder·Clay | 전달받은 위치·스타일대로 뷰와 텍스트를 그려 픽셀 반환 | 앱 JS 실행, 터치 대상 결정, 스크롤·포커스·애니메이션 상태 관리, 외부 리소스 요청 |

예를 들어 버튼을 누르면 RN이 이벤트를 전달하고 앱이 상태를 바꾼다. Fabric과 Yoga가 새 장면을 배치하면 UniKit이 이를 Clay로 보낸다. Clay에서 탭을 다시 처리하거나 앱 콜백을 호출하지 않는다.

## 모바일 기본 경로

- `src/fabric-mobile.mjs`와 `src/fabric-ios.mjs`는 앱 사본에서 Gradle 또는 CocoaPods·Xcode를 사용한다. 앱의 진입점, Hermes 등 JS 엔진 설정, autolinking, codegen, TurboModule을 유지한다. 원본 소스·설정·설치된 의존성은 수정하지 않는다.
- `runtime/fabric/android/`와 `runtime/fabric/ios/`는 RN이 마운트한 뷰에서 그리기에 필요한 정보만 읽는다. `TextInput`과 이미지는 기존 네이티브 뷰로 합성한다. 입력값이나 비밀번호를 그리기 트리에 복사하지 않는다.
- Android·iOS 호스트는 `--no-default-features --features renderer`로 빌드한다. 이때 `runtime/rust/clay-mobile/`은 `standalone` 기능 없이 `commit`과 `tick`만 받는다. 모바일에서는 `runtime/rust/clay/src/fabric.lynxml`에 `view`, `text`, `raw-text`만 보낸다. 응답은 커밋 번호 확인과 프레임 준비 여부로 제한한다. `layout` 응답은 커밋 확인이지 RN에 전달할 새 레이아웃이 아니다.
- 네이티브 프로젝트가 없거나 빌드가 실패하면 원인을 보고한다. `--standalone`이나 다른 렌더러로 자동 전환하지 않는다.

## 데스크톱과 비교 경로

데스크톱의 기본 구조는 **RN + Hermes + Fabric + Yoga**다. Node.js는 CLI와 Metro 번들링에만 쓴다. OS 입력은 호스트가 RN 이벤트로 전달한다. Fabric이 마운트한 장면을 Clay에 보내고, 픽셀을 창에 표시한다. 입력·스크롤·타이머·애니메이션을 Clay에 맡기지 않는다. Hermes나 Fabric 초기화 실패를 Node/V8 또는 자체 렌더러로 우회하지 않는다.

- macOS는 Microsoft의 `react-native-macos`(AppKit), Windows는 `react-native-windows`(Fabric Composition)를 재사용한다. 자체 RN 플랫폼 호스트를 만드는 대상은 Linux뿐이다. macOS와 Windows에 Linux의 입력 처리기나 `unikit-hermes` 프로세스를 이식하지 않는다.
- 플랫폼 RN이 창, Hermes 인스턴스, Fabric 마운트, Yoga, 입력·IME·접근성, 스크롤·애니메이션과 네이티브 모듈을 소유한다. 마운트 결과만 관찰한다. 별도로 트랜잭션을 소비하거나 RN의 이벤트 경로를 끊지 않는다. Clay는 입력을 받지 않으며 같은 콘텐츠를 네이티브와 중복 표시하지 않는다. 네이티브 위젯이 필요한 영역은 합성 시 보존한다.
- 플랫폼별 RN 배포본의 호환 버전과 Hermes·Fabric 구성을 확인한다. 앱의 RN 버전을 임의로 낮추거나 설치된 의존성을 패치하지 않는다. 호환성 확인, 브리지 빌드, 실제 기기에서의 표시·입력 검증은 구분한다.

이식 중에는 플랫폼별 실제 경로와 검증 범위를 구분한다. `src/rust.mjs`의 Node/V8 앱 실행과 `runtime/rust/clay/src/bridge.lynxml`의 입력·레이아웃 처리는 기존 독립 호스트의 구현이다. 새 기본 경로에서 사용하지 않는다. 복잡한 네이티브 연산은 Rust에 두고 앱 JS에서 필요한 기능은 `runtime/portable/core/`의 Rustra 명령으로 노출한다. 최적화는 실제 병목과 변경 전후 동작을 확인한 뒤 적용한다.

Linux x64 기본 경로는 단일 프로세스 `unikit-skia`(`--engine skia`)다. `runtime/rust/skia-window/`가 `winit` 창·입력·`accesskit_winit` AT-SPI·`softbuffer` 폴백·리로드 감시를 맡고, `runtime/portable/linux-skia.cpp`가 Hermes·RN Fabric·Yoga·Rustra·전용 Worklets UI 스레드와 Skia(`scene.cpp`, `skia-effects.cpp`, `linux-fonts.cpp`, `linux-vulkan.cpp`)를 같은 프로세스에서 실행한다. `UNIKIT_SKIA_GPU=1`이면 `VkSwapchainKHR` 직접 출력을 사용하고 지원되지 않으면 `softbuffer`로 자동 폴백한다.

Linux x64의 `--engine clay` 비교 경로는 `runtime/rust/fabric/`이 창·입력·픽셀 표시를 맡고 `runtime/portable/clay.cpp`가 Hermes, RN과 Rustra를 실행한다. `runtime/portable/clay-tree.cpp`가 마운트된 장면을 `fabric.lynxml`로 보낸다. 데스크톱에서는 커밋 번호를 보내지 않고 Lynx 네이티브 모듈을 호출하지 않는다. Linux Clay의 `image`는 Rust에서 검증한 번들 PNG·JPEG 바이트만 인라인으로 전달한다. 외부 주소나 파일 경로를 Clay의 `src`로 넘기지 않는다. SVG는 허용한 Fabric 도형·숫자·색상·경로만 직렬화한다. 폰트는 번들 내부 파일을 검증하고 측정과 표시 양쪽에 같은 패밀리를 등록한다. 모바일은 커밋 번호로 수신을 확인한다. macOS·Windows의 소스 체크아웃 Clay 경로는 아직 독립 호스트다.

Linux x64·모바일의 `--standalone`, `--engine rust`, `--engine legacy`는 별도 경로다. 한 경로의 검사 결과를 다른 경로의 지원 근거로 쓰지 않는다. 경로 선택은 `src/engine-defaults.mjs`와 `src/rust-package.mjs`에서 확인한다.

## 모바일 앱 재사용과 회귀 방지

목표는 모바일 앱의 기존 `AppRegistry` 진입점과 JS·TS 코드를 그대로 빌드하는 것이다. 모바일 바이너리를 데스크톱에서 실행하거나 모든 네이티브 패키지를 자동 지원한다는 뜻은 아니다. 앱 이름이 달라도 명시한 `--app`을 우선하고, 명시하지 않았을 때만 `LogBox`를 제외한 등록 키가 하나인 경우 자동 선택한다.

- **패키지:** `doctor`의 설치 여부, 어댑터 연결, 실제 동작을 구분한다. Metro가 해석한 라이브러리와 네이티브 코어의 버전을 대조한다. 지원하지 않는 카메라·지도·결제·제스처 등을 빈 모듈, 가짜 성공, 웹 버전으로 대체하지 않는다. 원본 의존성을 변경하지 말고 플랫폼 구현 또는 별도 네이티브 어댑터를 연결한다.
- **애니메이션:** RN `Animated`, Reanimated, Worklets, Gesture Handler는 각각 검증한다. Linux에서는 RN 0.89.1, Reanimated 4.8.1, Worklets 0.14.1과 앱의 `react-native-worklets/plugin` 조합을 기준으로 한다. Worklet은 실제 UI 런타임에서 실행하고 결과를 Fabric에 커밋한다. Clay에 타이밍을 맡기지 않는다. 마운트 오버라이드가 빈 트랜잭션을 만들 수 있으므로 `hasPendingTransactions()`를 확인하고, 중간 프레임·완료 콜백·스크롤 이벤트·진행 중 종료를 검사한다.
- **그리기:** 플랫폼별 색상 단위, 알파, 좌표계와 배율을 확인한다. RNW의 색상은 `colorComponentsFromColor`의 0~1 값을 바이트로 변환한다. `python3 test/clay/windows-color.py <앱>`으로 검증한다. 스크롤 영역은 부모와의 교집합으로 자르고 인접 입력란을 덮지 않는지 픽셀로 확인한다.
- **수명:** 장면은 관리자와 surface ID로 구분한다. 정상 종료뿐 아니라 RNW `HasError`의 조기 반환, 관리자 소멸, 재부착, 다른 화면 유지도 검사한다. 런타임 해제 전에 예약된 프레임과 네이티브 콜백을 정리한다. SDK 해제 오류를 로그 필터나 강제 종료로 숨기지 않는다. Hermes를 제한 시간 뒤 강제 종료했다면 자식을 회수하고 실패로 보고한다. AppKit 종료 시에는 SDK 전역 객체와 스레드 로컬 객체의 소멸 순서에 의존하지 않고 UI 스레드에서 렌더러를 먼저 해제한다.
- **입력:** RN의 UTF-16 선택 범위를 UTF-8 바이트와 혼용하지 않는다. 삭제·이동은 문자소 단위로 처리한다. IME 조합과 확정을 구분하고 조합 중에 입력값을 변경하지 않는다. 단축키를 문자로 삽입하지 말고 보안 입력의 복사·잘라내기를 차단한다. 클립보드·IME 테스트는 사용자 세션이 아닌 격리된 디스플레이에서 실행한다.
- **빌드:** 생성하는 네이티브 사본의 버전과 치환 지점을 검증한다. `renderer`와 `standalone`을 따로 빌드하고 `cargo check --locked --manifest-path runtime/rust/Cargo.toml --workspace --all-features`로 기능 조합도 확인한다. 로컬 HTTP 성공은 외부 API·TLS 검증이 아니며, 캐시가 있는 재빌드는 최초 설치 검증이 아니다.

## 변경 검증

- 저장소 루트에서 `bun run test`를 실행한다. Rust 변경은 `cargo test --locked --manifest-path runtime/rust/Cargo.toml --workspace`도 실행한다. 데스크톱에서 통과해도 모바일 전용 코드는 별도로 빌드해야 한다.
- 모바일 렌더러를 바꾸면 [모바일 통합 검사](docs/clay.md#모바일-rn-프로젝트-통합)에 따라 전용 에뮬레이터의 `ANDROID_SERIAL`을 지정해 `node test/clay/fabric-android.mjs <앱 경로>`, 전용 iPhone Simulator의 `SIMULATOR_UDID`를 지정해 `node test/clay/fabric-ios.mjs <앱 경로> --ui`를 실행한다. RN·Hermes 실행, 실제 픽셀, 탭, 스크롤, 입력, 애니메이션, 재실행 후 저장값을 확인한다.
- Linux x64 기본 경로(Skia)는 `bun run test:skia:hermes`, `bun run test:skia:compat`, `bun run test:skia:plugins`로 검사한다. 입력 변경 시 `bun run test:skia:hermes -- --ime`으로 Fcitx5 조합과 확정도 확인한다.
- macOS·Windows의 실험 경로는 `src/fabric-desktop-build.mjs`의 네이티브 빌드 훅, `src/fabric-desktop.mjs`가 만든 마운트 소스 사본, `runtime/fabric/desktop/UniKitMount.h`, `runtime/rust/fabric-desktop/`을 사용한다. Linux에서 `bun run test:clay:desktop-mount`가 통과해도 공통 변환·픽셀 검사에 한정한다. 플랫폼별로 실제 RN 앱을 빌드해 Hermes 실행, 표시, 입력, 네이티브 위젯 합성과 종료를 확인하기 전에는 기본 경로로 전환하지 않는다.
- Linux x64 Clay 비교 경로는 `bun run test:clay:hermes`(입력 변경 시 `-- --ime`), `bun run test:clay:compat`, `bun run test:clay:plugins`로 검사한다. `bun run test:clay:installed`는 SDK와 독립 호스트를 준비한 뒤 실행하는 별도 회귀 검사다. 빌드, ABI 검사, 기기에서 확인한 동작을 구분하고 실행하지 못한 검사는 명시한다. 지원 범위는 [STATUS.md](STATUS.md)를 기준으로 한다.
