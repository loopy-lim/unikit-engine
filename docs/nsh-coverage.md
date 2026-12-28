# Native Shell에서 참고할 데스크톱 동작

기준은 로컬 `nsh-platform-linux 0.10.0`의 `.cargo_vcs_info.json`에 기록된 [longbridge/nsh 292a3489](https://github.com/longbridge/nsh/tree/292a3489fbffc1002c8f6b70df44212d704f5316)이다. 배포 crate 일부가 아니라 해당 커밋의 전체 소스 아카이브 4,206개 파일을 분류했다. 경로 분류는 전체 동작 검증이나 모든 파일의 정독을 뜻하지 않는다. 특히 `docs/dev/window-model.md`의 설계 목표와 실제 구현을 구분한다.

NSH는 자체 반응형 트리와 호스트 위젯을 사용한다. UniKit은 RN 앱의 import, React 상태, Fabric/Yoga 레이아웃, Metro, Bun/JSC와 Hermes를 유지한다. Linux GTK의 위젯 동작은 winit·Skia와 RN의 공개 계약에 맞춰 독립 구현한다. NSH의 컴포넌트를 RN 컴포넌트 대신 주입하거나 NSH를 런타임 의존성으로 추가하지 않는다. 루트는 Apache-2.0이다. 소스나 자산을 직접 가져오려면 출처·변경 표시와 해당 파일의 별도 조건을 먼저 확인한다. 특히 KaTeX 글꼴, 이모지 데이터, llrt 타입, 웹 번들, 예제 사운드는 일괄 재배포 대상이 아니다.

## 구현 경계와 검증 대상

`linux:`, `core:`, `base:`, `engine:`은 각각 `crates/nsh-platform-linux/src/`, `crates/nsh-core/src/`, `crates/nsh-base/src/`, `crates/nsh-engine/src/`를 뜻한다. 가장 긴 경로가 우선한다. `.`은 루트 파일만 포함한다. 분류는 파일당 하나지만 여러 기능이 같은 모듈을 참조할 수 있다.

| ID | 분야 | 기준 경로 | UniKit 현재 경로 또는 판단 | 검증 기준·남은 차이 |
|---|---|---|---|---|
| N01 | 포인터와 포커스 | `linux:input.rs linux:key_focus.rs linux:keyboard.rs linux:keymap.rs core:input.rs core:keyboard.rs core:keymap.rs base:keys.rs base:roving.rs` | `test/pointer.py`, `test/navigation.py`, `test/overlays.py`: 재렌더링·GC 중 캡처 유지, 자식 제거 시 부모 캡처 취소, 빈 영역 해제·크기 변경 취소 시 Shift 유지, Tab, Enter, Shift+F10, 모달 포커스 복원 | 이미 제거된 대상의 취소 알림, 사용자 정의 포커스 그룹·복원 |
| N02 | 편집 | `linux:text_input.rs core:text_edit.rs base:editor base:rich_editor base:otp_input.rs base:number_input.rs base:numeric.rs` | `test/editor.py`: IME·UTF-16 선택, `onKeyPress`, 단어 이동·삭제, 묶음 실행 취소와 복원. `test/text-modes.py`: 여러 줄 편집·제출, 보안 마스킹과 복사·기록 차단, 제어 입력 거부, `clear()`·`setSelection()` | 제어형 선택 속성, 양방향 텍스트와 복잡한 외부 값 동기화 |
| N03 | 텍스트·글꼴 | `linux:text.rs linux:selectable_view.rs core:text core:text.rs core:selection.rs base:text_view base:sink_text.rs` | Skia 측정·그리기, 앱 TTF·OTF 등록, 교체·삭제·복원, `test/fonts.py`·`test/rich-text.py`·`test/typography.py`: 문단 선택·복사, 자간·장식, RTL 정렬과 줄별 측정 | 여러 노드에 걸친 복사, 가변 글꼴, 혼합 방향 탐색, 인라인 첨부 |
| N04 | 클립보드·공유 | `core:clipboard.rs core:share_text.rs` | `test/clipboard.py`: 외부 GTK 앱, RN 내장 Clipboard, `@react-native-clipboard/clipboard@1.17.2`의 `getString`·`setString`·`useClipboard`. X11에서 1MiB 경계, 무응답 뒤 복구, 잘못된 UTF-8과 분할 전송, 읽기 중 종료 확인 | Wayland 실측, 형식 확인, 변경 알림·이미지·공유 대상·권한 처리 |
| N05 | 접근성 | `linux:access.rs linux:atspi_test.py linux:atspi_input_test.py core:access.rs engine:access.rs` | GSettings 조회·구독과 별도로 `test/access.py`에서 AT-SPI 역할·이름·상태·범위·포커스·실행, 숨김·교체, 비밀번호와 모달 격리, 메뉴 항목 선택·실행 확인 | 입력 커서·선택, 실제 스크린 리더 |
| N06 | 테마·환경·언어 | `linux:system.rs core:platform.rs core:platform core:i18n.rs crates/nsh-i18n base:theme.rs base:default-theme.json` | `test/appearance.py`: GSettings 테마 변경·앱 강제값 해제, 리스너 재진입과 구독 해제. `test/template-resize.py`: 원본 HelloWorld 재시작 없이 밝음·어두움 전환과 픽셀 복원 | XDG 포털, 글꼴 배율과 액센트, 언어·방향 전환 |
| N07 | 파일 드롭 | `linux:file_drop.rs core:drag.rs` | `test/drop.py`: X11 Xdnd 선택, 변환된 좌표, 취소·재진입, 재마운트와 복수 파일 URL. 파일 본문은 읽지 않는다 | Wayland, 앱 밖으로 드래그, 임의 텍스트·폴더, 창 스레드에서 파일 조회 지연 |
| N08 | 파일 선택·저장 | `linux:file_requests.rs core:file_dialog.rs core:file_type.rs core:filesystem.rs core:picker.rs` | `test/picker.py`: `react-native-document-picker@9.3.1`과 `@react-native-documents/picker@12.1.0`의 open 모드, X11 부모·GTK 포털·필터·복수 파일·단일 폴더·취소·중복 요청·포털 복구. v12의 `copy: true`로 일반 파일 하나를 새 파일로 저장, 덮어쓰기 거부와 종료·재시작. `test/wayland.sh`: 가상 Sway에서 GTK 포털의 부모 연결·해제와 새 사본 저장 | 다른 Wayland 백엔드, 복수 폴더, import·이동·덮어쓰기, 장기 접근, 샌드박스 경계 |
| N09 | URL·앱 활성화 | `linux:links.rs linux:desktop_file.rs core:open_url.rs core:url_scheme.rs core:url_host.rs core:single_instance.rs` | `test/linking.py`: `dev`·AOT·캐시 재사용에서 초기 URL과 별도 동의한 `link` 이벤트, 구독 해제·재구독, 앱·스킴·실행 파일 분리 | OS 활성화·등록, 중복 전송 방지, 앱의 처리 확인. 설치·OS 등록은 별도 승인 |
| N10 | 창·세션 | `linux:window.rs linux:chrome.rs linux:session.rs linux:quit_request.rs core:desktop.rs core:desktop core:restart.rs base:window.rs base:title_bar.rs` | 독립 호스트 창별 크기·포커스·종료, 마지막 창에서 CLI 종료, 단일 창 배율 변경 | 같은 런타임의 여러 surface, 앱 내부에서 창 열기, 배경 실행·복귀 |
| N11 | 팝업·내비게이션 | `linux:navigation.rs linux:popup.rs linux:presenting.rs linux:menu_style.rs core:navigation.rs core:overlay.rs base:navigation.rs base:alert_dialog.rs base:popup.rs base:popover.rs base:menu.rs base:menu_bar.rs base:menu_button.rs base:sheet.rs base:tooltip.rs base:toast` | `test/overlays.py`: RN Modal과 창 내부 컨텍스트 메뉴, Tab 제한, Escape·외부 클릭, 포커스 복귀, 표시·닫힘 콜백. `test/menu-path.py`: 4단계 메뉴, 원래 인덱스 경로, 뒤로 가기, 선택 대기 중 재배치와 항목 교체. `test/alerts.py`·`test/alert-long.py`: RN Alert 버튼·취소·대기열·AT-SPI 격리, 작은 창에서 선택 표시, 연속 클릭 차단, 본문과 버튼의 독립 스크롤. `test/sheets.py`: RN `ActionSheetIOS`의 비활성·취소 항목, 숫자 인덱스, 프로그램에서 닫기, Alert와의 순서. `test/wayland.sh`: Alt+Space로 창 관리자에 메뉴 요청 | 창 관리자별 시스템 메뉴 표시·위치·항목, 텍스트 프롬프트, 창 외부 팝업·앱 메뉴 바·모달 전환 효과 |
| N12 | OS 서비스 | `linux:tray.rs linux:login_item.rs linux:global_shortcut.rs linux:notifications.rs core:notifications.rs` | `test/notifications.py`: 실행 시 허용한 로컬 알림, 기본 동작과 RN 이벤트, 제거, 서비스 교체와 종료를 별도 버스에서 검사 | 트레이·전역 단축키·로그인 등록, 원격 푸시, 예약, 알림을 통한 앱 시작. 실사용 데스크톱에 등록하지 않는다 |
| N13 | 목록·스크롤 | `linux:scroll.rs core:scroll.rs core:scroll core:list_diff.rs base:scrollbar.rs base:autoscroll.rs` | RN·Legend·FlashList가 가상화 소유. `test/keyboard-scroll.py`: 화살표·페이지·Home/End와 중첩 경계 전파, 포커스 표시. `test/pull-refresh.py`: 당겨서 새로고침·거절·재시도, 중첩 스크롤의 잔여 거리와 드래그 중 컨트롤 제거. `test/list-focus.py`: 재활용 뒤 버튼·입력칸의 이전 동작과 모달 복귀 포커스 폐기. `test/list-menu.py`: 메뉴 재사용과 폼 재배치 구분 | 드래그 자동 스크롤·트랙패드, 항목 키에 따른 초점 복구 |
| N14 | 그림·스타일 | `linux:decor.rs linux:decor core:style.rs core:shape.rs core:transform.rs core:color.rs core:effects.rs core:css.rs core:css_named.rs core:tailwind` | 둥근 클립, 변별 테두리와 변환. `test/effects.py` 그림자·선형·방사형 그라디언트와 배경 반복, `test/renderer.py` 필터·부분 갱신·배경 크기 변경. CSS 파서 이식은 비목표 | 자식이 테두리를 덮지 않도록 검사, outline·외부 URL 배경 |
| N15 | 이미지·메모리 | `linux:image.rs core:image.rs core:image core:resource.rs core:svg core:svg_off.rs engine:cache.rs` | `test/images.py`: 로컬 및 Base64 PNG·JPEG·정적 WebP, 오류 격리·로드 이벤트, 배치 한도 소진 시 기존 이미지 보존. 표면별 래스터 캐시 한도 32MiB·128개. `test/remote-images.py`: HTTP에서 중복 제거·교체·삭제·종료 시 취소. `test/svg.py`: 경로와 기본 도형 | 외부 HTTPS 인증서 문제, SVG 파일 디코딩·마스크·애니메이션 |
| N16 | 합성·GPU | `linux:canvas.rs linux:canvas linux:gpu.rs linux:shader.rs core:canvas.rs core:canvas core:gpu.rs core:shader.rs engine:gpu.rs engine:gpu_off.rs engine:shader.rs engine:shader_off.rs engine:shader_frame.rs engine:shader_surfaces.rs engine:shader_surfaces_windows.rs engine:vulkan_guard.rs crates/nsh-gpu` | `test/renderer.py`: CPU와 개발 모드의 소프트웨어 Vulkan에서 필터 적용·제거, 부분 갱신·전체 렌더 RGB 대조. 드라이버 없음과 AOT에서 CPU로 복구 | 실제 GPU·스왑체인, 컨텍스트 유실, AOT 셰이더 실행 정책 |
| N17 | 프레임·애니메이션 | `linux:animation.rs linux:transition.rs core:animation core:transition.rs core:time.rs engine:frames.rs` | RN Animated와 Reanimated 독립 경로. `test/animated-live.py` 일반 창에서 위치·너비 갱신과 이동 중 종료, 단독 AOT의 표면 재시작. `test/worklet-shutdown.py` 종료 중 UI·RN 콜백 왕복. `test/worklet-restart.py` 재시작 전후 수동 Pan과 반복 애니메이션. `test/layout-animation.py` Fabric 전환·중단·삭제 시 정리, 예약 중 유휴 상태 | 복합 전환, 실기기 프레임 검사는 보류 |
| N18 | 미디어·호스트 뷰 | `linux:native.rs linux:native linux:audio.rs linux:gst.rs linux:sound.rs linux:sound_off.rs core:audio.rs core:webview.rs core:webview` | 비디오·호스트 위젯은 선택적 네이티브 뷰 문제 | 크기·가림·포커스·재생 종료. WebView를 RN 실행 엔진으로 사용하지 않는다 |
| N19 | 데이터·네트워크 | `engine:net.rs engine:storage.rs engine:local_storage.rs engine:app_directory.rs core:app_dirs.rs core:storage.rs core:web_resource.rs core:websocket.rs` | Bun fetch, RN XHR 텍스트·바이너리 전송, 점진 수신·취소·재시작(`test/networking.py`), 앱 WebSocket 연결·송수신·종료·재시작(`test/websocket.py`), SQLite AsyncStorage 2.2.1의 읽기·쓰기·삭제·전체 키 조회·비우기(`test/storage.py`) | 소켓 압축, 인증, 오프라인·앱별 격리·손상 복구. 사설 요청 내용 기록 금지 |
| N20 | 개발 도구 | `linux:dev.rs linux:fps.rs engine:error.rs engine:logging.rs engine:perf.rs engine:symbolicate.rs core:log_file.rs crates/nsh-dev` | `test/refresh.py`, `test/windows.py`, `test/dev-menu.py`: Metro Fast Refresh·문법 오류 알림과 창별 복구·Ctrl+M 개발 메뉴·F키·창별 리로드 | 앱 JS 예외 표시, 민감한 텍스트 없는 진단 |
| N21 | Linux 호스트 | `crates/nsh-platform-linux crates/nsh-linux-app crates/nsh-linux-host` | `app.rs`, `mount.rs`, `surface.rs`, `view.rs`의 분리 참고. Fabric batch와 winit 소유권 유지 | 마지막 콜백·마운트의 종료 순서, 잘못된 배치 거절, 임베딩 경계 |
| N22 | 공통 코어·엔진 | `crates/nsh-core crates/nsh-engine crates/nsh-js crates/nsh-macros` | React·Yoga·JSI·Bun·Hermes와 역할 중복. 별도 리액티브 엔진을 들이지 않는다 | 호스트 모듈 수명, 코드 생성·타입·오류 경계, JS 정지 중 UI의 독립성 |
| N23 | 고수준 UI | `crates/nsh-base crates/nsh-extra` | 표·트리·분할 뷰·도크·달력·터미널·마크다운 등은 앱 또는 UniKit UI 영역 | RN 라이브러리 원본으로 키보드·포커스·가상화 검증. NSH import로 바꾸지 않는다 |
| N24 | macOS·Windows | `crates/nsh-platform-macos crates/nsh-macos-app crates/nsh-macos-host crates/nsh-platform-windows crates/nsh-windows-app crates/nsh-windows-host` | Cocoa 접근성·메뉴와 UI Automation·RichEdit는 후속 포트 참고 | 각 OS에서 직접 입력·DPI·창 수명·접근성·배포 검증. Linux 결과로 대체 불가 |
| N25 | 다른 대상 | `crates/nsh-platform-apple crates/nsh-platform-android crates/nsh-platform-ios crates/nsh-ios-app crates/nsh-ios-host crates/nsh-platform-web crates/nsh-platform-tui crates/nsh-tui-host crates/gpui` | 모바일 계약·호스트 분리·입력 비교. 다른 렌더러 자체는 비목표 | 동일 RN 화면의 동작 비교. 플랫폼 강제 전환이나 모바일 소스 수정 금지 |
| N26 | 패키지·CLI | `crates/nsh-cli crates/nsh-bundler crates/nsh-package crates/nsh-updater crates/xtask` | 기존 CLI·Metro·exact-host AOT 사용 | 의존성 고정, 오프라인 설치·롤백·호스트 불일치 거절. 자동 업데이트·스토어 게시 제외 |
| N27 | 검증·예제 | `linux:gtk_test.rs linux:agent.rs linux:xtest.rs linux:synth.rs crates/nsh-testing tests examples` | 격리 Xvfb, `test/original-apps.py`에서 실행 전후 원본 입력 파일 대조, RN 이벤트·픽셀 확인 | 보조 기술 클라이언트, 실패·종료·누수 검사. NSH 예제의 실행을 RN 호환 근거로 삼지 않는다 |
| N28 | 문서·도구·권리 | `. .cargo .github scripts docs website skills` | 참조 문서·CI·라이선스. 배포물에 포함하지 않는다 | 리비전과 경로 목록 검증, 개별 라이선스 확인 |

## 조사 근거와 재현

- `docs/dev/linux.md:69–155`의 그리기 순서·환경·입력·개발 도구를 `nsh-platform-linux/src/{decor,system,text_input,dev}.rs`와 대조했다. GTK 기본 동작 자체가 없는 Skia 호스트는 편집·포커스·내부 클립을 명시적으로 처리해야 한다.
- `nsh-base/src/editor/{keymap,movement}.rs`의 Linux 단어 이동과 선택, `nsh-platform-linux/src/text_input.rs`의 실제 타이핑과 붙여넣기·실행 취소 구분을 RN 키·변경 이벤트의 검사 기준으로 쓴다. NSH 코드 편집기의 문장부호 규칙을 RN 전체의 고정 계약으로 보지 않는다.
- `nsh-platform-linux/src/access.rs`의 역할·이름·숨김·동작 매핑과 `atspi_input_test.py`의 외부 관찰 방식이 N05의 기준이다. winit 창은 AccessKit 어댑터를 사용한다. `file_drop.rs`는 파일과 URI를 구분하고 대상이 삭제되면 등록 해제한다. 외부 파일 입력은 `react-native-drag-drop-ios@0.1.1`의 이벤트 계약을 따른다.
- `nsh-core/src/image/memory.rs`는 개별 이미지의 허용 크기와 공유 캐시의 총량을 구분한다. 캐시에서 퇴출된 이미지가 장면에 여전히 남아 있을 수 있어 프로세스 메모리 한도와 동일시하지 않는다.
- `links.rs`와 `nsh-core/src/url_scheme.rs`에서는 설치 시의 스킴 소유권, 첫 실행 인자와 실행 중 전달을 구분한다. 현재 CLI는 `--url`로 시작 URL을 지정하고, `--listen-urls`로 허용한 스킴에 한해 실행 중인 앱에 `link`로 전달한다. `file_requests.rs`의 파일 선택 요청은 부모 창에 연결하고, `popup.rs`의 창 바깥 메뉴는 Wayland의 `xdg_popup`과 X11의 override-redirect를 구분한다. 단순히 Skia 클립을 해제해 해결할 문제는 아니다.
- `global_shortcut.rs`의 `org.freedesktop.portal.GlobalShortcuts`, `tray.rs`의 StatusNotifierItem·DBusMenu, `notifications.rs`의 `org.freedesktop.Notifications`는 세션 버스의 서비스와 사용자 권한이 필요하다. 개발 창의 Ctrl+R은 전역 단축키가 아니다. `login_item.rs`·`desktop_file.rs`처럼 사용자 설정에 쓰는 기능은 명시적 설치 옵션으로 분리한다.
- `docs/dev/window-model.md`, `docs/dev/platforms.md`, `nsh-platform-{macos,windows}/src/{access,window}.rs`는 후속 포트의 비교 기준이다. 기존 앱의 `nsh/base`를 그대로 이식하는 대신 공통 디자인 토큰과 상호작용 시나리오를 재사용할 수 있다.

```sh
mkdir -p .build/nsh-ref
curl -fLsS https://codeload.github.com/longbridge/nsh/tar.gz/292a3489fbffc1002c8f6b70df44212d704f5316 -o .build/nsh-ref/src.tgz
python3 -B test/nsh-inventory.py .build/nsh-ref/src.tgz --files >.build/nsh-ref/groups.tsv
```

압축을 풀거나 외부 코드를 실행하지 않고 커밋과 모든 일반 파일의 정렬된 `경로 + SHA-256` 목록을 확인한다. 등록되지 않은 경로, 중복 분류 접두사, 비어 있는 항목, 사라진 접두사를 거절한다.
