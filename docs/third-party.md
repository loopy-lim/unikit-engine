# 외부 구성 요소와 배포 전 확인 사항

이 저장소는 의존성 전체를 포함하지 않는다. 아래 고지는 빌드 중 적용하는 패치에 포함된 원본 코드와 문맥에 관한 것이다. UniKit Desktop 자체의 라이선스를 지정하거나 실행 파일의 재배포 권한을 부여하지 않는다.

| 소스 | 이 저장소에서 변경하는 내용 | 원본 고지 |
| --- | --- | --- |
| [Bun 1.5.0](https://github.com/oven-sh/bun/tree/9749a871ac9f4fec0bc51eea60116890314e5e37) | `runtime/bun/*.patch`: 호스트 진입점, 이벤트 루프와 Metro 실행 | [Bun 라이선스와 링크된 라이브러리](licenses/bun.md), MIT |
| [React Native 0.89.1](https://www.npmjs.com/package/react-native/v/0.89.1) | `runtime/pointer-capture.patch`: 데스크톱 포인터 캡처 | [MIT](licenses/react-native.txt) |
| [winit 0.30.13](https://crates.io/crates/winit/0.30.13) | `runtime/winit-*.patch`: X11 좌표·DPI와 Wayland 키 이벤트 처리 | [Apache-2.0](licenses/winit.txt) |

## 실행 파일을 배포하기 전에

- `runtime/Cargo.lock`, `runtime/js/bun.lock`, `runtime/bootstrap.sh`와 엔진 빌드 설정에서 실제로 포함한 버전과 변경 사항을 대조한다. Rust와 JS 패키지 외에도 WebKit, Hermes, Folly, Boost, Skia, 폰트 등 네이티브 구성 요소를 확인한다.
- Bun이 정적으로 링크하는 JavaScriptCore·WebKit에는 LGPL 조건이 있다. [상류 재링크 안내](licenses/bun.md#javascriptcore)를 기준으로 정확히 대응하는 소스, 변경 내역, 재링크 가능한 오브젝트와 빌드 절차를 준비하고 라이선스 고지를 검토한다. 최종 실행 파일과 체크섬만으로는 충족되지 않는다.
- 앱 번들에는 원본 JS, 이미지와 글꼴 등이 포함될 수 있다. 앱 소유자가 각 자산의 배포 권한과 민감 정보 포함 여부를 확인해야 한다. 외부 호환성 검사에 사용한 앱은 이 저장소에 포함하지 않는다.
- 배포 전용 키는 빌드·검사 환경과 분리하고 신뢰할 수 있는 별도 경로로 공개 키를 전달한다. 테스트용 임시 키나 아카이브에 동봉된 키는 신뢰 근거가 아니다.
