# macOS React Native 카운터

저장소 루트에서 실행한다. Xcode와 macOS SDK, Rust 1.88 이상(Cargo·rustc), Node.js `^22.13.0 || ^24.3.0 || >=26.0.0`, Bun이 필요하다. 처음에는 npm과 crates.io에 연결할 수 있어야 한다. 별도의 CocoaPods 프로젝트나 Linux 엔진은 필요 없다.

```sh
bash test/macos/check.sh          # 숨긴 창으로 자동 검사
bash test/macos/check.sh --show   # 직접 클릭하고 창을 닫아 종료
```

`check.sh`는 임시 디렉터리에 `runtime/js/bun.lock`으로 의존성을 설치한다. [공유 예제](../counter/)의 `bundle.mjs`는 Linux CLI의 Metro 설정을 재사용해 `index.js`를 프로덕션 번들로 만든다. Xcode는 같은 버전의 React Native JSI·Yoga와 Rust의 `runtime/src/commands.rs`를 AppKit 실행 파일에 링크한다. 종료하면 임시 디렉터리가 삭제된다.

## 실행 경로

1. 시스템 JavaScriptCore에서 `AppRegistry`가 `Counter`를 시작한다. React Native 0.89.1의 JS Fabric 렌더러가 `View`와 누를 수 있는 `Text`를 생성한다.
2. `test/counter/host.js`가 한 개 표면의 변경을 받아 텍스트와 패딩을 `mount`로 넘긴다. `window.mm`이 Yoga로 `NSButton`의 크기와 위치를 계산한다.
3. AppKit의 클릭을 렌더러의 `topClick` 이벤트로 전달한다. `onPress`에서 JSI를 통해 Rust 명령 `addSeven`을 호출하고 `useState`로 다음 값을 반영한다.
4. 자동 검사는 창 너비를 320에서 480으로 바꾼 뒤 버튼 프레임과 `Result: 28 → 35 → 42`를 대조한다. `RN$stopSurface` 이후 버튼이 뷰에서 제거돼야 성공한다.

```text
APPKIT_RESIZE RN_FABRIC_JS JSI_HOST_COMMAND 28 -> 35 -> 42 OK
UNMOUNT OK
```

`--show`는 디스플레이가 연결된 그래픽 세션에서 실행한다. 화면이 없는 SSH 세션에서는 `--show`를 생략한다. 자동 검사의 클릭은 `performClick:`이다. 실제 마우스 입력이나 디스플레이 성능을 측정하지 않는다. 이 어댑터는 예제의 `View → Text → RawText` 트리와 동기식 상태 변경만 처리한다. 타이머, 여러 컨트롤, 일반 RN 모듈, C++ Fabric 마운팅, Skia, Hermes Worklets, Bun AOT는 지원하지 않는다.

이미 신뢰할 수 있는 동일 버전의 `ReactCommon` 소스와 이 예제의 Metro 번들을 준비한 환경에서는 `bash test/macos/check.sh /path/to/ReactCommon /path/to/app.bundle.js`로 JS 설치와 번들 생성을 생략할 수 있다. 이때도 Rust 의존성과 Xcode가 필요하다. 외부에서 받은 임의의 JS 파일을 전달하지 않는다.
