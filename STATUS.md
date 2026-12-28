# 검증 범위

UniKit Engine은 개발 중인 실험판이다. Linux와 macOS 호스트의 지원 범위가 다르다. 카운터 예제, ABI 검사, 앱 실행을 서로 다른 검증 단계로 구분한다.

## Linux

| 대상 | 확인한 동작 | 확인하지 못한 범위 |
| --- | --- | --- |
| x86_64 | Metro·Fast Refresh, AOT, 앱 폴더 패키징, 임시 키를 이용한 서명·설치, SQLite 재실행 | 임의의 RN 모듈, 설치 파일의 공식 배포 |
| ARM64 | 새 호스트 빌드 디렉터리에서 교차 컴파일, QEMU Cortex-A53·A55·max에서 실행·입력·종료와 재배치 | 빈 엔진 캐시에서 ARM64 네이티브 호스트 빌드, 실기기 앱 실행 |
| 그래픽 | Xvfb와 헤드리스 Wayland, Lavapipe 대기·제출·매핑 실패 후 CPU 복구, 부분 갱신과 크기 변경 | 물리 GPU, DRM, 120Hz, 다중 모니터 성능 |

네이티브 94개, CLI 28개, Linux 앱 픽스처 52개, 헤드리스 Wayland 8개 모드를 검사했다. ARM64 교차 빌드는 대상 엔진·sysroot·Skia·도구 체인을 미리 준비한 환경에서 실행했다. 세 QEMU 모델에서 각각 Metro·Fast Refresh, 통신 정책, 요청 중 종료, 경고창, 재시작, 보안 입력을 포함한 12개 시나리오를 통과했다. Metro 서버는 x86_64에서 실행했다.

### 원본 앱

앱의 소스와 설정을 바꾸지 않고 다음 시나리오를 검사했다. [사용한 버전과 판정 기준](docs/linux.md#검사)을 참고한다.

| 앱 | 실행·정상 종료 | 사용자 시나리오 |
| --- | --- | --- |
| HelloWorld | 통과 | 크기·테마 복원, Metro 연결 해제, AOT 빌드와 재실행 통과 |
| RiderApp | 통과 | 목적지 편집과 Activity → Upcoming rides → JFK Airport 통과 |
| UzRatesApp | 통과 | 실제 환율 표시 보류. 오류 화면, 재시도와 Settings → Rates 복귀는 확인 |

최근 실행에서 UzRatesApp이 `Rates unavailable`과 `Retry`를 표시했고 별도 CBU API 요청도 연결 시간 초과로 끝났다. 애플리케이션 실행은 3/3이지만 실시간 환율은 확인하지 못했다. `test/original-apps.py`는 이 경우 `APPS_BLOCKED`로 종료한다. `US Dollar`가 실제로 표시되고 세 앱 모두 통과하기 전에는 전체 승인으로 간주하지 않는다.

### 알려진 제약

- 이미지 캐시의 32MiB·128개 한도에는 표시 중인 노드와 임시 디코드 버퍼가 포함되지 않는다. 정적 GIF·WebP만 지원한다. 같은 프로세스에서 설정 객체를 닫고 다시 열 때 GIO 메모리 경고 수신이 끊긴 사례가 있다. F5는 객체를 유지하고 Ctrl+R은 프로세스를 교체한다.
- 병렬 검사에서 Wayland의 저장 취소 응답과 F5 재마운트를 간헐적으로 확인하지 못했다. 이후 전체 검사에서 통과했지만 원인은 확정하지 못했다. 딥링크는 실행 파일의 동일성을 검사하므로 실행 중 호스트 파일을 교체하지 않는다.
- `dev --inspect`는 Bun/JSC 디버거용이다. RN DevTools React 패널, Hermes Worklet 디버깅과 단일 VM 다중 창은 지원하지 않는다.

## macOS 및 Windows 검사

- [macOS 빌드](docs/macos.md)는 Hermes + Rustra가 기본이다. 앱의 HBC만 서명해 교체할 수 있다. 소스 빌드에서는 `--engine bun`으로 Bun을 선택할 수 있다. 두 엔진 모두 워커의 RN 0.89.1 및 C++ Fabric·Yoga와 메인 스레드의 Skia·Metal을 분리한다. 첫 장면 이후에는 변경된 노드와 삭제된 태그만 전달한다. 워커의 전체 장면과 UI의 픽셀 일치, JS 점유 중 드래그·관성 이동, JS 재개 후 RN 이벤트 순서와 최종 위치를 검사했다. Linux의 Rust 렌더러와 통합하거나 iOS·Android에서 실행한 상태는 아니다.
- `npm run test:macos:hermes`는 기본 코어의 `runtimeInfo` 호출, 서명된 HBC의 HTTPS 적용, CLI 및 앱의 변조 거부, 실패·강제 종료 뒤 복구, 내장 코드와 앱 서명 보존을 검사한다.
- `npm run test:macos:bun`은 Node-API 모듈과 TypeScript 어댑터 호출, 네이티브 모듈을 포함한 독립 실행 앱, 한글 SQLite 값 재조회, 루프백 HTTPS에서 받은 서명된 JS 교체, 다른 빌드·재전송 거부와 실패 뒤 다음 실행 복구를 검사한다. Bun 일반 빌드는 실행기 바이트코드이며, `npm run test:macos:aot`는 Bun 1.5.0의 `bun compile`로 앱 진입점까지 컴파일한 `--aot` 빌드를 별도로 검사한다. 서명한 OTA는 두 경우 모두 JS로 실행한다.
- `node test/macos/fabric.mjs`는 Skia 레이어 캐시와 부분 합성 결과를 전체 렌더링과 비교한다. `npm run test:macos:aot`에서도 JS 점유 중 애니메이션과 관성 스크롤의 Metal 픽셀 일치를 검사한다. 최종 drawable 복사는 전체 화면 단위다. GPU 비용이나 FPS 개선 폭은 측정하지 않았다.
- [Bun 워커 성능 검사](docs/macos.md#bun-워커와-metal-표시-성능)에서 React 작업을 다음 화면 주기까지 미루지 않도록 수정했다. M1 Max 내장 120Hz 화면에서 `Motion` 부분 합성의 실제 표시 속도는 5회 중앙값 59.90fps에서 118.03fps로 올랐다. 전체 그리기와 부분 합성의 FPS 차이는 측정 변동 범위 안이었다.
- 시스템 JSC 비교 경로에서는 다음을 확인했다. Skia 픽셀, 크기 변경, 클릭, 스크롤 이벤트와 해제를 검사했다. M1 Max 내장 120Hz 화면에서 Metal 표시 속도는 5회 중앙값 115.29fps(110.31~119.20)였다. 120fps 지속은 확인하지 못했다. 성능 측정은 `Motion` 전용 앱에서 했다.
- 소스·설정을 변경하지 않은 HelloWorld 0.89.1과 RiderApp `5c45395`가 macOS의 Hermes + Rustra, Hermes 단독, Bun, 시스템 JSC에서 실행되고 정상 종료했다. HelloWorld는 환영 문구와 PNG 로고의 Metal 픽셀을 확인했다. RiderApp은 AppKit 편집기로 목적지를 `The High Line`에서 `서울역 🚆`로 바꾸고 Return으로 편집을 끝낸 뒤 표시 픽셀이 달라졌는지 확인했다. 시스템 JSC 경로에서는 macOS 두벌식 입력기에 앱 내부 키 이벤트를 보내 `한글` 조합, 받침 삭제·재입력, Return과 React 상태 반영도 확인했다. 물리 키보드 직접 입력과 RiderApp의 다른 탭은 검증하지 않았다.
- 추가 외부 앱 8개의 Bun `.app`을 빌드했다. Cravely, RouteWishlist, AdFreeGallery, VoiceNote, videoCallApp, UzRatesApp 6개에서 첫 화면과 종료를 확인했다. 사진 권한, 메모 로드, 녹음, 영상 통화, 환율 조회 성공을 의미하지 않는다. UzRatesApp은 로딩 화면까지 확인했다. AssignmentApp과 PeerCall은 각각 `LocalPeerCall`과 `PeerCall` 네이티브 모듈이 없어 실패한다.
- M1 Max에서 사전 빌드한 npm `.tgz`를 별도 HelloWorld 프로젝트에 오프라인 설치했다. `dev`, `.app` 빌드·재실행과 DMG 생성을 확인했다. DMG에서 `~/Applications` 아래로 앱을 복사하고 마운트를 해제한 뒤, 프로젝트 경로를 옮겨도 설치된 앱의 창이 표시됐다. Hermes를 포함한 시스템 외 동적 라이브러리 18개를 동봉했다. 최소 macOS 26.0, ARM64용 로컬 서명이다. npm 공개 배포, Developer ID 서명·공증과 다른 Mac 설치는 검증하지 않았다.
- 원격 `Image`와 `Image.getSize`는 외부 HTTPS PNG의 크기와 Metal 표시를 확인했다. 루프백 서버에서 중복 전송 병합, 교체·삭제 시 취소, HTTP 기본 차단과 잘못된 응답 거부를 확인했다.

- [macOS 카운터](test/macos/README.md)는 Metro에서 빌드한 RN 0.89.1 예제를 시스템 JavaScriptCore로 실행한다. M1 Max MacBook Pro(macOS 26.6.2 ARM64)와 macOS 15.8.2 x86_64 VM에서 AppKit 창의 마운트·크기 변경, 두 번의 `performClick:`, Rust 명령 호출과 React 상태 변경, 표면 해제를 확인했다. 범용 C++ Fabric·Skia 호스트가 아니다.
- [Windows 카운터](test/windows/README.md)는 같은 컴포넌트와 Rust 명령을 Node.js·Win32에 연결한다. [Windows Server 2025 x64](https://github.com/loopy-lim/unikit-engine/actions/runs/52274080949/job/161657903986)에서 숨긴 창의 실제 버튼 위치·제목, 크기 변경, `BM_CLICK` 두 번과 해제를 확인했다. 두 OS 모두 자동 클릭 검사이며 물리 마우스를 사용한 검사는 아니다.
- [ABI 검사](test/abi/README.md)는 C17·C++20과 Rust 구조체의 레이아웃 32개 항목과 함수 호출을 검사한다. macOS는 Apple Silicon과 x86_64 VM에서, [Linux와 Windows의 x86_64·ARM64](https://github.com/loopy-lim/unikit-engine/actions/runs/52274080949)는 GitHub 호스팅 러너에서 네이티브로 실행했다. 이 결과에는 앱 마운트나 렌더링이 포함되지 않는다.

## 다음 검증

1. macOS에서 물리 키보드 직접 입력과 추가 앱을 검증하고 Windows에 C++ Fabric·Skia 경로를 연결한다.
2. Linux ARM64에서 빈 캐시로 `bootstrap` → `runtime:build` → `runtime:test`를 실행한 뒤 앱을 검증한다.
3. CBU 연결 복구 후 원본 앱 검사를 다시 수행한다. 바이너리 배포 전에는 [서명 키와 재배포 조건](docs/third-party.md)을 별도로 검토한다.
