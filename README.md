<p align="center">
  <a href="https://unikit.ll3.kr/engine"><img src=".github/engine.svg" alt="UniKit Engine — React Native 데스크톱 런타임" width="100%" /></a>
</p>

기존 React Native 앱을 macOS와 Linux에서 웹뷰 없이 실행합니다.

[제품 페이지](https://unikit.ll3.kr/engine) · [개발 문서](docs/README.md) · [지원 범위](STATUS.md) · [Starter 연결](https://unikit.ll3.kr/docs?topic=engine)

[Linux x64 개발 인계: 첫 빌드, 검증, 남은 작업](docs/linux-handoff.md)

## 바로 실행

의존성을 설치한 bare React Native 0.89.1 앱을 준비하세요. **아직 npm에 공개하지 않았습니다.** 아래에서 내 컴퓨터에 맞는 준비 단계를 한 번만 진행한 뒤 앱 폴더에서 실행하세요.

| 환경 | 처음 한 번 | 앱 폴더에서 실행 |
| --- | --- | --- |
| macOS 26 이상 · Apple Silicon | [로컬 패키지 설치](#macos에서-앱-실행) | `npx unikit-engine` |
| Linux x86_64 | [소스에서 호스트 빌드](#linux에서-앱-실행) | `/path/to/unikit-engine/bin/unikit-engine.mjs dev` |

별도 설정 파일이나 초기화 명령 없이 현재 OS, 앱 이름과 진입점을 찾습니다. 처음에는 `dev` 대신 `doctor`로 경로와 버전을 확인하세요. 플랫폼 전용 네이티브 모듈은 별도 구현이 필요할 수 있습니다.

[UniKit Starter의 저장소 CLI](https://github.com/loopy-lim/unikit/tree/main/starter)를 사용한다면 `unikit engine`도 같은 동작을 합니다. `unikit dev desktop`은 Vite 앱을 Tauri 웹뷰로 여는 별도 명령입니다.

## 지원 범위

| 환경 | 실행할 수 있는 범위 |
| --- | --- |
| Linux x86_64 | Metro 개발 모드, Fast Refresh, AOT 빌드·재실행, 앱 폴더 패키징 |
| Linux ARM64 | 네이티브 ABI 검사, 실험용 빌드 경로와 교차 패키징. 앱 검사는 QEMU에서 수행 |
| macOS | [C++ Fabric·Skia·Metal 호스트](docs/macos.md)로 로컬 npm 설치, `.app` 빌드와 DMG 설치 확인. 번들·HTTPS 이미지와 한글 두벌식 입력 지원 |
| Windows | x64·ARM64 네이티브 ABI 검사, x64 Win32 카운터 예제. 실험용 Rust 호스트는 x64 교차 빌드 확인 |
| iOS | Apple Silicon 시뮬레이터용 `.app`과 UIKit·JavaScriptCore 호스트. RN 번들과 Rust 프레임은 별도 하네스에서 검증. 홈 화면에서 실행은 미확인 |
| Android | ARM64 디버그 APK. 에뮬레이터에서 Clay 카운터 탭·입력·스크롤·저장값 복원 확인. 원본 RouteWishlist의 검색·장바구니는 기존 Rust 렌더러에서 확인 |

[macOS 사용법](docs/macos.md) · [Linux 사용법](docs/linux.md) · [런타임 빌드와 구조](runtime/README.md) · [Mac 예제](test/macos/README.md) · [Windows 예제](test/windows/README.md) · [ABI 검사](test/abi/README.md)

## 기존 RN 앱을 Clay로 실행하기

소스 체크아웃에서 macOS ARM64·x64, Linux x64, Windows x64의 기본 엔진은 Clay입니다. 앱 소스, Metro 설정, 앱 의존성은 바꾸지 않습니다. 저장소 루트에서 Lynx 4.3.0과 종료 순서 수정 패치를 빌드한 뒤 앱을 실행하세요. 첫 빌드에는 [네이티브 빌드 도구와 그래픽 세션](docs/clay.md#실행)이 필요합니다.

```sh
npm run clay:build
node bin/unikit-engine.mjs dev /path/to/app
```

macOS ARM64와 Linux x64 컨테이너에서 RN 앱 실행·입력·패키지 재실행을 확인했습니다. Windows x64는 교차 빌드까지 확인했습니다. Android ARM64는 별도 소스 빌드가 필요하고, iOS는 기존 Rust 호스트를 사용합니다. [Clay 빌드·패키징과 제약](docs/clay.md)

```sh
npm run clay:android
node bin/unikit-engine.mjs package /path/to/app --platform android --id dev.example.notes --output ./Notes.apk
```

## RN + Rust 엔진 미리 사용하기

직접 작성한 C++ 호스트 없이 실행하는 [실험용 Rust 엔진](docs/rust.md)입니다. 저장소 루트에서 Rust로 창과 렌더러를 빌드한 뒤 기존 RN 앱을 지정하세요.

```sh
npm run rust:build
node bin/unikit-engine.mjs dev /path/to/app --engine rust
```

`Switch`, `Modal`, `SafeAreaView`, `Alert.alert`는 `src/rn/`에서 React Native와 TypeScript로 구현했습니다. 기존 macOS 엔진에서도 사용합니다. `--engine rust`는 자체 렌더러로 장면을 유지하고 변경 영역만 다시 그립니다. 중첩 휠 스크롤, `scrollTo`·`scrollToEnd`, 번들 이미지 캐시를 지원합니다. Rust 데스크톱 경로에서 `TextInput`, 네트워크, SQLite 저장소와 실행 폴더 패키징을 사용할 수 있습니다. 기존 macOS·Linux 호스트는 `--engine legacy`로 선택합니다. GPU 합성, 접근성, 기본 모듈 및 배포 기능은 엔진별로 다릅니다. [모바일 및 패키징 명령](docs/rust.md#빌드와-설치)

## CLI

`unikit-engine`은 `unikit-engine dev`와 같습니다. 다른 앱은 `unikit-engine ./MyApp`처럼 경로를 지정하세요. `doctor`는 실행 환경을 확인하고, `build`는 앱을 빌드하며, `run`은 마지막 빌드를 엽니다.

앱 이름은 `app.json`의 `name`을 사용합니다. 파일이 없으면 `package.json`의 `name`을 사용합니다. 진입점은 `package.json`의 `main` 또는 `index`입니다. 실제 등록명이나 진입점이 다르면 `--app NAME` 또는 `--entry FILE`로 지정하세요. `--platform ios`는 Rust 호스트를 선택합니다. Android는 지원되는 macOS·Linux 소스 빌드에서 Clay를 기본 선택합니다.

기존 `unikit-desktop` 명령과 `bun run desktop`은 호환용으로 남겨 두었습니다. Linux 캐시·저장소 경로와 서명 네임스페이스, `UNIKIT_DESKTOP_*` 환경 변수는 그대로 사용합니다.

## Linux에서 앱 실행

다음은 Fast Refresh와 AOT가 필요한 기존 Linux 호스트용 명령입니다. Clay는 [위 절차](#기존-rn-앱을-clay로-실행하기)를 사용하세요.

[빌드 조건](runtime/README.md#빌드-조건)을 먼저 확인하세요. Node.js `^22.13.0 || ^24.3.0 || >=26.0.0`, Bun, rustup, Clang·LLD 23과 시스템 개발 라이브러리가 필요합니다. 앱은 React 19.3.0, React Native 0.89.1, Metro 0.88.2, `@react-native/metro-config` 0.89.1을 설치한 프로젝트를 기준으로 합니다.

```sh
git clone https://github.com/loopy-lim/unikit-engine.git
cd unikit-engine
bun run bootstrap
bun run runtime:build

APP=/absolute/path/to/your-react-native-app
./bin/unikit-engine.mjs doctor "$APP" --platform linux --engine legacy
./bin/unikit-engine.mjs dev "$APP" --engine legacy
```

처음 두 빌드 명령은 엔진 소스와 도구 체인을 내려받아 호스트를 만듭니다. 이후에는 `dev`부터 실행할 수 있습니다. `doctor`는 버전과 경로를 확인하며, 앱의 모든 네이티브 모듈이 동작하는지까지 검사하지는 않습니다. 앱과 빌드 설정은 현재 사용자 권한으로 실행되므로 신뢰하는 프로젝트만 사용하세요.

```sh
./bin/unikit-engine.mjs build "$APP" --engine legacy
./bin/unikit-engine.mjs run "$APP" --engine legacy
```

`run`은 마지막으로 성공한 AOT 빌드를 실행합니다. 소스가 바뀌면 `build`를 다시 실행하세요. [패키징·서명·설치](docs/linux.md#linux에서-앱-폴더-만들기), [디버거](docs/linux.md#js-디버거-연결), [네트워크 제한](docs/linux.md#네트워크-요청)은 별도 문서에 있습니다.

## macOS에서 앱 실행

macOS 26.0 이상 Apple Silicon용 로컬 패키지는 Hermes + Rustra를 사용합니다. [제작 방법](docs/macos.md)에 따라 엔진 저장소에서 `npm run pack:macos`를 한 번 실행합니다. `.build/macos/`에 만들어진 패키지를 **앱 폴더**에서 설치하세요.

```sh
npm install -D /absolute/path/to/unikit-bridge-engine-0.1.0-alpha.0.tgz
npx unikit-engine
```

기본 앱에는 Bun이 필요 없습니다. RN `fetch`, `XMLHttpRequest`, `WebSocket`은 별도 등록 없이 HTTPS·WSS로 통신합니다. `FormData` 업로드, `Blob`·`FileReader`, 앱 실행 중 유지되는 세션 쿠키와 macOS 테마 감지도 지원합니다. [지원하는 요청과 제한](docs/macos.md#hermes-네트워크)을 확인하세요. [서명된 Hermes OTA](docs/macos.md#hermes-ota)로 앱 코드만 교체할 수 있습니다. Bun API나 네이티브 모듈이 필요하면 엔진 저장소에서 `bash runtime/portable/build-macos.sh`로 빌드한 뒤 `./bin/unikit-engine.mjs /path/to/app --engine bun`으로 실행하세요.

`build`는 `dist/`에 독립 실행 `.app`을 만들고 `package`는 다시 빌드해 `.dmg`까지 만듭니다. 로컬 검사용 서명이며 Apple 공증은 받지 않았습니다. `dev`는 프로덕션 JS 번들을 한 번 실행합니다. Fast Refresh와 Linux용 AOT는 지원하지 않습니다.

### 별도 AppKit 카운터 예제

Xcode, Rust 1.88 이상, 위 Node.js 버전과 Bun이 설치된 Mac에서 저장소 루트로 이동해 실행하세요. Linux용 `bootstrap`은 필요하지 않습니다.

```sh
bash test/macos/check.sh --show
```

`Result: 28` 버튼을 누르면 React의 상태가 `35`, `42`로 바뀝니다. 이 예제는 React Native의 JS 렌더러와 전용 AppKit 어댑터를 사용합니다. 임의의 앱을 여는 Linux CLI나 C++ Fabric·Skia 호스트를 macOS로 이식한 버전은 아닙니다.

## Windows에서 카운터 실행

[Windows 준비 사항](test/windows/README.md)을 확인한 뒤 Git Bash에서 실행하세요. Mac과 동일한 React Native 컴포넌트와 Rust 명령을 사용하며, AppKit 대신 Win32 버튼을 만듭니다. JS 엔진은 Node.js 26.13.0의 V8입니다.

```sh
bash test/windows/check.sh --show
```

## 검사

- Linux: `bun run test`로 CLI를 검사합니다. 호스트 빌드 후 `bun run runtime:test`와 `bun run test:linux`를 실행합니다. [통합 검사 의존성](docs/linux.md#검사)은 별도입니다.
- macOS: 호스트 빌드 후 `npm run test:macos:network`로 Hermes 네트워크를, `node test/macos/fabric.mjs`로 이미지·입력과 렌더링을, `node test/macos/apps.mjs /path/to/HelloWorld /path/to/RiderApp`으로 원본 앱을 검사합니다.
- macOS와 Windows: 각각 `bash test/macos/check.sh`, `bash test/windows/check.sh`로 창을 표시하지 않고 마운트, 크기 변경, 클릭 두 번과 해제를 검사합니다.
- 각 플랫폼: `python3 -B test/abi/check.py --native`로 현재 CPU에서 C17·C++20과 Rust 사이의 데이터 전달을 검사합니다. Windows에서는 `python`을 사용하세요.

## 소스와 배포

공개 저장소에는 소스와 검사용 코드만 포함합니다. 미리 빌드한 호스트, 외부 앱, 서명 키나 배포 승인된 설치 파일은 제공하지 않습니다. 이 프로젝트 자체에는 아직 별도 오픈소스 라이선스가 지정되지 않았습니다. 의존성 패치와 바이너리 재배포 조건은 [외부 구성 요소 고지](docs/third-party.md)를 참고하세요.
