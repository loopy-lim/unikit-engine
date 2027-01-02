# Linux x64 기본 경로: 단일 프로세스 Skia (`unikit-skia`)

소스 체크아웃의 Linux x64 기본 엔진은 `--engine skia`다. React Native 0.89.1, Hermes, Fabric, Yoga, Rustra, Skia(`SkParagraph` + `skia-effects.cpp` + Ganesh/Vulkan)와 `winit`·`accesskit_winit` 창 셸을 단일 실행 파일 `unikit-skia`로 통합했다.

## 구조

- **창·입력·접근성 (`runtime/rust/skia-window/`):** `winit 0.30.13`으로 창과 OS 이벤트를 처리하고 `accesskit_winit`로 AT-SPI 접근성 트리·액션(`Focus`/`Click`)을 노출한다. `raw-window-handle`로 Xlib/Xcb/Wayland 핸들을 C++ 호스트에 넘겨 `VkSwapchainKHR` 직접 출력을 시도하고, 미지원 환경에서는 `softbuffer`로 자동 폴백한다.
- **런타임·렌더러 (`runtime/portable/`):** `linux-skia.cpp`가 C ABI(`linux-skia.h`)를 구현하고 Hermes·Fabric·Yoga·Rustra를 구동한다. `worklets.cpp`는 Reanimated 4.8.1과 Worklets 0.14.1을 전용 UI 스레드에서 실행한다. `scene.cpp`와 `skia-effects.cpp`는 macOS `app_host`와 코드를 공유하며, 텍스트 측정과 그리기가 동일한 `SkParagraph` + `FontCollection`(`linux-fonts.cpp`)을 사용한다.
- **네트워크·이미지:** `skia-window/src/images.rs`가 `unikit-engine-network`로 원격 이미지를 검증·캐시하고 압축 바이트를 그대로 `unikit_host_image_ready`로 넘긴다. Base64 변환과 프로세스 간 JSON 직렬화를 거치지 않는다.

## 빌드와 자동 부트스트랩

```sh
bun run skia:linux
```

`runtime/portable/build-skia-linux.sh`는 필요 시 `runtime/bootstrap.sh --hermes-only`와 `runtime/portable/setup-skia-linux.sh`를 순서대로 실행한다.

- `setup-skia-linux.sh`는 먼저 `SKIA_LIB_DIR`/`SKIA_SRC`, `.build/skia-linux/`, 기존 `.build/cargo/*/build/skia-bindings-*/out/skia` 및 Cargo 레지스트리 캐시를 확인한다.
- 캐시가 없는 클린 머신에서는 고정 SHA-256으로 검증한 `rust-skia/skia-binaries` 0.159.0과 `rust-skia/skia` `m159.1` 헤더를 `.build/skia-linux/`에 내려받아 원자적으로 배치한다. 캐시 파일이 체크섬 검사에 실패하면 삭제한 뒤 다시 받아 재검증하고, 재다운로드도 실패하면 `trap`이 준비 디렉터리를 치우고 종료한다.

## 실행·개발·환경 변수

```sh
export PATH="$PWD/bin:$PATH"
cd /path/to/app
unikit doctor
unikit dev
unikit build
unikit run
unikit package --id dev.example.app --output ./App
```

- `unikit dev`는 `UNIKIT_DEV_RELOAD=1`로 창을 열고 소스 변경을 감시해 `.reload-*` 준비 디렉터리에서 번들을 다시 만든 뒤 `assets/`를 먼저 교체하고 `app.bundle.js`를 원자적으로 `rename`한다. 에셋 교체에 실패하면 새 번들을 게시하지 않고, 번들 디렉터리가 사라지거나 번들링에 실패하면 로그로 남기고 호스트는 계속 실행한다. 창에서 `Ctrl+R`을 눌러 수동 리로드할 수 있고, 치명적 JS 예외가 나면 Skia RedBox 오버레이를 표시한다. Node 26의 Linux 재귀 `fs.watch`는 읽을 수 없는 하위 디렉터리가 생길 때 `error` 이벤트가 아니라 동기 예외로 종료하므로(`watcher.on('error')`로 잡히지 않음) 이 경우는 `unikit dev`도 복구하지 못한다.
- `UNIKIT_SKIA_GPU=1`: Vulkan Ganesh와 `VkSwapchainKHR` 직접 GPU 출력을 켠다. WSI 프레젠테이션을 지원하지 않는 Xvfb 등에서는 자동으로 `softbuffer`로 폴백한다. 기본값은 CPU Skia다.
- `UNIKIT_UNCAP_FPS=1`: 모니터 주사율 제한 없이 최대 FPS로 프레임 스케줄을 돌린다(벤치마크용).
- 기존 Clay 비교 경로는 `--engine clay`, 독립 호스트는 `--standalone`으로 명시 선택한다.

## 검증 명령

```sh
bun run test
cargo test --locked --manifest-path runtime/rust/Cargo.toml --workspace
cargo check --locked --manifest-path runtime/rust/Cargo.toml --workspace --all-features
XVFB=/path/to/Xvfb bun run test:skia:hermes -- --ime
XVFB=/path/to/Xvfb bun run test:skia:compat
XVFB=/path/to/Xvfb bun run test:skia:plugins
```

각 명령이 확인하는 범위는 다르다. 파이썬 검사는 `python3 -B`로 실행해 `test/__pycache__`를 만들지 않고, 임시 디렉터리를 `finally`에서 지운다.

- `test:skia:hermes`: Xvfb에서 `doctor`·패키지 구성·이동한 패키지 실행, 클릭·입력·클립보드·스크롤, RN `Animated`·Reanimated·Worklets, 번들·원격 PNG, 저장값 복원, Skia 시각 요소, 공통 계약(`zIndex`, `hitSlop`, 양수·음수 `outlineOffset`, `Image.blurRadius`, `pagingEnabled` 스냅, `flashScrollIndicators` 표시·만료, 짧은 콘텐츠 `RefreshControl` 당겨서 새로고침·스피너, `overflow: hidden` 내부 `<Text selectable>` 선택 하이라이트·복사, `TextInput` `Ctrl+Backspace`/`Ctrl+Z`/`Ctrl+Y` 및 `secureTextEntry` Undo 차단, 키보드 `Tab`/`Enter`, 중첩 `Modal` `Escape` 역순 닫기, `Blob`/`FileReader`, `Linking.canOpenURL`(비ASCII 포함), `Alert.prompt` 입력·콜백, `AccessibilityInfo`, `LayoutAnimation` 크기 변화·완료 콜백)을 확인한다. `Ctrl+R`로 리로드한 뒤 저장값이 복원되고 입력이 들어가는지, 형제 `Modal` 두 개를 동시에 띄웠을 때 두 번째(최상위) 모달이 겹친 영역을 덮고 클릭·포커스를 받으며 해제 뒤 남은 모달이 다시 클릭되는지도 본다. `--ime`는 격리된 Fcitx5에서 두벌식 조합·확정과 함께 일반 → `secureTextEntry` → 일반 입력란 순서로 한글을 조합해 보안 입력란에 `onChangeText`가 호출되지 않고 그 뒤 일반 입력란에서 다시 `한글`이 확정되는지 확인한다. 모바일 호환 검사로 코어 `SafeAreaView`의 `UNIKIT_SAFE_AREA_INSETS` 패딩, `textTransform` `uppercase`/`lowercase`/`capitalize`, `fontVariant`(`tabular-nums`) 레이아웃, `adjustsFontSizeToFit`/`minimumFontScale` 축소 결과와 `textShadow` 픽셀을 확인한다. 번들 위치 인자로 사전 패키지를 줄 때는 이 구성 요소가 든 번들이어야 한다.
- `test:skia:compat`: Gesture Handler, Worklets 취소·스프링, React Navigation native-stack과 뒤로 가기, SVG 그라디에이션, `@2x` JPEG, WebP, 번들 TTF를 확인한다.
- `test:skia:plugins`: `--rustra-plugin`으로 선택한 외부 패키지의 `doctor`·패키징·호스트 불일치 거부·Hermes→Rustra→Fabric 커밋을 확인한다.
- `cargo test`의 `unikit-skia-window`: AT-SPI JSON을 `accesskit` 트리로 바꾸면서 빈 `nodes`, 없는 `rootId`, 미등록·중복 자식, 루트를 자식으로 참조, 중복 노드, 순환을 거부하고 고아 노드를 버리며 포커스를 루트로 돌리는지, Wayland는 `set_ime_allowed`를 켜고 끄고 X11은 IC를 한 번만 만들어 해제하지 않는 전환 규칙, `ime_allowed`가 꺼진 동안 `Ime` 이벤트가 호스트에 전달되지 않는 관문을 단위 검사한다.
- `bun run test`의 `watchBundle`: 디바운스, `assets/` 교체가 `app.bundle.js` 게시보다 앞섬, 게시 실패 때 기존 번들 유지, 번들 디렉터리가 사라진 뒤 복구, `unikit dev`의 Skia 호스트 리로드를 검사한다.

위 명령에 포함되지 않은 별도 하네스 확인: 사설 `Xwayland :2` + RADV에서의 Xlib `VkSwapchainKHR` 출력·리사이즈·분리와 Xvfb의 `softbuffer` 폴백, RedBox 오버레이와 `unikit_host_reload`, `Noto Sans` 200/400/500/700/900 다중 굵기, 클린 환경의 `setup-skia-linux.sh` 다운로드와 손상된 캐시 복구, 530ms 커서 깜빡임·더블/트리플 클릭·드래그 선택이다. 실제 AT-SPI D-Bus 클라이언트 왕복, 실기기 Wayland/Xcb 스왑체인, 실기기 Wayland `zwp_text_input_v3` IME, macOS·Windows 네이티브 실행은 아직 통합 검증하지 않았다.

아직 구현·검증되지 않은 공통 계약과 경로별 격차는 [RN 공통 호환성 격차](compatibility-gaps.md)를 기준으로 확인한다.
