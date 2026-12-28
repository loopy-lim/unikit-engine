# UniKit Desktop

기존 bare React Native 앱을 Linux 데스크톱 창에서 실행하는 실험용 CLI와 네이티브 런타임입니다. 앱의 Metro 설정으로 `ios` 번들을 만들고, React Native Fabric과 Yoga로 계산한 UI를 Skia로 그립니다. 메인 JS는 Bun의 JavaScriptCore, UI Worklet은 Hermes에서 실행합니다. 웹뷰를 사용하지 않습니다.

| 환경 | 실행할 수 있는 범위 |
| --- | --- |
| Linux x86_64 | Metro 개발 모드, Fast Refresh, AOT 빌드·재실행, 앱 폴더 패키징 |
| Linux ARM64 | 네이티브 ABI 검사, 실험용 빌드 경로와 교차 패키징. 앱 검사는 QEMU에서 수행 |
| macOS | AppKit에서 React Native 카운터 예제 실행, C/C++ ↔ Rust ABI 검사 |
| Windows | x64·ARM64 네이티브 ABI 검사, x64 Win32 카운터 예제. 범용 앱 호스트는 제공하지 않음 |

[현재 검증 범위](STATUS.md) · [Linux 사용법](docs/linux.md) · [런타임 빌드와 구조](runtime/README.md) · [Mac 예제](test/macos/README.md) · [Windows 예제](test/windows/README.md) · [ABI 검사](test/abi/README.md)

## Linux에서 앱 실행

[빌드 조건](runtime/README.md#빌드-조건)을 먼저 확인하세요. Node.js `^22.13.0 || ^24.3.0 || >=26.0.0`, Bun, rustup, Clang·LLD 23과 시스템 개발 라이브러리가 필요합니다. 앱은 React 19.3.0, React Native 0.89.1, Metro 0.88.2, `@react-native/metro-config` 0.89.1을 설치한 프로젝트를 기준으로 합니다.

```sh
git clone https://github.com/loopy-lim/unikit-desktop.git
cd unikit-desktop
bun run bootstrap
bun run runtime:build

APP=/absolute/path/to/your-react-native-app
./bin/unikit-desktop.mjs doctor "$APP"
./bin/unikit-desktop.mjs dev "$APP"
```

처음 두 빌드 명령은 엔진 소스와 도구 체인을 내려받아 호스트를 만듭니다. 이후에는 `dev`부터 실행할 수 있습니다. `doctor`는 버전과 경로를 확인하며, 앱의 모든 네이티브 모듈이 동작하는지까지 검사하지는 않습니다. 앱과 빌드 설정은 현재 사용자 권한으로 실행되므로 신뢰하는 프로젝트만 사용하세요.

```sh
./bin/unikit-desktop.mjs build "$APP"
./bin/unikit-desktop.mjs run "$APP"
```

`run`은 마지막으로 성공한 AOT 빌드를 실행합니다. 소스가 바뀌면 `build`를 다시 실행하세요. [패키징·서명·설치](docs/linux.md#linux에서-앱-폴더-만들기), [디버거](docs/linux.md#js-디버거-연결), [네트워크 제한](docs/linux.md#네트워크-요청)은 별도 문서에 있습니다.

## macOS에서 카운터 실행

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
- macOS와 Windows: 각각 `bash test/macos/check.sh`, `bash test/windows/check.sh`로 창을 표시하지 않고 마운트, 크기 변경, 클릭 두 번과 해제를 검사합니다.
- 각 플랫폼: `python3 -B test/abi/check.py --native`로 현재 CPU에서 C17·C++20과 Rust 사이의 데이터 전달을 검사합니다. Windows에서는 `python`을 사용하세요.

## 소스와 배포

공개 저장소에는 소스와 검사용 코드만 포함합니다. 미리 빌드한 호스트, 외부 앱, 서명 키나 배포 승인된 설치 파일은 제공하지 않습니다. 이 프로젝트 자체에는 아직 별도 오픈소스 라이선스가 지정되지 않았습니다. 의존성 패치와 바이너리 재배포 조건은 [외부 구성 요소 고지](docs/third-party.md)를 참고하세요.
