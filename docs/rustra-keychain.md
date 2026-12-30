# Linux x64: react-native-keychain

`examples/rustra-keychain`은 `react-native-keychain@11.0.0`의 `RNKeychainManager`를 제공하는 선택형 Rustra 패키지다. 앱의 직접 의존성으로 원본 패키지와 `unikit-rustra-keychain`을 설치한다. 예제는 `file:/절대경로/examples/rustra-keychain`으로 지정할 수 있다. 빌드에는 `pkg-config`와 `dbus-1` 개발 파일이 필요하다.

```sh
unikit doctor ./app --rustra-plugin unikit-rustra-keychain
unikit build ./app --rustra-plugin unikit-rustra-keychain --output ./out
unikit run ./app --rustra-plugin unikit-rustra-keychain --output ./out
```

- `setGenericPassword`, `getGenericPassword`, `hasGenericPassword`, `resetGenericPassword`만 지원한다. `service` 기본값은 `default`다. 같은 서비스에 다시 쓰면 사용자 이름과 비밀번호를 함께 교체한다. 저장·조회 결과의 `storage`는 `keychain`이다. 항목이 없으면 조회·존재 확인·삭제는 `false`를 반환한다.
- Rust는 호스트가 설정한 `UNIKIT_ENGINE_APP_DATA` 경로와 서비스 이름을 각각 해시해 항목 속성으로 사용한다. 경로가 바뀌면 다른 저장 공간으로 취급한다. 같은 경로를 공유하는 앱은 같은 공간을 쓴다. 이 구분은 같은 로그인 세션의 다른 프로세스에 대한 접근 제어가 아니다.
- `dbus-secret-service`의 DH 세션으로 기본 컬렉션을 사용한다. 사용자 이름과 비밀번호는 항목의 비밀 값으로만 보낸다. 평문 파일로 대체하지 않는다. 실제 디스크 보호는 Secret Service 제공자 설정에 달려 있다. 잠긴 컬렉션, 연결 실패, 앱 경로 누락은 실패로 전달한다. Promise API 내부의 Rustra 호출은 동기식이다.
- 생체 인증, 접근 제어, 보안 수준, 공유 그룹, 동기화, 특정 저장 방식, 사용자 지정 인증 문구 등 `service` 외의 옵션은 거부한다. 원본 패키지가 자동으로 넣는 기본 인증 문구는 허용하되 인증을 수행하지 않는다. 인터넷 자격 증명과 목록 조회는 지원하지 않는다.

## 검사

```sh
node --test test/clay-keychain.test.mjs
node test/clay/plugin-keychain.mjs
```

두 번째 검사는 Cargo, npm, tar, `dbus-run-session`, `gnome-keyring-daemon`, `gdbus`가 필요하다. 임시 HOME과 런타임 디렉터리에서 별도 세션 버스와 테스트 키링을 만든다. npm 배포본의 JS API에서 테스트용 `TurboModuleRegistry`를 거쳐 Rustra `invoke_json`으로 명령을 실행한다. 호출마다 새 프로세스에서 합성 데이터의 저장·교체·조회·삭제, 앱과 서비스 분리, 잠금과 연결 실패를 확인한다. `node test/clay/plugin-webview.mjs --keychain --window`로 [WebKitGTK 검사 환경](rustra-webview.md)에서 실제 앱 번들·Hermes·JSI를 거쳐 별도 GNOME Keyring에 합성 값을 쓰고 읽고 지우는 경로도 검사한다. 사용자 키링이나 실제 비밀번호는 사용하지 않는다.
