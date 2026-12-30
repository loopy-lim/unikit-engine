# Linux x64용 react-native-mmkv 호환 플러그인

[unikit-rustra-mmkv](../examples/rustra-mmkv/)는 `react-native-mmkv@4.3.2`의 공개 JS API를 Rustra와 SQLite로 연결한다. **모바일 MMKV 파일과 형식이 다르고 암호화하지 않는다.** 기존 파일을 가져오거나 동기화하지 않는다. 비밀값을 저장하는 용도로 쓰지 않는다.

## 선택 방법

`react-native-mmkv@4.3.2`가 직접 의존성인 앱의 테스트 사본에서 실행한다. `ENGINE`은 UniKit Engine 체크아웃의 절대 경로다.

```sh
bun add -d "file:$ENGINE/examples/rustra-mmkv"
unikit doctor --rustra-plugin unikit-rustra-mmkv
unikit dev --rustra-plugin unikit-rustra-mmkv
```

`build`, `run`, `package`에도 같은 플러그인을 명시한다. `doctor`는 설치와 버전을 검사하며 저장소를 열지 않는다. [외부 플러그인 신뢰 범위](rustra-plugins.md)를 먼저 확인한다.

선택했을 때만 `packageEntry`가 정확히 `react-native-mmkv`인 import를 `mmkv.js`로 연결한다. 원본 패키지, 앱 코드, 모바일 자동 연결은 바꾸지 않는다. 하위 경로 import, Nitro HybridObject API와 다른 Nitro 모듈은 대상이 아니다. Nitro 전역 객체도 만들지 않는다.

## 동작과 제한

- `createMMKV()`의 기본 ID는 `mmkv.default`다. `existsMMKV`와 `deleteMMKV`는 ID 단위로 동작한다. 삭제 후에는 인스턴스를 다시 만든다. ID와 키는 파일 경로가 아니라 SQL 매개변수다. 앱마다 호스트가 준비한 `UNIKIT_ENGINE_APP_DATA/rustra-mmkv.sqlite3` 한 파일에 저장한다.
- `set`은 문자열·숫자·불리언·`ArrayBuffer`를 구분한다. 키가 없거나 요청한 타입이 다르면 getter는 `undefined`를 반환한다. `contains`, `remove`, `clearAll`, `getAllKeys`, `length`, `importAllFrom`을 지원한다. `size`와 `byteSize`는 키와 값의 논리 바이트 합계다. SQLite 파일 크기는 아니다. `trim()`은 데이터베이스 전체에 `VACUUM`을 실행한다.
- `readOnly`는 이미 있는 저장소만 열고 변경을 거부한다. `compareBeforeSet`은 같은 값의 재기록을 건너뛴다. 같은 JS 런타임과 ID의 리스너는 성공한 `set`, 삭제한 키, 가져온 키를 통지받는다. `useMMKV`, 타입별 훅, JSON 기반 `useMMKVObject`, `useMMKVKeys`, `useMMKVListener`를 제공한다.
- `path`, `encryptionKey`, `encryptionType`, `recoveryStrategy`, `multi-process`, `encrypt`, `decrypt`, `recrypt`, `checkContentChanged`는 오류를 낸다. 손상된 DB를 자동 초기화하지 않는다. 각 요청이 동기적으로 DB를 열고 닫으며 버퍼는 16진수 문자열로 전달하므로 대용량 데이터나 프레임 단위 쓰기에는 적합하지 않다.

## 검사

저장소 루트에서 실행한다.

```sh
cargo test --manifest-path examples/rustra-mmkv/Cargo.toml
node --test test/clay-mmkv.test.mjs
```

Rust 검사는 임시 디렉터리의 실제 SQLite 파일을 다시 열어 타입·ID·앱 격리, 가져오기, 삭제, 파일 오류를 확인한다. Node 검사는 브리지와 React의 테스트 대역으로 JS 호출과 구독 동작을 검사한다. 두 검사만으로 Hermes 실행이나 실제 React 렌더링을 확인할 수는 없다.
