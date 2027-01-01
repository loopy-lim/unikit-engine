# UniKit Engine 개발 문서

기존 bare React Native 앱을 **macOS 또는 Linux의 독립 창**에서 엽니다. 웹뷰나 Expo 런타임을 띄우지 않습니다. Vite 웹 앱에 데스크톱 창을 추가하려면 [Starter의 Tauri 가이드](https://unikit.ll3.kr/docs?topic=platforms)를 보세요.

[Engine 제품 페이지](https://unikit.ll3.kr/engine) · [Starter CLI로 연결하기](https://unikit.ll3.kr/docs?topic=engine) · [현재 검증 범위](../STATUS.md)

## 처음 실행할 때

소스 체크아웃에서는 지원되는 데스크톱의 기본 엔진이 [Clay](clay.md)입니다. Linux x64에서는 [개발 환경 준비와 첫 빌드](linux-handoff.md)부터 진행하세요. 아래 표는 기존 호스트(`--engine legacy`)와 macOS 로컬 npm 패키지 기준입니다.

앱에 설치된 버전을 확인하세요. 현재 기준은 React `19.3.0`, React Native `0.89.1`, Metro `0.88.2`, `@react-native/metro-config` `0.89.1`입니다. Node.js는 `^22.13.0 || ^24.3.0 || >=26.0.0`을 사용합니다. 앱 코드와 빌드 설정은 현재 사용자 권한으로 실행됩니다.

| 내 환경 | 처음 한 번 | 개발할 때 | 결과물 |
| --- | --- | --- | --- |
| macOS 26 이상 · Apple Silicon | [로컬 npm 패키지 제작](macos.md#런타임-패키지-만들기) → [앱에 설치](macos.md#앱-프로젝트에서-설치와-빌드-hermes--rustra-패키지) | Hermes와 Rustra로 번들 한 번 실행 | `.app` 또는 `.dmg` |
| Linux x86_64 | [빌드 조건](../runtime/README.md#빌드-조건) → [호스트 빌드](linux.md#실행) | Metro와 Fast Refresh | 로컬 AOT 또는 [앱 폴더](linux.md#linux에서-앱-폴더-만들기) |

npm에 아직 공개하지 않았습니다. macOS에서는 `.tgz`를 설치한 앱 안에서 `npx unikit-engine`을 사용하세요. Linux에서는 빌드한 저장소의 `bin/unikit-engine.mjs`를 직접 실행합니다. 다른 운영체제를 지정해도 해당 운영체제를 에뮬레이션하지 않습니다.

## 실행 단계별 확인 사항

| 명령 | 무엇을 확인하나요? | 문제가 생겼다면 |
| --- | --- | --- |
| `doctor` | 앱 이름, 진입점, 설치 버전, 호스트 경로 | `app.json`의 `name`과 `package.json`의 `main`을 확인합니다. 기본값과 다르면 `--app NAME` 또는 `--entry FILE`을 사용합니다. |
| `dev` | 첫 화면, 입력, 스크롤, 앱에서 쓰는 네이티브 모듈 | `doctor`는 그래픽 세션과 모듈 호환성을 검사하지 않습니다. [macOS 지원 범위](macos.md#이미지와-텍스트-입력)와 [Linux 앱 동작](linux.md#linux-앱-동작)을 비교하세요. |
| `build` → `run` | 마지막으로 빌드한 버전이 열리는지 | `run`은 소스를 다시 읽지 않습니다. 새 코드를 반영하려면 `build`부터 다시 실행합니다. |
| `package` | 앱을 다른 위치에서 실행할 수 있는지 | [macOS 서명과 설치](macos.md#앱-프로젝트에서-설치와-빌드-hermes--rustra-패키지), [Linux 설치](linux.md#linux에서-앱-폴더-만들기), [재배포 조건](third-party.md)을 확인하세요. |

## 기능별로 찾아보기

| 작업 | macOS | Linux |
| --- | --- | --- |
| 앱 변경 반영 | [서명된 Hermes 업데이트](macos.md#hermes-ota) | [개발 모드와 디버거](linux.md#개발-모드) |
| 이미지와 네트워크 | [이미지 로딩과 한글 입력](macos.md#이미지와-텍스트-입력) | [네트워크 요청](linux.md#네트워크-요청) |
| 창과 시스템 연동 | [AppKit 예제](../test/macos/README.md) | [여러 창](linux.md#같은-앱을-여러-창으로-열기) · [딥링크](linux.md#시작-url과-실행-중-딥링크) · [로컬 알림](linux.md#linux-로컬-알림) |
| 변경 검증 | [macOS 검사](macos.md#검사) | [Linux 검사](linux.md#검사) |

## 런타임에 기여할 때

- [iOS 페르소나 · 휴대폰 뷰포트 · macOS Swift 모듈 자동 연결](ios-persona-and-swift.md)에서 휴대폰 고정/해제 뷰포트, `--profile ios-phone`, macOS Swift/AVFoundation 카메라 자동 연결과 다음 작업을 확인하세요.
- [RN 공통 호환성 격차](compatibility-gaps.md)에서 아직 남은 기능·검증 공백과 공통 계층 우선 원칙을 확인하세요.
- [런타임 구조](../runtime/README.md)에서 소스 빌드와 렌더링, 이벤트 처리를 살펴보세요.
- [네이티브 ABI 검사](../test/abi/README.md)로 C·C++와 Rust 사이의 데이터 전달을 확인하세요.
- Linux ARM64는 실험 단계입니다. [Windows 카운터](../test/windows/README.md)는 전용 예제로, 임의의 React Native 앱을 여는 호스트가 아닙니다.
