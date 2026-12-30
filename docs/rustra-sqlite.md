# Linux x64 SQLite 플러그인

두 [Rustra 플러그인](rustra-plugins.md)은 앱의 패키지 이름을 유지하고 `packageEntry`로 최상위 import만 연결한다. 하위 경로 import나 모바일 네이티브 바이너리를 지원하는 것은 아니다.

| 원래 의존성 | 앱 사본에 추가할 직접 의존성 | 지원하는 호출 |
| --- | --- | --- |
| `react-native-sqlite-storage@6.0.1` | [unikit-rustra-sqlite](../examples/rustra-sqlite/) | `enablePromise(true)`, `openDatabase({name, location: 'default'})`, `executeSql`, `sqlBatch`, `close` |
| `@op-engineering/op-sqlite@19.0.8` | [unikit-rustra-sqlite-op](../examples/rustra-sqlite-op/) | `open({name})`, `execute`, `executeBatch`, `close` |

앱 **사본**에서 해당 예제를 `file:` 직접 의존성으로 연결한다. OP 예제는 `../rustra-sqlite`의 Rust 코드를 공유하므로 두 디렉터리를 나란히 두고 로컬 패키지를 복사하지 않고 링크한다. 예를 들어 FieldVisitTracker 사본에서는 다음과 같이 실행한다.

```sh
npm install --install-links=false /absolute/path/to/examples/rustra-sqlite
unikit doctor --rustra-plugin unikit-rustra-sqlite
unikit dev --rustra-plugin unikit-rustra-sqlite
```

works-without-signal 사본에서는 경로와 플러그인 이름에 `-op`를 붙인다. SQLite 이외의 네이티브 의존성은 별도로 연결한다. `doctor`의 선택 결과는 실제 Hermes 앱 실행을 보증하지 않는다.

## 데이터와 제약

- 앱별 `UNIKIT_ENGINE_APP_DATA` 아래 `rustra-sqlite-<name>.db`를 사용한다. 같은 앱의 두 플러그인은 이름이 같으면 파일을 공유한다. 이름은 영숫자로 시작하는 ASCII 영숫자·점·밑줄·하이픈 1~128자다. URI·경로·메모리 DB는 받지 않는다. DB와 저널·WAL·SHM 파일의 심볼릭 링크와 다중 하드 링크를 거부한다. 호스트가 관리하는 앱 데이터 디렉터리를 신뢰하며, 같은 사용자 권한의 다른 프로세스와 파일 교체 경쟁을 막는 OS 샌드박스나 암호화 저장소는 아니다.
- `executeSql`은 `[result]`와 `rows.length`, `rows.item(i)`, `rows.raw()`를, `execute`는 `result`와 행 배열을 반환한다. `rowsAffected`와 일반 rowid 삽입의 `insertId`를 제공한다. 위치 매개변수는 문자열, JS 안전 정수, 유한 실수, 불리언(0/1), `null`이다. BLOB, BigInt, 암호화, 읽기 전용 열기, 콜백 방식, `transaction(fn)`은 지원하지 않는다.
- 매 호출은 동기 Rustra 명령에서 SQLite 연결을 열고 처리한다. 여러 문장을 묶으려면 `sqlBatch` 또는 `executeBatch`를 쓴다. 각 항목은 단일 SQL 문장이고 전체 묶음은 한 트랜잭션이다. 실패하면 모두 롤백한다. 별도 `execute` 호출 사이의 연결 상태는 유지하지 않는다. 요청과 응답 JSON은 각각 최대 4 MiB이며 행 메모리 예산, 문장 1,024개, 열 256개, SQLite 명령 실행량 제한도 적용한다.
- SQLite authorizer가 일반 테이블·인덱스의 생성과 삭제, 조회·변경, 제한된 기본 함수만 허용한다. `ATTACH`, `DETACH`, 사용자 `PRAGMA`, 트랜잭션 제어, 가상 테이블과 확장 로딩은 거부한다. 모든 앱 SQL을 트랜잭션 안에서 실행하므로 `VACUUM INTO`도 실패한다. 앱 SQL에 파일 경로를 보간하거나 외부 실행 파일에 전달하지 않는다.

## 검사

```sh
cargo test --manifest-path examples/rustra-sqlite/Cargo.toml
cargo test --manifest-path examples/rustra-sqlite-op/Cargo.toml
node --test test/clay-sqlite.test.mjs
```

Rust 검사는 실제 임시 DB에서 바인딩·재열기·조건부 갱신·격리·롤백·파일 및 SQL 거부를 검사하고 두 명령의 스키마를 생성한다. JS 검사는 명령 경계의 인자와 결과, 오류 전달, 닫힌 핸들을 검사한다. 실제 앱의 화면과 동기화 검사는 별도다.
