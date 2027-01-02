# Linux 네이티브 런타임

이 문서는 Linux `--engine legacy`의 빌드와 동작을 설명한다. Linux x64의 소스 체크아웃 기본값은 [Clay](../docs/clay.md)다. [RN + Rust 실행 경로](../docs/rust.md)는 `runtime/rust/`의 별도 Cargo 워크스페이스와 RN JS 렌더러를 사용한다. Linux·macOS·Windows 창과 iOS·Android 앱 호스트에서 같은 장면·레이아웃·입력·합성 코드를 사용한다. 아래 C++ Fabric·Yoga·Bun 빌드는 이 경로에 필요하지 않다.

저장소 루트에서 `bun run bootstrap`을 실행한 뒤 `bun run runtime:build`로 호스트를 만든다. 런타임은 이 디렉터리의 Cargo 프로젝트와 CMake 프로젝트로 구성되며, `unikit-bridge`와 매크로는 crates.io 0.13.1을 `Cargo.lock`으로 고정한다. 다른 저장소의 소스 디렉터리나 미리 만들어 둔 `libfabric_bridge.a`, `rn-host`는 빌드 입력이 아니다.

## 빌드 조건

Linux x86_64에서 검증한 개발용 빌드다. Linux ARM64 네이티브 빌드는 실험 단계다. `paths.sh`가 `uname -sm`으로 현재 CPU를 선택한다. `package --target`과 달리 교차 빌드 옵션은 없다. CPU마다 별도 체크아웃과 엔진 캐시를 사용한다. `bootstrap`은 시스템 패키지나 앱의 `node_modules`를 관리하지 않는다. Bash, Bun, Node.js `^22.13.0 || ^24.3.0 || >=26.0.0`, rustup, curl, bsdtar, sha256sum 및 아래 개발 도구를 미리 설치한다. 사용자 계정의 rustup에 고정 도구 체인과 rust-src, rustfmt, clippy를 준비한다. 기본 Rust나 시스템 Bun은 교체하지 않는다.

`UNIKIT_ENGINE_CACHE`의 기본값은 이 저장소의 `.build/engines`다. 최초 실행에는 비어 있는 전용 경로를 사용한다. `bootstrap`은 관리 표시가 없는 기존 자료를 덮어쓰지 않는다. 이미 준비한 외부 경로는 `runtime:build`에서 직접 사용할 수 있다. 캐시에는 실행 코드와 절대 경로가 있으므로 신뢰하는 디렉터리만 사용하고 이동하거나 다른 체크아웃과 공유하지 않는다.

`bootstrap`은 직접 받는 압축 파일 7개의 SHA-256을 매번 확인한다. 중단됐다면 같은 명령을 다시 실행한다. 체크섬 오류가 나면 표시된 `downloads/`의 손상된 파일만 지우고 다시 실행한다. 기존 압축 해제 디렉터리 자체를 재검증하지는 않는다. Bun의 빌드 도구가 WebKit 등 추가 의존성을 자체 캐시에 준비한다. `BUN_BUILD_CACHE_DIR`을 바꾸면 이후 빌드와 검사에도 같은 값을 사용한다.

- `bun-linux-x64/bun` 또는 `bun-linux-aarch64/bun`(1.5.0)과 `bun-bun-v1.5.0/`(공식 커밋 `9749a871ac9f4fec0bc51eea60116890314e5e37`): release `bun-profile` 빌드 그래프, 응답 파일, Rust unit JSON과 해당 오브젝트가 있어야 한다. 절대 경로가 포함되므로 빌드한 위치에서 사용한다. Bun 소스의 `src` 아래에 런타임 복사본을 임시 생성하고 원본을 직접 패치하지 않는다.
- `hermes-hermes-v260318099.0.9/` 헤더와 `build/` 아래 `lib/libhermesvm_a.a`, `jsi/libjsi.a`, `external/boost/boost_1_86_0/libs/context/libboost_context.a`.
- `native/`의 `folly-2024.11.18.00`, `fast_float-8.0.0`, `usr/include`의 Boost 1.92 헤더, `glog`의 0.7.1 헤더와 정적 라이브러리. `UNIKIT_WEBKIT`은 Bun과 일치하는 WebKit `98ba5155977261a0fdb17431816ab17b7fff031b` LTO 디렉터리다. `paths.sh`에서 x86_64는 `-lto`, ARM64는 `-arm64-lto` 경로를 사용한다. 두 CPU 모두 고정한 Arch Linux x86_64 Boost 아카이브에서 `usr/include/boost` 헤더만 꺼낸다. Boost.Context는 Hermes와 함께 대상 CPU용으로 빌드한다.
- Clang/LLD 23, CMake, Ninja, GNU patch·diff, llvm-ar, jq, Python 3, flock, pkg-config, Node, Bun, 호스트용 Rust 1.95.0과 Bun용 `nightly-2026-11-14`가 필요하다. Bun 빌드 그래프에는 해당 nightly의 LLD 23을 사용한다. `UNIKIT_ENGINE_CACHE`와 `UNIKIT_WEBKIT`의 상대 경로는 스크립트 실행 디렉터리 기준이다. 시스템 ICU, fmt, double-conversion, SQLite, GIO 2.76 이상 개발 파일, `linux/openat2.h`, `gsettings`, `gsettings-desktop-schemas`, Wayland 개발 파일과 프로토콜(`xdg-foreign-unstable-v2.xml` 포함), libdrm, X11 및 폰트가 필요하다. `bootstrap`은 잠긴 Cargo 및 JS 패키지를 받는다. 호스트 빌드는 Cargo 오프라인 모드를 사용하지만 Skia 빌드 스크립트가 최초 실행 시 별도 바이너리를 다운로드할 수 있다. LLVM MRI 아카이브 경로에는 공백을 사용할 수 없다.

## 생성 과정

1. `configure.sh`가 `.build/js`에 잠긴 RN 0.89.1, Worklets 0.14.1, Reanimated 4.8.1을 설치하고 RN codegen을 실행한다. `CMakeLists.txt`와 `engine/CMakeLists.txt`가 같은 소스 트리를 사용한다.
2. `bun/runtime.sh`가 Bun의 원래 rustc unit에서 런타임 소스 및 출력 경로를 분리한다. `bun-1.5.0.patch`, `loop.patch`, `metro.patch`를 적용한다. AOT와 `FB_METRO_ENTRY`로 선택한 일반 JS 진입점은 JSC 연결, 이벤트 루프, 종료 및 Rust 제어 반환 경로를 공유한다.
3. CMake가 C++20 Fabric·Yoga·Worklets·Reanimated 및 데스크톱 어댑터를 컴파일한다. `bun/archive.py`가 Bun의 런타임을 새 rlib로 교체하고 엔진·렌더러 오브젝트를 `.build/runtime/libfabric_bridge.a` 하나로 만든다. `fabric_bridge.h`가 Rust에 노출되는 C ABI다.
4. `winit-x11.py`가 Cargo 캐시의 `winit-0.30.13.crate` 해시를 확인하고 `.build/winit-linux`에만 `winit-x11.patch`와 `winit-wayland.patch`를 적용한다. X11에서 포인터가 창에 들어오거나 포커스가 돌아왔을 때 이동 이벤트에 쓰는 좌표 캐시도 갱신한다. 입력기가 없어도 `Xft.dpi` 변경을 받도록 첫 화면의 루트 창에서 기존 이벤트 마스크를 유지한 채 속성 변경을 구독한다. `test/viewport.py`는 `XMODIFIERS` 없이 시작해 실행 중 배율과 클릭 좌표를 확인한다. `runtime/.cargo/config.toml`로 런타임과 AccessKit에 같은 복사본을 적용하며 `cargo tree`로 선택 경로를 검사한다. `test/pointer.py`는 임시 창에서 돌아온 직후 이전 좌표를 다시 클릭해 다른 입력란이 눌리지 않는지 확인한다. winit을 업데이트할 때는 X11 좌표 갱신과 Wayland 키 이벤트의 출처를 각각 확인한다. 상위 버전이 직접 지원하는 기능은 패치에서 빼고 해시와 생성기를 갱신한 뒤 두 환경에서 다시 검증한다.
5. Cargo가 `src/launcher.rs`와 `src/rn.rs`를 각각 빌드한다. `linker.py`는 동적 libstdc++ 직접 링크를 제외한다. `rn-host`는 ELF RUNPATH `$ORIGIN/host-lib`에서 Rust 표준 라이브러리를 찾는다. `build.sh`는 실제 NEEDED 항목과 같은 이름의 파일을 도구 체인에서 복사하고 호스트의 Bun 리비전을 검사한 후 `.build/runtime/rn-host`를 교체한다. `JOBS`로 Ninja 병렬도를 설정한다.

이전 경로의 CMake 캐시나 구버전 패치를 적용한 winit 복사본은 새 빌드에서 재사용하지 않는다. 다른 빌드가 실행 중이 아닌지 확인하고 해당 `.build/cmake`, `.build/probe`, `.build/winit-linux` 디렉터리를 따로 보관한 뒤 다시 빌드한다. 엔진을 다시 설치할 필요는 없다.

## 앱 폴더의 실행 조건

`package`에는 `/usr/bin/readelf`와 `--no-copy --update=none-fail`을 지원하는 GNU `/usr/bin/mv`가 필요하다. AOT를 만들기 전에 호스트를 복사하며 ELF나 Bun의 빌드 식별자를 수정하지 않는다. `package`는 `LD_*`를 제외한 환경에서 복사본을 실행한다. 호스트 복사본을 실행하기 전과 앱 폴더를 확정하기 전에 호스트·런처·Rust 라이브러리를 해당 런타임 디렉터리의 `runtime.sha256`과 대조한다. 세 파일 모두 지정한 대상 CPU의 64비트 리틀 엔디언 ELF여야 한다. `--target`을 지정해도 엔진이나 시스템 라이브러리를 교차 컴파일하지 않는다. 이전 빌드에 이 목록이 없다면 `bun run runtime:build`로 다시 만든다. `start`는 실제 실행 파일의 디렉터리에서 `manifest.json`과 일반 파일들의 SHA-256을 검사한다. 확인 후에도 폴더를 수정할 수 있는 사용자를 신뢰해야 한다. 파일이나 심볼릭 링크를 추가하지 않는다.

동적 의존성은 `readelf -d rn-host`와 `readelf --version-info rn-host`로 확인한다. 이 빌드에는 glibc, ICU, FreeType, double-conversion, GIO·GLib, libdrm, Wayland 및 X11 관련 라이브러리가 필요하다. 기본 폰트 경로는 `/usr/share/fonts/liberation/LiberationSans-Regular.ttf`다. 이모지·CJK 등은 시스템 대체 폰트에 따라 달라진다. 시스템 라이브러리와 기본 폰트는 복사하지 않는다.

런처는 `FB_`, `UNIKIT_`, `BUN_`, `JSC_`, `LD_`, `NODE_`로 시작하는 환경 변수를 호스트에 전달하지 않는다. 앱 이름·번들·저장소 경로와 Native Animated 설정은 런처가 지정한다. `test/package.py`는 임시 프로젝트를 삭제하고 개발 도구가 없는 별도 마운트 공간에서 읽기 전용 앱을 두 경로로 실행한다. Xvfb에서 클릭한 결과와 재실행한 화면, SQLite, 이미지·폰트, 실제 매핑한 Rust 라이브러리와 종료를 대조한다.

`runtime:build`와 `runtime:test`는 파일 시간이 같거나 과거여도 로컬 소스 변경을 반영한다. CMake는 각 C·C++ 소스와 로컬 헤더의 해시를 컴파일 명령에 넣는다. 헤더가 바뀌면 로컬 어댑터를 모두 다시 컴파일한다. `cargo-inputs.sh`는 Rust 소스, 빌드 스크립트, 링커와 Cargo 설정의 경로·내용이 달라지면 이 패키지의 release 산출물만 지운다. 이 검사는 직접 실행한 `ninja`나 `cargo`에는 적용되지 않는다.

## Metro 개발 세션

`src/runtime.mjs`는 기존 `cacheVersion`, 앱의 실제 루트 경로, `package.json`과 루트 Babel 설정 파일의 해시로 Metro 변환 캐시를 구분한다. 다른 앱에서 Worklets 플러그인 없이 변환한 의존성을 읽지 않도록 개발·AOT 양쪽에 적용한다. `test/refresh.py`는 같은 앱과 캐시를 사용해 Worklets 플러그인을 끄고 켰다 다시 끈 뒤 각 Metro 번들의 변환 결과를 검사한다. 설정에서 읽는 임의의 외부 파일이나 환경 변수까지 추적하지는 않는다.

`src/dev.mjs`는 앱의 Metro 설정에서 `dev=true`, `lazy=false`로 로컬 서버를 연다. RN의 개발용 분할 번들 로더만 같은 서버로 제한된 Bun fetch 어댑터로 연결한다. 이 어댑터는 앱의 `XMLHttpRequest` 전송과 별개다. 앱 엔트리와 React Refresh 변환은 프로젝트의 Metro가 담당한다. `src/metro-entry.cjs`는 받은 번들을 Bun/JSC에서 평가하고 앱에 설치된 `metro-runtime`의 HMRClient를 연결한다. `SourceCode`와 PNG·JPEG·WebP는 세션의 로컬 번들 경로를 사용한다. `SettingsManager`는 개발용 설정을 앱별 데이터 디렉터리에 저장한다.

Metro가 업데이트 오류를 알리거나 에셋 목록 요청에 실패 상태를 반환하면 개발 창에 고정 문구를 표시한다. `src/metro-entry.cjs`는 앱 번들을 평가하기 전에 알림 함수를 전역에서 제거하고, 네이티브에 오류 여부만 넘긴다. 이전 에셋 응답은 무시한다. 최신 업데이트의 모듈을 주입하거나 에셋 변경으로 호스트를 교체하면 알림이 사라진다. 이는 앱 렌더링 성공을 보장하지 않는다.

알림은 이미 열린 앱 대화상자를 기다린다. 알림이 열린 동안에도 앱 대화상자 8개를 대기시킬 수 있다. `ActionSheetIOS.dismissActionSheet()`로 이 알림을 닫을 수 없다. `test/refresh.py`는 반복 오류와 AT-SPI 닫기, 수정 후 상태 유지를 검사한다. `test/windows.py`는 두 창에서 각각 알림을 닫고 자동으로 복구하는 동작을 확인한다.

개발 호스트에서 Ctrl+R과 메뉴의 Reload는 `DevSettings.reload()`와 같은 경로를 사용한다. 업데이트 오류가 남아 있으면 재시작 대신 오류 알림을 다시 연다. 새 프로세스는 해당 창에서 마지막으로 처리한 `DeviceInfo`의 물리 픽셀 크기를 요청한다. 한 변이 16,384px 또는 면적이 67,108,864px을 넘으면 기본 크기를 쓴다. 크기는 다음 실행에 저장하지 않는다. 창 위치, 최대화 상태와 포커스는 복원하지 않으며, 창 관리자가 요청 크기를 변경할 수 있다. 반복·합성 키, 조합 중인 입력과 AOT 호스트에서는 이 단축키로 다시 불러오지 않는다. 종료 시 HMR 소켓을 닫고 Fabric 표면·큐를 정리한다. 개발 렌더러가 GC 이후에도 보유하는 ShadowNodeWrapper는 JSC 쪽에서 약한 참조로 추적한다. 마지막 표면 종료 시에만 해당 노드 소유권을 해제하고 남은 이벤트 이미터를 확인한다. 전체 프로세스 누수 검증은 아니다.

Ctrl+M과 `DevMenu.show()`는 현재 창의 개발 메뉴를 연다. `DevSettings.addMenuItem` 제목은 최대 12개, 각 1,000 UTF-8 바이트까지 허용하며 빈 문자열, ASCII 제어 문자, 잘못된 유니코드는 거절한다. 메뉴를 열 때 제목을 복사하고 선택하면 `didPressMenuItem`으로 원래 제목을 전달한다. 터미널에는 제목 없이 등록된 F키만 남긴다. Alert나 ActionSheet, 개발 메뉴가 이미 대기 중이면 새 메뉴 요청은 무시한다. `ActionSheetIOS.dismissActionSheet()`는 개발 메뉴를 닫지 않는다.

`test/dev-menu.py`는 AT-SPI, 포인터와 키보드로 선택·취소, 좁은 창의 12번째 항목, 개발 메뉴 안의 F5 차단과 다시 불러오기를 확인한다. AOT에서도 RN의 `DevMenu`와 `DevSettings`를 가져올 수 있으나 개발 동작은 비활성화된다. 개발 메뉴에서 프로파일링과 Fast Refresh 전환 설정은 제공하지 않는다.

`dev --inspect`일 때만 `src/metro-entry.cjs`가 번들을 평가하기 전에 `node:inspector`의 CDP 서버를 루프백 임의 포트에서 열고 Metro 종료 시 닫는다. 이 포트는 인증된 Metro 서버와 별개다. `test/inspector.py`는 별도 네트워크에서 웹 출처 거부, `Debugger.enable`, RN `DeviceInfo`의 실제 창 너비 조회와 종료 후 포트 해제를 검사한다.

## RN Performance Timeline

`desktop.cpp`에서 Fabric의 `EventDispatcher`와 `EventQueueProcessor`가 같은 `EventPerformanceLogger`로 입력 시작과 처리 구간을 기록한다. `RuntimeScheduler`가 작업을 끝내면 `NativePerformanceCxx`가 사용하는 RN `PerformanceEntryReporter`에 이벤트가 전달된다. 호스트는 `scheduleRenderingUpdate`로 마운트를 예약하지 않으므로 이벤트 시간에 화면 표시나 Skia 작업 완료가 포함된다고 가정하면 안 된다.

`test/performance.py`는 실제 버튼 입력의 `pointerdown`·`pointerup`·`touchstart`·`touchend`, 처리 구간과 겹치는 긴 작업, 임계값, 버퍼와 구독 해제를 확인한다. 독립 실행 AOT의 F5는 같은 런타임에서 표면만 교체한다. 누적 횟수와 관찰자가 자동으로 초기화되지 않으므로 구독을 해제하고 시작 시점의 횟수를 기준으로 변화량을 계산한다.

## 앱의 XMLHttpRequest

RN 0.89.1의 `RCTNetworking.ios.js`가 `Networking` TurboModule에 요청을 보낸다. `desktop-network.h`는 RN JS 스레드에서 먼저 요청 ID를 콜백에 넘긴다. `src/network.rs`가 요청 데이터를 복사하고 Tokio에서 HTTPS 인증서를 검증해 전송한다. 전송마다 한 패킷만 대기시키며 JS 큐의 깨우기 요청은 합친다. 응답 이벤트는 RN 스레드에서 `DeviceEventEmitter`에 배열 하나로 전달한다. 재시작할 때는 이전 연결을 취소하고 종료 처리 중 새로 생긴 요청까지 오류로 마쳐 구독을 해제한다. 재시작 중 요청 정리가 1,024건을 넘으면 재시작을 중단한다.

요청 URL은 8,192바이트, 요청·응답 헤더는 각각 64개 및 이름과 값 합계 16KiB까지다. 바이너리 본문은 RN의 Base64 형식을 사용하며 크기 제한은 디코딩한 바이트에 적용한다. 텍스트는 UTF-8로 해석하고 청크 경계에 걸친 문자는 다음 청크에서 완성한다. 명시한 빈 문자열은 빈 본문이지만 `send()`와 `send(null)`로 POST·PUT·PATCH를 보낼 수 없다. 현재 Bun `Blob`·`FormData`도 RN 변환 뒤 같은 빈 객체로 전달되므로 이를 빈 쓰기 요청으로 보내지 않기 위해 거절한다. 업로드 진행 이벤트와 `BlobModule`은 제공하지 않는다.

`test/networking.py`는 실제 루프백 서버로 본문·상태·진행 이벤트, 시간 초과와 중단, 다른 포트 및 권한 없는 요청의 차단을 확인한다. 독립 AOT 호스트에서 F5를 두 번 눌러 연결 종료와 이전 화면의 구독 해제를 검사한다.

## 앱의 WebSocket

RN 0.89.1의 `WebSocket.js`가 `desktop-websocket.h`의 `WebSocketModule`을 호출한다. `src/network/socket.rs`에서 `tokio-tungstenite`로 연결하고 `rustls`와 `webpki-roots`에 포함된 Mozilla 루트로 WSS 서버 인증서를 검증한다. 시스템 인증서 저장소, `SSL_CERT_FILE`, 클라이언트 인증서는 사용하지 않는다. 앱은 RN 이벤트를 통해 텍스트와 바이너리를 주고받는다. 바이너리는 RN 모듈 경계에서만 Base64로 변환한다. Metro는 개발 번들 평가 전에 Bun 소켓 생성자를 전역에서 분리한다. HMR 클라이언트를 동기 생성할 때만 그 생성자를 사용하고 즉시 RN 속성 설명자를 복원한다.

XHR과 소켓은 JS 스레드를 깨우는 경로를 공유하지만 연결 한도와 전송 큐는 별개다. 소켓마다 JS 전달용 이벤트 한 건 외에 최대 16개 메시지를 미리 읽어 JS가 바쁠 때도 서버의 Ping과 종료에 응답한다. 대기열의 UTF-16 데이터가 1MiB 이상이 되거나 메시지 수가 한도에 도달하면 JS가 비울 때까지 다음 읽기를 멈춘다. 이때는 제어 프레임 처리도 늦어질 수 있다. 메시지 하나의 1MiB 한도는 조각을 합친 원본에 적용한다. 일반 쓰기는 1,024개까지 대기하며 전송 중인 프레임을 포함해 4MiB를 넘지 않는다. Ping과 종료 프레임을 위한 자리를 각각 하나씩 더 둔다. 연결과 개별 쓰기의 제한 시간은 각각 15초, 종료 응답 대기는 2초다. 앱이 지정하는 종료 코드는 1000 또는 3000–4999, 사유는 UTF-8 123바이트까지다. 잘못된 입력이나 큐 초과는 `websocketFailed`로 알리며 RN이 `error`와 `close`(1006)를 순서대로 보낸다.

하위 프로토콜은 각 128바이트 이내의 서로 다른 토큰 16개까지 제안할 수 있다. 제안 시 서버가 그중 하나를 선택해야 한다. 현재 `Connection` 응답은 단일 `Upgrade` 값만 허용한다. `ws://` 테스트 포트는 호스트 시작 시 `UNIKIT_DESKTOP_WS_LOOPBACK_PORT`에서 읽는다. `test/websocket.py`는 별도 루프백 서버로 동시 연결, 송수신이 겹치는 연속 전송, 분할 메시지, 미허용 포트의 TCP 연결 차단 및 F5 두 번을 거친 이전 구독과 연결 해제를 확인한다.

## 실행 중 URL 전달

`src/linking.rs`는 Bun을 시작하기 전에 명시적인 수신 설정만 읽는다. `desktop-linking.h`의 `LinkingManager`는 첫 `url` 구독에서 Linux 추상 유닉스 소켓을 열고 마지막 구독 해제, 표면 재시작, 종료 시 수신 스레드를 중지하고 합류한다. 주소에는 사용자 번호와 앱의 실제 경로·등록명·진입점 조합의 해시를 쓴다. 송수신 양쪽이 `SO_PEERCRED`의 사용자 번호와 `/proc/<pid>/exe`의 장치·아이노드를 확인한다. 다른 계정과 다른 실행 파일을 거르는 검사이며 같은 계정에서 같은 호스트를 실행할 수 있는 프로그램을 신뢰한다. `/proc` 접근을 제한하거나 호스트를 교체한 경우 전송이 거부될 수 있다.

같은 네트워크 네임스페이스에서는 다른 사용자도 추상 소켓 이름을 선점하거나 연결을 몰아 수신을 방해할 수 있다. 이미 쓰는 주소를 덮어쓰거나 다른 수신자로 우회하지 않는다. 파일 디스크립터 부족 등으로 연결을 받지 못하면 50ms 뒤 다시 시도한다.

한 연결은 UTF-8 URL 하나(최대 8192바이트)만 처리한다. 수신 쪽은 허용한 스킴과 URL 형식을 다시 검사한다. `fb_link_enqueue`는 최대 32건을 JS 큐에 넣고 세션이 바뀌면 이전 작업을 폐기한다. RN 스레드에서 `__rctDeviceEventEmitter.emit('url', {url})`을 호출한다. 수신 확인은 큐 등록까지만 보장하며 종료·재시작·구독 해제와 겹치면 앱에 도달하지 않을 수 있다. 재전송이나 영구 저장은 하지 않는다. `getInitialURL()`은 실행 때의 값 그대로다.

## 실행 중 로컬 알림

CLI는 `--allow-notifications`를 준 앱 실행에만 `FB_ALLOW_NOTIFICATIONS=1`을 전달한다. `fb_set_desktop_context`가 Bun 실행 전에 이 값과 앱 이름(UTF-8 128바이트 이내)을 읽는다. 앱이 뒤늦게 환경 변수를 바꿔도 권한은 생기지 않는다. 신뢰할 수 없는 앱을 격리하는 보안 경계는 아니다. `PushNotificationManager`의 `checkPermissions`·`getAuthorizationStatus`는 로컬 표시 허용 여부(허용 2, 거부 1)를 보고한다. `abandonPermissions`는 전송을 중단하고, 실행 시 허용한 경우에만 다시 `requestPermissions`로 켤 수 있다.

`desktop-notifications.h`는 제목 512바이트, 본문 4096바이트, 분류 256바이트와 동시에 최대 16건을 받는다. `userInfo`는 문자열·유한 수·불리언·null·배열·객체로 이루어진 객체만 복사한다. 깊이 8, 루트 포함 값 128개, 키와 문자열 합계 8192바이트까지다. `getDeliveredNotifications`는 현재 표면에서 서비스가 접수한 항목에만 문자열 `identifier`를 붙여 반환한다. `removeAllDeliveredNotifications`는 전송 대기 중인 항목도 포함한다. 예약 목록은 비어 있고 예약 취소는 이미 표시한 항목에 영향을 주지 않는다.

전송을 허용한 경우 제목과 본문이 모두 비었거나, 문자열에 NUL이나 잘못된 유니코드가 있거나, 위 제한을 넘기면 예외를 던진다. `userInfo` 안의 `undefined`, `Date`, 사용자 정의 프로토타입, `__proto__`·`constructor`·`prototype` 키도 거부한다. 삭제 ID는 한 번에 16개까지 받는다. `scheduleLocalNotification`, `setApplicationIconBadgeNumber`, `onFinishRemoteNotification`은 권한에 관계없이 예외를 던진다. 잡지 않은 예외는 앱 실행을 중단시킬 수 있다.

`desktop-notifications.c`는 전용 GLib 컨텍스트와 스레드에서 로컬 Unix 세션 버스의 `org.freedesktop.Notifications` 소유자를 확인한다. 서비스를 자동 실행하지 않으며 소유자가 바뀌면 기존 응답을 폐기한다. 마크업을 지원하는 서비스에는 본문을 이스케이프한다. 일시 표시·무음과 10초 만료는 서비스에 대한 요청이다. 기본 동작을 받으면 RN 소유 스레드에서 `localNotificationReceived`를 발행한다. 일반 닫기나 만료는 앱 동작으로 전달하지 않는다. 재시작·종료 시 수신을 중단하고 알고 있는 ID에 한해 닫기를 요청한 뒤 스레드를 합류한다. 응답 전 전송이나 외부 서비스가 무시한 닫기 요청까지 회수할 수는 없다.

독립 실행 AOT에서 F5로 같은 VM의 화면을 다시 만들면 호스트가 실행 시 허용한 알림 전송 상태는 유지하고 기존 알림은 정리한다. RN 구독은 화면에 종속되지 않는다. 컴포넌트가 등록한 구독은 언마운트할 때 해제해야 한다.

`test/notifications.py`는 Xvfb와 독립 D-Bus 세션, 오프스크린 Quickshell로 개발·AOT의 실제 RN 호출, 수신·기본 동작·해제, 서비스 교체, 실행 권한과 재시작을 확인한다. 재시작 검사에서는 앱의 콜백과 별도로 격리된 서비스의 수신·닫힘 순서를 대조하고 고정된 테스트 표시만 남긴다. 별도의 오류 종료 검사에서는 RN이 치명적 오류를 보고한 뒤 새 요청을 막고 기존 알림을 닫는지 확인한다. 실제 데스크톱의 알림 모양·표시 여부나 화면 읽기 결과는 검사하지 않는다.

## 독립 창 실행

`src/runtime.mjs`의 `launchWindows`가 호스트 프로세스를 최대 4개까지 관리한다. 각 프로세스는 Fabric 표면 1개와 자체 Bun/JSC, winit, Skia 상태를 갖는다. JS 모듈, 포커스, 뷰포트, 포털 부모는 다른 창과 공유하지 않는다. `FB_STORAGE_PATH`와 개발 설정 경로는 앱 단위다. 창 사이에 React 상태를 동기화하거나 개발 설정의 동시 갱신을 병합하지 않는다.

`desktop-storage.h`는 `RNCAsyncStorage`의 `multiGet`·`multiSet`·`multiRemove`·`getAllKeys`·`clear`를 같은 SQLite 파일에서 처리한다. AsyncStorage 2.2.1의 `removeItem`도 `multiRemove`를 호출한다. 없는 키는 무시하며 쓰기·삭제 묶음은 전부 커밋하거나 되돌린다. `clear`는 해당 앱의 `entries`만 비운다. `getAllKeys`는 키 순서를 보장하지 않는다.

키와 값은 문자열이어야 한다. U+0000과 앞뒤의 문자를 보존하며 짝이 맞지 않는 UTF-16 서로게이트는 거부한다. 네이티브 모듈은 빈 문자열도 보존하지만, 2.2.1의 JS `getItem`은 빈 값을 `null`로 바꾼다. `test/storage.py`는 실제 패키지로 키와 값, 콜백 재진입, SQL 실행·커밋 실패 시 롤백, 잠금 해제 뒤의 재시도와 종료 뒤의 DB 내용을 확인한다.

SQLite 작업과 콜백은 RN JS 스레드에서 동기 실행한다. 입력을 읽은 뒤 트랜잭션을 시작하며, 트랜잭션을 끝낸 뒤에 결과 배열을 만들고 콜백을 부른다. 큰 묶음과 전체 키 조회는 데이터 크기에 비례해 메모리를 사용하고 JS 실행을 지연시킬 수 있다. 다른 창의 트랜잭션 때문에 잠금을 100ms 안에 얻지 못하면 읽기나 쓰기가 실패할 수 있다. 재시도는 앱이 결정한다.

`src/dev.mjs`는 Metro 인증 정보만 공유하고 임시 번들·에셋·리로드 표시는 창별 디렉터리에 둔다. 마지막 호스트의 종료까지 Metro를 유지한다. 여러 창이 실패하면 실행 슬롯 번호가 가장 작은 실패를 CLI 종료 상태로 쓴다. 여러 호스트가 같은 입력을 읽지 않도록 다중 창에서는 표준 입력을 연결하지 않는다. URL 수신자와 알림 권한은 단일 창에서만 지정할 수 있다. SIGINT·SIGTERM은 진행 중인 개발 번들 요청을 취소하고 실행 중인 호스트에 종료를 요청한다. 3초 후에도 남은 호스트는 강제 종료한다. 이는 창 닫기와 달리 정상적인 RN 정리를 보장하지 않는다.

`test/windows.py`는 Xvfb에서 개발·AOT·캐시 실행의 창 두 개를 서로 다른 크기로 배치하고 포커스, 버튼 입력, 상태, 창 하나를 닫은 뒤의 동작을 확인한다. 개발 모드에서 두 창의 Fast Refresh와 한 창의 Ctrl+R을 구분한다. `test/disconnect.py`는 Metro 프로세스가 갑자기 사라진 뒤 각 호스트가 종료 코드 71을 반환하는지 검사한다.

## 창 크기와 배율

일반 앱은 JS 진입 전에 winit 창을 만들고 첫 마운트 때 표시한다. `fb_viewport`는 창과 모니터의 물리 픽셀 크기 및 창 배율을 전달한다. `DeviceInfo`와 `didUpdateDimensions`는 같은 값을 사용한다. Fabric 루트는 창의 논리 크기와 `pointScaleFactor`로 갱신한다. RN `LayoutEventEmitter` 커밋 훅이 `onLayout`을 전달한다. 프레임 측정용 프로브는 기존 고정 크기를 유지한다.

창 변경은 한 번에 하나씩 처리한다. JS 큐에 남은 작업을 처리한 후 최신 크기를 다시 확인하고 그린다. 변경 중에는 누른 버튼을 취소하고 포인터 입력을 보류하지 않고 버린다. 다음 클릭은 마지막 물리 좌표를 새 배율로 환산한다. 앱이 JS 큐를 계속 채우면 화면 갱신이 지연될 수 있다. 시스템 글꼴 확대 설정은 별도로 반영하지 않는다.

`test/viewport.py`는 독립 Xvfb의 Xft DPI를 바꿔 개발 모드 1×, AOT 2× 시작과 실행 중 1.5×, 1× 전환을 검증한다. `test/template-resize.py`는 공식 HelloWorld의 창 크기를 줄였다가 복원해 RGB 픽셀을 비교한다. 실제 Wayland 환경이나 배율이 다른 물리 모니터 간 이동을 검증한 것은 아니다.

## 스크롤과 키보드 포커스

`src/scene/navigation.rs`는 포인터 아래의 가장 안쪽 `ScrollView`부터 남은 이동량을 조상에게 넘긴다. `scrollEnabled={false}`인 영역은 소비하지 않는다. winit의 줄 단위 휠 입력은 110ms 동안 감속하고 픽셀 단위 입력은 배율만 환산한다. Xvfb의 XTest 버튼 4·5 누름/놓기는 winit 0.30.13에서 각각 줄 단위 이벤트를 발생시킨다. 이 가상 입력량을 물리 휠 한 칸의 기준으로 사용하지 않는다.

표시할 오프셋이 바뀌면 `fb_scroll`을 JS 큐로 보내고, 표면과 노드 세대를 확인한 뒤 RN `ScrollViewState`와 `ScrollViewEventEmitter`를 갱신한다. `onScroll`에 위치, 콘텐츠 크기, 뷰포트 크기가 전달된다. 줄 단위 휠, 가운데 버튼 드래그와 관성 이동에서 `scrollEventThrottle`은 JS `onScroll`만 제한한다. 60Hz 한 프레임 이하의 양수와 0은 매번 전달하고, 음수는 구간의 처음과 끝만 전달한다. 생략한 마지막 위치는 종료 콜백 전에 보내며 RN DOM과 네이티브 애니메이션은 중간 위치도 받는다. 키보드, 명령 이동, 픽셀 휠에는 이 제한을 적용하지 않는다. 각 `ScrollView`는 `horizontal`이 지정한 한 축을 사용한다. Shift+세로 휠은 가로 입력으로 처리한다. `contentOffset`은 콘텐츠가 늦게 마운트되면 요청 위치까지 보류하고, 사용자 이동이나 명시적인 이동 명령을 우선한다.

`UIManager::dispatchCommand`에서 기존 delegate가 없는 경우에만 데스크톱 명령 큐를 사용한다. CMake는 RN 원본 해시를 검사하고 빌드 전용 사본을 생성한다. `scrollTo`와 `scrollToEnd`는 즉시 이동과 애니메이션을 지원하며 `scrollEnabled={false}`에서도 호출할 수 있다. `flashScrollIndicators`와 이동 시 나타나는 표시기는 방향별 `shows…ScrollIndicator`와 `indicatorStyle`을 따른다. 표시기가 보일 때 마우스 왼쪽 버튼으로 잡으면 해당 위치를 기준으로 이동한다. 잡고 있는 동안 표시기를 숨기지 않고, 아래의 버튼이나 입력란에 클릭을 전달하지 않는다. 스크롤 영역 가장자리 12 논리 픽셀 안에 마우스를 대면 4 논리 픽셀 두께의 표시기를 다시 보여 준다. X11에서는 창 밖으로 나가도 드래그를 유지하고, 밖에서 버튼을 놓으면 종료한다. 창이 포커스를 잃으면 취소한다. 스크롤바 자체에는 모멘텀 이벤트가 없으며 별도의 `scrollEventThrottle` 주기를 보장하지 않는다.

`pagingEnabled`는 해당 축의 뷰포트를 간격으로 사용한다. 양수 `snapToInterval`이 우선하며 `snapToAlignment`는 RN iOS의 기준점을 따른다. `snapToOffsets`가 비어 있지 않으면 간격보다 배열을 우선한다. 유한한 값을 정렬하고 중복을 제거한다. 음수는 0으로 제한한다. `snapToStart`와 `snapToEnd`가 false이면 각각 첫 지점 앞과 마지막 지점 뒤에서 자유 이동한다. 줄 단위 휠은 인접한 위치로 이동한다. 스냅 영역에서 한 줄보다 작은 입력은 같은 방향으로 250ms 안에 이어지면 누적한다. X11에서 한 번의 휠 입력이 두 이벤트로 오는 경우를 고려해 같은 방향으로 45ms 이내에 들어온 이벤트를 묶는다. 빠른 연속 입력도 합쳐질 수 있다. 마지막 페이지가 짧으면 콘텐츠 끝에서 멈추고 이후 입력을 부모에게 넘긴다. 픽셀 입력은 즉시 반영한 뒤 90ms 동안 후속 입력이 없으면 가까운 위치로 정렬한다. 스냅 대기 중에는 다른 애니메이션이 없으면 시작 시점에 맞춰 창을 깨운다. 픽셀 입력에는 별도 관성을 생성하지 않는다. 명령형 이동과 스크롤바 드래그는 지정 위치를 유지한다.

`src/scene/pan.rs`는 마우스 가운데 버튼을 누른 위치에서 가장 가까운 활성 스크롤 영역을 선택한다. 안쪽에서 소비하지 못한 드래그 이동량만 같은 축의 활성 부모에게 넘긴다. 마지막으로 이동한 영역에만 관성을 적용한다. 이동 없이 가운데 버튼을 눌렀다 놓으면 진행 중인 스냅을 유지한다. 최근 이동 속도와 버튼 해제 시점으로 관성 이동을 판단하고, 스냅을 지정했다면 예상 도착 위치를 정렬한다. `pagingEnabled` 또는 `snapToInterval`과 `disableIntervalMomentum`을 함께 쓴 경우 빠르게 놓아도 해제 위치에서 진행 방향의 다음 경계까지만 움직인다. Shift 같은 수식키는 드래그를 유지한다. Tab·Escape를 누르거나 창이 포커스를 잃으면 관성 없이 가장 가까운 스냅 위치에 정렬한다. `onScroll`과 Fabric 상태는 같은 경로로 갱신한다. 가운데 버튼으로 콘텐츠를 움직일 때 RN `ScrollViewEventEmitter`의 `onScrollBeginDrag`와 `onScrollEndDrag`를 보낸다. 해제 후 이동이 이어지는 경우 `onMomentumScrollBegin`과 `onMomentumScrollEnd`도 보낸다. 줄 단위 휠은 실제 이동을 소비한 영역에만 `onScrollBeginDrag`를 보내고, 연속 입력의 보간이 끝나면 속도 0과 현재 위치로 `onScrollEndDrag`를 보낸다. 별도의 터치나 관성 이벤트는 만들지 않는다. 픽셀 단위 트랙패드 입력은 이 규칙의 대상이 아니다. `animated: true` 명령과 화면 상단 자동 복귀가 끝나면 최종 `onScroll` 뒤에 `onMomentumScrollEnd`를 보낸다. 명령 이동에는 별도의 모멘텀 시작 이벤트가 없다.

데스크톱 빌드는 RN의 tvOS용 `HostPlatformViewProps` 구현에서 `focusable` 속성 파싱만 재사용한다. 마운트 ABI v24은 72바이트 `fb_batch`, 520바이트 `fb_mutation`, 64바이트 `fb_scroll`을 사용한다. 기존 입력·접근성·오버레이 필드 뒤에 SVG와 효과 데이터 위치, 테두리 패턴, 문단 선택, 세로 반경, 필터 배열 위치와 개수, `zIndex`·모달/라이브 영역 플래그·`hitSlop`·`outline`·`Image.blurRadius`·`mixBlendMode`·`TextInput` 타이포그래피·이미지 대체 URI와 요청 method/body/headers 위치, `fadeDuration`, `capInsets`, 텍스트 인라인 placeholder 위치·개수, `minimum_font_size` 필드를 넣는다. Rust에서 버전·헤더 길이를 먼저 읽고 배치 전체를 검증한다. 각 변의 실선 두께·색은 위·오른쪽·아래·왼쪽 순서다. 120바이트 측정 요청과 마운트 배치에 같은 형식의 64바이트 `fb_text_run`을 전달한다. 한 구간은 UTF-8 끝 위치, 색, 굵기, 앱 글꼴 ID, 기울기, 글자 크기, 줄 높이, 자간과 선 장식, `textShadow` 오프셋·흐림·색과 `fontVariant` 비트마스크를 담는다. `adjustsFontSizeToFit`은 `minimumFontScale`(또는 `minimumFontSize`)로 계산한 최소 글자 크기와 측정 높이를 요청에 실어 같은 문단 생성기에서 축소한다. `head`·`middle` 말줄임은 `clip`으로 표시한다. 테두리는 `overflow: hidden`일 때 자식을 안쪽 곡선에 맞춰 자른다. 마주 보는 두 변의 두께 합이 크기를 넘으면 두께에 비례해 경계를 나눈다. 2픽셀 높이에 위아래 1픽셀씩 다른 색을 칠하는 경우도 검사한다. Rust는 UTF-8 경계, 구간 순서, 끝 위치와 수치 범위를 검증한 뒤 측정과 그리기에 같은 Skia 문단 생성기를 사용한다. 가변 길이 스냅 위치는 배치 payload에 네이티브 바이트 순서의 `float` 배열로 저장한다. Rust는 위치·길이·유한성을 검사하고 정렬된 배열을 노드에 보관한다. Tab과 Shift+Tab은 마운트 트리 순서로 순환한다. `TextInput`과 포커스 가능한 `View`·`ScrollView`가 대상이며 `tabIndex={-1}`은 건너뛴다. 조합 중에는 Tab을 가로채지 않는다. 포커스를 옮길 때 안쪽부터 필요한 만큼 스크롤하고, 변경된 위치를 포커스 이벤트보다 먼저 큐에 넣는다. Enter와 Space는 포커스된 View에 `click`을 보내 RN Pressability를 통해 실행한다. 모달 안에서는 배경을 제외한다. 임의의 양수 `tabIndex` 우선순위는 제공하지 않는다.

`python3 -B test/navigation.py`는 별도 Xvfb에서 개발 모드와 AOT로 중첩 스크롤, 마지막 부분 페이지의 픽셀 경계, 가로 스냅 정렬 세 가지, 지연 마운트, 가로·세로 이동 명령, 표시기 노출과 복원, `scrollLeft`와 포커스 시점의 `scrollTop`, 버튼 포커스 테두리·활성화, 부모가 숨겨졌을 때의 `blur`와 역방향 순회를 확인한다.

설계 참고: Lynx Clay의 [NestedScrollManager](https://github.com/lynx-family/lynx/blob/efcad1ae9d18fc2f773763b7090826d943290bbb/clay/ui/component/nested_scroll/nested_scroll_manager.cc#L143)와 [FocusManager](https://github.com/lynx-family/lynx/blob/efcad1ae9d18fc2f773763b7090826d943290bbb/clay/ui/event/focus_manager.cc#L115). 관성 관련 참고 경로는 [VelocityTracker](https://github.com/lynx-family/lynx/blob/efcad1ae9d18fc2f773763b7090826d943290bbb/clay/ui/gesture/velocity_tracker.cc)와 [FlingAnimator](https://github.com/lynx-family/lynx/blob/efcad1ae9d18fc2f773763b7090826d943290bbb/clay/gfx/animation/fling_animator.cc)다. 기존 Linux 엔진은 속도 추정과 감속을 자체 구현했으며 Lynx 런타임을 포함하지 않는다. 별도 [Clay 호스트](../docs/clay.md)는 `runtime/rust/clay/`에서 공식 Lynx SDK를 로드하고 입력과 렌더링을 위임한다.

휠과 키보드 이동은 상위 뷰를 포함한 축의 반전 여부를 확인한다. 남은 휠 이동량은 화면 방향으로 돌려 놓은 뒤 부모로 넘긴다. `test/list-layouts.py`에서는 `inverted` SectionList의 위쪽 휠 입력과 고정 헤더 교체, 항목 위치로 이동한 뒤 반대 방향으로 돌아오는 과정을 확인한다. 임의 각도의 회전을 다른 휠 축으로 바꾸지는 않는다.

목록의 재활용 키는 Fabric에 전달되지 않는다. 같은 스크롤 영역에서 실행 가능한 뷰가 스크롤 축상 겹치지 않는 위치로 옮겨지고, 이전 또는 새 위치가 뷰포트 밖이면 키보드 포커스와 기존 접근성 동작 ID를 폐기한다. 안쪽뿐 아니라 바깥 스크롤 영역에서도 이동을 검사한다. 스크롤이나 레이블만 바뀌었거나 행의 이동량이 전체 콘텐츠 길이의 증감과 일치하면 해당 영역에서 포커스를 유지한다. 전체 길이가 그대로여도 앞 요소의 크기 변화가 같은 순서·간격의 이웃에 전달돼 해당 행이나 조상을 그만큼 옮긴 경우에는 일반 폼의 재배치로 본다. 재활용으로 판정한 `TextInput`은 기존 본문을 지우지 않고 조합·선택·실행 취소 상태를 초기화한다. 따라서 앱이 같은 비제어 입력칸을 재사용하면 앞 행에 입력한 내용이 그대로 보일 수 있다. 포커스 폐기는 항목별 본문 저장이나 분리를 보장하지 않는다. 모달에서 돌아올 때는 저장한 동작 ID가 유효한 경우에만 포커스를 복원한다. `test/list-focus.py`는 FlashList에서 0→5000→8000→2000번으로 이동하며 기존 Enter·Space·문자 입력·AT-SPI 요청의 차단과 새 포커스의 동작을 확인한다. `test/list-menu.py`는 열려 있던 메뉴의 이전 AT-SPI 요청을 거부하고 새 행에 취소 콜백을 보내지 않는지 검사한다. 재배치 뒤 입력칸이 화면 밖으로 밀려나면 다음 실행 취소·커서 이동·입력 때 스크롤해 다시 보여 준다. 같은 자리의 데이터 교체나 폼 재배치와 동일한 기하 변화는 구분하지 못하고, 화면 밖에서 같은 항목이 크게 이동해도 동작 ID를 폐기할 수 있다.

`test/keyboard-scroll.py`는 중첩 `ScrollView`에서 포커스된 요소부터 부모 방향으로 스크롤할 수 있는 영역을 찾는지 확인한다. 방향키는 40 논리 단위, Page Up·Down은 세로 뷰포트의 7/8(최소 40), Home·End는 세로 시작과 끝으로 이동한다. 스냅이 있으면 방향키와 페이지 키는 이웃한 지점으로 간다. 반복 입력은 직전 목표에 누적하며 `onScroll` 뒤 `onMomentumScrollEnd`를 보낸다. 드래그 시작 이벤트는 만들지 않는다. 포커스가 없거나 입력란을 편집하는 동안에는 포인터 위치를 대신 사용하지 않는다.

`test/pull-refresh.py`는 세로 스크롤의 맨 위에서 시작한 가운데 버튼 드래그를 검사한다. `PullToRefreshView`는 콘텐츠 크기 및 앵커 계산에서 제외한다. 놓을 때 72 논리 단위 이상이면 컴포넌트 이벤트 10을 보낸다. 창은 `refreshing` 속성과 `setNativeRefreshing` 명령으로 진행 표시를 동기화한다. 단축키 취소, 짧은 콘텐츠, 제거·재부착, 요청 거절 후 재시도, `tintColor`와 `progressViewOffset`을 확인한다. 50만큼 당긴 뒤 반대로 80만큼 끌면 30만 스크롤에 사용한다. 일반 스크롤로 전환한 뒤 앱이 컨트롤을 제거해도 스크롤 가능한 영역의 드래그는 계속된다. iOS 제목과 실제 터치 입력은 다루지 않는다.

## Reanimated와 Fabric 레이아웃 애니메이션

`ReanimatedModule`을 설치할 때 `DesktopPreferences`에서 `enable-animations`의 반전 값을 읽어 `ReanimatedModuleProxy`에 넘긴다. 설정을 읽지 못하면 동작을 줄이지 않는다. `test/reduced-motion.py`는 임시 GSettings에서 두 시작 값을 각각 설정하고 실행 중에 반전한다. RN `AccessibilityInfo`의 실시간 값과 Reanimated `useReducedMotion()`의 초기 값을 구분해 확인하고, `withTiming`의 기본값과 `System`·`Always`·`Never`의 중간 위치, 최종 위치와 완료 콜백을 검사한다.

일반 앱의 Reanimated 프레임 큐가 비어 있다가 요청을 받으면 Bun 루프를 깨운다. 창의 다음 redraw에서 JS 소유 스레드가 Hermes UI 스레드에 콜백과 `performOperations` 실행을 요청하고, 완료 후 Fabric 변경을 마운트한다. 새 요청이 없으면 프레임을 반복하지 않는다. `useFrameCallback`이 UI를 변경하지 않은 경우에도 Fabric 마운트 보고는 유지하되, 첫 마운트 이후 변이가 없는 트랜잭션은 Rust로 보내지 않는다. `test/animated-live.py`는 전용 프레임 실험을 사용하지 않고 버튼 입력, 위치 이동, 너비의 스프링 진동, 유휴 상태와 이동 중 종료를 검사한다. 이 경로는 JS 스레드가 차단된 동안의 연속 실행을 보장하지 않는다.

창을 닫으면 실행 중인 UI 작업을 마친 후 RN 콜백 큐가 비어 있는지 확인한다. 콜백이 남았으면 Bun 루프로 돌아가 처리한 뒤 Hermes를 종료한다. Hermes의 비동기 정리 스레드에서 JSC 객체나 심벌의 마지막 참조를 놓을 때는 `JSValueUnprotect`를 직접 호출하지 않는다. `engine/jsc-releases.h`에 저장하고 Bun 소유 스레드를 깨워 처리한다. CMake는 설치한 RN과 Reanimated의 소스 해시를 검사한 뒤 빌드용 사본에만 이 변경과 표면 정리를 적용한다. 표면이 멈추면 콜백 처리 직후 Bun 1.5.0 내부 함수 `Bun__zeroStackBelow()`를 호출한다. 반환된 네이티브 프레임에 남은 포인터를 JSC가 살아 있는 참조로 오인하지 않도록 스택의 일부를 지운다. Bun을 교체할 때는 이 심벌과 동작을 다시 확인해야 한다. UI 런타임을 수집한 뒤 JS 스레드에서 지연된 보호 해제를 처리하고 `Bun.gc(true)`가 끝나면 Fabric 이벤트 발신자 잔여 수를 검사한다. `test/worklet-shutdown.py`는 Reanimated를 사용한 앱과 Worklets만 사용한 앱에서 Fabric 노드를 캡처한 콜백의 `scheduleOnUI` → `scheduleOnRN` → `runOnUISync` 왕복을 확인한다. AOT에서는 콜백을 Hermes 전역에 남겨 둔 경우도 검사한다. UI 런타임 종료 중에도 JSC 소유 상태를 유지하고 JS 큐를 닫은 후에만 `RNRuntimeStatus`를 종료한다. 같은 VM의 표면 재시작에서는 Hermes를 종료하지 않으므로 앱 전역에서 보존한 참조까지 회수하지는 않는다. 끝나지 않는 작업이나 별도의 사용자 런타임 종료도 보장하지 않는다.

`useAnimatedScrollHandler`는 `onScroll` 외에도 드래그와 관성 이동의 시작·종료를 구독할 수 있다. JS 소유 스레드가 마운트 잠금을 푼 뒤 Hermes UI 스레드에서 해당 태그의 구독을 확인하고 RN `ScrollEvent` 또는 `ScrollEndDragEvent`를 JSI 값으로 변환한다. `scrollEventThrottle`로 일반 JS 이벤트를 제한한 동안에도 Worklet에는 중간 위치를 보낸다. `test/animated-scroll.py`는 세로 스크롤 위치와 Worklet이 옮긴 표시의 위치, 콜백 제거 후 같은 뷰에서의 이동과 새 스크롤 뷰로 교체한 뒤의 재구독을 확인한다.

`desktop-layout.h`는 RN 0.89.1의 `LayoutAnimationDriver`를 `UIManager`와 각 표면의 `MountingCoordinator`에 연결한다. JS 소유 스레드에서 새 커밋이나 창의 프레임 요청을 받아 마운트한다. 설정만 예약한 상태에서는 프레임을 요청하지 않는다. 종료 시 예약을 지우고 지연된 삭제를 적용한 다음 표면을 해제한다. 완료 콜백은 같은 표면 세대에서만 실행한다. `FB_FRAME_PROBE`의 `Motion`·`Slide` 실험은 별도의 프레임 경로로 동작하며 이 드라이버를 쓰지 않는다.

지원하는 곡선은 `linear`, `easeIn`, `easeOut`, `easeInEaseOut`, `spring`이고 생성·삭제 속성은 `opacity`, `scaleX`, `scaleY`, `scaleXY`다. 시간과 지연은 각각 0~3,600,000ms다. 각 프레임의 이동 좌표는 RN `roundToPixel`로 현재 화면의 픽셀에 맞춘다. 고정 너비를 유지하면서 이동할 때 두 끝의 반올림 오차로 1픽셀이 늘어나는 것을 막는다. 스프링으로 너비나 높이가 음수가 된 프레임만 해당 크기를 0으로 제한한다. CMake는 RN의 `animations/utils.cpp` 해시를 확인하고 지연 시간이 진행률에 포함되지 않도록 빌드용 사본에서 계산식을 바꾼다. `test/layout-animation.py`는 공개 API와 Fabric 직접 호출을 구분해 검사한다. RN JS가 자체 등록하는 `duration + 17ms` 타이머는 지연을 반영하지 않으며, 네이티브 완료 증거로 사용하지 않는다.

## 문단과 벡터 그래픽

빌드할 때 RN 0.89.1 C++ `TextLayoutManager.h`의 해시를 대조하고 Linux 전용 사본에 `measureLines` 선언을 추가한다. Skia의 UTF-16 줄 끝을 UTF-8 바이트 경계로 변환하고, 40바이트 `fb_text_line` 배열을 동기 콜백으로 넘긴다. 줄 수는 최대 65,536개다. Fabric이 기준선과 `onTextLayout`을 처리한다. `SelectableParagraph`는 같은 문단 객체로 선택 영역과 글자를 그린다. 선택 영역은 다른 화면으로 이동하거나 입력 대상에서 제외되면 지운다.

`desktop-effects.h`는 최대 32개 그림자, 16개 배경 그라디언트와 레이어당 64개 색상·전환 지점을 리틀 엔디언으로 직렬화한다. `src/scene/effects.rs`에서 그리기 전에 길이와 값을 검증한다. 바깥 그림자, 배경색, 배경 그라디언트, 안쪽 그림자 순서로 그린다. 손상 영역에는 변환한 바깥 그림자의 위치와 번짐을 포함한다. `boxShadow`의 흐림 반경 상한은 1,024 논리 단위이며 표준편차는 반경의 절반이다.

`desktop-background.h`는 테두리를 제외한 영역에서 레이어마다 크기와 위치, 반복 간격을 계산한다. `src/scene/effects/tiles.rs`는 단일 타일을 직접 그리거나 Skia의 반복 셰이더를 쓴다. `test/renderer.py`는 변환한 그림자와 그라디언트의 제거·복원, 창 너비에 따른 타일 크기 변화를 비교한다. 색 없이 시작하거나 끝나는 전환 지점과 연속된 전환 지점은 해당 그라디언트를 무효화한다. 그림자·배경 수가 상한을 넘으면 해당 뷰의 그 종류만, 색상 지점 수가 상한을 넘으면 해당 레이어만 건너뛰고 프로세스에서 한 번 경고한다.

RN 0.89.1의 C++ `SharedColor`는 지정하지 않은 색과 투명한 검정 모두 값이 0이다. CMake가 원본 해시를 검사한 뒤 데스크톱 전용 `Color.h`에 색 지정 여부를 추가하고, 같은 경로에 `Color.cpp`를 복사한다. 엔진·Fabric·Reanimated는 같은 헤더를 쓰고 Rust로 넘기는 색은 기존 `0xRRGGBBAA`다. 앱과 설치된 RN 파일은 바꾸지 않는다.

`desktop-svg.h`는 `react-native-svg`의 루트와 도형을 Fabric에 등록한다. `src/scene/svg.rs`는 길이와 단위·변환·경로를 검증하고 루트의 `viewBox` 아래에서 그린다. 경로당 256KiB, 대시 배열당 128개까지 받는다. 지원하지 않는 브러시는 검게 채우지 않고 건너뛴다. `src/scene/filter.rs`는 20바이트 `fb_filter`를 최대 32개까지 연결한다. 필터의 입력은 뷰에 맞춰 자르며 `dropShadow`의 출력은 부모의 클립까지 허용한다. 부분 갱신이 둥근 외곽·필터·SVG와 겹치면 해당 도형 전체를 다시 그린다.

## 앱 글꼴

`src/scene/fonts.rs`는 번들에 포함된 최대 128개 글꼴을 내부 별칭으로 등록하고, C++에서는 숫자 ID만 전달한다. Skia의 동일한 `Text` 스타일로 측정하고 그린다. `test/fonts.py`는 Liberation Mono TTF의 굵기·기울기와 Nimbus Mono PS OTF의 가족명·PostScript 이름·파일명으로 그린 픽셀을 검사한다. `/usr/share/fonts/liberation`과 `/usr/share/fonts/gsfonts`가 필요하다. 개발 중 `assets/fonts/`의 OTF를 교체·삭제·복원하면 각각 새 호스트로 바뀌는지 확인한다. TTC·WOFF·가변 굵기 축과 임의의 글꼴 설정 파일은 지원하지 않는다.

## 로컬 이미지

Metro가 준비한 `assets` 아래의 PNG·JPEG·정적 WebP·정적 GIF 파일을 디코드한다. GIF87a·GIF89a는 `gif` 크레이트로 캔버스 안에 한 프레임만 있는지, 픽셀 수와 색상 인덱스가 맞고 파일이 정상적으로 끝나는지 확인한 뒤 Skia로 그린다. 검사 중 색상 인덱스에 최대 16MiB를 사용하고 그리기 전에 해제한다. 고정된 Skia 0.159.0의 WebP 포함 사전 빌드를 사용하려고 `webp`와 함께 `svg`·`vulkan`·`ganesh`를 켰다. 이 이미지 디코더는 SVG 파일을 읽지 않는다. 정규화한 경로, 확장자와 시그니처, 최대 16MiB와 가로·세로 각각 4096픽셀 제한을 적용한다. `Image.getSize`는 잘못된 파일을 거절한다. `data:image/png;base64,`·`data:image/jpeg;base64,`·`data:image/webp;base64,`·`data:image/gif;base64,`도 같은 시그니처 및 해상도 검사를 거친다. 표준 Base64 패딩은 생략할 수 있지만 공백과 퍼센트 인코딩은 허용하지 않는다. 전송 한도는 Base64 변환 전의 이미지 크기와 별개로 URI 문자열과 다른 마운트 데이터를 합쳐 배치당 16MiB다. 같은 배치의 동일한 URI는 한 번만 전송한다. 남은 공간보다 큰 URI는 해당 이미지만 표시하지 않는다. 원격 전송은 이 배치에 본문 대신 URI만 담는다.

C++은 `fb_batch`에 이미지 생성·소스 변경 순서대로 8바이트 `fb_image_result`를 받을 버퍼를 제공한다. 소스가 그대로인 갱신은 `keep_image`를 설정해 URI를 다시 보내지 않는다. 같은 배치의 다른 이미지가 전송 한도를 소진하더라도 표시 중인 래스터는 유지한다. Rust는 개수와 포인터를 검사한다. 창 스레드는 트리를 반영한 뒤 실제 래스터 크기를 응답한다. 원본 포인터는 창 스레드로 넘기지 않는다. C++은 응답을 받은 뒤 현재 소스에 RN `ImageEventEmitter`의 `onLoadStart` → `onLoad` 또는 `onError` → `onLoadEnd`를 보낸다. 동기 디코드이므로 `onLoadStart`는 작업을 시작하는 시점의 알림은 아니다. 소스가 변하지 않은 스타일 갱신이나 소스 제거에는 이벤트를 다시 보내지 않는다.

마운트 시 같은 URI의 래스터를 재사용한다. `src/scene/image_cache.rs`는 표면별로 래스터 바이트와 URI 길이를 합산해 32MiB·128개 한도 내에서 가장 오래 사용하지 않은 항목부터 비운다. 단일 항목이 예산보다 크면 표시만 한다. 트리가 비거나 창이 가려지면 캐시 참조를 놓는다. Linux GIO의 `low-memory-warning`과 winit 메모리 경고를 받으면 창 스레드에서 이미지와 문단 캐시를 비운다. 이 한도는 화면에 남은 노드의 참조, 디코드 중 임시 버퍼, 별도 `Image.getSize` 호출까지 제한하지 않는다.

`test/images.py`는 개발·AOT·캐시 실행에서 PNG·JPEG·정적 GIF와 손실·무손실·알파·`@2x` WebP의 실제 크기와 RGB를 비교한다. 애니메이션과 크기 초과 WebP·GIF, 프레임 헤더나 픽셀 데이터가 잘린 GIF, 너비가 0이거나 종료 표시 뒤에 데이터가 붙은 GIF, PNG를 `.jpg`로 위장한 파일을 거절하는지 확인한다. 2:1 줄무늬를 정사각형에 그려 `cover`, `contain`, `stretch`, `center`, `repeat`를 구분하고 틴트 및 둥근 클립을 검사한다. `only@2x.png` 하나만 있을 때 80×40 원본을 `center`로 그려 40×20 논리 크기도 확인한다.

## 원격 이미지와 화면 갱신

`src/window/downloads.rs`는 Tokio 작업자 2개로 최대 4개 URI를 동시에 요청한다. HTTPS GET과 명시적으로 허용한 루프백 HTTP 포트만 쓴다. 프록시·리디렉션 없이 15초 제한, 상태 200, MIME·시그니처·크기 검사를 적용한다. 같은 URI의 `Image.getSize`와 화면 요청은 전송을 공유한다. 마지막 사용자가 사라지면 작업을 취소한다. DNS 조회와 이미 시작한 동기 디코드는 즉시 정지하지 않을 수 있다. 종료 시 런타임 합류를 1초까지 기다리며, 남은 블로킹 작업은 그 뒤에도 끝날 수 있다.

마운트 응답 `(-2,-2)`는 비동기 처리 중이라는 뜻이다. 40바이트 `fb_image_ready`에 표면 epoch·태그·세대·소스 변경 트랜잭션을 담는다. 태그 0은 크기 조회용으로 중복 사용하지 않는 요청 번호를 쓴다. JS 소유 스레드에서만 완료 이벤트와 Promise를 처리한다. `test/remote-images.py`는 실제 루프백 HTTP 서버에서 중복 제거, 잘못된 응답, 교체·삭제 시 소켓 취소, 종료 시 미완료 조회, RGB와 명시적 허용이 없는 HTTP 차단을 확인한다. 별도 D-Bus에서 `LowMemoryWarning`을 보내고, 경고 전의 크기 조회는 캐시를 쓰지만 경고 후에는 다시 요청하는지, 이미 표시한 픽셀은 유지되는지 검사한다. 실제 시스템의 메모리를 소진하지 않는다. 외부 HTTPS 검사는 기본 테스트와 분리했다. 공개 PNG의 크기·픽셀과 PNG로 잘못 표시된 ICO 거부를 확인했으며 인증서 오류는 검증하지 않았다.

`src/scene/damage.rs`는 이전과 현재의 변환된 하위 트리 경계, 스크롤·포커스·이미지·표시기 상태를 비교한다. 하나의 물리 사각형으로 합쳐 Skia를 클립하고 버퍼 나이가 1이면 해당 부분만 복사한다. 최초 프레임, 크기·배율 변경, 오버레이, Vulkan의 반투명 영역 등은 전체를 다시 그린다. `softbuffer`가 실제 합성기에 넘기는 영역은 백엔드에 따라 더 클 수 있다.

`src/window/vulkan.rs`는 Ganesh 오프스크린 표면에서 그린 뒤 동기식으로 CPU 버퍼에 다시 읽는다. 직접 스왑체인에 표시하지 않는다. 소프트웨어 드라이버의 셰이더 JIT와 Bun AOT의 MDWE가 충돌하므로 실행 권한 정책을 바꾸지 않고 AOT에서는 로더를 열기 전에 CPU로 전환한다. `test/renderer.py`는 백엔드별로 전체·부분 렌더 RGB를 대조하며, 소프트웨어 Vulkan 실행은 실제 GPU 가속 또는 프레임 성능의 증거가 아니다.

## 마우스 호버와 커서

winit 좌표를 논리 단위로 바꾸고 장면의 히트 테스트 결과를 이동·표시 시점에 다시 확인한다. RN `TouchEventEmitter`에 마우스 이동과 루트 이탈을 보내면 `PointerEventsProcessor`가 경로 차이로 enter·leave를 결정한다. `shouldPressibilityUseW3CPointerEventsForHover`를 켜서 Pressable도 같은 경로를 사용한다. 종료 후 큐를 비우고 포인터 추적기를 해제한 다음 잔여 emitter를 센다. 커서는 자식에서 부모 방향으로 찾고 편집 가능한 입력란은 기본적으로 텍스트 커서를 쓴다. 왼쪽 버튼의 down·up·cancel은 `PointerEventsProcessor`를 통과하며 명시적 `setPointerCapture`가 있으면 RN이 이벤트 대상을 바꾼다. RN 0.89.1의 `PointerEventsProcessor`는 특정 ShadowNode 복제본을 약하게 참조하므로 재렌더링과 GC가 겹치면 캡처가 풀릴 수 있다. `pointer-capture.patch`는 해시를 확인한 빌드용 사본에만 적용한다. 캡처 중에는 노드를 유지하고 마운트마다 같은 패밀리의 최신 노드로 교체하며, 트리에서 사라진 대상은 버린다. `test/pointer.py`는 캡처 도중 불투명도를 바꾸고 `Bun.gc(true)`를 실행한 뒤, 버튼을 놓을 때 이벤트의 대상·좌표와 캡처 해제를 확인한다. 포커스 상실·크기 변경·창 이탈은 취소한다. URL 커서와 실제 화면 전역 좌표는 제공하지 않는다. 누른 자식이 사라지면 `fb_input` 단계 12로 JS 스레드에 알린다. 이 신호와 대상 세대가 만료된 버튼 해제·취소는 RN 이벤트 큐를 거쳐 앞선 입력 다음에 처리한다. 아직 마운트된 캡처 대상에는 `pointercancel`을 보내고 추적 상태를 지운다. 취소 콜백이 같은 포인터를 다시 캡처하려 해도 버튼이 이미 해제된 상태라 거부한다. 이미 제거된 대상에는 이벤트를 보낼 수 없다. 빈 영역에서 놓을 때 원래 대상에 `pointerup`을 보내기 직전 RN이 `pointerenter`를 보낼 수 있다. 누른 대상과 무관한 곳에서 놓으면 터치 경로는 `touchEnd` 대신 `touchCancel`을 보낸다.

`test/pointer.py`는 Xvfb와 XTest, libXfixes의 커서 이름을 사용한다. 기본·손·텍스트 커서, 버튼 아래 자식 사이 이동, 정지 상태에서의 스타일 변경·스크롤, 창 밖 이탈과 재진입, 호버 대상이 사라진 뒤 부모의 `onHoverOut`, Shift와 왼쪽 버튼 상태, 자식 제거 후 부모의 캡처 취소와 다음 클릭, 마우스를 올린 채 닫기를 검사한다. 마우스 ID는 RN iOS와 같은 0이다. 56바이트 `fb_input`의 마지막 4바이트에 수정자와 왼쪽 버튼 상태를 담는다. 포인터가 직접 가리킨 ScrollView의 좌표는 콘텐츠가 아니라 뷰포트 기준이다.

`desktop-gestures.h`는 `RNGestureHandlerModule`과 Fabric 감지기를 등록한다. 누른 대상과 조상, 스크롤 위치, 시간과 이동을 JS 소유 스레드에서 처리한다. 포인터 단계 13은 캡처한 포인터의 이동을 인식기에 전달하며 별도 RN `pointermove`를 추가하지 않는다. 처음 모듈을 요청했을 때 이미 트리가 있으면 `MountingCoordinator`의 기준 리비전에서 마운트된 조상 정보를 가져온다. `test/gestures.py`는 `react-native-gesture-handler@3.5.1`의 지연 로딩, Tap·Pan·LongPress JS 콜백, 구형 `TapGestureHandler`의 단일·이중 탭 대기, 경쟁 인식기 비활성화와 포커스 상실을 확인한다. LongPress는 기본 500ms, 이동 한도 10이며 정지 상태에서도 프레임 요청으로 시간을 확인한다. 누른 자식이 사라지면 진행 중인 Pan은 취소하며 다음 드래그는 독립적으로 처리한다. 이동 거리 제한은 창 좌표 기준이다. 다른 인식기(`NativeViewGestureHandler` 포함), 확장 `hitSlop`, 복수 포인터, Native Animated 이벤트 등은 등록 중 예외가 날 수 있다.

`test/gesture-worklets.py`는 Worklets 플러그인으로 변환한 `Gesture` 빌더와 v3 훅을 일반 개발·AOT 창에서 실행한다. 인식기는 감지기 태그와 설정에 따라 v2의 평면 이벤트 또는 v3의 `handlerData`를 Reanimated에 전달한다. JSI 값은 대상 런타임에서 생성한다. Pan의 터치 Worklet은 `_setGestureStateSync`를 통해 현재 핸들러의 상태 변경을 콜백당 최대 8개 요청할 수 있다. UI 콜백이 반환되면 JS 소유 스레드가 다음 판정 전에 적용한다. 다른 핸들러 조작, 타이머에서의 수동 활성화, 일반 JS의 상태 관리자, `Gesture.Manual()`은 지원하지 않는다. 이벤트 Worklet에서 처리하지 않은 JS 예외가 발생하면 이벤트 이름만 기록하고 해당 콜백의 상태 요청을 버린다. 추적 중인 인식기는 활성화 전이면 실패, 활성화 뒤면 취소한다. `onBegin` 실패 직후 대기 중이던 터치 시작이나 `onStart` 실패 직후의 첫 이동은 보내지 않는다. 이미 변경한 `SharedValue`는 되돌리지 않는다. `test/animated-scroll.py`는 `onScroll`에서 예외를 던진 다음 위치 갱신이 다시 전달되는지 검사한다. 이 처리는 프레임 콜백이나 `performOperations` 내부의 오류를 포함하지 않는다.

`test/discrete-errors.py`는 v3 Tap과 LongPress의 시작·터치·활성화 콜백에서 예외를 발생시킨다. 누르는 즉시 활성화되는 LongPress도 터치 시작이 성공한 뒤 활성화하며, 타이머가 만료되면 이동·해제보다 활성화 콜백을 먼저 처리한다. Tap의 활성화 콜백이 실패하면 대기 중이던 성공 종료를 취소로 바꾼다. 각 경우의 이벤트 순서와 같은 감지기의 다음 정상 입력을 확인한다.

같은 깊이의 두 Pan이 동시에 움직이면 먼저 등록한 인식기의 이벤트를 다음 Pan의 이동·해제 판단보다 먼저 처리한다. 마지막 버튼을 놓을 때 `numberOfTouches`는 0이지만 `allTouches`와 `changedTouches`에는 놓은 포인터가 포함된다. 놓기 전에 인식이 끝나면 남은 터치의 취소를 먼저 보낸다. 활성화 전의 수동 `end()`는 `onEnd` 없이 `onFinalize`에 성공을 전달한다.

v3가 `enabled` 같은 `SharedValue` 설정을 바꾸면 확인된 Hermes UI 런타임에서 값만 복사해 JS 소유 큐에 보낸다. 삭제되었거나 전체 설정을 교체한 핸들러에는 이전 큐의 값을 적용하지 않는다. `hitSlop`이 `undefined`이면 이전 값을 유지하고 `null`이면 지운다. 웹용 `activeCursor`는 적용하지 않는다. 소유 큐에는 설정과 플러시를 별도 요청으로 최대 1,024개까지 넣는다. 소유 스레드에서 설정을 거부하면 기존 설정을 유지하고 경고한다. 반면 큐 한도 초과나 직렬화할 수 없는 값은 UI 런타임에서 예외를 던진다. 이벤트 처리 밖에서 이 예외를 잡지 않으면 호스트가 종료될 수 있다. `test/gesture-worklets.py`는 이동 중 비활성화와 재활성화, 동시 Pan 순서, 잘못된 태그·요청 한도 초과·사용자 예외 뒤 복구, 다른 Worklet 런타임의 설정 요청 거절을 검사한다.

`test/gesture-boundary.py`는 스크롤과 배율을 적용한 뷰 안에 모달을 연다. 모달부터는 배경의 변환과 인식기를 제외한다. v3 감지기의 직접 자식이 하나이면 해당 자식의 현재 변환과 크기로 좌표와 이탈 여부를 계산한다. Pan 이동량은 창 기준이다.

## 모달과 파일 연동

`Alert.alert()`는 RN `AlertManager.alertWithArgs`를 호출한다. `desktop-alerts.h`가 요청 시점의 앱 테마나 명시한 `userInterfaceStyle`을 고르고 JS 스레드에서 원래 버튼 키와 콜백을 보관한다. `fb_show_alert`는 마운트 ABI와 별개인 v1 바이트열을 전달한다. 버전·테마·버튼 수, 제목·본문, 버튼별 역할 비트와 레이블 순서다. 정수와 문자열 길이는 리틀엔디언 u32이고 문자열은 UTF-8이다. 제목은 4096바이트, 본문은 16384바이트, 버튼은 32개에 레이블당 1024바이트로 제한한다. 전체 요청은 최대 64KiB, 응답 대기는 `ActionSheetIOS`와 합쳐 8개다. 입력 프롬프트, 잘못된 값과 한도 초과는 JS 오류로 알린다.

`ActionSheetManager`는 같은 대기열에 v2 선택 목록을 넣는다. 버튼은 취소(1)·파괴적 동작(2)·비활성(8) 비트를 사용한다. 파괴적 동작은 여러 개 지정할 수 있고 취소보다 우선한다. 비활성 버튼은 선택할 수 없으며 모든 항목이 비활성이면 요청을 거절한다. Tab·방향키·Home·End는 컨텍스트 메뉴와 같은 순회 규칙을 쓴다. `Alert` 콜백에는 기존 문자열 키를, 선택 목록에는 원래 숫자 인덱스를 보낸다.

`dismissActionSheet()`는 대기열 맨 앞이 선택 목록일 때만 동작한다. 창으로 전송하기 전에는 바로 지우고, 전송한 뒤에는 `fb_dismiss_sheet`로 세대와 요청 번호를 보낸다. 창에서 같은 목록을 닫고 `fb_alert_response`의 `UINT32_MAX`로 확인하면 JS 스레드가 콜백을 실행하지 않고 요청을 폐기한다. 먼저 큐에 들어온 사용자 선택이 있으면 그 응답만 처리한다. `anchor`와 사용자 지정 버튼 색상은 무시한다. 시스템 공유 요청은 내용을 기록하거나 전달하지 않고 실패 콜백으로 돌려준다.

`src/scene/alert`는 맨 앞 요청만 그리고 배경 입력·파일 드롭·접근성 동작을 막는다. 첫 화면을 제출한 뒤부터 선택을 받는다. 마우스로 응답한 뒤 350ms 안에 같은 위치에서 5 논리 단위 이내로 다시 누르면 다음 대화상자를 실행하지 않는다. 창을 줄이면 선택한 버튼을 먼저 드러낸다. 본문과 버튼 목록은 따로 스크롤할 수 있다. 스크롤로 가려진 버튼에 Enter·Space 또는 접근성 Click을 보내면 먼저 버튼을 드러내고 다음 입력에 실행한다.

`fb_alert_response`는 세대·요청 번호·선택 인덱스 또는 닫기 확인만 JS 큐로 돌려준다. 사용자 선택이 대기열 맨 앞과 일치하면 콜백을 꺼낸 뒤 한 번 호출한다. 재시작과 종료 시 미응답 요청은 콜백 없이 폐기한다. `test/alerts.py`는 AT-SPI 제목·본문·포커스·스크롤, 마우스와 키보드, 작은 창과 입력칸 복귀, 연속 요청과 재진입, 독립 실행 AOT의 F5 재시작을 검사한다. `test/alert-long.py`는 첫 마운트 전 요청, 긴 본문과 32개 버튼의 휠·페이지 이동을 검사한다. `test/sheets.py`는 선택 목록의 비활성·취소 항목, 원래 인덱스, 높이 36~100px 창의 선택과 스크롤 표시, 잘린 항목의 첫 클릭 시 위치 조정과 연속 클릭 차단, `Alert`와 섞인 대기열, 재시작, 공유 요청 거절을 검사한다. 실제 스크린 리더나 별도 OS 대화상자는 검증 대상이 아니다.

`Display::window_menu`는 Alt만 누른 상태의 Space를 입력 처리보다 먼저 받아, Alt를 먼저 떼더라도 같은 키에서 나온 자동 반복을 버린다. Wayland용 winit 빌드는 이 키를 실제로 누른 이벤트에만 창 ID, `wl_seat`와 일련번호를 붙인다. 해당 창의 키보드 포커스와 seat가 유효할 때 `xdg_toplevel.show_window_menu`를 요청한다. 마우스 버튼 일련번호나 뒤에 도착한 키의 일련번호를 쓰지 않는다. 조합 중이거나 RN 모달·대화상자·컨텍스트 메뉴, 포인터 캡처, 패닝, 스크롤바 드래그가 활성화된 경우에는 요청하지 않는다. X11에서는 호스트가 메뉴를 열지 않는다. 창 장식에서 여는 메뉴는 winit의 기존 경로를 유지한다.

`desktop-overlays.h`와 `src/scene/overlay.rs`는 `ModalHostView`를 창 크기로 배치하고 최상위 모달의 입력·포커스를 분리한다. `test/overlays.py`에서 RN `Modal`과 `react-native-context-menu-view`의 표시·취소·실행, `onDismiss`, 첫 Tab 대상 자동 포커스와 포커스 복귀, 긴 메뉴의 키보드·휠 탐색과 창 비활성화 시 취소를 확인한다. 별도 OS 창이나 시스템 메뉴가 아니다.

`test/menu-path.py`는 같은 팝업에서 하위 목록을 탐색하고 원래 인덱스 경로로 마지막 항목만 실행하는지 확인한다. 창이 낮으면 뒤로 버튼을 항목 옆에 둔다. 긴 목록에서 화면 밖 항목에 AT-SPI 클릭을 보내면 먼저 해당 행을 보여 주고, 보이는 행을 다시 클릭해야 실행한다. 단계가 바뀔 때마다 접근성 ID를 새로 발급한다. 단계 전환 직후 350ms 안에 5포인트 이내에서 반복한 클릭은 다음 항목을 실행하지 않는다.

ABI 23의 메뉴 레코드는 부모부터 기록한다. 플래그의 하위 2비트는 비활성·파괴적 동작, 나머지는 직계 자식 수다. 전체 128개, 깊이 4, 제목당 UTF-8 4096바이트로 제한한다. `fb_dispatch_component`의 선택(4)은 마지막 인덱스와 별도로 네이티브 바이트 순서의 마운트 번호 8바이트와 상위 인덱스 0~3바이트를 전달한다. JS 스레드가 현재 세대와 트리 경로를 확인한다. 레이아웃만 변했다면 대기 중이던 선택을 전달하고, 메뉴 내용이나 활성 상태가 바뀌었다면 폐기한다. 취소(5)에는 추가 데이터가 없다.

`test/drop.py`의 Xlib 송신자는 Xdnd 선택을 실제로 전달한다. winit이 해석한 로컬 일반 파일만 대상으로 하며 128개, 인코딩한 URI 합계 1MiB까지 받는다. 드롭 대상은 창 좌표를 역변환해 찾는다. X11 포인터 조회와 파일 메타데이터 검사는 창 스레드에서 동기 처리한다.

`desktop-picker.c`는 전용 GLib 컨텍스트에서 부모 창을 지정해 XDG `FileChooser.OpenFile`을 호출한다. X11에서는 창 ID를 쓴다. 핸들을 받기 전부터 `Response`를 구독하고 사용자 응답은 비동기로 처리한다. JS 객체는 `DesktopPicker`의 소유 스레드에만 둔다. 한 번에 한 요청만 허용하고 종료 시 `Request.Close`를 보낸 뒤 작업자를 합류시킨다. MIME은 파일명 추정치다. `react-native-document-picker@9.3.1`의 iOS용 `pickDirectory()`가 보내는 단일 `public.folder` 요청은 `directory=true`로 열고, 로컬 디렉터리 하나인지 확인한 뒤 URI만 전달한다. 폴더 내용은 열거하지 않는다. 일반 파일 요청에서는 폴더를 거부한다. 복수 폴더 선택은 지원하지 않는다.

Wayland에서는 첫 요청 때 창 스레드가 전용 이벤트 큐와 레지스트리를 만든다. 레지스트리는 창마다 하나만 유지하고 `zxdg_exporter_v2`로 내보낸 부모 핸들은 요청마다 새로 받는다. winit이 읽은 이벤트만 처리하고 창 스레드에서 응답을 기다리지 않는다. 작업자는 최대 500ms 동안 핸들을 기다린다. 핸들은 공백을 제외한 인쇄 가능한 ASCII 1~255바이트만 받는다. 핸들이 없거나 이 범위를 벗어나면 `PICKER_UNAVAILABLE`로 거절한다. 요청이 끝나면 같은 요청 번호의 내보내기만 해제한다. 포털에 전달한 뒤 실제로 부모 관계를 설정하는 쪽은 포털 백엔드다.

`@react-native-documents/picker@12.1.0`도 `RNDocumentPicker`를 사용한다. 두 버전의 공개 `pick()`이 넘기는 옵션 중 `allowVirtualFiles`의 유무로 파일 응답 형식을 구분한다. v12의 폴더 요청은 전용 `pickDirectory()`로 들어온다. v12 파일 응답의 `nativeType`은 알려진 MIME에 대응하는 UTI이고, 매핑이 없으면 `null`이다. 일반 `pick()`은 명시한 `open` 모드만 받는다. 가상 파일, 장기 접근, 자동 복사는 지원하지 않는다. 포털에서 폴더를 선택해도 샌드박스 접근권을 발급하지 않는다.

v12 `saveDocuments()`의 iOS 경로는 `writeDocuments()`를 호출한다. `copy: true`와 `sourceUris` 한 개를 직접 지정해야 한다. 작업자는 16MiB 이하의 일반 파일을 확인하고 XDG `SaveFile`에 원본 이름만 제안한다. 선택한 디렉터리에서 권한 0600으로 이름 없는 파일을 만들고 쓰기·`fsync`·닫기를 마친 뒤 `linkat`으로 새 이름을 붙인다. 원본과 대상 디렉터리를 다시 확인하고, 기존 파일이나 링크는 교체하지 않는다. `openat2`의 `RESOLVE_NO_SYMLINKS`, `/proc/self/fd`, `O_TMPFILE`, `AT_EMPTY_PATH`가 필요하며 이 경로를 쓸 수 없으면 다른 방식으로 쓰지 않는다.

잘못된 입력·포털 응답과 취소는 요청을 거절한다. 선택한 위치에 파일을 만들 수 없으면 해당 결과의 `error`에 경로를 제외한 오류를 넣는다. 파일 시스템 호출이 멈추면 작업자 종료도 늦어질 수 있다. 최종 확인 이후의 외부 이름 변경, 이미 시작한 게시 작업의 취소, 전원 손실 뒤 디렉터리 항목의 보존은 보장하지 않는다.

`test/picker.py`는 X11에서 격리한 세션 버스·GTK 포털로 부모 창, 필터, 단일·복수 파일, 폴더, 취소, 중복 요청, 부모 종료 후 대화상자 소멸을 확인한다. 포털이 사라지면 요청이 실패하고 포털과 GTK 백엔드를 다시 띄운 뒤 다음 선택이 가능하다. 포털만 비정상 종료하면 별도 프로세스인 GTK 백엔드의 창은 남을 수 있다. v12 저장 창에서도 포털 복구, 기존 파일 보호, 새 사본의 내용과 권한, 독립 실행 AOT의 연속 재시작과 종료를 검사한다. `test/picker/response.c`는 오래된 요청 경로와 잘못된 개수·종류의 응답을 검사한다. `test/picker/parent.c`는 핸들 검증과 실패 시 해제, X11 우회 경로를 검사한다. 세 C 검사는 ASan·UBSan과 격리된 파일 시스템을 사용한다. `test/picker/export.c`는 저장 중 경로 변경, 디스크 용량·파일 크기 한도, 동기화·닫기 실패와 종료를 검사한다.

`bash test/wayland.sh`는 전용 D-Bus와 Sway의 가상 출력 하나에서 실제 GTK 창을 연다. `legacy`는 v9 개발 모드, `dev`·`aot`·`run`은 v12의 개발·AOT·캐시 실행, `restart`는 네이티브 Animated를 끈 v12 독립 실행이다. `keys-dev`·`keys-aot`·`keys-run`은 `test/editor/index.js`에서 첫 클릭 전의 단축키, 추가 Shift, 첫 드래그 중 창 메뉴 차단, 연속 입력과 자동 반복, 일반 공백을 검사한다. 첫 프레임 뒤에 모니터 크기가 알려져도 창 크기와 배율이 같으면 진행 중인 드래그를 유지한다. 실제 키 입력과 창 메뉴 요청의 seat·일련번호를 대조하며, 메뉴가 표시됐다고 간주하지 않는다. 인자가 없으면 모두 검사한다. 앱 표면과 GTK 대화상자의 연결, 요청별 해제, 취소와 활성 요청 중 종료를 프로토콜 기록으로 대조한다. v12에서는 새 사본의 내용과 권한도 확인한다. 재시작 시 키보드 포커스가 사라져도 포인터가 창을 떠나지 않았다면 같은 위치에서 다시 클릭할 수 있어야 한다. 기록은 격리된 임시 파일 시스템에서만 읽는다. 이 검사는 실제 모니터나 샌드박스 문서 접근권을 검증하지 않는다.

별도 종료 검사에서는 네이티브 Animated를 끈 AOT 호스트에서 F5로 같은 VM의 표면을 재시작했다. 선택 창을 열어 둔 경우 이전 창이 사라지고 새 선택·취소 요청을 받을 수 있었다. `Image.getSize` 64건이 한 전송을 기다리는 경우 이전 연결이 닫히고 새 조회 64건이 완료됐다. `test/animated-live.py`는 같은 조건에서 이동 중과 완료 후 각각 F5를 보내고, Hermes를 유지하면서 이전 표면의 노드를 정리한 뒤 새 애니메이션이 동작하는지 확인한다. `test/worklet-restart.py`는 Worklets 단독 왕복 콜백과 수동 Pan을 재시작 전후에 실행한다. `useFrameCallback`과 `withRepeat`는 표면별 카운터를 두 번씩 읽어 새 표면의 콜백만 계속 진행하는지 확인한다. 일반 CLI는 네이티브 Animated를 켜며 이 F5 경로를 사용하지 않는다.

## 목록과 접근성 설정

`test/lists.py`는 임시 앱에서 잠긴 의존성으로 RN FlatList, Shopify FlashList 2.3.3, Legend List 3.10.0을 실행한다. `useLayoutEffect`로 마운트된 행 수와 같은 행 인스턴스가 다른 항목을 표시한 횟수를 집계한다. 이는 메모리나 속도 측정이 아니다. 40·56 높이가 교대로 나오는 목록에서는 화면에 나온 열 행의 실제 경계, 선택한 항목, `onScroll`과 RN DOM `scrollTop`의 일치, 마지막 스크롤 한계를 검사한다.

`test/shelves.py`는 세로 1,000행 중 한 행에 가로 카드 10,000개를 넣는다. FlatList와 FlashList가 양쪽 역할을 번갈아 맡는다. 두 축의 RN DOM 좌표, `onScroll`, `waitForInteraction`과 60% 노출 기준을 대조한다. 가로 오프셋 480024에서 오른쪽 끝의 카드 5006은 24픽셀만 보인다. 이 부분과 세로로 절반 잘린 행의 경계를 각각 클릭해 렌더링과 입력 대상이 일치하는지 검사한다.

고정 높이 목록에서는 `scrollToIndex`의 `viewPosition`을 0.5와 1로 지정하고 `viewOffset`에 12를 준다. RN FlatList와 Legend List는 계산한 오프셋에서 12를 빼고, FlashList 2.3.3은 더한다. 호스트는 각 라이브러리가 계산한 좌표를 바꾸지 않는다. `getItemLayout`이 없는 FlatList에서 미측정 5000번 행을 요청하면 `onScrollToIndexFailed`의 인덱스·평균 높이·마지막 측정 인덱스를 확인하고, 이미 측정한 7번 행으로 이동한다.

FlashList의 `stickyHeaderIndices`는 별도 헤더 구현 대신 RN `Animated.event`를 사용한다. `fb_dispatch_scroll`은 마운트 세대 검사를 통과한 `onScroll` 페이로드를 재사용한다. 마운트 잠금을 해제한 다음 `NativeAnimatedNodesManager::scheduleOnUI`와 `onRender`로 RN 이벤트 리스너를 실행한다. 검증 범위는 세로 이동, 40 높이 헤더의 20픽셀 밀림, 다음 헤더 교체와 맨 위 복귀다. 가변 높이 원거리 점프에서 소수점 오프셋을 유지하면서 인접한 행 사이로 배경이 비치지 않도록, 화면 축과 정렬된 직사각형은 물리 픽셀 단위로 채우고 자른다. 둥근 모서리, 기울어진 영역, 한 픽셀 미만의 도형은 안티앨리어싱을 유지한다. 테스트는 각 행 경계를 포함한 세로 480픽셀 전체와 반올림 전 `onScroll`·`scrollTop` 일치를 검사한다. `Animated.event`의 네이티브 전달은 `onScroll`에 한정된다.

`maintainVisibleContentPosition`은 Fabric 커밋 전후 같은 콘텐츠 안에 남은 행의 위치 차이만큼 오프셋을 보정한다. RN 0.89.1 iOS처럼 첫 후보가 화면 시작점 뒤의 크기 0인 뷰이면 그 뷰의 변환을 반영한다. 태그가 재사용되거나 부모가 바뀐 행은 제외한다. ABI의 `anchor_from`과 `autoscroll_threshold`는 0이 미설정이며, 설정한 값은 1을 더해 전달한다. 비활성 `RNSScreen`에서도 트리에 남아 있는 목록의 오프셋은 보정한다. 숨긴 동안 상단 자동 복귀는 애니메이션 없이 적용한다. `test/lists.py`는 `react-native-screens` 4.31.0의 Fabric 화면을 실제로 숨기고 다시 표시한다. 목록 맨 앞 두 행 추가 검사는 표시기 영역을 제외한 RGB 전체와 끝까지 남은 거리를 삽입 전후 비교한다.

`AccessibilityInfo.isScreenReaderEnabled()`와 `isReduceMotionEnabled()`는 GSettings의 `org.gnome.desktop.a11y.applications:screen-reader-enabled`와 `org.gnome.desktop.interface:enable-animations`를 읽는다. 후자는 값을 반전한다. 키가 없으면 오류 콜백을 호출한다. 테스트는 임시 `XDG_CONFIG_HOME`과 keyfile 백엔드만 쓴다. `AccessibilityInfo.addEventListener`의 `screenReaderChanged`·`reduceMotionChanged`도 전달한다. `src/scene/access.rs`는 별도로 마운트된 트리를 AccessKit에 전달한다. `test/access.py`에서 독립 AT-SPI 클라이언트로 이름·역할·상태·좌표, 비밀번호 원문 비노출, 숨김과 교체, 포커스·클릭, 모달 격리와 포커스 복원을 검사한다. 컨텍스트 메뉴가 열리면 `Menu`와 `MenuItem`을 노출한다. 선택·활성화 요청은 열린 메뉴의 항목에만 적용한다. 실제 스크린 리더와 입력 커서·선택 읽기는 검증하지 않았다.

`Appearance`와 접근성 모듈은 `accessibility.c`의 비공개 GLib 루프 하나를 공유한다. 변경 알림은 JS 큐에서 최신 값을 읽어 직전과 달라진 값만 발행한다. `org.gnome.desktop.interface:color-scheme`이 `prefer-dark`일 때 어두운 테마이며 앱 강제값은 `auto`·`unspecified`로 해제한다. `test/appearance.py`는 격리된 keyfile 설정을 바꿔 `useColorScheme()`·이벤트 수·리스너 안에서의 재설정·구독 해제 후 재조회를 검사한다. `test/template-resize.py`는 원본 HelloWorld에서 앱을 재시작하지 않고 어두운 테마로 바꾼 뒤 밝은 테마의 픽셀이 모두 복원되는지 검사한다. 실제 사용자 설정, XDG 포털·dconf, 글꼴 확대는 검증하지 않았다.

`runtime:test`는 메모리 백엔드에서 설정 변경 직후의 종료와 알림 수신 뒤 종료를 번갈아 40회 실행한다. JS 스레드는 닫을 때 GLib 스레드를 합류시키고, 이미 대기 중인 콜백은 닫힌 설정 객체에 접근하지 않는다.

## 텍스트 편집

`TextInput`의 `text` 속성이 바뀌지 않으면 Fabric 갱신에서 기존 입력을 유지한다. RN이 입력값을 거부하거나 앱이 `ref.clear()`·`ref.setSelection()`을 호출하면 `setTextAndSelection` 명령이 전달된다. `desktop-commands.h`는 스크롤·입력 명령을 합쳐 최대 4096건, 텍스트 합계 16MiB까지 대기시킨다. 입력란 하나의 텍스트는 마운트·명령·편집 이벤트 모두 UTF-8 기준 최대 1MiB다. 입력 명령은 같은 이벤트 발행자·표면·노드 세대와 최신 편집 횟수에서만 적용한다. `test/text-modes.py`는 제어 입력 거부, 이모지 선택·교체, 기본값에서 이어 쓰기와 지우기, 자동 줄바꿈, 마지막 개행, 행 이동, 붙여넣기와 Enter·Shift+Enter를 검사한다.

`secureTextEntry`는 UTF-16 단위마다 한 점을 그린다. 보안 모드로 바꾸면 기존 기록과 조합을 지우고 외부 IME를 끈다. 복사·잘라내기·실행 취소를 막지만 원문은 편집과 RN 이벤트를 위해 메모리에 남는다.

`src/scene/editor.rs`에서 선택 방향과 조합 문자열을 관리한다. 커서 이동과 삭제는 유니코드 문자소 단위이며, React Native의 `onSelectionChange`와 `maxLength`에는 UTF-16 단위를 사용한다. Skia의 글자 위치를 이용해 클릭·드래그 위치와 선택 영역을 계산한다. IME 조합은 확정 전까지 별도로 그리며 클릭으로 위치를 바꾸면 미확정 조합을 취소한다. 클립보드에는 선택한 일반 텍스트만 복사하고, 한 줄에 맞지 않는 제어 문자나 길이 제한을 넘는 붙여넣기는 거부한다. 이미 제한을 초과한 값은 길이를 줄일 수 있다.

`src/scene/editor/history.rs`는 편집 전 텍스트와 선택 방향을 저장한다. 연속 타이핑과 같은 방향 삭제는 묶고 단어 뒤 공백, 커서 이동, 붙여넣기와 IME 확정은 분리한다. 입력란별 실행 취소·다시 실행 스택은 각각 64단계·텍스트 1MiB 한도다. 앱이 다른 값을 보내면 기록을 버리며 현재 `maxLength`를 초과하는 값은 복원하지 않는다. Ctrl+Shift+Backspace/Delete는 선택이 없을 때 입력란 전체의 시작/끝까지 지운다.

`python3 -B test/editor.py`는 Xvfb, XTest, ImageMagick, `dbus-run-session`, Fcitx5의 XIM·Hangul 모듈과 Python PyGObject/GTK 3가 필요하다. 임시 입력기 설정과 별도 X 서버를 사용한다. 두벌식 키 입력, 조합 중 표시와 확정, 이모지 범위, 키보드·마우스 선택, 긴 입력의 클릭, GTK 프로세스와의 양방향 클립보드 교환, 보안 입력란에서 조합을 우회하고 마스킹하는 동작을 개발 모드와 AOT에서 확인한다.

`test/clipboard.py`는 별도 Xvfb의 GTK 프로세스와 `@react-native-clipboard/clipboard@1.17.2` 간 한글·이모지·줄바꿈이 포함된 텍스트를 교환한다. `useClipboard`의 쓰기, 한도 초과 시 기존 데이터 유지, 빈 문자열, AOT에서 RN 내장 `Clipboard`와의 교환을 검사한다. GTK 소유자를 일시 정지했을 때 JS 타이머가 계속 실행되고 읽기 실패 후 복구되는지도 검사한다. `test/clipboard/selection.c`는 Xlib로 `TEXT` 요청에 대한 Latin-1과 UTF-8 일반·분할(INCR) 응답, UTF-8 문자 중간에서 나눈 전송, 잘못된 UTF-8, 대기열 초과와 전송 중 종료를 재현한다.

`getString()`은 두 모듈이 공유하는 큐에 최대 8개까지 읽기를 등록한다. 작업 스레드는 텍스트만 읽고 Promise 처리는 JS 큐에서 한다. 종료할 때 대기 중인 JS 참조를 지우고 작업 스레드를 합류시킨다. 쓰기에는 `arboard`를 쓴다. X11의 선택 데이터 및 분할 전송(INCR), Wayland의 데이터 파이프는 UTF-8 1MiB까지 읽고, 전송 대기 시간은 읽기당 1초로 제한한다. 원격 X11의 주소 해석·초기 연결과 Wayland 프로토콜 협상 자체에는 이 제한을 적용할 수 없다.

검증 범위는 X11의 가로 왼쪽→오른쪽 편집이다. Wayland의 클립보드는 compositor의 data-control 지원에 따라 달라진다. 양방향 텍스트의 시각적 이동, `selection` 속성과 사용자 편집의 모든 동기화 사례, `setTextAndSelection` 이외의 네이티브 편집 명령은 검증 범위 밖이다. 입력란의 Ctrl+V는 창 이벤트 스레드에서 동기 처리한다.

## 검증 범위

`bun run test:linux`는 Xvfb에서 앱 픽스처를 실행한다. 일반 출력에는 첫 문단의 내용과 편집 위치를 기록하지 않는다. 격리된 테스트 앱에서만 `UNIKIT_DESKTOP_TRACE_FIXTURE=1`을 사용한다. 민감한 내용이 있는 앱에서는 사용하지 않는다.

`bash test/bootstrap.sh`로 비관리 경로, 잠금 충돌, 체크섬 오류 및 공백 경로 거부를 임시 디렉터리에서 확인한다. `bun run runtime:test`는 빌드 후 실행한다. `.build/probe`에서 Fabric과 `native_runtime`을 함께 빌드하고 fmt, Clippy, Rust 단위 검사 및 네이티브 레이아웃 프로세스의 LeakSanitizer를 실행한다. 전체 Bun 프로세스의 누수 검사는 아니다. `python3 test/reanimated.py`는 전용 Xvfb에서 Hermes·Reanimated로 100개 가상 버퍼의 이동과 종료를 검사한다. 실물 화면의 주사율·표시 지연을 측정하지 않는다. 일반 CLI 실행은 테스트용 프레임 동작이나 브리지 전역을 활성화하지 않는다.
