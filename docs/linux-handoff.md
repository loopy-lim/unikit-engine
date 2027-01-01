# Linux x64에서 Clay 개발 이어가기

`main`에서 Clay 개발을 이어간다. 빌드 캐시, SDK 바이너리, 테스트용 외부 앱과 서명 키는 Git에 포함하지 않는다.

## 첫 실행

```sh
git clone --branch main https://github.com/loopy-lim/unikit-engine.git
cd unikit-engine
git status -sb
uname -m   # x86_64
```

기존 저장소에서는 변경 내용을 먼저 보관한 뒤 `git switch main`과 `git pull --ff-only origin main`을 실행한다. 이후 명령은 저장소 루트 기준이다. `runtime/` 안에서 Cargo를 실행하면 기존 Linux 엔진 전용 설정이 적용된다.

Ubuntu 24.04 기준 준비 예시다. Node.js 22.21.1, Bun, rustup의 stable Rust와 `rustfmt`, `clippy`를 PATH에 둔다. 엔진 루트에서 별도 `npm install`은 필요 없다. 테스트가 임시 프로젝트에서 `runtime/js/bun.lock`의 RN 의존성을 설치한다.

```sh
sudo apt-get update
sudo apt-get install -y build-essential pkg-config git curl ca-certificates \
  python3 python3-venv python3-pip unzip zip xz-utils clang lld \
  xvfb xauth fonts-dejavu-core fonts-noto-cjk libxkbcommon-x11-0 \
  libxcursor1 libxi6 libxrandr2 libxcb-shm0 libepoxy0 libexpat1 libfontconfig1-dev
node -v && bun -v && rustc -V && cargo -V
unset UNIKIT_DESKTOP_HOST
```

처음부터 검증할 때는 빈 작업 디렉터리를 지정한다. 설치된 패치 SDK를 다시 검사할 때는 작업 디렉터리 생성과 `clay:source` 명령 대신 `xvfb-run -a bun run clay:build`를 쓴다. Fontconfig 도입 전의 Linux 패치 SDK는 `--rebuild`가 필요하다. `clay:prebuilt`는 설치된 SDK를 종료 패치가 없는 공식 SDK로 교체하므로 비교용으로만 쓴다.

```sh
mkdir -p .build
WORK=$(mktemp -d "$PWD/.build/clay-native.XXXXXX")
xvfb-run -a bun run clay:source -- --rebuild --work-dir "$WORK" --jobs 6 --python python3
xvfb-run -a node test/clay/shutdown.mjs
xvfb-run -a bun run test:clay:installed
bun run rust:build
xvfb-run -a bun run test:rust:network -- --https
node --test test/rust-*.test.mjs test/timers.test.mjs test/clay-*.test.mjs
cargo test --locked --manifest-path runtime/rust/Cargo.toml --workspace
cargo fmt --manifest-path runtime/rust/Cargo.toml --all -- --check
cargo clippy --locked --manifest-path runtime/rust/Cargo.toml --workspace --all-targets -- -D warnings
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

1. **Linux x64 네이티브 빌드를 확인했다.** Omarchy에서 빈 작업 디렉터리로 Lynx 체크아웃, Habitat 동기화, GN, Ninja 3,973단계, 종료 검사, SDK 설치를 마쳤다. Node 26.13.0, Bun 1.4.3, Rust 1.100.1, Python 3.14.8과 Xvfb를 썼다. 별도 경로에 설치한 공식 SDK에서는 `destroyed thread host`와 `Maybe leaked`를 재현했다. 패치 SDK에서는 빈 창·커밋 대기·편집 중 종료를 5회 반복해 통과했다.
   - RiderApp `5c45395`를 수정하지 않고 `dev`와 이동한 패키지에서 목적지를 `Station`으로 편집하고 Activity 탭을 열었다. 두 프로세스 모두 SIGTERM으로 143을 반환했다. 이미지 70개와 저장값 `서울🚆` 복원은 별도 RN 픽스처로 검사했다.
   - 임시 HOME·DBus·Xvfb에서 Fcitx5 Hangul의 XIM `UseOnTheSpot=True`와 조합 표시를 켰다. 두벌식 `gksrmf`와 공백을 입력해 조합 중 `한`과 확정 후 `한글`을 화면에서 확인했다. RN `topChange`는 `한`, `한글`, `한글 ` 순서였다. Wayland·다른 입력기는 미검증이다.
2. **Android는 ARM64 대상이다.** [빌드 방법](clay.md#android-arm64)에 따라 `ANDROID_HOME`과 두 NDK를 준비한다. Linux에서 `bun run clay:android`와 [APK 정적 검사](clay.md#android-arm64)를 통과했다. 최신 호스트를 검사하려면 전용 ARM64 에뮬레이터의 `ANDROID_SERIAL`을 지정한 뒤 `node test/clay/android-shutdown.mjs`, `node test/clay/android.mjs`, `node test/macos/network.mjs --android --clay --https`를 실행한다. Mac의 API 36 ARM64 에뮬레이터에서 통과한 것은 이전 빌드다. 일반 Linux x64 KVM의 x86_64 AVD는 이 APK와 ABI가 다르다. `adb reverse`는 필요 없다. 네트워크 검사는 `dev.unikit.networktest`를 재설치한다.
3. **호환성은 RN API별로 추적한다.** `bun run audit:rust -- --strict`는 기존 Rust 호스트의 미등록 모듈이 남아 실패하는 것이 현재 기준이다. `bun run audit:clay -- --strict`도 통과하지 않는다. RiderApp의 네이티브 애니메이션 완료 콜백과 별도 RN 앱의 이동·투명도 및 SVG 도형·그라데이션 픽셀을 확인했다. 접근성, 나머지 애니메이션과 SVG 기능, 같은 축의 중첩 스크롤과 앱별 네이티브 모듈은 추가 구현·검증이 필요하다. Windows x64는 교차 빌드만 확인했고 macOS x64의 Rosetta 실행은 멈췄다. 실기기 배포·스토어 서명은 검증하지 않았다.
4. **Apple 호스트 회귀 검사는 Mac에서 진행한다.** `runtime/portable/`의 Hermes·Metal·Fabric 변경과 공통 번들러가 함께 동작하는지 [macOS 검사](macos.md#검사)로 확인한다. Hermes와 Hermes + Rustra는 `hermes-stable` 변환을 쓰고 나머지 엔진은 기본 프로필을 쓴다.

## 코드 위치

- 기본 엔진과 패키징: `src/engine-defaults.mjs`, `bin/unikit-engine.mjs`, `src/rust-package.mjs`. Linux ARM64는 기존 호스트가 기본이다. `--engine legacy`는 기존 Linux 호스트, `--engine rust`는 자체 Rust 렌더러다. Clay 실패 시 자동 전환하지 않는다.
- RN → Fabric → Clay: `src/rust-fabric.mjs`, `src/clay-tree.mjs`, `runtime/rust/clay/src/{bridge.lynxml,sdk.rs,main.rs}`. SDK가 레이아웃·텍스트·스크롤·픽셀을 담당한다. Rust는 창·콜백·서비스를 연결한다.
- 네트워크와 이미지: `runtime/portable/core/network/`, `runtime/rust/network/`, `src/rust-{network,images}.mjs`. 인증·쿠키·요청 정책을 우회해 외부 URL을 Clay에 바로 넘기지 않는다.
- 모바일 Clay 기본 경로: `src/fabric-mobile.mjs`, `runtime/fabric/`, `runtime/rust/clay-mobile/`. 앱의 RN 런타임과 네이티브 모듈을 유지한다. `src/mobile.mjs`와 WebView Worker·Swift/JSC 호스트는 `--standalone` 비교 경로다. 위 Android 종료·네트워크·카운터 검사는 독립 호스트용이다. RN 통합은 `ANDROID_SERIAL=emulator-5554 node test/clay/fabric-android.mjs /path/to/bare-app`으로 검사한다. ARM64 번역을 제공하는 x86_64 AVD는 실기기와 구분한다.
- iOS는 macOS에서 [Simulator 검사](clay.md#ios-simulator-실험-인계)를 실행한다. Intel과 Apple Silicon 모두 기존 RN 프로젝트에 Clay를 연결한다. Intel VM에서 `SIMULATOR_UDID`로 전용 iPhone을 지정해 `node test/clay/fabric-ios.mjs /path/to/bare-app --ui`를 통과했다. 이 결과는 ARM64 시뮬레이터 실행이나 실제 iPhone 검증이 아니다.

자세한 동작은 [Clay 빌드·검증](clay.md), [Rust 비교 경로](rust.md), [플랫폼별 현황](../STATUS.md)을 참고한다.
