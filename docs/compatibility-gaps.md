# RN 공통 호환성 격차와 다음 작업

이 문서는 “대표 RN 앱이 소스 수정 없이 데스크톱에서 실행되는가”를 기준으로, 아직 남은 기능과 검증 공백을 한곳에 모은다. 구현 여부와 테스트 통과 범위는 구분한다. 새 기능은 플랫폼별 분기보다 공통 계층에 먼저 추가하고, 플랫폼에 따라 다를 수밖에 없는 부분만 아래 “경로별 남은 작업”에 둔다. 휴대폰 고정/해제 뷰포트, iOS 페르소나, macOS Swift 모듈·카메라 자동 연결 설계와 후속 작업은 [iOS 페르소나 및 Swift 모듈 문서](ios-persona-and-swift.md)를 참고한다.

## 공통 계층 원칙

1. **ABI·마운트 계약을 먼저 맞춘다.**
   - `runtime/fabric_bridge.h`, `runtime/src/scene/wire.rs`, `runtime/fabric.cpp`, `test/abi/client.c`, `test/abi/probe.rs`를 같은 변경에서 갱신한다.
   - 새 속성을 `fabric.cpp`에서 읽어 `fb_mutation`에 추가하고, 가능하면 `runtime/portable/scene.cpp`·`host.cpp`·`init.js`에서 공통으로 소비한다.
2. **공통 JS/컴포넌트를 우선한다.**
   - `src/rn/`, `src/portable-bundle.mjs`, `runtime/portable/init.js`는 Skia·Clay·macOS Portable이 공유한다. 한 호스트의 레이어에서만 고치지 않는다.
3. **렌더러별 구현은 공통 계약 뒤에 둔다.**
   - Skia: `runtime/portable/linux-skia.cpp`, `skia-effects.cpp`, `svg.cpp`, `scene.cpp`
   - Clay: `runtime/portable/clay-tree.cpp`, `clay-svg.cpp`
   - macOS: `runtime/portable/mac.mm`, `editor.mm`, `apple-fonts.cpp`
4. **경로별 차이는 문서와 테스트로 남긴다.**
   - 공통으로 처리하지 못한 속성은 `STATUS.md`의 해당 경로 제약과 이 문서에 반드시 적는다.
   - 새 동작은 같은 커밋에서 `test/skia/`, `test/clay/`, `test/abi/` 또는 `bun run test` 중 해당 검사를 추가한다.

## 이미 닫힌 공통 항목

아래 항목은 이번 작업으로 공통 계층 또는 Skia 경로에 반영되었다. 다시 구현하지 말고 회귀만 확인하되, 경로별 미검증은 아래 P1을 따른다.

- `RefreshControl` 스피너·당겨서 새로고침, 중첩 `Modal` `Escape` 역순 닫기, Skia `Modal` 접근성 격리
- ScrollView 스냅·페이징·`maintainVisibleContentPosition`, `flashScrollIndicators` (Skia/Clay 공통 Scene·gesture 계층)
- `TextInput` 세부 타이포그래피·`Ctrl+Backspace`/Undo/Redo·멀티라인 이동 (Skia·Clay), Skia `<Text selectable>` 하이라이트·복사, `Text` `head`/`middle` 말줄임 및 인라인 이미지 placeholder (Skia portable, Clay는 소스 근사)
- 키보드 `Tab`/`Enter`/`Space`/`Escape`, 포인터 캡처 종료 정리와 배경 이탈 `pointerleave` (Skia)
- `Blob`/`FileReader`/`FormData` multipart (Linux Skia/Clay), Linux `Linking.openURL`/`canOpenURL`/`openSettings`, `Alert.prompt`
- `AccessibilityManager`/`I18nManager`/`SettingsManager` 기본 등록, Skia `LayoutAnimation`
- `zIndex`, `hitSlop`, `outlineWidth`/`Style`/`Color`/`Offset` (Skia/Clay 공통 ABI, Clay는 일부 속성만 렌더링), `Image.blurRadius`, Clay `z-index`·`hitSlop`·outline·입력 타이포그래피
- View `mixBlendMode`·`isolation`, Image `sources` 배열에서 레이아웃 크기·배율 기준 최적 소스 선택, `method`/`body`/`headers` 요청 옵션, `defaultSource`/`loadingIndicatorSource` 로딩·오류 대체 표시, `capInsets` 9-slice, `fadeDuration` 페이드 (Skia·Clay 공통 계약; 요청/대체/9-slice는 Skia·Clay 픽셀 검증, 페이드는 Skia 중간 프레임 검증; macOS는 소스 구현), SVG `vectorEffect`, `fx`/`fy`, 중첩 `SvgView`의 transform·opacity·상속 스타일 (Skia; View 스타일은 Clay CSS에도 전달)
- 공통 portable `NativePerformanceCxx`/`PerformanceObserver`(mark·measure), Skia·Clay `LayoutAnimation` 드라이버, Skia 애니메이션 GIF/WebP 프레임 재생, macOS ImageIO 다중 프레임 소스, Linux Clay desktop의 `unikit-assets` GIF/WebP 프레임 디코드·Rust `Animations` 프레임 재생, 공통 `Modal` `animationType`(`none`/`slide`/`fade`)·`presentationStyle`(`formSheet`/`pageSheet` 포함)·`onShow`/`onDismiss` 애니메이션 수명주기, 공통 SVG raw-props 직렬화와 Skia `SkSVGDOM`/Clay 공유 XML 경로(`Text`/`TSpan`/`TextPath`/`ClipPath`/`Mask`/`Pattern`/`Use`/`Symbol`/`Image`/`Polygon`/`Polyline`, 기존 도형·그라데이션 포함), 버전 목록 없이 해석 경로로 찾는 공통 native-stack 어댑터와 JS 헤더 렌더링(`RNSScreenStackHeaderConfig`는 숨김 메타데이터로 처리)
- 코어 RN `SafeAreaView`와 `react-native-safe-area-context` `RNCSafeAreaView`의 safe-area inset을 Fabric 레이아웃 단계에서 적용한다(`padding`/`margin` 모드, `additive`/`maximum`/`off` edge, 호스트 `--safe-area`·`--profile` 값). `src/rn/SafeAreaView.tsx`의 no-op 대체를 제거해 실제 RN JS 컴포넌트를 사용한다. Skia·Clay·macOS Portable 공통 `host.cpp`와 Node 브리지(`rust-fabric.mjs`)에서 동작한다.
- `Text` `textTransform`(`uppercase`/`lowercase`/`capitalize`)을 공통 텍스트 준비 단계에서 fragment별로 적용해 측정·그리기·`onTextLayout` 결과가 일치한다. 전역 1:1 유니코드 케이스 매핑을 사용하며 `ß`→`SS`처럼 길이가 바뀌는 전체 케이스 매핑은 지원하지 않는다.
- 공통 `PlatformColor`·`DynamicColorIOS` 오버라이드(`src/rn/PlatformColorValueTypes.js`)와 `src/rn/layers.ts`의 동적 컬러 섀도 트리 재커밋으로 Apple UIKit 시맨틱 컬러, `{ fallback }`, 다크/라이트 동적 컬러를 `StyleSheet.create` 정적 참조에서도 런타임 `Appearance` 전환 시 React 상태를 유지한 채 즉시 갱신한다(RN 0.89.1 Metro 번들·`createSurface` 및 Linux Skia Xvfb 라이트↔다크 픽셀·클릭 검증 완료).
- 공통 `Vibration` TurboModule 계약(`runtime/portable/init.js`)을 등록해 데스크톱에서 `Vibration` 접근·호출 시 예외가 나지 않도록 보강했다(`audit:clay` `Vibration: present` 및 Skia Xvfb 실행 확인).
- Linux Rustra 코어에 `accessibilityState` 명령(`runtime/portable/core/src/accessibility.rs`)을 추가해 `gsettings`·`NO_AT_BRIDGE`·`GTK_THEME` 기반 스크린리더·모션 감소·고대비 상태를 `init.js`의 `AccessibilityManager`와 연결했다(Rust 단위 테스트·스키마 생성·`unikit-skia` 재빌드 후 Xvfb `GTK_THEME=HighContrast` 통합 검증 완료).
- 무변환 도입 지원: `unikit check` 사전 호환성 진단 커맨드(`src/check.mjs`), 엔진 내장 Rustra 플러그인 카탈로그 자동 탐색·무수정 선택(`src/rustra-plugins.mjs`), Expo `app.json#expo.name` 인식 및 선택적 `unikit.json`/`package.json#unikit` 뷰포트 기본값(`src/project.mjs`)을 추가했다.

## P0 — 대표 앱을 막는 공통 기능

| 영역 | 현재 상태와 위치 | 다음 작업 | 확인 기준 |
| --- | --- | --- | --- |
| **동적 이미지 잔여 경로** | Skia·macOS Portable·Linux Clay desktop은 다중 프레임 GIF/WebP를 재생한다. macOS ImageIO 구현은 실기기 검증 전이고, `unikit-clay` standalone/mobile의 `runtime/rust/clay/src/images.rs`는 아직 정적 PNG/JPEG만 전달한다. | macOS 실기기에서 반복·종료 동작을 확인하고 standalone/mobile Clay도 공통 `RasterAnimation` 전송 경로에 연결한다. | macOS·standalone Clay의 두 프레임 이상 픽셀과 종료 |
| **SVG 확장 잔여** | 공통 raw-props 직렬화와 Skia `SkSVGDOM`/Clay 공유 XML 경로로 `Text`/`TSpan`/`TextPath`/`ClipPath`/`Mask`/`Pattern`/`Use`/`Symbol`/`Image`/`Polygon`/`Polyline`을 지원한다. `Marker`는 직렬화에서 제외되고, `Symbol` viewport 크기 조정과 Clay의 SVG 래스터 `Image` 리소스 로더·`Pattern` 안정성, 비portable Rust wire 경로의 새 요소 바이트 인코딩은 남아 있다. | SVG `Marker`(방향·`markerUnits`·`refX`/`refY`), `Symbol` viewport 변환, Clay 이미지 리소스 공급자, Rust wire 인코더를 공통 직렬화 계약에 맞춰 연결한다. | `Marker`/스케일된 `Symbol` 픽셀, Clay 이미지, ABI/descriptor 검사 |
| **View 스타일** | Clay는 `outlineOffset`, `Image.blurRadius`, `boxShadow`, `filter`, `backgroundImage`, 점선/파선 테두리를 그리지 않는다. | Clay 지원 여부를 구현하거나 `STATUS.md`에 명시적 제약으로 유지한다. | Skia 픽셀 테스트, Clay는 제약 문서 일치 |
| **데스크톱 상호작용** | `runtime/desktop-interop.h`의 `RCTDragDropView`·`ContextMenu`가 `UNIKIT_PORTABLE`에서 제외되어 Skia/Clay portable 경로에 연결되지 않는다. 우클릭·중클릭 포인터 구분도 공통 입력에 없다. | 공통 이벤트 매핑과 `src/rn` 레이어를 먼저 만들고, `window.rs`·mac 입력과 Clay 입력은 OS 이벤트만 전달한다. | 우클릭 메뉴 선택/취소, 파일 드롭, 버튼별 포인터 |

## P0 — 공통 JS/TurboModule

| 항목 | 현재 상태와 위치 | 다음 작업 |
| --- | --- | --- |
| **`AccessibilityManager` 실제 상태** | Linux Rustra `accessibilityState` 명령(`runtime/portable/core/src/accessibility.rs`)으로 `screenReader`·`reduceMotion`·`highContrast` 조회를 연결하고 재빌드된 `unikit-skia` Xvfb 실행에서 확인했다. 변경 이벤트 구독과 macOS AppKit 상태 전달은 남아 있다. | macOS AppKit 상태 조회와 OS 설정 변경 시 실시간 이벤트 전파를 연결한다. |
| **`Linking` 플랫폼** | Linux(`runtime/portable/core/src/linking.rs`)와 macOS(`runtime/portable/platform.mm`)가 공통 `LinkingManager`에 연결되었다. Windows는 아직 미구현이다. | Windows URL 열기 구현을 공통 `LinkingManager` 계약 뒤에 연결한다. |
| **`LayoutAnimation` macOS Portable** | Skia·Clay는 공통 `DesktopLayoutDriver`에 연결했지만 macOS Portable `host.cmake`에는 아직 연결되지 않는다. | macOS `app_host`에 애니메이션 소스와 진행률 패치를 포함해 같은 드라이버를 연결하고 실기기에서 확인한다. |

## P1 — 경로별 남은 작업

- 모바일 RN 텍스트·레이아웃 잔여: `textTransform`, `textShadow*`, `fontVariant`, `adjustsFontSizeToFit`(`minimumFontScale`), `PlatformColor`/`DynamicColorIOS`(런타임 다크모드 전환 포함)는 공통 계층에 반영했다. SF Pro/Roboto 대비 자폭·줄바꿈·말줄임 지점의 미세 차이는 남아 있다. 76개 모바일 RN 프로젝트 조사에서 `textTransform` 14개, `fontVariant` 14개, `adjustsFontSizeToFit` 10개, `textShadow*` 3개가 사용됐다.

### macOS Portable

- `runtime/portable/mac.mm`에는 `mouseMoved`/`keyDown`/`NSCursor`와 `NSAccessibility` 브리지가 없다. 현재 휠·클릭·IME 일부만 존재한다.
- `runtime/portable/editor.mm`의 AppKit 입력 필드는 `font_size`와 `input_bold`만 반영한다. 공통 ABI의 `input_weight`, `input_italic`, `input_font_id`, `input_letter_spacing`을 적용해야 한다.
- `appendDesktopEffects`와 `apple-fonts.cpp`의 `fontFamily` 연결은 소스·빌드까지만 확인했다. macOS 실기기에서 효과·폰트·입력·접근성·저장 후 재실행을 검증해야 한다.
- macOS는 `NSAccessibility`/`accesskit` 브리지가 없어 접근성 트리와 액션을 노출하지 못한다.

### Linux Skia

- 실제 AT-SPI D-Bus 클라이언트 왕복과 접근성 `Focus` 시 조상 ScrollView 노출은 아직 통합 검증하지 않았다.
- 실기기 Wayland/Xcb `VkSwapchainKHR` 출력·리사이즈와 실기기 Wayland `zwp_text_input_v3` IME는 미검증이다.
- `test/skia/hermes.py`·`compat.py`·`plugins.mjs`는 로컬 Xvfb에서만 확인했고 CI에 연결되지 않았다.

### Clay 비교 경로

- `boxShadow`·`filter`·`backgroundImage`·배경 그라데이션·점선/파선 테두리, `outlineOffset`, `Image.blurRadius`는 Clay 트리에서 렌더링하지 않는다.
- 접근성, 외부 SVG 리소스, 클립보드 변경 구독은 지원하지 않는다. Linux 호스트의 `test:clay:hermes`/`compat`은 네이티브 SVG·텍스트·스크롤·입력을 검증하지만 모든 RN 스타일을 보장하지 않는다.
- macOS·Windows의 소스 체크아웃 Clay 경로는 아직 Node/V8 독립 호스트다.

### Windows·공통 플랫폼 브리지

- Windows는 x64 Win32 카운터 예제와 교차 빌드까지만 확인했다. 임의의 RN 앱을 실제로 실행하는 라이브러리·입력·저장·접근성 검증이 없다.
- `react-native-macos`/`react-native-windows` 소스 마운트 브리지는 [플랫폼 RN 마운트 브리지 실험](desktop-fabric.md) 범위이며 기본 실행 경로가 아니다.

## P1 — CI·회귀 자동화

`.github/workflows/abi.yml`은 `cargo test -p unikit-skia-window`와 workspace check는 실행하지만 다음은 아직 실행하지 않는다.

- `bun run skia:linux`와 `test:skia:hermes -- --ime`
- `test:skia:compat`, `test:skia:plugins`
- macOS/Windows 실제 호스트 검사

Linux CI에 Skia 캐시·Xvfb 작업을 추가하거나 별도 workflow dispatch 작업으로 분리해, 최소한 `test:skia:hermes`/`compat`/`plugins`가 PR마다 실패를 드러내게 해야 한다. 통합 검사는 시간이 길므로 job timeout과 artifact 보존 정책을 함께 정한다.

## 작업 시작 체크리스트

1. 공통 동작인지 확인하고 `runtime/fabric.cpp`·ABI·`runtime/portable/scene.cpp`/`host.cpp`/`init.js`/`src/rn` 중 올바른 계층을 먼저 수정한다.
2. ABI 필드를 바꾸면 `fb_mutation` 크기·오프셋을 C·C++·Rust·`test/abi`에서 함께 검증한다.
3. Skia를 바꾸면 `linux-skia`·`skia-effects`·`svg`·`scene` 중 어느 렌더러가 소유하는지 적고, Clay/macOS에 같은 공통 계약을 남긴다.
4. 관련 검증 명령(루트 `AGENTS.md`): `bun run test`, `cargo test --locked --manifest-path runtime/rust/Cargo.toml --workspace`, `python3 -B test/abi/check.py --native`, `bun run skia:linux`, `test:skia:hermes -- --ime`, `test:skia:compat`, `test:skia:plugins`, Clay 빌드와 `test:clay:*`.
5. 해결한 항목은 이 문서의 “이미 닫힌 공통 항목”으로 옮기고 `STATUS.md`·`docs/skia.md`의 검증 범위를 실제 결과와 맞춘다.
