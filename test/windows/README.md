# Windows React Native 카운터

Windows x64에서 Visual Studio C++ 빌드 도구와 Windows SDK, MSVC 대상 Rust 1.88 이상, `clang`, Git Bash, Bun, Node.js 26.13.0을 준비한다. `node:ffi`는 실험 단계의 API이므로 예제와 같은 Node 버전을 사용한다. Linux용 `bootstrap`은 실행하지 않는다.

저장소 루트의 Git Bash에서 다음 중 하나를 실행한다.

```sh
bash test/windows/check.sh          # 숨긴 창에서 자동 검사
bash test/windows/check.sh --show   # 버튼 클릭 및 창 닫기
```

`check.sh`는 임시 폴더에 JS 의존성을 설치하고 Rust 라이브러리와 Win32 DLL을 빌드한다. 처음에는 npm과 crates.io에 연결할 수 있어야 한다. [macOS 예제](../macos/README.md)와 동일한 [React 컴포넌트와 Metro 번들 생성 코드](../counter/), `runtime/src/commands.rs`를 사용한다.

`run.mjs`는 Node의 V8에서 React Native 0.89.1 JS Fabric 렌더러를 실행한다. `window.c`는 마운트된 텍스트를 Win32 `BUTTON`에 반영하고 `WM_COMMAND`의 `BN_CLICKED`를 전달한다. React의 `onPress`가 Rust `addSeven`을 호출하면 `useState`로 값이 바뀐다. 자동 검사는 클라이언트 너비를 320에서 480으로 변경한 뒤 실제 버튼의 위치와 제목을 검사한다. `BM_CLICK` 두 번으로 `Result: 28 → 35 → 42`를 확인하고, 표면 해제 시 버튼이 사라져야 창을 닫는다.

자동 클릭은 물리 마우스 입력이 아니다. 이 예제는 `View` 안의 누를 수 있는 `Text` 하나만 지원한다. 임의의 앱·타이머·여러 컨트롤·Yoga·C++ Fabric·Skia·Worklets·AOT는 지원하지 않는다. `node:vm`은 보안 격리가 아니며 FFI는 네이티브 코드를 호출하므로 신뢰하는 소스만 실행한다.
