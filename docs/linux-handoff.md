# Linux x64에서 Clay 개발 이어가기

작업 브랜치는 `feat/clay-linux-handoff`다. 기반은 `ea04bd0`이며, 인계 시점의 `origin/main`(`70fce1c`)에만 있는 6개 커밋은 병합하지 않았다. `main`만 받으면 이 작업이 없다. 빌드 캐시, SDK 바이너리, 테스트용 외부 앱과 서명 키는 Git에 포함하지 않는다.

## 첫 실행

```sh
git clone --branch feat/clay-linux-handoff https://github.com/loopy-lim/unikit-engine.git
cd unikit-engine
git status -sb
uname -m   # x86_64
```

기존 저장소에서는 변경 내용을 먼저 보관한 뒤 `git fetch origin`과 `git switch --track origin/feat/clay-linux-handoff`를 실행한다. 이후 명령은 저장소 루트 기준이다. `runtime/` 안에서 Cargo를 실행하면 기존 Linux 엔진 전용 설정이 적용된다.

Ubuntu 24.04 기준 준비 예시다. Node.js 22.21.1, Bun, rustup의 stable Rust와 `rustfmt`, `clippy`를 PATH에 둔다. 엔진 루트에서 별도 `npm install`은 필요 없다. 테스트가 임시 프로젝트에서 `runtime/js/bun.lock`의 RN 의존성을 설치한다.

```sh
sudo apt-get update
sudo apt-get install -y build-essential pkg-config git curl ca-certificates \
  python3 python3-venv python3-pip unzip zip xz-utils clang lld \
  xvfb xauth fonts-dejavu-core fonts-noto-cjk libxkbcommon-x11-0 \
  libxcursor1 libxi6 libxrandr2 libxcb-shm0 libepoxy0 libexpat1
node -v && bun -v && rustc -V && cargo -V
unset UNIKIT_DESKTOP_HOST
npm run clay:prebuilt
xvfb-run -a npm run test:clay:installed
```

`clay:prebuilt`는 **기존 패치 SDK를 교체**하므로 빈 환경의 첫 실행에만 권장한다. 공식 SDK에서 `destroyed thread host` 종료 경고를 재현했다. 앱 렌더링을 먼저 확인한 뒤 아래 명령으로 패치 SDK를 빌드한다.

```sh
xvfb-run -a npm run clay:source -- --rebuild --jobs 6 --python python3
xvfb-run -a node test/clay/shutdown.mjs
xvfb-run -a npm run test:clay:installed
npm run rust:build
npm run test:rust:network -- --https
cargo test --locked --manifest-path runtime/rust/Cargo.toml --workspace
```

실제 데스크톱에서는 의존성이 설치된 기존 RN 앱을 지정한다. `doctor` 결과의 `engine`은 `clay`여야 한다. 앱에 UniKit 패키지나 설정을 추가하지 않는다.

```sh
APP=/absolute/path/to/react-native-app
node bin/unikit-engine.mjs doctor "$APP"
node bin/unikit-engine.mjs dev "$APP"
node bin/unikit-engine.mjs package "$APP" --id dev.example.notes --output ./Notes
./Notes/start
```

## 검증한 범위와 다음 작업

1. **Linux 네이티브 소스 빌드부터 확인한다.** 지금까지는 Mac에서 Linux x64로 교차 빌드한 패치 SDK와 Rust 바이너리를 Debian x64 컨테이너의 Xvfb에서 실행했다. 종료·입력·스크롤·이미지·창 크기 변경·이동 패키지를 확인했다. 빈 Linux 호스트에서 Habitat 동기화부터 SDK 설치까지는 미검증이다. 실패하면 `src/clay-source.mjs`의 `dependencies`, `sourceTarget`, GN·Ninja 로그 순으로 확인한다. 공식 SDK 통과만으로 종료 문제가 해결됐다고 판단하지 않는다.
2. **Android는 ARM64 대상이다.** [빌드 방법](clay.md#android-arm64)에 따라 `ANDROID_HOME`과 두 NDK를 준비한다. `npm run clay:android` 후 ARM64 전용 에뮬레이터에서 `ANDROID_SERIAL`을 지정하고 `node test/clay/android-shutdown.mjs`, `node test/clay/android.mjs`, `node test/macos/network.mjs --android --clay --https`를 실행한다. Mac의 API 36 ARM64 에뮬레이터에서 통과했다. 일반 Linux x64 KVM의 x86_64 AVD는 이 APK와 ABI가 다르다. `adb reverse`는 필요 없다. 네트워크 검사는 `dev.unikit.networktest`를 재설치한다.
3. **호환성은 RN API별로 추적한다.** `npm run audit:rust -- --strict`는 기존 Rust 호스트의 미등록 모듈이 남아 실패하는 것이 현재 기준이다. Clay 전용 검사와 구분한다. 실제 IME 조합, 접근성, Native Animated, SVG, 복합 스크롤, 앱별 네이티브 모듈은 남은 작업이다. Windows x64는 교차 빌드만 확인했고 macOS x64의 Rosetta 실행은 멈췄다. 실기기 배포·스토어 서명은 검증하지 않았다.
4. **원격 변경은 별도로 통합한다.** `git log --oneline HEAD..origin/main`으로 확인한다. `runtime/portable/`의 Hermes·Metal·Fabric, `src/macos.mjs`, 문서와 테스트가 겹친다. 통합 후 Apple 호스트의 회귀 검사도 다시 실행한다.

## 코드 위치

- 기본 엔진과 패키징: `src/engine-defaults.mjs`, `bin/unikit-engine.mjs`, `src/rust-package.mjs`. Linux ARM64는 기존 호스트가 기본이다. `--engine legacy`는 기존 Linux 호스트, `--engine rust`는 자체 Rust 렌더러다. Clay 실패 시 자동 전환하지 않는다.
- RN → Fabric → Clay: `src/rust-fabric.mjs`, `src/clay-tree.mjs`, `runtime/rust/clay/src/{bridge.lynxml,sdk.rs,main.rs}`. SDK가 레이아웃·텍스트·스크롤·픽셀을 담당한다. Rust는 창·콜백·서비스를 연결한다.
- 네트워크와 이미지: `runtime/portable/core/network/`, `runtime/rust/network/`, `src/rust-{network,images}.mjs`. 인증·쿠키·요청 정책을 우회해 외부 URL을 Clay에 바로 넘기지 않는다.
- 모바일: `src/mobile.mjs`, `runtime/rust/{clay-mobile,android,ios}/`. Android는 WebView Worker에서 JS를 실행하고 네이티브 View에 Clay 픽셀을 표시한다. iOS의 기본 호스트는 Swift·JSC·Rust다.

자세한 동작은 [Clay 빌드·검증](clay.md), [Rust 비교 경로](rust.md), [플랫폼별 현황](../STATUS.md)을 참고한다.
