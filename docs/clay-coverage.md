# Clay 기능을 기준으로 본 UniKit Engine

기준은 [Lynx Clay `efcad1ae`](https://github.com/lynx-family/lynx/tree/efcad1ae9d18fc2f773763b7090826d943290bbb/clay)다. 목표는 기존 React Native 앱에서 비슷한 사용자 동작을 제공하는 것이다. Lynx 마크업·CSS·JS 엔진이나 Clay 전용 API를 RN 앱에 요구하지 않는다. [직접 실행 경로 `--engine clay`](clay.md)는 공식 Lynx SDK를 사용한다. 아래 `--engine rust`와 기존 Linux 엔진은 Clay를 설계 참고용으로만 쓴다. 아래는 소스 트리를 바탕으로 묶은 기능군이다. 개별 메서드의 일대일 대응표나 완료율은 아니다.

[Lynx 전체 경로 분류와 후속 검증](lynx-gaps.md)은 Clay 외부의 렌더러, 개발 도구, 네트워크, 플랫폼과 공통 코드까지 포함한다.

## 별도 실행 경로: `--engine rust`

아래 Linux 기본 엔진의 검증 결과는 [실험용 Rust 엔진](rust.md)으로 승계하지 않는다. 새 경로의 구현과 회귀 검사는 다음과 같다.

| Clay 기준 | Rust 경로 | 확인 방법 |
| --- | --- | --- |
| `flow/layers/`, `ui/rendering/` | 태그별 레이아웃 노드 재사용, 사각형 클립, 배치와 그리기 분리, 이전·현재 영역 부분 갱신 | `runtime/rust/renderer/src/tests.rs`: 이동·삭제·크기 변경 시 전체 렌더링과 RGB 대조 |
| `ui/component/nested_scroll/`, `ui/gesture/`, `flow/animation/` | 중첩 휠 잔여량 전달, 누르기 취소, 스크롤 명령 애니메이션과 중단 | `scroll/tests.rs`, `test/rust/desktop.mjs`, `test/rust-fabric.test.mjs`, `test/rust-mobile.test.mjs`, `test/rust/ios/host.sh`: 위치·이벤트·클릭 대상 및 모바일 중간 프레임 대조 |
| `ui/resource/` | 창별 PNG·JPEG 캐시, 파일 변경 감지, 원격 이미지 요청 공유·취소, 모바일 메모리 캐시 | `runtime/rust/renderer/src/assets/tests.rs`, `test/rust-transports.test.mjs`, `test/macos/network.mjs`: 디코딩 결과 공유, 파일 교체, 경로 이탈, 요청 취소, 모바일 로드 이벤트 |
| `ui/component/`, `ui/event/` | Rust 편집 상태·선택·UTF-16 이벤트, 조합 중 표시, 한 글자 단위 삭제·이동, 데스크톱 잘라내기·붙여넣기 | `renderer/src/input.rs`, `mobile/src/editing.rs`, `test/rust/desktop.mjs`, `test/rust/ios/host.sh`: 제어형 입력과 늦은 이벤트 처리. 실제 iOS 입력기는 미검증 |
| `shell/platform/` | winit 창, UIKit·JavaScriptCore, Android View·JNI·WebView Worker | `test/rust/desktop.mjs`, `test/rust/android-host/smoke.sh`, `test/rust/ios/host.sh`. iOS 하네스는 앱 설치·SpringBoard 실행과 구분 |

## Linux에서 확인한 범위와 남은 검증

`clay/` 기준 경로다. 검증 항목은 특정 입력과 앱에서 확인한 범위에 한한다. 미검증은 구현 여부와 관계없이 지원으로 간주하지 않는다.

| Clay 참고 경로 | UniKit에서 확인한 동작 | 아직 필요한 구현 또는 검증 |
|---|---|---|
| `ui/component/scroll_view.cc`, `nested_scroll/`, `scrollbar/` | `test/navigation.py`: 세로 중첩, 가로 Shift+휠, `contentOffset`, `scrollTo`, `scrollToEnd`, `flashScrollIndicators`, `onScroll`, `scrollLeft`·`scrollTop`, 가장자리 호버, 가로·세로 스크롤바 드래그, X11 창 밖 이동·해제, 포커스 이탈 취소, 휠 페이징, 간격 스냅과 정렬, `snapToOffsets`와 양 끝 자유 이동, 가운데 버튼 드래그와 관성 | 탄성, 터치 관성, 실제 트랙패드, RTL, 인셋, 화면 갱신과 독립된 이벤트 주기 |
| `ui/component/scroll_coordinator/`, `bounce_view/` | 일반 스크롤 경계와 잘림, SectionList와 FlashList 2.3.3의 세로 고정 헤더 및 교체, `test/pull-refresh.py`의 가운데 버튼 새로고침과 중첩 스크롤 잔여 거리, 역방향 SectionList 헤더 | 동기화된 헤더·툴바, 제스처 양도 |
| `ui/event/focus_manager.cc`, `ui/component/focus/` | `test/navigation.py`: Tab·Shift+Tab, 포커스 자동 노출, 키보드로 버튼 실행, 숨김 시 blur, `test/keyboard-scroll.py` 중첩 스크롤과 포커스 표시, `test/overlays.py` 모달 포커스 제한과 복구 | 방향키 탐색, 재활용 포커스 |
| `ui/component/editable/` | `test/editor.py`: 한 줄 편집, UTF-16 선택, Fcitx5 한글 조합, GTK 클립보드, 단어 이동·삭제와 묶음 실행 취소·복원, `test/text-modes.py` 여러 줄·보안 입력, `clear()`·`setSelection()` | 제어형 선택 속성, 양방향 텍스트 |
| `ui/gesture/`, `ui/gesture_handler/` | `test/pointer.py`: XTest 클릭·선택 드래그·휠, RN Pressability hover, 마우스 enter·move·leave, XFixes 커서 전환, 정지 포인터 아래 스크롤, 좌클릭 down·up·cancel, GC 중 캡처 유지, 누른 자식이 사라지면 부모의 캡처 취소와 다음 클릭. `test/drop.py` X11 파일 수신, `test/gestures.py` Gesture Handler Tap·Pan·LongPress JS 콜백, 단일·이중 탭 경쟁, `test/gesture-boundary.py` 모달 격리와 변환 좌표, `test/gesture-worklets.py` Hermes UI 콜백, Pan 수동 활성화·동시 처리와 `enabled` 변경 | 이미 제거된 노드에 취소 전달, 사용자 정의 커서, 외부로 드래그, 멀티터치, 복합 인식기 경쟁 |
| `ui/component/list/`, `expose_manager/`, `intersection_observer*` | `test/lists.py`: FlatList 고정 높이, FlashList 2.3.3·Legend List 3.10.0 고정·가변 높이, 행 재사용, 인덱스·끝 이동, 클릭 및 드래그·관성 이벤트, 숨긴 화면에서 두 행 앞삽입 시 위치 유지, 애니메이션 명령 종료, FlatList·FlashList 줄 단위 휠의 `waitForInteraction`·노출 콜백, `test/list-layouts.py`: 일반·역방향 SectionList 고정 헤더, FlatList·FlashList 3열 그리드와 FlashList 가변 높이 열 배치·병합, `test/list-focus.py` 재활용된 버튼·입력칸의 포커스와 AT-SPI ID 폐기, `test/list-menu.py` 메뉴 소유자 재사용과 폼의 재배치 구분 | 픽셀 입력의 상호작용 판정, 임의 재정렬과 항목별 포커스 복원 |
| `ui/component/text/`, `ui/resource/` | Skia Paragraph, 혼합 색·크기·굵기, 한 줄 tail·clip, CJK·이모지, `test/fonts.py`의 앱 TTF·OTF 및 기울기, `test/images.py` 로컬 및 Base64 PNG·JPEG·정적 WebP, 크기·배치·틴트·둥근 클립, 로드·오류 이벤트와 래스터 보존, `test/remote-images.py` 원격 로딩·취소, `test/svg.py` 도형, `test/typography.py` 줄별 측정·문단 선택 | 가변 글꼴·인라인 이미지, 인증 이미지, SVG 파일 디코딩, 애니메이션 이미지 |
| `ui/painter/`, `ui/rendering/`, `flow/layers/` | 선형·방사형 배경과 그림자, 타원 모서리, 테두리 패턴, 클립, 투명도, 뷰 필터, 부분 갱신 RGB 비교, 2D 변환과 역변환 히트 테스트 | 복합 클립, 레이어 캐시와 텍스처 공유 |
| `flow/animation/`, `flow/compositor/`, `gfx/` | `test/animated-live.py`: 일반 창에서 Reanimated 이동·스프링·종료, 별도 AOT 표면 재시작. `test/worklet-restart.py`: 반복 애니메이션과 프레임 콜백의 표면별 실행 확인. `test/reanimated.py`: 전용 실험 경로의 Hermes UI Worklet과 Fabric 커밋, CPU Skia 출력. `test/layout-animation.py`: RN LayoutAnimation 생성·변경·삭제와 진행 중 반전. `test/renderer.py` 부분 갱신과 선택적 개발 모드 소프트웨어 Vulkan | 물리 GPU, AOT Vulkan, 복합 애니메이션, 화면 갱신률별 실측, 장시간 자원 추적 |
| `ui/semantics/` | 일부 RN 속성으로 포커스 판정, GSettings 화면 읽기·동작 줄이기 조회 및 변경 구독, `test/access.py` AT-SPI 트리·포커스·버튼 실행·모달 격리·메뉴 조작 | 실제 스크린 리더, 텍스트 선택 알림, 글꼴 확대·동작 줄이기 |
| `ui/window/`, `shell/platform/`, `ui/component/overlay_view.cc` | `test/viewport.py`, `test/template-resize.py`: 크기와 배율 변경, 앱 포커스. `test/windows.py`: 독립 호스트 두 창의 입력·크기·종료, 공유 Metro 갱신. `test/overlays.py` 모달·메뉴, `test/menu-path.py` 하위 메뉴·짧은 창에서의 뒤로 가기, `test/alerts.py`·`test/alert-long.py` 창 내부 RN 알림·독립 스크롤, `test/sheets.py` 선택 목록과 취소, `test/picker.py` X11 파일·폴더 선택과 새 사본 저장, `test/wayland.sh` 가상 Sway에서 GTK 포털의 부모 창 연결과 해제, Alt+Space 창 메뉴 요청과 키보드 일련번호 대조, `test/linking.py` 실행 중 URL 수신·구독 해제, `test/notifications.py` 격리된 알림 서비스 수신·기본 동작 | 창 밖 팝업, 한 VM의 다중 창, 네이티브 뷰, 실제 다중 모니터·Wayland, 다른 운영체제 |
| `net/`, `ui/resource/` | Bun fetch, RN Networking·XHR 텍스트·바이너리 전송과 점진 수신·취소, 앱 WebSocket 동시 연결·하위 프로토콜·송수신·종료, SQLite AsyncStorage의 키 조회·읽기·쓰기·삭제·비우기 | 소켓 압축, 인증·쿠키·Blob, 저장 값 병합·손상 복구 |

## 다음 검증 순서

1. 가운데 버튼 드래그에서 검증한 포인터 캡처·취소를 터치 제스처로 확장한다. 드래그가 끝나거나 창이 포커스를 잃은 뒤 잘못된 `onPress`가 발생하지 않아야 한다.
2. 제스처와 스크롤 이벤트를 묶어 페이지 이동, 스냅, 고정 헤더를 시험한다. 이벤트 순서와 실제 픽셀, RN에서 조회한 위치가 일치해야 한다.
3. 긴 목록과 편집을 함께 시험한다. 재사용된 행으로 이전 행의 포커스나 지연된 명령이 전달되면 실패다.
4. 텍스트·이미지·합성, 접근성·창 관리에는 각각 별도 앱과 검증 기준을 둔다. Xvfb 결과를 물리 디스플레이나 다른 운영체제의 성능 근거로 쓰지 않는다.
