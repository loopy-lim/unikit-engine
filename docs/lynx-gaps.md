# Lynx 전체 경로와 UniKit Engine의 차이

기준: [lynx-family/lynx `efcad1ae`](https://github.com/lynx-family/lynx/tree/efcad1ae9d18fc2f773763b7090826d943290bbb). 사용자에게 필요한 동작을 RN 앱에서 제공하는 게 목표다. Lynx의 문법·엔진·빌드 도구를 복제하거나 RN을 대체하지 않는다. [Clay 기능별 실행 근거](clay-coverage.md)와 함께 읽는다.

전체 트리의 파일 경로와 blob ID를 대조했다. **파일 분류는 기능 검증이 아니다.** 테스트·예제·벤더 파일도 포함하며, 헤더가 존재해도 해당 기능이 Linux에서 실행된다는 뜻은 아니다. `clay/shell/platform`에는 독립 Linux 디렉터리가 없다. Linux 패키징은 `platform/linux`도 봐야 한다. 타깃은 우선 Linux x86_64다.

## 직접 확인한 동작과 차이

아래는 기존 Linux 엔진 기준이다. SDK를 직접 호출한 결과는 [Clay 실행 경로](clay.md)에 따로 기록했다.

- `clay/ui/gesture/mouse_region_manager.cc`의 `UpdatePointerChain`·`RefreshPointerEventTargets`와 `mouse_cursor_manager.cc`의 `HandleHitTestResult`는 이동뿐 아니라 화면 변화 뒤에도 대상을 갱신한다. UniKit은 winit과 장면의 역변환 히트 테스트로 대상을 고르고 RN `PointerEventsProcessor`가 경로를 비교한다. `test/pointer.py`가 창 이탈·재진입과 포인터가 정지한 채 스크롤하는 경우를 검사한다. X11 외부 파일 드롭은 `test/drop.py`로 검사한다. 파일·네트워크 커서와 앱에서 나가는 드래그는 별도 과제다.
- `clay/ui/component/list/list_layout_manager_grid.h`의 역할을 UniKit 전용 목록으로 다시 구현하지 않는다. `test/list-layouts.py`에서 FlatList와 FlashList의 3열 목록을 6,000번 항목까지 이동한 뒤 30칸의 색상과 각 열의 클릭 대상을 확인한다. SectionList는 헤더가 48→24픽셀로 밀린 뒤 다음 섹션으로 교체되는지 확인한다. 서로 다른 높이의 열 배치는 FlashList의 `masonry`로 확인한다. 순차 배치, 최단 열 배치, 두 열을 병합한 항목을 나눠 검사한다.
- `clay/ui/resource/image_cache.h`는 메모리 예산과 퇴출 정책을 갖는다. UniKit은 표면별로 32MiB·128개까지 래스터를 캐시한다. `test/remote-images.py`에서 별도 D-Bus로 GIO 메모리 경고를 보내 캐시 회수와 재요청을 확인한다. 화면이 참조하는 래스터와 디코드 중인 버퍼까지 포함한 전체 예산은 없다.
- `clay/flow/layers/layer_tree.h`는 `Preroll`·`Paint`와 보존 레이어를 구분한다. UniKit은 장면을 순회하지만 이전·현재 하위 트리 경계로 그리기를 제한할 수 있다. `test/renderer.py`로 전체 렌더와 RGB를 대조한다. 레이어 캐시는 없다.
- `clay/ui/semantics/semantics_node.h`는 자식 순서·플래그·동작을 노드에 보관한다. UniKit은 스크린 리더 설정과 별개로 AccessKit 트리를 만든다. `test/access.py`는 외부 AT-SPI 클라이언트에서 모달과 메뉴가 배경의 항목을 가리고 포커스를 복원하는지 확인한다.

## 재현

```sh
mkdir -p .build/lynx-ref
curl -fLsS 'https://api.github.com/repos/lynx-family/lynx/git/trees/efcad1ae9d18fc2f773763b7090826d943290bbb?recursive=1' -o .build/lynx-ref/tree.json
python3 -B test/lynx-inventory.py .build/lynx-ref/tree.json --files > .build/lynx-ref/groups.tsv
```

고정 리비전·잘림 여부·경로와 blob ID의 SHA-256을 검사하고 아래에서 가장 긴 경로를 선택한다. `.`은 루트 파일에만 대응한다. 누락·중복·사용하지 않는 경로는 실패한다. 각 행의 마지막 칸은 아직 통과하지 않은 검증 기준 또는 대체 범위다. 우선순위는 입력 → 목록·편집 → 그리기·자원 → 플랫폼·진단 순이다.

| ID | 기준 경로 | 현 상태·대체 수단 | 다음 판정 기준 또는 제외 이유 |
|---|---|---|---|
| L01 | `clay/ui/gesture` `clay/ui/gesture_handler` `clay/ui/window` `core/gesture` `core/event` | winit, RN TouchEventEmitter·PointerEventsProcessor, Pressability, 자식 제거 후 부모 hover 해제, Shift·왼쪽 버튼, 좌클릭 누름·해제·취소, GC 중 캡처 유지와 누른 자식 제거 시 부모 캡처 취소, X11 수신 파일 드롭, Gesture Handler Tap·Pan·LongPress JS·Hermes 콜백, Pan 터치 Worklet의 수동 활성화와 동시 Pan, `SharedValue`로 `enabled` 전환, 모달 경계와 단일 자식의 변환 좌표 | 다른 버튼, 외부로 드래그, 복수 접점과 인식기 경쟁을 구분하고 중복 클릭 금지 |
| L02 | `clay/ui/event` `clay/ui/component/focus` | Tab 순환·자동 노출·키보드 실행, 모달 내부 순회와 닫을 때 포커스 복원, 화면 밖에서 위치가 바뀐 FlashList 행의 포커스 폐기 | 방향키 공간 탐색, 항목 키에 따른 복귀 |
| L03 | `clay/ui/component/editable` | 조합·단어 이동과 선택·클립보드·실행 취소와 복원, 여러 줄 줄바꿈·행 이동, 보안 입력 마스킹과 복사 차단 | 제어형 선택과 양방향 시각적 이동, 보안 모드의 외부 IME |
| L04 | `clay/ui/component/list` `clay/ui/component/expose_manager` `core/list` | RN과 목록 라이브러리의 가상화·재사용·노출 콜백, FlashList masonry 고정·최단 열 배치와 2열 병합, 역방향 SectionList, `viewPosition`·`viewOffset`·`onScrollToIndexFailed`, `test/list-focus.py` 버튼·입력칸 재활용 후 이전 키보드·AT-SPI 동작과 모달 복귀 포커스 차단, `test/list-menu.py` 재활용된 메뉴의 이전 동작 거부와 폼 입력칸 재노출 | 같은 위치에서 항목 교체, 중첩 노출과 실제 클릭 결과 일치 |
| L05 | `clay/ui/component/scroll_view.cc` `clay/ui/component/scrollable.cc` `clay/ui/component/scrollbar` `clay/ui/component/nested_scroll` `clay/ui/component/bounce_view` `clay/ui/component/scroll_coordinator` | 키보드·휠·드래그 중첩 스크롤, 스냅·위치 유지·SectionList 및 FlashList 고정 헤더, 가운데 버튼으로 새로고침 시작·완료·취소 | 탄성 경계와 RTL 검증 |
| L06 | `clay/ui/resource` `clay/gfx/image` `clay/gfx/svg` | 로컬 및 Base64 PNG·JPEG·정적 WebP·정적 GIF, 크기 조회·배치·색조·클립, 빈 소스 전환, 로드 성공·실패·종료 이벤트, 원격 요청 공유·취소, `react-native-svg` 기본 도형 | 인증·캐시 정책, 진행 이벤트, 애니메이션 WebP·GIF·SVG 파일 디코딩 |
| L07 | `clay/ui/painter` `clay/ui/rendering` `clay/gfx/style` `clay/gfx/geometry` `gfx` | Skia CPU, 2D 변환·클립·투명도, 실선·점선·파선과 변별 색·두께, 타원 모서리, 뷰 필터, 안쪽·바깥 그림자와 배경 그라디언트 크기·위치·반복 | 복합 효과와 변환 후 히트 영역 비교, URL 배경 |
| L08 | `clay/flow` `clay/flow/layers` `clay/flow/compositor` `clay/gfx` `clay/ui/compositing` `clay/shell/gpu` `clay/gfx/shared_image` `clay/gfx/vulkan` | CPU 또는 개발 모드 Ganesh Vulkan, softbuffer. 소프트웨어 드라이버 전체·부분 갱신 RGB 비교 | 실물 GPU, AOT Vulkan, 컨텍스트 유실·복구·공유 텍스처 수명 |
| L09 | `clay/flow/animation` `clay/gfx/animation` `core/animation` | RN Animated, 일반 창의 Reanimated·Hermes `withTiming`·`withSpring`·`useAnimatedScrollHandler`, 네이티브 Animated 이벤트는 onScroll, Fabric LayoutAnimation 생성·변경·삭제와 중단 | 재마운트 시 값과 콜백, JS 지연 중 동작 검증. 물리 120Hz는 별도 보류 |
| L10 | `clay/ui/semantics` | GSettings과 AT-SPI 역할·이름·상태·실행·포커스·교체, 비밀번호와 모달 격리, 메뉴 항목 선택·실행 | 커서·선택, 실제 스크린 리더 |
| L11 | `clay/ui/component` `clay/ui/platform` `clay/ui/component/overlay_view.cc` `clay/ui/common/overlay_manager.cc` | Fabric 컴포넌트·Yoga, 화면 활성/비활성, Modal·Alert·ActionSheetIOS와 창 내부 4단계 메뉴, X11 부모가 있는 XDG 파일·폴더 선택과 새 파일로 사본 저장 | 창 밖 팝업, 다중 창, 안전 영역 |
| L12 | `clay/net` `core/resource` `clay/lynx_adaptor/native_module/lynx_websocket_module.cc` | Bun fetch, Metro 개발 번들, RN XHR 텍스트·바이너리 전송과 점진 수신·취소·시간 초과, RN 앱 WebSocket 텍스트·바이너리 송수신·종료 | 소켓 압축 확장, 인증·오프라인 재시도·리소스 무결성 |
| L13 | `clay/memory` `clay/flow/services` `core/base` `base` `clay/fml` | Rust 소유권·런타임 큐·표면별 래스터 캐시 한도·GIO 메모리 경고 시 캐시 회수·일부 종료 검사 | 전체 이미지 메모리 한도, 반복 마운트·해제와 큐 취소, 장시간 자원 추적 |
| L14 | `clay/shell` `platform` | winit Linux, 호스트별 독립 창과 공유 Metro, Xvfb 검증 | 같은 런타임의 여러 창·파일 연결·앱 수명주기·패키징. 실물 Wayland/다중 모니터는 허가 후, 다른 OS는 별도 포트 |
| L15 | `core/renderer` `core/style` `core/parser` `core/template_bundle` | React reconciler·Fabric·Yoga·Metro, RN 스타일 | RN에서 표현 가능한 레이아웃·스타일의 결과 비교. Lynx TASM·Lepus 템플릿이나 CSS 파서 이식 제외 |
| L16 | `core/runtime` `core/shell` `core/shared_data` `core/value_wrapper` `js_libraries` `oliver` | Bun/JSC·Hermes·JSI·Worklets·unikit-bridge, 창 종료 중 UI → RN → UI 왕복 | 별도 런타임의 취소·예외·종료 및 호환성. Lynx JS API와 자체 컴파일러는 대체 대상 아님 |
| L17 | `devtool` `core/inspector` `core/devtool_wrapper` `core/services` | Metro Fast Refresh·창별 Ctrl+R 재실행·Ctrl+M 및 `DevMenu.show()`·Metro 업데이트 오류 알림과 복구·선택적 JS 디버거(CDP)·RN `PerformanceObserver`의 입력 및 긴 작업 기록·선택적 추적 | JS 예외 화면, RN DevTools 전용 패널, 화면 표시 지연·프레임·리소스 진단. SSR과 Lynx 프로토콜은 별도 |
| L18 | `service_api` `service_impls` `clay/ui/lynx_module` `clay/lynx_adaptor` `lynx_clay` | TurboModule·C ABI·앱별 저장 경로, 초기 URL과 실행할 때 허용한 RN 딥링크·즉시 로컬 알림 | 원격 푸시·OS URL 등록·스토리지 오류와 앱 간 데이터 분리. Lynx 전용 접착 계층은 제외 |
| L19 | `clay` `core` | 위 세부 경로 밖의 공통 코드·공개 헤더·문서·빌드 설정 | 공개 ABI와 의존성 경계·라이선스 확인. 새 구현 파일 발견 시 해당 기능군으로 세분화 |
| L20 | `testing` `explorer` `tools` `clay/testing` `clay/ui/testing` `clay/flow/testing` `clay/example` `clay/tools` | 독립 CLI·테스트 픽스처·실제 앱 검사 | 설치부터 실행·오류·재시작까지 동일 앱으로 재현. Lynx Explorer 자체는 이식하지 않음 |
| L21 | `.` `.github` `.rtf` `agents` `ai` `build_overrides` `dependencies` `patches` `third_party` `clay/third_party` | 프로젝트 운영·빌드·외부 코드 | 제품 기능으로 세지 않는다. 코드 도입 시 개별 라이선스·NOTICE·고정 버전 검토 |
| L22 | `clay/ui/component/text` `clay/ui/shadow` `clay/third_party/txt` `core/renderer/css/text_attributes.cc` `clay/ui/common/text_selection.h` | Skia Paragraph, 중첩 색·크기·떨어진 굵은 구간, 한글·기호·이모지, 한 줄 tail·clip, `onTextLayout`, 단일 문단 선택 복사, 자간·장식 | head·middle 말줄임, 인라인 이미지, 문단 간 선택 |
| L23 | `clay/assets` `clay/shell/common/default_font_manager_initializer.cc` `clay/ui/resource/font_collection.cc` `clay/ui/resource/font_resource_manager.cc` | 앱 TTF·OTF, `fontFamily`·굵기·기울기, 누락 시 폴백, 개발 중 OTF 교체·삭제·복원 | 가변 글꼴 축·다중 굵기, 입력란 글꼴, TTC와 자원 회수 |
| L24 | `core/renderer/template_themed.h` `core/renderer/tasm/i18n` `core/renderer/css/dynamic_direction_styles_manager.cc` `core/renderer/tasm/sysinfo` | 화면 DPI, `Appearance`·`useColorScheme` 및 앱 테마 강제·해제 | XDG 포털·시스템 글꼴 배율과 RTL 레이아웃·스크롤 검증 |
| L25 | `clay/ui/component/key_event_handler.cc` `clay/ui/event/key_event.cc` `clay/ui/component/spec/touch_target_lifetime_spec.md` | 키보드 활성화·편집, 기본 터치 시작·종료·취소, `onKeyPress` 순서와 IME 중복 방지 | 누르는 중 행 교체·화면 숨김 시 이전 대상만 취소 |
| L26 | `clay/ui/component/native_view.cc` `clay/ui/component/cover_view.cc` `clay/ui/component/map_marker_view.cc` `clay/flow/embedded_views.cc` `platform/specs/lynx_video_element_spec.md` | 외부 네이티브 뷰와 미디어 합성 미지원 | 대응하는 RN 라이브러리별로 수명·가림·입력·자원 해제 확인. 지도·영상 서비스를 자체 구현하거나 빈 뷰로 성공 처리하지 않음 |

## 호환성 차단 우선순위

1. `L06`의 에셋 준비와 디코드, `L22`의 혼합 텍스트처럼 앱 시작을 막는 사례를 작은 앱으로 재현한다. 이미지의 크기 조회 실패와 실제 마운트 실패는 별개다. 지원하지 않는 컴포넌트를 조용히 없애거나 보안 입력을 평문으로 바꾸지 않는다.
2. `L01`·`L25` 대상 수명, `L04`의 중첩 노출·임의 재정렬, `L11` 모달을 검사한다. RN 코어가 이미 처리하는 동작은 별도 구현하지 않는다.
3. `L07`은 `hitSlop`, `zIndex`, 테두리·그림자·outline·필터·배경 이미지별로 그리기와 입력을 따로 검증한다. `L09`에서는 진입·이탈·레이아웃 애니메이션을 구분한다. `L17` 진단에는 사용자 데이터 없이 프레임·마운트 수를 표시하는 방법이 필요하다.
