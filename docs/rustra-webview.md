# Linux x64: 오프라인 HTML 스냅샷

`examples/rustra-webview`는 `react-native-webview@13.16.0`의 정적 HTML 일부를 WebKitGTK로 그려 RN `Image`로 표시한다. 브라우저나 대화형 네이티브 뷰가 아니다. 앱의 직접 의존성에 원래 패키지와 `unikit-rustra-webview`(`file:/절대경로/examples/rustra-webview`)를 모두 설치한다. 다음 명령에서 `<앱>`은 RN 프로젝트 경로다.

```sh
unikit doctor <앱> --rustra-plugin unikit-rustra-webview
unikit build <앱> --rustra-plugin unikit-rustra-webview
unikit run <앱> --rustra-plugin unikit-rustra-webview
```

선택한 플러그인의 `packageEntry`가 정확히 `react-native-webview`인 import를 대체한다. 하위 경로는 대체하지 않는다. 기본 import와 이름 있는 `WebView`를 모두 제공한다.

```jsx
import {WebView} from 'react-native-webview';

<WebView
  style={{width: 320, height: 180}}
  source={{html: '<body style="background:#12ab34;color:#fff"><h1>UniKit</h1></body>'}}
  javaScriptEnabled={false}
  scrollEnabled={false}
  accessibilityLabel="UniKit"
/>
```

## 입력과 한계

- `source`에는 `html` 문자열만 허용한다. UTF-8 최대 32 KiB, XML 문법에 맞는 조각만 받는다. 예: `<br/>`, `&amp;`. DTD는 금지하고 파서 노드는 래퍼 포함 1,024개, 조각 깊이는 텍스트 포함 32단계로 제한한다.
- 허용 태그는 `html body div span p br b strong i em h1 h2 h3 pre code ul ol li`다. 속성은 `style` 하나로, `color`, `background`, `background-color`에 `#RGB` 또는 `#RRGGBB`만 쓴다. 원본 문자열을 WebKit에 전달하지 않고 허용한 태그, 색상, 이스케이프한 텍스트로 문서를 다시 만든다.
- `style.width`, `style.height`는 각각 1~1,024의 정수이며 곱은 최대 175,000이다. 뷰포트 밖 내용은 잘린다. `testID`, `accessibilityLabel`과 값이 `false`인 `javaScriptEnabled`, `scrollEnabled`, `domStorageEnabled`, `allowFileAccess` 외의 추가 prop은 거부한다. URL·파일·이미지·외부 CSS·스크립트·링크·스크롤·폼·선택·탐색·메시지·로드 콜백·명령형 ref를 지원하지 않는다. 실패를 로드 성공으로 보고하지 않는다.
- 렌더링은 동기 Rustra 호출이다. 입력이 달라지거나 React가 다시 계산하면 새 프로세스를 시작해 JS 실행을 막을 수 있다. 드물게 바뀌는 작은 문서용이다. 헬퍼 제한 시간은 8초, PNG 상한은 768 KiB다.

## 실행 조건과 격리

빌드에는 `cc`, `pkg-config`, `webkit2gtk-4.1` 개발 파일이 필요하다. 런타임에는 WebKitGTK 4.1과 GTK3, `/usr/bin/bwrap`, `PATH`의 Xvfb, 시스템 폰트, 실행 가능한 임시 디렉터리와 중첩 사용자 네임스페이스가 필요하다. `/usr` 통합 구조의 Linux x64에서 검사했다. `doctor`의 패키지 선택은 이 실행 환경 검사를 대신하지 않는다.

Rust는 빌드에 포함한 헬퍼를 전용 임시 디렉터리에 풀고, 환경을 비운 Bubblewrap에서 네트워크·프로세스·IPC 등을 격리한다. 시스템 `/usr`와 `/etc/fonts`, 실행 파일은 읽기 전용으로 제공한다. 호스트 홈·세션 버스·디스플레이 소켓은 공유하지 않는다. 헬퍼는 별도 Xvfb와 GTK 오프스크린 창을 만들고 WebKit 자체 샌드박스를 확인한다. 임시 컨텍스트에서 JavaScript와 미디어, 파일 접근을 끄고 CSP로 기본 리소스 로드를 차단한다. `about:blank`가 아닌 요청을 감지하면 실패한다. 샌드박스나 Xvfb를 시작하지 못해도 실제 사용자 화면이나 비격리 방식으로 전환하지 않는다.

## 검증

```sh
node --test test/clay-webview.test.mjs
cargo test --manifest-path examples/rustra-webview/Cargo.toml
node test/clay/plugin-webview.mjs --window
```

첫 명령은 래퍼·거부 동작을 검사한다. 두 번째는 Rust 입력 제한과 실제 WebKit PNG의 크기·배경·글자 픽셀을 확인한다. 마지막은 Bun과 ImageMagick `magick`을 추가로 사용해 앱을 패키징하고 Hermes의 Fabric 장면에서 RN `Image` PNG를 추출해 검사한다. `--window`는 별도 Xvfb에서 최종 Clay 창의 배경색·문자 픽셀과 정상 종료도 검사한다. `--keychain`을 추가하면 [Keychain](rustra-keychain.md)의 Hermes 호출도 독립 D-Bus에서 검사한다. 브라우저 동작이나 사용자 상호작용 검사는 아니다.
