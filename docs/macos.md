# UniKit Engine macOS 호스트

[개발 문서](README.md) / macOS · [Linux에서 실행](linux.md)

| 시작할 때 가진 것 | 먼저 할 일 | 다음 단계 |
| --- | --- | --- |
| React Native 앱과 Engine 소스 | [런타임 패키지 만들기](#런타임-패키지-만들기) | `.build/macos/`에서 생성한 `.tgz` 확인 |
| React Native 앱과 `.tgz` | [앱 폴더에서 설치](#앱-프로젝트에서-설치와-빌드-hermes--rustra-패키지) | `doctor` → `dev` → `build` → `run` |
| 빌드된 `.app` | [Hermes OTA 준비](#hermes-ota) | 업데이트 공개 키를 포함해 다시 빌드 |
| 호스트 수정 사항 | [소스 빌드](#소스-빌드-hermes--rustra와-선택형-bun) | [렌더링과 입력 검사](#검사) |

이 문서는 로컬 npm 패키지와 `--engine legacy`로 선택하는 기존 호스트 기준이다. 소스 체크아웃의 기본 엔진은 [Clay](clay.md)다.

그래픽 세션과 Metal 장치가 필요하다. 이번에 만든 로컬 npm 패키지와 앱은 **macOS 26.0 이상, Apple Silicon** 전용이다. 호스트와 동봉한 라이브러리의 Mach-O 최소 OS 버전 중 가장 높은 값을 적용했다. M1 Max, macOS 26.6.2 ARM64, Xcode의 Apple Clang 21, Homebrew Folly 2026.09.21.00, Node.js 22.21.1, Bun 1.4.5로 검사했다. Intel Mac용 Skia 다운로드 경로는 있으나 이 호스트를 Intel에서 실행해 보지 않았다.

## 소스 빌드: Hermes + Rustra와 선택형 Bun

```sh
bash runtime/portable/build-macos.sh
./bin/unikit-engine.mjs doctor "$APP" --platform macos --engine legacy
./bin/unikit-engine.mjs dev "$APP" --engine legacy
./bin/unikit-engine.mjs build "$APP" --engine legacy
./bin/unikit-engine.mjs run "$APP" --engine legacy
bun run test:macos:bun
```

앱 폴더에서 `unikit-engine`만 입력하면 `dev`를 실행한다. 다른 폴더에서 `unikit-engine ./MyApp`처럼 앱을 지정할 수도 있다. 별도 설정 파일 없이 현재 OS를 사용한다. `doctor`, `dev`, `build`, `package`의 기본값은 `hermes-rustra`다. `run`은 마지막 빌드를 검증하고 해당 실행 파일을 연다. 로컬 npm 패키지는 기본 엔진을 포함한다. 소스 빌드에서는 `--engine bun`, `--engine hermes`(Rustra 제외), `--engine jsc`도 선택할 수 있다. `--engine` 없이 `--module` 또는 `--aot`를 지정하면 기존처럼 Bun을 사용한다.

`runtime/portable/bun-jsi.cpp`는 Bun의 Node-API를 RN JSI에 연결한다. JS와 Fabric·Yoga는 워커에서 실행한다. `frame-bridge.cpp`는 첫 장면을 보낸 뒤 생성·수정·삭제된 노드만 전달한다. 자식 목록과 부모 연결, 이미지 디코드 완료, 입력과 스크롤도 변경으로 기록한다. UI가 받기 전에 여러 번 갱신하면 태그별로 합친다. 이전 변경분이 도착해도 새 편집과 스크롤을 되돌리지 않으며, 태그를 재사용할 때는 생성 번호를 확인한다. 그리기와 좌표 판정은 Skia 장면에서 처리한다. CoreText 폰트 선택, 이미지 디코드, AppKit 창·IME, Metal 표시는 플랫폼 코드다. 모바일 백엔드는 구현하지 않았다.

Bun 워커는 입력과 Fabric 작업이 들어오면 Node-API 알림으로 깨어난다. JS 타이머는 가장 가까운 만료 시각에 한 번만 깨우고, `requestAnimationFrame`은 다음 디스플레이 틱을 요청한다. 그리기가 350ms 동안 없고 애니메이션·관성 이동·문자 조합이 진행 중이 아니면 디스플레이 링크를 멈추고 합성용 표면, 레이어와 사용하지 않는 GPU 자원을 반납한다. 다시 그릴 때는 전체 화면부터 복원한다. Metal drawable은 최대 2개, Skia 글리프 캐시 텍스처의 최대 크기는 1MiB로 설정했다. 시스템 JSC 호스트는 기존처럼 디스플레이 틱마다 JS를 실행한다. [앱별 메모리와 CPU 측정](../test/macos/resources/README.md)

`gesture.cpp`는 누른 위치에서 6포인트 이상 움직이면 드래그 방향을 정하고 해당 방향의 스크롤 뷰가 있으면 기존 누름을 취소한다. 안쪽 뷰에서 다 쓰지 못한 이동 거리는 같은 축의 부모에게 넘긴다. 빠르게 놓으면 UI 스레드가 표시 시각에 맞춰 감속한다. 새 입력이나 포커스 이탈로 관성을 중단할 수 있다. 휠·트랙패드에는 macOS가 보낸 이동량만 사용한다. Bun 워커가 바쁘면 같은 뷰의 연속 이동을 마지막 위치로 합치되 드래그와 관성의 시작·종료 이벤트는 따로 보낸다. JS 콜백은 워커가 다시 실행될 때 전달된다.

`animation.cpp`는 Hermes와 Bun 경로에서 RN의 `NativeAnimatedModule`을 설치한다. UI 스레드가 디스플레이 틱마다 RN 애니메이션 그래프를 진행하고 `opacity`, 2D `transform`, 숫자 `backgroundColor`를 장면에 적용한다. 클릭도 이 장면의 좌표로 판정한다. 완료 콜백과 Fabric 레이아웃 갱신은 워커로 돌아가므로 JS가 멈추면 지연된다. JS 드라이버나 Worklets까지 독립 실행하는 것은 아니다.

`layers.cpp`는 자식이 있고 경계에서 잘리는 `View`의 내용이 연속 프레임에서 같으면 Skia 이미지로 보관한다. 루트의 이동과 투명도는 합성 단계에서 적용한다. 자식 변경, 이미지 교체, 배율 변경 시 다시 그리며 스크롤·편집기·스피너를 포함하는 트리는 제외한다. 장면당 최대 128개 후보, 이미지 픽셀 기준 32MiB 한도다.

Bun의 `compositor.cpp`는 JS 워커와 독립적으로 UI 스레드에서 동작한다. 그리기 전에 장면을 순회해 변환·스크롤·클리핑을 반영한 픽셀 경계를 계산한다. 변경 전후의 경계와 사라진 노드의 옛 경계를 합쳐 다시 그릴 영역을 정한다. 그 영역과 겹치는 하위 트리만 기존 순서대로 그리며, 떨어진 변경 영역 사이의 화면은 보존한다. 소수점 좌표에서 직접 그린 결과와 캐시를 합성한 결과의 가장자리가 달라질 수 있으므로 캐시 생성·무효화 시 해당 레이어 전체를 갱신한다. 창 크기·배율·GPU 컨텍스트가 바뀌거나 영역이 너무 복잡하면 전체를 다시 그린다.

Metal이 매번 같은 drawable을 돌려준다고 가정하지 않는다. 별도 Skia 표면에 이전 화면을 유지하고, 다시 표시할 때는 변경이 없어도 완성된 화면 전체를 drawable에 복사한다. 이 표면의 예상 픽셀 크기가 128MiB를 넘거나 할당에 실패하면 drawable에 직접 전체를 그린다. 부분 그리기는 최종 복사나 그리기 전 장면 순회까지 생략하는 방식은 아니다.

`build --engine bun`은 `bun build --compile --bytecode`로 실행기와 워커를 내장한다. 이는 RN 앱 JS를 기계어로 AOT 컴파일하는 옵션이 아니다. 앱의 Metro JS와 에셋은 `Contents/Resources`에, 호스트 `.node`와 라이브러리는 `Contents/Frameworks`에 둔다. Bun이 없는 PATH로 독립 실행을 검사했다. 로컬 서명 빌드이며 배포 전 Bun을 포함한 재배포 조건을 확인해야 한다.

### 화면 주기와 모바일 연결부

`runtime/portable/frame-pacing.h`는 화면별로 직전 제출의 목표 시각 하나만 기억한다. 다음 목표까지의 차이가 한 주기에 가장 가까울 때만 표시 간격을 지정한다. 첫 프레임, 중복·누락·역행한 시각이나 잘못된 주기에는 별도 대기 조건을 붙이지 않는다. macOS는 크기·배율 변경과 유휴 전환 때 이 기록을 지운다. Metal 버퍼 수는 2개로 유지한다.

- macOS와 iOS용 `metal-presentation.h`는 `CADisplayLink`의 `targetTimestamp - timestamp`를 사용한다. 연속 프레임은 `presentDrawable:afterMinimumDuration:`으로 예약한다. 커밋은 호출자가 맡는다.
- Android 13(API 33) 이상용 `android-presentation.h`는 `AChoreographer_postVsyncCallback` 안에서 사용한다. 디스플레이 갱신 주기(ns)와 현재 프레임의 `ASurfaceTransaction`을 넘기면, 연속 프레임에 선호 타임라인의 vsync ID를 지정한다. 콜백 데이터는 저장하지 않는다. 표면을 교체하거나 다시 시작할 때는 호출자가 `reset()`한다. 일반 Vulkan 스왑체인에 이 설정이 자동으로 적용되지는 않는다.
- macOS Hermes 워커는 JS `requestAnimationFrame`이 대기 중일 때만 `USER_INITIATED` 우선순위를 요청한다. 마지막 콜백이 끝나거나 취소되면 기본값으로 복귀한다. 일반 타이머만 예약할 때는 올리지 않는다.

모바일 검사는 ARM64 표시 연결부의 컴파일·링크만 확인한다. Android NDK의 `aarch64-linux-android33-clang++`가 `PATH`에 없으면 `ANDROID_CXX`에 실행 파일 경로를 지정한다. 모바일 창, 렌더 루프 및 실기기 표시는 아직 검증하지 않았다.

```sh
bash test/mobile/presentation.sh ios
bash test/mobile/presentation.sh android
```

### Hermes 경량 빌드

`build-macos.sh`는 Rust 2024 에디션을 지원하는 Cargo로 [기본 코어](../runtime/portable/core/src/lib.rs)를 빌드한다. `unikit-bridge 0.13.1`에 연결할 JSI 브리지와 코덱 생성기는 `@unikit-bridge/rustra@0.17.0` npm 아카이브의 SHA-256을 검증한 뒤 사용한다. 외부 Rustra 저장소나 앱 설정은 필요 없다. 기본 코어는 `globalThis.__unikitNative.invokeTyped('runtimeInfo', {})`로 OS·CPU 아키텍처·코어 버전을 반환한다. 기존 JS 계산을 자동 변환하지 않는다.

```sh
bash runtime/portable/setup-hermes.sh
node bin/unikit-engine.mjs dev /path/to/app --engine hermes
node bin/unikit-engine.mjs build /path/to/app --engine hermes
node test/macos/hermes.mjs
node test/macos/apps.mjs /path/to/HelloWorld /path/to/RiderApp --hermes
node test/macos/fabric.mjs --benchmark-default
```

`setup-hermes.sh`는 공식 Hermes 260318099.0.9 릴리스의 SHA-256을 확인하고 macOS 프레임워크에서 현재 CPU용 라이브러리를 추출한다. Hermes용 개발 실행, 패키지, OTA 패치는 Metro의 `hermes-stable` 변환을 사용한다. Bun과 시스템 JSC는 `default` 변환을 유지한다. `hermesc -O`로 초기화 코드와 Metro 번들을 HBC 99로 컴파일한다. 호스트는 파일을 읽기 전용으로 매핑해 Hermes 워커에서 실행한다. HBC는 네이티브 AOT가 아니다. 개발 도구에는 Bun이 필요하지만 완성된 앱에는 Bun을 넣지 않는다.

Fabric과 Yoga, 네이티브 애니메이션, AppKit, Skia·Metal을 그대로 쓴다. Hermes 경로는 부분 합성용 화면을 별도로 보관하지 않고 매번 Metal drawable에 직접 그린다. 글리프 캐시 텍스처 한도는 256KiB다.

Fabric이 텍스트를 바꾸면 Skia로 문단을 배치하고 그리기 명령을 `SkPicture`에 기록한다. 워커와 UI는 이 기록을 공유하고 배치에 쓴 문단 객체는 버린다. 글자가 레이아웃 밖으로 뻗는 경우를 위해 글리프 경계도 포함한다.

화면 양쪽이나 위아래에 흰 여백이 있으면 Core Animation이 여백을 채우고 Metal은 가운데 영역만 그린다. 여백은 16픽셀 단위로 제외한다. 창 크기, 픽셀 배율, 입력 좌표는 그대로다. 유휴 상태에서는 마지막으로 표시한 화면을 남긴 채 다음 drawable의 요청 크기를 최소화한다. 다시 그리기 직전에 장면에 맞는 크기로 복원한다. 내용이 가장자리로 이동하면 즉시 그리기 영역을 넓힌다. 애니메이션 도중 버퍼를 반복해서 교체하지 않도록 창 크기나 배율이 바뀌거나 유휴 상태에서 재개할 때만 다시 줄인다. 화면을 가득 채운 배경이나 SVG가 있으면 전체 크기가 필요할 수 있다. [자원 비교](../test/macos/resources/README.md)에서 측정한 값은 메모리 상한이 아니다.

`hermes-rustra`는 Rustra 코어와 생성 코덱을 정적으로 연결한다. Rustra는 렌더러가 아니라 Hermes JSI와 Rust 함수를 잇는 브리지다. 다른 앱의 코어를 쓸 때는 아래 명령으로 호스트를 다시 빌드한다. 선택한 코어의 명령이 앱 JS에 노출되므로 신뢰하는 코어와 해당 앱의 코덱만 함께 사용한다.

```sh
bash runtime/portable/setup-hermes.sh /path/to/unikit-bridge /path/to/libapp.a /path/to/generated
node bin/unikit-engine.mjs build /path/to/app --engine hermes-rustra
```

이 명령은 **이 체크아웃의 기본 호스트**를 교체한다. 다른 앱을 빌드하기 전에 인수 없이 `bash runtime/portable/setup-hermes.sh`를 실행해 기본 코어로 되돌린다. `build-macos.sh`와 `bun run pack:macos`도 기본 코어를 다시 만든다. Hermes에서는 Bun 전역 API와 `.node` 확장을 사용할 수 없다.

### Hermes OTA

Ed25519 개인키는 앱 폴더 밖에 보관한다. 처음 한 번 공개키(PEM SPKI)를 포함해 앱을 빌드한다. 이후 JS를 수정할 때는 기존 `.app`을 유지한 채 `patch`를 실행한다.

```sh
npx unikit-engine build --id dev.example.notes --update-key /keys/public.pem
npx unikit-engine patch --version 1 --sign-key /keys/private.pem
npx unikit-engine run --update ./dist/update-1.ukhbc
```

`run --update https://example.org/update-1.ukhbc`도 가능하다. `--output DIR`로 빌드했다면 세 명령 모두 같은 폴더를 지정한다. 버전은 양의 정수로 늘린다. `patch`는 기존 출력 파일을 덮어쓰지 않는다. 앱 ID·엔진·공개키·Rustra 코어를 포함한 실행 파일·Hermes VM·초기화 코드·내장 앱 HBC로 대상 빌드를 구분한다. `.ukhbc`는 헤더(`UKHBC001`, 버전 u64 LE, 대상 SHA-256 32바이트), Ed25519 서명 64바이트, 전체 앱 HBC 순이다. 서명 대상은 헤더와 HBC의 SHA-256이다.

CLI는 로컬 파일이나 리디렉션 없는 HTTPS에서 최대 32MiB를 받아 검증한다. 앱은 실행 직전에 서명과 빌드, 버전, Hermes 바이트코드를 다시 확인하고 검증한 메모리에서 실행한다. 시험본이 정상 종료되면 확정한다. 오류·강제 종료 후 다음 실행에서는 이전 확정본이나 내장본을 사용한다. 앱 번들·내장 에셋은 바꾸지 않으며 SQLite 데이터는 복구 대상이 아니다. 네이티브 코어, 새 에셋, 초기화 코드 변경에는 새 앱 빌드가 필요하다. 자동 배포 서버나 모바일 OTA는 포함하지 않는다.

### 실험적 Bun AOT

```sh
bash runtime/portable/setup-aot.sh
./bin/unikit-engine.mjs build "$APP" --aot
./bin/unikit-engine.mjs run "$APP" --engine legacy
./bin/unikit-engine.mjs package "$APP" --aot
bun run test:macos:aot
```

설치된 Bun을 교체하지 않고 `.build/bun-aot/`에 Bun `1.5.0+9749a871a`를 내려받아 아카이브 SHA-256과 리비전을 확인한다. `--aot`는 `bun compile`로 초기화 코드와 Metro 앱 진입점을 실행기에 컴파일한다. `Contents/Resources`에 별도 `init.js`, `app.bundle.js`가 없다. Node-API 호스트와 확장을 읽기 위해 `--aot-allow-code-from-disk`를 켜므로 디스크 코드 로딩을 차단하는 구성이 아니다. 동적 정규식, 내장 객체 수정 등에서 컴파일러 경고나 호환성 문제가 생길 수 있다. 실패 시 바이트코드로 자동 전환하지 않는다.

`--update-key`를 같이 쓰면 검증한 OTA 번들을 내장 앱 대신 JS로 실행한다. 업데이트를 네이티브 코드로 다시 컴파일하거나 실행 파일을 수정하지 않는다. Apple Silicon에서 HelloWorld와 RiderApp을 실행하고, 별도 테스트 앱에서 모듈 로딩·애니메이션 완료·서명 업데이트·복구를 확인했다.

### 모듈 로딩

```sh
./bin/unikit-engine.mjs dev "$APP" --module ./probe.node --module my-adapter
./bin/unikit-engine.mjs build "$APP" --module ./probe.node
```

`--module`은 앱 루트에서 해석한다. Bun 워커가 RN 초기화 전에 `NativeModules`와 `TurboModuleRegistry`에서 조회할 객체를 등록한다. `dev`에서는 `.node`의 exports 또는 JS·TS 어댑터의 default export에 `{모듈명: 구현 객체}`를 사용한다. 내장 모듈과의 충돌 및 중복 이름은 오류다. `build`와 `package`는 대상 CPU용 Node-API `.node`만 복사해 서명한다. [테스트 모듈](../test/macos/probe.c)은 `NativeProbe.pid()`를 노출한다. Android Kotlin·Java나 iOS 전용 모듈을 자동 변환하지 않는다. 앱과 같은 권한으로 실행하므로 신뢰하는 모듈만 사용한다.

### Bun의 서명한 JS 교체

```sh
./bin/unikit-engine.mjs build "$APP" --engine bun --id dev.example.notes --update-key /path/to/public.pem
./bin/unikit-engine.mjs run "$APP" --update /path/to/update.json
./bin/unikit-engine.mjs run "$APP" --update https://example.org/update.json
```

Ed25519 공개키(PEM SPKI)를 빌드할 때 지정한 경우에만 사용한다. 마지막 두 명령은 대안이다. 같은 버전을 두 번 적용하지 않는다. 배포자가 `.app/Contents/Resources/unikit.json`의 `runtime`과 증가하는 양의 정수 `version`, 전체 Metro JS 문자열 `bundle`로 `src/updates.mjs`의 `signingData(runtime, version, bundle)`을 만들고 외부에서 서명한다. 전송할 JSON은 `{version, bundle, signature}`이며 `signature`는 Base64다. 개인키는 앱에 넣지 않는다. [통합 검사](../test/macos/bun.mjs)에 생성 예가 있다.

CLI는 명시한 로컬 파일 또는 HTTPS에서만 패치를 읽는다(최대 32MiB, 리디렉션 금지). CLI와 실행기가 각각 빌드 호환성과 서명을 검사한다. `~/Library/Application Support/<번들 ID>/updates/<runtime>/`에서 시험할 번들을 한 번만 선택하고 정상 종료하면 확정한다. 시험 중 실행 오류나 강제 종료가 발생하면 **다음 실행**에 직전 확정본 또는 내장 번들을 사용한다. SQLite 값은 되돌리지 않는다. 서명된 JS도 앱 권한으로 실행된다. 다운로드는 CLI에서 수동으로 시작하며 자동 배포 서버나 모바일 OTA는 구현하지 않았다.

## 앱 프로젝트에서 설치와 빌드 (Hermes + Rustra 패키지)

공개 npm 레지스트리에 배포하지 않았다. 아래 `.tgz`를 준비한 뒤 RN 앱 폴더에서 실행한다. 설치 스크립트나 C++ 컴파일은 필요 없다.

```sh
npm install -D /absolute/path/to/unikit-bridge-engine-0.1.0-alpha.0.tgz
npx unikit-engine doctor
npx unikit-engine dev
npx unikit-engine build
npx unikit-engine run
npx unikit-engine package
```

- `dev`는 임시 Metro 번들을 실행한다. 창을 닫은 뒤 다음 명령을 실행한다.
- `build`는 `dist/<앱 이름>.app`을 만들고 `run`은 마지막 빌드의 서명을 확인한 뒤 실행한다. JS를 변경했다면 다시 빌드한다.
- `package`는 앱을 다시 빌드하고 `dist/<앱 이름>.dmg`와 `.dmg.sha256`을 만든다. DMG에서 앱을 응용 프로그램 폴더로 복사한다. 실행할 때는 Node.js, Bun, Homebrew와 개발용 저장소가 필요 없다.
- `build`, `run`, `package`는 `--output DIR`로 출력 폴더를 바꿀 수 있다. `build`와 `package`는 `--id dev.example.notes`처럼 번들 ID를 지정할 수 있다. 기본 ID는 앱 등록명으로 정한다. 기존 `.app`의 서명과 앱 이름을 검사하고 기존 DMG는 체크섬과 맞을 때만 교체한다.

빌더는 로컬 실행용 ad hoc 서명을 사용한다. 이 서명과 SHA-256은 배포자 인증이 아니다. Apple Developer ID 서명·공증과 다른 Mac의 Gatekeeper 검증은 하지 않았다. 외부 배포 전 [라이선스와 재배포 조건](third-party.md)을 확인한다.

## 런타임 패키지 만들기

패키지 제작자만 Xcode, Rust·Cargo, Bun과 Homebrew 네이티브 의존성이 필요하다. 저장소 루트에서 실행한다.

```sh
brew install cmake folly glog fmt
bun run pack:macos
bun run test:macos:install -- /absolute/path/to/HelloWorld
```

`pack:macos`는 `build-macos.sh`로 호스트를 컴파일하고 `.build/macos/`에 현재 CPU용 npm `.tgz`를 만든다. `src/mac-runtime.mjs`가 시스템 외 동적 라이브러리를 재귀적으로 수집하고 로드 경로를 `@executable_path`와 `@loader_path` 기준으로 바꿔 서명한다. 설치 검사는 HelloWorld 복사본에 의존성과 `.tgz`를 설치해 `dev`, `build`, `run`, 빌드 실패 후 이전 결과 보존과 `package`를 확인한다. DMG를 읽기 전용으로 연결하고 `~/Applications` 아래 임시 폴더에 복사한 뒤 연결을 해제한다. 원래 프로젝트 경로를 바꾼 뒤 Launch Services로 설치된 앱을 열어 해당 프로세스의 창이 표시되는지 확인하고 종료한다. 검사 후 임시 설치본을 지운다.

앱에 React 19.3.0, RN 0.89.1, Metro 0.88.2와 `@react-native/metro-config` 0.89.1을 설치한다. 등록명은 `app.json`의 `name`이다. 파일이 없으면 `package.json`의 `name`을 사용한다. 진입점은 `package.json`의 `main` 또는 `index`다. `--app NAME`과 `--entry FILE`로 바꿀 수 있다. 앱의 Metro·Babel 설정과 코드는 사용자 권한으로 실행하므로 신뢰하는 프로젝트만 연다.

`build-macos.sh`는 `.build/portable-js`에 잠긴 JS 패키지를 설치한다. `.build/skia`에는 [rust-skia 0.159.0 사전 빌드](https://github.com/rust-skia/skia-binaries/releases/tag/0.159.0), [m159.1 헤더](https://github.com/rust-skia/skia/tree/m159.1), fast_float 8.0.0을 받고 압축 파일의 SHA-256을 검사한다. 배포 전 Skia와 포함된 ICU·HarfBuzz 등 의존성의 재배포 조건을 별도로 확인한다. Linux `bootstrap`과 Rust 카운터 빌드는 필요 없다.

`src/macos.mjs`는 앱 자체 Metro 설정으로 `ios` 프로덕션 번들을 만든다. 한 번만 번들링하므로 Watchman 대신 직접 파일을 탐색한다. `.app`은 `Contents/Resources`에 초기화 스크립트, 앱 번들과 에셋을 담고 `Contents/Frameworks`에 동적 라이브러리를 둔다. `.build/portable/rn-host`는 시스템 JSC에 RN의 `UIManagerBinding`과 `RuntimeScheduler`를 설치한다. `runtime/fabric.cpp`의 마운트 배치를 `runtime/portable/scene.cpp`에서 소비하고, AppKit 창의 `CAMetalLayer`에 Skia로 그린다. 창을 닫으면 표면을 해제하고 `dev`는 임시 번들을 지운다.

`View`, 중첩 `Text`, `Pressable`, 기본 `ScrollView`와 `onScroll`, 크기 변경, 타이머와 `requestAnimationFrame`을 지원한다. `react-native-safe-area-context`에는 창 콘텐츠 기준으로 0인 여백을 전달한다. Hermes와 JSC는 외부 모듈을 로드하지 않는다. JSC는 일반 `fetch`와 XHR을 지원하지 않는다. Bun은 RN 번들 로드 후 Bun의 `fetch`를 복원하며 RN XHR은 제공하지 않는다. macOS에서는 Worklets, Fast Refresh와 Linux용 AOT를 지원하지 않는다. `doctor`는 프로젝트 버전과 호스트 경로만 확인한다.

`Platform.Version`은 macOS 버전, `Platform.constants.systemName`은 `macOS`다. Metro가 iOS용 코드를 선택하므로 `Platform.OS`는 기존처럼 `ios`다. `Appearance.getColorScheme()`과 `useColorScheme()`은 AppKit의 밝은 모드와 어두운 모드를 따른다. `Appearance.setColorScheme('light' | 'dark')`는 RN 앱의 테마만 바꾸며, `'auto'`로 시스템 설정을 다시 따른다.

## Hermes 네트워크

기본 `hermes-rustra`와 `--engine hermes`에서 앱을 수정하거나 어댑터를 등록하지 않고 RN의 `fetch`, `XMLHttpRequest`, `WebSocket`을 사용한다. 이전 버전으로 만든 앱은 호스트까지 다시 빌드해야 한다. HBC 업데이트만으로는 네트워크 모듈이 추가되지 않는다.

`runtime/portable/network.cpp`가 번들 실행 전에 RN `Networking`과 `WebSocketModule`을 등록한다. 기본 Rustra 코어에 포함된 [Rust 전송 코드](../runtime/src/network.rs)를 RN 모듈이 C ABI로 직접 호출한다. 앱에서 `invokeTyped`를 호출할 필요가 없다. Hermes 단독 호스트와 사용자 코어 빌드에도 같은 전송 라이브러리를 연결한다. RN 0.89.1의 `whatwg-fetch`는 `BlobModule`과 `FileReaderModule`을 통해 응답을 읽는다.

- HTTPS GET·HEAD·본문 없는 DELETE, POST·PUT·PATCH를 지원한다. `Authorization`은 HTTPS에서만 허용한다. 리디렉션, 압축 응답, 프록시는 지원하지 않는다.
- 문자열·바이너리·`Blob`을 보내고 텍스트·JSON·`ArrayBuffer`·`Blob`을 받을 수 있다. `Blob` 하나의 한도는 4MiB다. `slice()`, `text()`, `arrayBuffer()`, `FileReader`의 텍스트·데이터 URL·바이너리 읽기와 WebSocket의 `binaryType = 'blob'`을 지원한다. `URL.createObjectURL()`은 지원하지 않는다.
- `FormData`는 중복 필드와 한글, `Blob`, RN의 `{uri, name, type}` 파일을 multipart로 전송한다. 엔진이 `Content-Type`에 실제 boundary를 넣는다. URI는 `data:`와 앱에 포함된 `file:///assets/` 아래 일반 파일만 허용한다. 외부 경로, 심볼릭 링크, 원격 URI를 자동으로 읽지 않는다. 본문 한도에는 multipart 헤더와 경계도 포함된다.
- HTTP 쿠키는 앱 실행 중에만 메모리에 보관한다. 기본값은 RN XHR의 `withCredentials: true`다. `credentials: 'omit'` 또는 `xhr.withCredentials = false`는 쿠키 송수신을 모두 끈다. 도메인·경로·Secure·만료 조건을 적용하고 최대 128개, 개별 4KiB, 전송 헤더 8KiB까지 허용한다. JS에서 `Cookie`를 직접 보내거나 `Set-Cookie` 응답을 읽을 수 없다. WebSocket·이미지·OTA와 공유하지 않는다.
- 요청은 동시에 8개까지, 본문 1MiB, 응답 4MiB, 헤더는 각각 64개·16KiB까지 허용한다. XHR `timeout` 기본값은 15초, 최댓값은 60초다. `AbortController`와 XHR `abort()`로 전송을 취소할 수 있다.
- WSS는 동시 연결 8개, 메시지당 1MiB까지 지원한다. 소켓 인증 헤더와 쿠키는 지원하지 않는다. HTTP와 WS는 기본 차단한다. 로컬 검사에서만 `UNIKIT_DESKTOP_XHR_LOOPBACK_PORT`와 `UNIKIT_DESKTOP_WS_LOOPBACK_PORT`로 각각 `127.0.0.1` 또는 `[::1]`의 포트 하나를 허용한다. 이미지·OTA의 통신 설정은 별도다.

`bun run test:macos:network`는 임시 RN 앱을 두 엔진으로 빌드해 로컬 서버와 통신하고 요청 중 종료를 확인한다. `-- --https`를 붙이면 외부 HTTPS도 검사한다. `-- .build/macos/unikit-bridge-engine-0.1.0-alpha.0.tgz`를 붙이면 소스 빌드 대신 로컬 패키지를 설치해 기본 엔진을 검사한다.

## 이미지와 텍스트 입력

`Image`는 Metro가 반환한 `require('./photo.png')` 등의 에셋을 임시 번들 옆에 복사한다. `file:///assets/`는 이 폴더 안에서만 해석하며 외부 파일과 심볼릭 링크는 열지 않는다. Base64 `data:image/…` URI도 받는다. ImageIO로 단일 프레임 PNG·JPEG·GIF·WebP를 디코드하고 Skia로 그린다. 파일이나 데이터 URI는 16MiB, 가로·세로는 각각 4,096픽셀까지다. `Image.getSize`, `onLoad`, `onError`, `cover`·`contain`·`stretch`·`center`를 처리한다.

`Image`와 `Image.getSize`는 HTTPS GET으로 원격 이미지도 읽는다. `NSURLSession`이 시스템 인증서 검증을 사용하며 응답 상태 200, MIME과 이미지 형식 일치, 본문 16MiB 이하와 같은 픽셀 제한을 적용한다. 리디렉션, 쿠키, 인증, 사용자 지정 헤더와 본문은 지원하지 않는다. HTTP는 기본 차단한다. 테스트할 때만 `UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT`에 포트 번호를 지정하면 해당 포트의 `127.0.0.1`과 `[::1]`을 허용한다.

동시에 최대 4개 URL을 처리하고 전송 제한 시간은 15초다. 같은 URL의 화면 요청과 크기 조회는 전송을 공유하고, 화면에 남아 있는 이미지의 디코드 결과를 재사용한다. 마지막 사용자가 사라지면 전송을 취소한다. 네트워크와 디코드는 백그라운드에서 처리하고 Fabric 이벤트와 크기 조회 결과는 호스트 스레드에서 전달한다.

`TextInput`은 평소에는 Skia로 그리고 포커스를 받으면 AppKit 편집기를 사용한다. 선택 범위는 UTF-16 기준이다. 편집 내용과 이벤트 번호를 Fabric으로 전달하고 현재 번호와 일치하는 `setTextAndSelection` 명령을 반영한다. `onChangeText`, `onSubmitEditing`, 포커스 해제와 제어 입력을 검사했다. AppKit이 조합 중인 텍스트(`markedText`)는 React 값이나 선택 범위로 덮어쓰지 않는다. 조합이 끝나거나 제출·포커스 해제 시 마지막 변경을 반영한다. 입력기가 조합 도중 확정한 변경은 일반 `onChangeText`로 전달한다. 물리 키보드 직접 타이핑과 여러 줄·보안 입력은 별도로 검증하지 않았다.

## 검사

```sh
node test/macos/fabric.mjs
node test/macos/apps.mjs /path/to/HelloWorld /path/to/RiderApp
UNIKIT_TEST_KOREAN=1 node test/macos/apps.mjs /path/to/HelloWorld /path/to/RiderApp
node test/macos/remote.mjs
node test/macos/remote.mjs --https
bun run bench:macos
node test/macos/fabric.mjs --benchmark
```

첫 검사는 `Nested`를 C++ 호스트에 마운트하고 PNG의 빨강·파랑 픽셀과 크기, 잘못된 경로로 교체 시 오류와 이전 이미지 제거, 대문자 변환을 적용한 제어 입력과 제출, 너비 400→640의 `useWindowDimensions`, 클릭 두 번, 150포인트 스크롤 후 `onScroll`과 새 위치에서의 클릭, 해제를 검사한다. 좌표는 호스트에 직접 주입한다. 텍스트 편집·스크롤·이미지 교체·해제 뒤 부분 갱신한 UI를 워커의 전체 렌더링과 픽셀 단위로 비교한다. 떨어진 두 영역의 이동, 부모 경계 밖 자식, 투명 요소의 겹침, 숨김·삭제와 배율·크기 변경도 비교한다. 연속 스크롤 5,000건, 중첩 드래그, 관성 중단, 태그 재사용, 레이어 이동·배율·색상·해제도 검사한다. 이어서 Bun 워커가 유휴 상태가 되어 디스플레이 링크가 실제로 멈췄는지 확인한다. 타이머로 깨어나 `Animated.timing`을 시작한 뒤 JS를 850ms 동안 동기 루프로 점유한다. 그 사이 AppKit 뷰에 마우스 이벤트를 직접 전달하고, 애니메이션과 관성 이동 중 표본 Metal 프레임 전체를 별도 표면에 처음부터 그린 결과와 대조한다. 실제 표시 시각, 히트 테스트와 캐시 재사용도 확인한다. JS가 재개되면 터치 취소와 스크롤 단계별 이벤트 순서, 최종 위치, 자식 색상 변경을 검사한다. `bun run test:macos:aot`도 테스트 호스트를 포함한 별도 AOT 앱에서 같은 검사를 실행한다. 물리 마우스나 트랙패드를 직접 조작한 검사는 아니다. CLI가 실패하는 JS 진입점을 실행할 때 충돌 없이 오류를 반환하는지도 검사한다.

두 번째 검사는 [공식 템플릿 0.89.1](https://www.npmjs.com/package/@react-native-community/template/v/0.89.1)의 `template` 폴더와 [RiderApp 5c45395](https://github.com/prateek2302/RiderApp/tree/5c45395f4a88acc22cea1483e3db0575b871d123)에 각각 `npm install --ignore-scripts --no-package-lock`과 `npm ci --ignore-scripts`로 의존성을 설치한 뒤 실행한다. 같은 Metro 번들로 시스템 JSC의 `mac-app-test`와 Bun의 `bun-app-test.node`가 각각 앱을 열고 닫는다. HelloWorld에서 환영 문구와 600×600 PNG 로고의 파란색 픽셀을 확인한다. RiderApp에서 마우스 이벤트를 뷰에 직접 전달하고 AppKit 편집기에 `서울역 🚆`를 넣는다. React 상태 반영과 Return 뒤 포커스 해제, 입력 영역의 Metal 픽셀 변경 및 표시 시각을 확인한다. 두 앱 모두 실행 후 원본 아카이브의 모든 파일과 내용을 대조했고 변경은 없었다.

기본 RiderApp 검사는 조합 문자열 갱신, 확정 시 한 번만 반영되는지와 포커스를 잃을 때 마지막 음절이 남는지도 확인한다. `UNIKIT_TEST_KOREAN=1` 검사는 먼저 macOS 입력 소스에서 **한국어 두벌식**을 선택해야 한다. 검사 창이 활성화되면 앱 내부 이벤트 큐에 `gksrmf`, Backspace, `f`, Return 키를 넣는다. 시스템 입력기가 `ㅎ → 하 → 한 → 한ㄱ → 한그 → 한글 → 한그 → 한글`을 만드는지, 최종 제어 값과 편집 종료 후 Metal 표시가 일치하는지 확인한다. 다른 앱에는 키 이벤트를 보내지 않는다.

`remote.mjs`는 시스템 JSC와 Bun에서 [공통 RN 이미지 앱](../test/remote-images/index.js)과 로컬 HTTP 서버를 사용한다. 녹색 이미지 응답을 900ms 지연시켜 유휴 상태에서도 완료 통지가 전달되는지 확인한다. 기본 차단, 명시적으로 허용한 포트에서 PNG·GIF의 픽셀과 이벤트 순서, MIME 불일치·초과 크기·리디렉션 거부, 중복 요청 병합, 소스 교체·삭제와 종료 시 연결 해제를 검사한다. `--https`는 인터넷 연결이 필요하다. [GitHub의 React PNG](https://raw.githubusercontent.com/github/explore/main/topics/react/react.png)를 직접 내려받아 288×288 크기, 로드 이벤트와 Metal 중앙 픽셀을 확인한다. 외부 파일이 바뀌면 기대값도 달라질 수 있다.

## Bun 워커와 Metal 표시 성능

`bun run bench:macos`는 소스 빌드의 Bun 워커로 같은 `Motion` 번들을 실행한다. 전체 다시 그리기와 부분 합성을 교대로 5번씩 검사한다. 창을 가리거나 크기를 바꾸지 않는다. 800×600포인트에 100개 텍스트 셀을 놓고 React의 `requestAnimationFrame`으로 40×60포인트 사각형을 5포인트씩 옮긴다. 워밍업 중 한 프레임을 전체 렌더 결과와 픽셀 단위로 대조하고, 이후 300번의 이동과 Skia GPU 작업을 확인한다.

M1 Max 내장 120Hz 화면, 2배율, AC 전원, Release `-O3`, Bun 1.4.5에서 측정했다. 10코어 중 BTLEServer가 약 한 코어를 쓰고 있어 이전 워커의 부분 합성, 수정한 워커의 전체 그리기, 수정한 워커의 부분 합성 순으로 5회 교차했다. `bun run bench:macos -- /path/to/baseline`으로 `bun.mjs`, `bun-worker.mjs`, 측정용 `bun-app-test.node`를 포함한 이전 빌드를 비교에 넣을 수 있다. 그 폴더에 `init.js`도 있으면 이전 빌드만 해당 파일을 쓴다.

워커를 이벤트 기반으로 바꾼 뒤 `60a574b`와 같은 조건으로 부분 합성을 다시 비교했다. 5회 중앙값은 기존 118.02fps(102.46~118.41), 변경 후 119.20fps(118.02~120.00)였다. 두 범위가 겹쳐 속도 향상으로 보지는 않는다. 각각 1,655개 제출 중 표시 시각 누락 10개, 중복 0개였다. 워밍업 이후 측정한 1,490개 간격 중 12.5ms를 넘은 건수는 51→13, 이동 1,500번 중 5포인트씩 움직이지 않은 건수는 32→10이었다. 두 조건 모두 GPU 명령 버퍼 1,500개와 픽셀 대조를 확인했다. 이 검사는 계속 움직이는 화면을 측정하며, 유휴 상태에서 첫 화면을 다시 그리는 지연은 측정하지 않는다.

### 이전 측정: 마이크로태스크 처리 변경

아래 표는 `9dd0b54`에 같은 측정용 뷰를 추가한 빌드와 `a28198e`의 비교다.

| 방식 | 표시 FPS 중앙값 (범위) | 그리기 시작부터 제출까지 p50 | GPU p50 | 표시 시각 누락 / 중복 | 12.5ms 초과 간격 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 이전 워커 · 부분 | 59.90 (59.70–60.00) | 0.532ms | 0.129ms | 6 / 0 | 1467 / 1494 |
| 수정 워커 · 전체 | 118.42 (117.63–119.20) | 0.871ms | 0.123ms | 5 / 0 | 17 / 1495 |
| 수정 워커 · 부분 | 118.03 (117.65–118.42) | 0.419ms | 0.115ms | 1 / 0 | 25 / 1499 |

표시 FPS는 각 실행에서 331개 drawable의 `presentedTime` 중 누락과 중복을 제거하고 처음 30개 유효 간격을 제외해 계산했다. 시간은 각 실행의 p50을 구한 뒤 5회 중앙값을 취했다. 제출까지의 시간은 drawable을 받은 뒤부터 측정한 UI 스레드 경과 시간이다. GPU 시간은 Skia가 실제 그리기에 사용한 Metal 명령 버퍼의 `GPUEndTime - GPUStartTime`이다. 마지막 전체 복사를 포함하며, 복사만 따로 측정하거나 표시 전용 버퍼를 GPU 그리기 시간으로 세지 않았다.

이전에는 Bun이 마이크로태스크에서 예약한 React 작업을 다음 화면 갱신 때 처리했다. 300번 제출에 화면 콜백이 중앙값 601번 필요했다. 이제 워커가 마이크로태스크 직후 대기 중인 작업을 처리해 부분 합성에서 305번으로 줄었다. 전체 그리기와 비교하면 부분 합성은 제출까지의 시간을 줄였지만 FPS 차이는 실행 간 변동 범위 안이었다. 120fps 지속이나 다른 앱의 성능은 확인하지 않았다.

## 시스템 JSC 비교 기록

`node test/macos/fabric.mjs --benchmark`는 시스템 JSC 경로에서 800×600포인트 창을 5번 연다. Bun 워커의 측정값이 아니다. `Motion`은 텍스트가 있는 100개 셀 위에서 `requestAnimationFrame`으로 React 상태를 갱신해 사각형을 이동한다. 화면이 가려지지 않도록 한다. GPU에서 읽은 초기 두 화면의 픽셀 변화와 제출 결과를 확인한다. 회당 331개 drawable의 `presentedTime`에서 0과 중복을 따로 세고, 유효한 첫 30개 간격을 제외한다. FPS는 남은 표시 간격 수를 경과 시간으로 나눈 값이다. 콜백 횟수나 GPU 실행 시간은 아니다.

M1 Max 내장 화면(최대 120Hz, 2배율)에서 5회 측정값은 119.20, 114.61, 116.08, 115.29, 110.31fps였다. 1,655건 중 표시 시각이 없는 19건을 제외했다. 중복은 없었다. 측정한 1,481개 간격 중 64개가 12.5ms를 넘었다. 각 실행의 p50은 8.333ms였지만 120fps를 계속 유지하지는 못했다. 프레임 지연의 원인과 다른 앱의 성능은 확인하지 않았다.
