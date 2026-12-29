# Linux Hermes용 외부 Rustra 플러그인

Linux x64의 소스 체크아웃에서 기본 Clay 호스트를 사용한다. 앱의 기존 RN 패키지와 JS 호출은 유지하고, 별도 npm 패키지 하나에 Rust 명령과 JS 어댑터를 넣는다. 모바일, macOS, Windows, `--standalone`, `--engine legacy`에는 이 옵션을 쓸 수 없다.

엔진은 `@unikit-bridge/rustra@0.17.0`의 JSI 브리지·코덱 생성기와 Rust의 `unikit-bridge 0.13.1`을 함께 사용한다. 브리지 자체 CLI는 `rustra`로 이름이 바뀌었지만 엔진 명령은 여전히 `unikit`이다. 플러그인을 실행하기 위해 Rustra CLI를 따로 설치할 필요는 없다.

## 예제 실행

[Linux 빌드 도구와 RN 버전](clay.md#실행)을 준비한다. `react-native-get-random-values@1.11.0`을 쓰는 앱에서 아래와 같이 예제를 개발 의존성으로 설치한다. 이 단계는 앱 개발자가 직접 선택한다. CLI는 앱 파일이나 설치된 패키지를 수정하지 않는다.

```sh
ENGINE=/absolute/path/to/unikit-engine
export PATH="$ENGINE/bin:$PATH"
cd /path/to/app
bun add -d "file:$ENGINE/examples/rustra-random"
unikit doctor
unikit doctor --rustra-plugin unikit-rustra-random
unikit dev --rustra-plugin unikit-rustra-random
```

`doctor`는 직접 의존성에서 `unikitRustra`를 발견해도 `rustraPlugins[].status`에 `disabled`로 표시한다. `--rustra-plugin 패키지명`을 지정하면 설치 경로, 대상 패키지의 실제 버전, 플랫폼과 필수 파일을 검사한다. `selected`와 `nativePackages[].support: "plugin"`은 연결 대상이라는 뜻이다. `hostBuilt`는 해당 실행 파일의 존재 여부이며, Rust 컴파일·JS 실행·API 전체의 호환성을 보증하지 않는다. `doctor`는 어댑터나 Cargo를 실행하지 않는다.

**검토한 패키지만 명시적으로 선택한다.** 선택 후 빌드하면 Cargo 의존성, 빌드 스크립트, 스키마 생성기와 네이티브 코드가 사용자 권한으로 실행된다. 샌드박스가 아니다. 여러 플러그인은 옵션을 반복하며, `build`, `run`, `package`에도 같은 순서로 전달한다. 앱 위치와 선택 목록·설치 경로·버전으로 구분한 `.build/rustra-plugins/<키>/`에 생성 크레이트와 Cargo 잠금 파일, 코덱, CMake 빌드, 실행 파일을 둔다. 기본 호스트를 덮어쓰지 않는다. 플러그인 `build` 결과에는 번들과 짝을 이룬 실행 파일과 SDK도 보관한다. `run`은 로컬 플러그인의 소스가 바뀌어도 새 네이티브 코드만 따로 빌드하지 않는다. 변경을 반영하려면 `build`를 다시 실행한다. 최초 빌드 시 RN C++ 코어도 별도로 컴파일한다. 배포 폴더의 `start`는 빌드 때 선택한 네이티브 코드와 번들을 포함하므로 앱의 `node_modules`나 CLI 옵션이 필요 없다. 배포자는 추가한 플러그인과 의존성의 라이선스도 확인해야 한다.

기존 앱은 다음과 같이 원래 패키지 API를 쓴다.

```js
require('react-native-get-random-values');
const bytes = crypto.getRandomValues(new Uint8Array(32));
```

[예제](../examples/rustra-random)는 `RNGetRandomValues.getRandomBase64(size)`를 `linuxRandom` 명령에 연결한다. Rust는 요청당 최대 65,536바이트를 `/dev/urandom`에서 읽는다. OS 오류를 가짜 값으로 대체하지 않는다.

## 새 패키지 작성

예제처럼 패키지 루트에 `package.json`, `Cargo.toml`, `src/lib.rs`, `adapter.js`를 둔다. npm 배포물에 이 파일들을 모두 포함한다. `package.json`의 필드 예시는 다음과 같다.

```json
{
  "unikitRustra": {
    "platforms": ["linux-x64"],
    "target": "react-native-get-random-values",
    "versions": ["1.11.0"],
    "module": "RNGetRandomValues",
    "cargo": "unikit-rustra-random",
    "adapter": "adapter.js"
  }
}
```

- `target`은 앱에 설치된 직접 의존성, `versions`는 허용할 정확한 버전 목록이다. Metro가 같은 이름의 다른 패키지 사본을 해석하면 빌드를 중단한다. `module`은 RN에서 조회하는 네이티브 모듈 이름이다. 같은 대상이나 모듈을 중복 등록하거나 활성 내장 어댑터를 덮어쓸 수 없다.
- `cargo`는 Cargo 패키지 이름이다. `unikit-bridge = "0.13.1"`을 사용하고 `pub fn register_commands(builder: PackageBuilder) -> PackageBuilder`에서 `register!`로 명령을 추가한다. 독자적인 `native_entry!`를 만들지 않는다. 엔진과 플러그인이 같은 `PackageBuilder`를 사용하므로 명령 이름도 고유해야 한다. 생성된 크레이트가 엔진의 잠금 파일을 바탕으로 의존성을 해석하며, 동일한 명령 스키마로 JSI 코덱과 정적 라이브러리를 만든다.
- `adapter`는 패키지 내부의 `.js` 파일이다. `module.exports = invoke => ({ ... })` 형식으로 네이티브 모듈 객체를 반환한다. Metro가 어댑터를 번들에 넣고, Hermes가 앱 진입점보다 먼저 등록한다. `invoke('linuxRandom', {size})`는 Rustra의 동기 `invokeTyped` 호출이다. 이 경로는 구조체를 주고받는 `#[command]`용이다. 새 `#[export]`의 위치 인자 함수는 같은 C++ 코덱을 생성하지 않으므로 `invokeTyped`로 호출할 수 없다.

## 검사

저장소 루트에서 `node --test test/clay-rustra-plugins.test.mjs`는 탐색, 선택, 거부 조건과 크레이트 생성을 검사한다. `node test/clay/rustra-plugins.mjs`는 별도의 임시 RN 앱에 실제 패키지와 예제를 설치하고, `doctor`, 패키지 빌드, 잘못된 `run` 옵션 거부, 패키지의 `unikit-hermes`가 반환한 Fabric 커밋을 검사한다. 개발용 `build` 뒤에는 플러그인 캐시의 실행 파일을 지우고 `run`이 번들에 고정된 Hermes를 실행하는지도 확인한다. 창 픽셀이나 난수의 통계적 품질을 검사하는 테스트는 아니다.
