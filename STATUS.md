# 검증 범위

UniKit Desktop은 개발 중인 실험판이다. **기존 앱을 실행하는 호스트는 Linux용**이다. macOS 카운터 예제, ABI 검사, 전체 앱 실행을 서로 다른 검증 단계로 구분한다.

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

- [macOS 카운터](test/macos/README.md)는 Metro에서 빌드한 RN 0.89.1 예제를 시스템 JavaScriptCore로 실행한다. macOS 15.8.2 x86_64 VM에서 AppKit 창의 마운트·크기 변경, 두 번의 `performClick:`, Rust 명령 호출과 React 상태 변경, 표면 해제를 확인했다. 범용 C++ Fabric·Skia 호스트가 아니다.
- [ABI 검사](test/abi/README.md)는 C17·C++20과 Rust 구조체의 레이아웃 32개 항목과 함수 호출을 검사한다. Linux x86_64와 macOS x86_64 VM에서 네이티브 실행, Linux ARM64에서 QEMU 실행, macOS·Windows 두 CPU에서 교차 링크를 확인했다. Windows x64 DLL은 Wine에서도 호출했다. 교차 링크나 Wine 실행은 실제 대상 OS의 네이티브 실행과 구분한다.

## 다음 검증

1. macOS에서 지원하는 트리와 이벤트를 넓히고 Linux와 같은 C++ Fabric·Skia 경로를 연결한다. Windows는 ABI 검사 이후 네이티브 창과 RN 렌더링이 필요하다.
2. Linux ARM64에서 빈 캐시로 `bootstrap` → `runtime:build` → `runtime:test`를 실행한 뒤 앱을 검증한다.
3. CBU 연결 복구 후 원본 앱 검사를 다시 수행한다. 바이너리 배포 전에는 [서명 키와 재배포 조건](docs/third-party.md)을 별도로 검토한다.
