# UniKit Engine Linux 사용법

[개발 문서](README.md) / Linux · [macOS에서 실행](macos.md)

| 목표 | 순서 | 확인할 결과 |
| --- | --- | --- |
| 개발 중인 앱 열기 | [빌드 조건](../runtime/README.md#빌드-조건) → [실행](#실행) → [개발 모드](#개발-모드) | 앱 창과 `Metro HMR ready` |
| 같은 빌드 다시 열기 | `build` → `run` | 소스 파일을 수정해도 마지막 빌드가 열림 |
| 다른 컴퓨터에 설치하기 | [앱 폴더 만들기](#linux에서-앱-폴더-만들기) | 생성한 폴더에서 `./start`로 실행 |
| 데스크톱 기능 확인하기 | [여러 창](#같은-앱을-여러-창으로-열기) · [딥링크](#시작-url과-실행-중-딥링크) · [알림](#linux-로컬-알림) | [통합 검사](#검사) |

Clay 개발을 이어가려면 [Linux x64 개발 인계](linux-handoff.md)에서 시작한다.

아래는 `--engine legacy`로 선택하는 기존 Linux 호스트 기준이다. 소스 체크아웃의 Linux x64 기본 엔진은 [Clay](clay.md)다. ARM64에서는 기존 호스트가 기본이다.

기존 bare React Native 앱을 Linux x86_64 창에서 실행하는 실험용 CLI. 독립 Git 저장소이며 npm에 게시하지 않았다. CLI와 [Rust·C++20 런타임](../runtime/README.md)을 이 저장소에서 빌드한다. 기존 Rustra 체크아웃이나 완성된 브리지·호스트는 필요하지 않다. `bun run bootstrap`이 공식 Bun과 Hermes를 포함한 네이티브 의존성을 준비한다. 웹뷰, Expo 런타임이나 Tauri를 실행하지 않는다.

Linux의 빌드 스크립트는 실행 머신에 맞춰 x86_64 또는 ARM64 도구를 선택한다. ARM64는 실험 단계다. 호스트·런처의 교차 빌드와 QEMU 실행·패키징은 검사했지만 ARM64 머신에서 처음부터 빌드한 결과는 없다. 준비된 호스트는 `UNIKIT_DESKTOP_HOST`로 지정할 수 있다. macOS는 [별도 호스트](macos.md)를 사용한다. Windows용 범용 호스트는 아직 없다.

## 실행

Node.js `^22.13.0 || ^24.3.0 || >=26.0.0`과 앱에 설치된 React 19.3.0, RN 0.89.1, Metro 0.88.2, `@react-native/metro-config` 0.89.1이 필요하다. 신뢰하는 앱과 호스트만 사용한다. Metro 설정, Babel 플러그인과 앱 코드는 사용자 권한으로 실행된다.

```sh
cd unikit-engine
bun run bootstrap
bun run runtime:build
APP=/absolute/path/to/react-native-app
./bin/unikit-engine.mjs doctor "$APP" --platform linux --engine legacy
bun run engine "$APP" --engine legacy
```

처음 빌드하기 전에 [시스템 요구 사항](../runtime/README.md#빌드-조건)을 확인한다. `bootstrap`은 네트워크와 rustup을 사용하며 시스템 패키지나 앱 의존성은 설치하지 않는다. 엔진 준비와 호스트 빌드는 앱을 실행할 때마다 반복할 필요가 없다.

`bun run engine`은 이 저장소의 `dev` 단축 명령이다. 대상 앱은 변경하지 않는다. 프로젝트 디렉터리에서 실행하려면 `/path/to/unikit-engine/bin/unikit-engine.mjs dev`를 사용한다. 경로를 생략하면 현재 디렉터리를 읽는다.

- `doctor`: 앱 이름, 엔트리, 실제 설치 버전, 로컬 호스트 실행 권한과 출력 위치를 확인한다. 모든 네이티브 모듈 지원이나 그래픽 환경을 보장하지 않는다.
- `build`: 앱 자체 Metro 설정으로 `ios` 플랫폼 JS를 선택하고 프로덕션 번들과 PNG·JPEG·정적 WebP·정적 GIF를 준비한다. 같은 호스트로 AOT를 컴파일하고 성공한 빌드 경로를 출력한다. 배포용 실행 파일은 아니다.
- `run`: 마지막 성공 AOT 빌드를 재사용한다. 호스트·AOT 해시 및 앱 이름·엔트리가 다르면 중단한다. 소스 변경은 `build`로 반영한다.
- `dev`: 로컬 Metro 서버를 띄워 개발 번들을 Bun/JSC에서 직접 실행한다. AOT를 만들지 않고 마지막 `build` 결과도 바꾸지 않는다. 터미널에 `Metro HMR ready`가 표시된 뒤 컴포넌트를 수정하면 React Fast Refresh가 적용된다.
- `dev --aot`: 기존처럼 프로덕션 번들을 AOT로 컴파일한 후 실행한다. 이 모드에서는 파일 변경을 감시하지 않는다.

## Linux에서 앱 폴더 만들기

```sh
./bin/unikit-engine.mjs package "$APP" --engine legacy --id org.example.notes --output ./Notes
./Notes/start
```

`package`는 프로덕션 번들·AOT를 새로 만들고 컴파일에 쓴 호스트, Rust 표준 라이브러리, 런처와 앱 리소스를 함께 저장한다. `run`의 마지막 빌드는 바뀌지 않는다. 출력 경로는 명령을 실행한 디렉터리를 기준으로 한다. 상위 폴더가 있어야 하며 기존 파일·폴더를 덮어쓰지 않는다. 강제 종료하면 출력 위치 옆에 `.unikit-package-*` 임시 폴더가 남을 수 있다.

`--id`는 점으로 구분한 소문자 영문·숫자·하이픈 이름이다. 같은 ID로 업데이트하면 `$XDG_DATA_HOME/unikit-desktop/packages/<id>/storage.sqlite`의 데이터가 유지된다. 기본 데이터 경로는 `~/.local/share`다. 다른 앱과 ID를 공유하지 않는다. `start`는 인수를 받지 않는다.

같은 Linux 환경에서는 폴더 전체를 옮겨 원본 프로젝트, Node, Bun, rustup 없이 실행할 수 있다. [필요한 시스템 라이브러리와 폰트](../runtime/README.md#앱-폴더의-실행-조건)는 별도다. 이 폴더는 서명된 설치 파일이 아니다. 런처의 SHA-256 검사는 파일 손상이나 누락을 찾지만 배포자를 인증하지 않는다. 앱은 사용자 권한으로 실행된다. JS 번들과 리소스가 포함되므로 외부 공유 전에 내용과 WebKit 등 구성 요소의 재배포 권리를 확인한다.

### 서명한 앱 폴더 설치하기

배포자는 `package`가 만든 폴더를 확인한 뒤 **앱 빌드와 분리된 환경**에서 서명한다. 아래 `$SIGNING_KEY`는 배포 전용 OpenSSH 개인 키의 경로다. 앱이나 출력 폴더에 개인 키를 넣지 않는다. 재배포 전에는 Bun의 `LICENSE.md`에 명시된 정적 링크 WebKit의 소스·재링크 조건, 포함된 라이브러리와 앱 자산의 권리를 별도로 확인한다.

```sh
bsdtar --zstd -cf Notes.tar.zst -C Notes .
ssh-keygen -Y sign -f "$SIGNING_KEY" -n unikit-desktop Notes.tar.zst
```

사용자는 `Notes.tar.zst`와 `Notes.tar.zst.sig`를 나란히 둔다. **신뢰하는 별도 경로에서 확인한 배포자 공개 키**로 `allowed_signers`를 준비한다. 한 줄 형식은 `publisher ssh-ed25519 AAAA…`다. 다운로드에 동봉된 키나 설치 스크립트를 그대로 신뢰하지 않는다.

```sh
./bin/install-linux.sh Notes.tar.zst ./allowed_signers "$HOME/Notes"
"$HOME/Notes/start"
```

설치에는 Bash, OpenSSH `ssh-keygen -Y verify`, zstd를 지원하는 `bsdtar`, GNU coreutils(`mv --no-copy --update=none-fail`)가 필요하다. `sudo`는 쓰지 않는다. 설치기는 사용자 소유의 신뢰할 수 있는 상위 폴더에서 아카이브 복사본의 서명을 먼저 검증하고, 새 경로에만 설치한다. 앱을 자동 실행하거나 CPU와 시스템 라이브러리를 검사하지 않는다. 업데이트는 같은 앱 ID로 새 폴더에 설치해 확인한다. 설치 폴더를 지워도 SQLite 데이터는 남는다.

### 다른 CPU용 앱 폴더 만들기

`package --target`은 `linux-x64`와 `linux-arm64`를 받는다. 생략하면 CLI와 같은 아키텍처를 사용한다. `dev`, `run`, `doctor`, `build`에서는 다른 아키텍처를 지정할 수 없다. 일반 실행에서는 읽을 수 있는 ELF의 아키텍처를 검사하고, 실행 전용 파일과 스크립트는 운영체제에 맡긴다.

다른 CPU용 패키지에는 **대상 CPU로 빌드한 런타임 한 세트**가 필요하다. CLI가 호스트를 변환하지 않는다. `rn-host`, `unikit-launcher`, `host-lib/libstd-*.so`, `runtime.sha256`을 같은 런타임 디렉터리에 준비한다. CLI는 복사본의 해시와 세 ELF의 아키텍처를 확인한 뒤 대상 호스트로 직접 AOT를 컴파일한다.

예를 들어 x86_64에서 Linux ARM64용 폴더를 만들려면 기존에 설정된 QEMU 사용자 모드와 `binfmt_misc`, ARM64 동적 로더와 공유 라이브러리가 필요하다. `QEMU_LD_PREFIX`는 대상의 `lib/ld-linux-aarch64.so.1`이 있는 루트를 가리킨다. 다음 명령은 에뮬레이터를 설치하거나 시스템 설정을 바꾸지 않는다.

```sh
UNIKIT_DESKTOP_HOST=/path/to/arm64-runtime/rn-host \
QEMU_LD_PREFIX=/path/to/arm64-sysroot \
  ./bin/unikit-engine.mjs package "$APP" --target linux-arm64 \
  --id org.example.notes --output ./Notes-arm64
```

`Notes-arm64` 폴더 전체를 의존성이 설치된 대상 머신으로 옮겨 `./Notes-arm64/start`를 실행한다. QEMU와 sysroot는 앱 폴더에 포함하지 않는다.

## 같은 앱을 여러 창으로 열기

`dev`, `dev --aot`, `run`에 `--windows 2`를 붙이면 한 명령으로 같은 앱을 두 창에서 실행한다. 기본값은 1이고 최대 4개다. 앱 코드를 바꿀 필요가 없다.

```bash
./bin/unikit-engine.mjs dev "$APP" --windows 2
./bin/unikit-engine.mjs dev "$APP" --aot --windows 2
./bin/unikit-engine.mjs run "$APP" --windows 2
```

창마다 별도 호스트가 앱 엔트리를 실행한다. React 상태, `AppState`, `Dimensions`는 창별로 독립적이지만 같은 앱의 SQLite 데이터와 개발 설정은 공유한다. 앱 시작 시 실행하는 작업도 창 수만큼 반복되므로 동시 쓰기나 중복 요청에 주의한다. 한 JS 런타임의 여러 표면을 조작하거나 앱에서 새 창을 여는 API는 아니다.

개발 창들은 Metro 서버 하나를 사용한다. Fast Refresh는 각 창에 적용되고 Ctrl+R은 포커스가 있는 창만 다시 연다. `dev --aot`는 한 번 빌드하고 `run`은 같은 빌드를 재사용한다. 창 하나를 닫아도 다른 창은 계속 실행된다. 한 호스트가 실패하면 CLI가 이를 알리고 나머지 창이 모두 종료된 뒤 실패를 반환한다. 두 창 이상에서는 `--url`, `--listen-urls`, `--allow-notifications`를 함께 쓸 수 없다.

## 시작 URL과 실행 중 딥링크

`dev`, `dev --aot`, `run`에 `--url`을 주면 앱이 `Linking.getInitialURL()`로 받는다. 지정하지 않으면 `null`이다. 실행 중에도 URL을 받으려면 시작할 때 `--listen-urls`로 스킴 하나를 허용한다.

```sh
./bin/unikit-engine.mjs dev "$APP" --url 'demo://detail/42' --listen-urls demo

# 앱이 열린 뒤 다른 터미널에서 실행
./bin/unikit-engine.mjs link "$APP" --url 'demo://detail/73'
printf '%s\n' 'demo://inbox/한글' | ./bin/unikit-engine.mjs link "$APP" --url -
```

`link`는 같은 프로젝트 경로·앱 이름·엔트리로 실행 중인 앱에만 보낸다. 실행할 때 `--app`이나 `--entry`를 지정했다면 같은 대상을 선택한다. 앱이 `Linking.addEventListener('url', listener)`로 구독하는 동안에만 받을 수 있다. 시작 URL은 바뀌지 않는다. `URL queued`는 큐에 들어갔다는 뜻이다. 종료·재시작·구독 해제와 겹치면 앱에 도달하지 않을 수 있다. CLI는 실패해도 앱을 열거나 자동 재시도하지 않는다.

실행 옵션은 빌드에 저장되지 않으며 OS의 URL 처리기도 등록하지 않는다. Linux에서 같은 사용자와 같은 호스트 실행 파일을 확인하지만, 같은 계정으로 실행되는 프로그램 간의 보안 경계는 아니다. `--url -`는 명령행 대신 표준 입력으로 UTF-8 URL 하나를 받는다(최대 8192바이트, 마지막 줄바꿈은 LF 하나만 허용). 앱에는 원문이 전달되므로 비밀번호나 로그인 토큰을 보내지 않는다.

## Linux 로컬 알림

`dev`, `dev --aot`, `run`에서 `--allow-notifications`를 지정한 실행에만 로컬 알림을 허용한다. 예: `./bin/unikit-engine.mjs dev "$APP" --allow-notifications`. 빌드에 권한을 저장하거나 OS 설정을 바꾸지 않는다. 이 옵션이 없으면 `PushNotificationIOS.requestPermissions()`는 알림·배지·소리 모두 `false`를 반환하며 알림을 보내지 않는다.

RN 0.89.1의 `PushNotificationIOS`는 폐기 예정이라 개발 모드에서 RN 경고가 뜬다. `presentLocalNotification`은 실행 중인 세션 알림 서비스에 앱 이름·제목·본문을 보낸다. 서비스가 지원하는 기본 동작을 선택하면 실행 중인 앱의 `localNotification` 구독자가 `getMessage()`와 `getData()`로 본문과 `userInfo`를 받는다. `userInfo`와 `category`는 앱 안에만 남는다. 잠금 화면에도 보일 수 있는 제목과 본문에는 민감한 정보를 넣지 않는다.

`alert: true`는 실행 권한을 뜻하며 서비스 가용성이나 화면 표시를 보장하지 않는다. `getDeliveredNotifications`와 `removeDeliveredNotifications`는 현재 앱에서 서비스가 접수한 항목만 다룬다. OS 전체 알림 내역, 원격 푸시, 예약, 배지, 소리, 알림을 통한 앱 시작은 지원하지 않는다. `scheduleLocalNotification`과 `setApplicationIconBadgeNumber`는 예외를 던진다. [입력 제한](../runtime/README.md#실행-중-로컬-알림)을 넘긴 호출도 예외를 던질 수 있다.

## 개발 모드

Metro는 `127.0.0.1`의 임시 포트에서 실행되며 CLI와 호스트만 사용할 수 있도록 세션 토큰을 요구한다. 창을 닫을 때 해당 임시 번들을 지우고 마지막 창이 닫히면 서버도 종료한다. React가 호환되는 컴포넌트 경계로 판단한 수정은 상태를 유지한다. 전체 리로드가 필요할 때는 호스트를 다시 실행하므로 메모리 상태가 초기화된다. 최초 번들 생성에 실패하면 오류를 고친 뒤 명령을 다시 실행한다.

실행 중인 앱을 수정하다가 Metro 업데이트가 실패하면 개발 창마다 `Metro update failed` 알림이 뜬다. 상세 오류는 터미널에서 확인한다. `Dismiss` 또는 Escape로 현재 창의 알림만 닫을 수 있다. 오류가 남아 있을 때 다시 불러오기를 요청하면 기존 창을 유지하고 알림을 다시 표시한다. 코드를 고쳐 저장하면 다음 업데이트를 적용할 때 알림이 사라진다.

Metro 업데이트마다 이미지와 앱 글꼴 목록·해시를 비교한다. 변경이 감지되면 새 호스트에 에셋을 다시 복사하고 상태를 초기화한다. 개발 창에서 Ctrl+R을 눌러 같은 방식으로 다시 불러올 수 있다. Ctrl+M이나 React Native의 `DevMenu.show()`로 해당 창의 개발 메뉴를 연다. `DevSettings.addMenuItem`으로 등록한 항목은 메뉴에서 선택하거나 등록 순서대로 F1–F12를 눌러 실행한다. 같은 이름으로 다시 등록하면 기존 콜백을 교체한다. `Reload`는 현재 창만 다시 시작하고 Escape는 메뉴를 닫는다. 다시 여는 창은 직전 화면의 픽셀 크기를 요청하지만 위치는 창 관리자에 맡긴다. AOT에서는 개발 메뉴와 단축키가 동작하지 않는다.

HMR 연결이 예기치 않게 끊기면 오류를 알리고 종료한다. 연결이 끊겼거나 Metro·Babel 설정을 바꿨다면 개발 명령을 다시 실행한다. 앱 실행 중의 JS 예외를 보여 주는 RedBox, RN DevTools 연결, Worklet 교체 및 임의의 모듈 경계에서 상태 보존은 검증하지 않았다.

`unikit-engine`만 실행하면 현재 앱에서 `dev`를 시작한다. `app.json`의 `name`과 `package.json`의 `main`을 읽는다. `app.json`이 없으면 `package.json`의 `name`을 사용한다. `main`이 없거나 비어 있으면 `index`를 찾고, 확장자 없는 경로와 디렉터리에서는 `.ios`·`.native` 변형도 확인한다. Metro가 루트에 없으면 RN의 `@react-native/community-cli-plugin`에서 찾는다. `--app NAME --entry src/index.tsx`로 직접 지정할 수 있다. 앱 이름으로 테스트 모드를 선택하지 않는다. 프레임 검사는 별도 테스트에서만 활성화한다.

### JS 디버거 연결

`./bin/unikit-engine.mjs dev "$APP" --inspect`를 실행하고 터미널에 표시되는 `127.0.0.1:포트`를 Chrome의 `chrome://inspect` → Configure에 추가한다. CDP 클라이언트는 `http://127.0.0.1:포트/json/list`에서 WebSocket 주소를 찾을 수 있다. 호스트를 다시 시작하면 주소가 바뀐다.

**신뢰하는 개인 개발 환경에서만 사용한다.** 같은 컴퓨터의 다른 프로세스도 디버거를 통해 앱 권한으로 코드를 실행할 수 있다. 기본값은 꺼짐이며 Metro 단일 창에서만 켤 수 있다. 이 연결은 Bun/JSC의 JS 디버거다. Hermes Worklet이나 RN DevTools의 전용 React 패널을 연결하지 않는다.

### 입력과 긴 작업 관찰

개발 모드와 AOT에서 RN `PerformanceObserver`의 `event`와 `longtask`를 구독할 수 있다. 짧은 입력도 보려면 `observer.observe({type: 'event', durationThreshold: 0})`을 사용한다. `performance.eventCounts.get('pointerdown')`은 누적 횟수다. 컴포넌트를 해제할 때 `observer.disconnect()`를 호출한다. 이벤트의 `duration`은 화면에 픽셀이 표시될 때까지의 시간이 아니며 `longtask`는 RN 스케줄러가 감지한 작업에 한정된다.

## 호스트와 데이터

CLI는 작업 디렉터리와 무관하게 이 저장소의 `.build/runtime/rn-host`를 사용한다. `UNIKIT_DESKTOP_HOST`로 호환되는 호스트를 명시할 수 있다. 이전 실험용 바이너리로 자동 대체하지 않는다. 호스트를 교체한 경우 앱을 다시 빌드한다.

프로젝트 실제 경로와 앱 이름으로 경계를 나눈다. `$XDG_CACHE_HOME/unikit-desktop`(기본 `~/.cache/unikit-desktop`)에 빌드별 디렉터리와 `latest.json`을 남긴다. 이전 성공 빌드는 자동 삭제하지 않는다. SQLite 데이터는 `$XDG_DATA_HOME/unikit-desktop`(기본 `~/.local/share/unikit-desktop`)에 따로 보관한다. 앱을 다른 폴더로 옮기면 새 데이터 경로를 사용한다.

`@react-native-async-storage/async-storage` 2.2.1의 `getItem`·`setItem`·`removeItem`, `multiGet`·`multiSet`·`multiRemove`, `getAllKeys`·`clear`를 지원한다. `clear()`는 같은 앱의 모든 창과 라이브러리가 공유하는 키를 전부 지운다. 일부 키만 지우려면 `removeItem`이나 `multiRemove`를 사용한다. `mergeItem`·`multiMerge`는 지원하지 않는다.

앱에서 `require('./Mono.ttf')`로 참조한 글꼴과 프로젝트 루트의 `assets/fonts/` 바로 아래 TTF·OTF 파일을 함께 준비한다. `Text`의 `fontFamily`는 글꼴 가족명, PostScript 이름 또는 확장자를 뺀 파일명과 대소문자까지 일치해야 한다. 굵기는 600 이상과 미만을 나누고, `italic`·`oblique`는 기울임으로 처리한다. 일치하는 글꼴이 없으면 기본 글꼴로 표시한다. 파일당 최대 16MiB, 전체 최대 128개·64MiB다.

기본 폰트 경로는 `FB_FONT`, `FB_BOLD_FONT`, `FB_FALLBACK_FONT`, `FB_SYMBOL_FONT`, `FB_EMOJI_FONT`, `FB_CJK_FONT`로 지정한다. 다른 `FB_*` 환경변수는 호스트에 그대로 전달하지 않는다.

## 네트워크 요청

`fetch`는 Bun을 사용한다. RN의 `XMLHttpRequest`는 별도의 `Networking` 모듈을 사용한다. HTTPS GET·HEAD와 본문을 명시한 POST·PUT·PATCH를 지원한다. 문자열이나 `ArrayBuffer`·TypedArray를 보내고 UTF-8 텍스트·JSON·`ArrayBuffer`를 받을 수 있다. 빈 본문을 보내려면 `send('')`를 사용한다. `Blob`·`FormData`는 지원하지 않는다.

XHR은 호스트당 8건까지 전송하며 요청 본문은 1MiB, 응답은 4MiB까지 허용한다. 다운로드 진행 이벤트, `abort()`와 타임아웃을 처리한다. `timeout`이 0이면 15초, 최댓값은 60초다. 리디렉션·압축 응답·쿠키·인증 헤더·프록시는 지원하지 않는다. `withCredentials`로 쿠키 저장을 켤 수 없다. HTTP는 기본 차단한다. 호스트 시작 시 `UNIKIT_DESKTOP_XHR_LOOPBACK_PORT`를 설정하면 `127.0.0.1` 또는 `[::1]` 주소에 이 포트를 명시한 HTTP 요청을 허용한다. 테스트가 끝나면 환경 변수를 지운다.

앱의 `new WebSocket(...)`은 RN의 `WebSocketModule`을 사용한다. 텍스트·`ArrayBuffer`·TypedArray, `ping()`과 양방향 종료를 지원한다. 하위 프로토콜을 제안하면 서버가 그중 하나를 선택해야 하며, 응답의 `Connection` 헤더는 `Upgrade` 단일 값이어야 한다. `wss://`는 번들에 포함된 Mozilla 루트 인증서로 서버를 검증한다. 시스템 신뢰 저장소나 `SSL_CERT_FILE`로 추가한 사설 인증서와 클라이언트 인증서는 사용하지 않는다. 연결과 개별 쓰기는 각각 15초, 종료 응답은 2초까지 기다린다.

호스트당 동시 연결은 8개, 메시지 하나는 1MiB까지다. 소켓당 데이터 프레임은 1,024개까지 대기할 수 있고 전송 중인 데이터까지 합쳐 4MiB로 제한한다. 앱이 지정할 수 있는 종료 코드는 1000 또는 3000–4999이고 사유는 UTF-8로 123바이트까지다. 한도 초과, 잘못된 종료 코드·문자열, URL의 `#` 조각, `Cookie`·`Authorization`·`Sec-WebSocket-*` 같은 금지 헤더나 문자열이 아닌 헤더 값은 무시하지 않는다. 이 경우나 TLS 검증·핸드셰이크 실패, 수신 메시지 한도 초과, 연결·쓰기·종료 응답 시간 초과 시 `error` 다음에 `close`(1006, `WebSocket connection failed`)가 발생한다. `Blob`, 압축 확장, 프록시와 리디렉션은 지원하지 않는다.

`ws://`는 기본 차단한다. 루프백 테스트에는 XHR과 별도로 `UNIKIT_DESKTOP_WS_LOOPBACK_PORT`를 시작 전에 지정한다. 예를 들어 `17382`를 지정하면 `ws://127.0.0.1:17382/`와 `ws://[::1]:17382/`에 연결할 수 있다. 두 환경 변수는 일반 실행 파일에서도 호스트 시작 시 읽는다. 각 RN 모듈에만 적용되며 Bun `fetch`나 Metro 개발 서버를 제한하지 않는다.

## Linux 앱 동작

`Appearance`와 `useColorScheme()`은 GSettings의 밝은·어두운 테마 변경을 따라간다. `Appearance.setColorScheme('dark')` 또는 `'light'`는 앱에만 적용되며 `'auto'`로 시스템 설정을 다시 따른다. `AccessibilityInfo`로 화면 읽기와 동작 줄이기 설정을 조회하고 변경을 구독할 수 있다. 설정과 별도로 AccessKit을 통해 Linux AT-SPI에 역할·이름·상태·영역을 노출하고 포커스와 버튼 실행을 받는다. 열린 모달이나 메뉴 뒤의 요소는 접근성 트리에서 제외한다. 메뉴 항목의 비활성 상태·선택·실행과 닫힌 뒤 포커스 복원을 확인했다. 실제 스크린 리더와 텍스트 커서·선택 읽기는 별도 검증이 필요하다.

Linux 창은 기본 800×600 논리 단위로 열리며 크기를 바꿀 수 있다. 창 크기나 배율이 바뀌면 Fabric과 Yoga가 레이아웃을 다시 계산하고 Skia가 새 물리 해상도로 그린다. `useWindowDimensions`, `Dimensions`, `PixelRatio`, `onLayout`을 사용하는 앱은 창 변화에 반응할 수 있다. 앱에서 고정한 폭이나 시작 시 한 번만 읽은 크기까지 자동으로 바꾸지는 않는다.

`ScrollView`는 세로 휠과 가로 휠을 처리한다. 일반 마우스에서는 Shift+휠로 가로로 이동한다. 안쪽 영역 끝에 닿으면 남은 이동량은 같은 방향의 바깥 영역으로 전달된다. `contentOffset`으로 시작 위치를 정하고 `scrollTo`, `scrollToEnd`, `flashScrollIndicators`를 호출할 수 있다. 스크롤 영역의 오른쪽이나 아래쪽 가장자리에 마우스를 대면 표시기가 나타난다. 표시기를 잡아 가로·세로 위치를 조절할 수 있다. `scrollEnabled={false}`이면 드래그도 비활성화된다. 줄 단위 휠이나 가운데 버튼 드래그에서 `scrollEventThrottle`로 JS `onScroll` 빈도를 제한해도 RN DOM의 스크롤 위치는 계속 바뀐다.

`pagingEnabled`를 켜면 휠로 한 화면씩 이동한다. `snapToInterval`을 지정하면 화면 크기 대신 해당 간격으로 이동하며, `snapToAlignment`의 `start`, `center`, `end`를 지원한다. `snapToOffsets` 배열이 있으면 지정한 위치를 우선한다. `snapToStart={false}`와 `snapToEnd={false}`로 첫 지점 앞과 마지막 지점 뒤를 자유롭게 이동할 수 있다.

`Pressable`의 `onHoverIn`·`onHoverOut`, `View`의 `onPointerEnter`·`onPointerMove`·`onPointerLeave`, 왼쪽 버튼의 `onPointerDown`·`onPointerUp`·`onPointerCancel`과 `setPointerCapture`, `cursor: 'pointer'`를 지원한다. 입력 가능한 텍스트 위에서는 텍스트 커서가 나타난다. 스크롤이나 React 갱신으로 마우스 아래의 요소가 바뀌면 포인터를 다시 움직이지 않아도 호버와 커서를 갱신한다.

마우스 가운데 버튼으로 콘텐츠를 끌면 가로·세로 스크롤이 된다. 빠르게 끌다 놓으면 관성으로 더 이동하고, 잠시 멈춘 뒤 놓으면 관성 없이 정지하거나 가까운 스냅 위치에 맞춰진다. 왼쪽 버튼은 클릭과 텍스트 선택에 사용한다. 세로 `ScrollView` 맨 위에서 가운데 버튼으로 아래로 72 논리 단위 이상 당겼다 놓으면 `RefreshControl`의 `onRefresh`가 호출된다. 앱은 `refreshing`으로 진행 표시를 제어한다. 버튼을 놓기 전에 Escape로 취소할 수 있다. 반대로 끌면 당긴 거리부터 줄이고, 남은 거리만 안쪽에서 바깥쪽 순으로 스크롤한다.

`react-native-gesture-handler@3.5.1`은 마우스 왼쪽 버튼으로 Tap·Pan·LongPress를 인식한다. `runOnJS(true)`로 JS 콜백을 쓰거나 Reanimated와 Worklets 플러그인을 설치해 Hermes UI 콜백을 쓸 수 있다. Pan은 자신의 터치 Worklet에서 수동으로 활성화할 수 있다. v3의 `enabled`에 `SharedValue`를 연결하면 인식기 설정은 JS 스레드에서 비동기로 바뀐다. 모달 안에서는 배경 인식기가 반응하지 않는다. 멀티터치, 다른 인식기, 영역을 넓히는 `hitSlop`, Native Animated 제스처는 지원하지 않는다. 지원하지 않는 인식기나 설정은 등록 중 오류를 일으킬 수 있다.

[Clay 기능별 실행 근거](clay-coverage.md) · [Lynx 전체 경로 분류와 남은 작업](lynx-gaps.md)

Tab·Shift+Tab으로 입력란, 포커스 가능한 버튼과 `focusable`을 켠 `ScrollView`를 순회한다. 화면 밖에 있는 대상은 스크롤해서 보여 주며, 포커스 테두리가 표시된 `Pressable`은 Enter나 Space로 실행한다.

스크롤 영역 자체나 안쪽 버튼에 포커스가 있으면 방향키로 해당 축을 따라 이동한다. Page Up·Down과 Home·End는 세로 이동에 쓴다. 안쪽에서 더 움직일 수 없으면 같은 축의 바깥 영역으로 넘긴다. 텍스트를 편집하거나 스크롤바와 콘텐츠를 끄는 중에는 스크롤 단축키가 개입하지 않는다.

`TextInput`에서 클릭·드래그, ←/→, Home/End, Shift 선택, Ctrl+A/C/X/V, Backspace/Delete, Enter를 사용할 수 있다. Ctrl+←/→는 단어 단위 이동, Ctrl+Shift+←/→는 선택, Ctrl+Backspace/Delete는 단어 삭제다. Ctrl+Z로 입력과 선택을 되돌리고 Ctrl+Y나 Ctrl+Shift+Z로 다시 실행한다. Linux 입력기의 조합 문자열은 확정 전까지 밑줄로 표시하고 확정된 텍스트만 `onChangeText`에 전달한다. X11에서 Fcitx5의 조합을 입력란 안에 표시하려면 XIM 설정의 `Use On The Spot Style`이 필요하다. 앱이 사용자 입력기 설정을 변경하지는 않는다.

`TextInput` 하나의 값은 UTF-8 기준 최대 1MiB다. `value`가 없는 입력란에서는 React가 다시 그려도 입력을 유지한다. 앱이 `value`를 고정해 편집을 거부하는 경우와 `ref.clear()`·`ref.setSelection()`도 확인했다. `multiline`은 자동 줄바꿈, 줄별 Home·End와 위아래 이동, 내부 스크롤, `submitBehavior`를 처리한다.

`secureTextEntry`는 한 줄만 지원한다. `multiline`과 동시에 주면 보안 입력을 우선한다. OS 입력기의 학습·후보 노출을 피하려고 보안 입력에서는 외부 IME를 끈다. 붙여넣기는 허용하지만 복사·잘라내기와 실행 취소 기록은 막는다. 앱 자체에는 RN 계약대로 원문이 전달되므로 앱의 로그나 저장소까지 보호하지는 않는다.

`@react-native-clipboard/clipboard@1.17.2`의 `getString`, `setString`, `useClipboard`와 RN 0.89.1의 기존 `Clipboard` 텍스트 API를 지원한다. 텍스트는 UTF-8 기준 최대 1MiB이며 NUL을 포함한 쓰기는 거절한다. `getString()`은 비동기다. 전송 시간 초과, 잘못된 UTF-8, 대기열 초과 시 Promise를 거절하므로 실패 처리가 필요하다. 입력란의 Ctrl+V는 창 스레드에서 동기로 읽는다. 이미지·파일, 여러 항목, 형식 조회와 외부 변경 구독은 지원하지 않는다.

이미지는 로컬 PNG·JPEG·정적 WebP·정적 GIF(`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`)와 같은 형식의 Base64 `data:` URI를 지원한다. `Image.getSize`로 크기를 확인할 수 있다. `data:image/png;base64,`처럼 실제 형식과 일치하는 `image/png`, `image/jpeg`, `image/webp`, `image/gif`를 써야 한다. 애니메이션 WebP와 GIF는 지원하지 않는다. `resizeMode`의 `cover`·`contain`·`stretch`·`center`·`repeat`, `tintColor`, 둥근 모서리, `@2x`의 논리 크기를 검사했다. `source` 생략·`null`·빈 배열은 배경만 남기며 기존 이미지도 지운다. 잘못된 파일이나 데이터는 다른 화면 요소를 막지 않고 해당 이미지만 비운다. `onLoadStart` 뒤 성공 시 `onLoad`, 실패 시 `onError`를 거쳐 `onLoadEnd`가 호출된다. 지원하지 않는 에셋을 Metro가 수집하면 표시 여부와 무관하게 빌드와 개발 서버의 앱 준비가 실패할 수 있다. 여러 소스 중 선택, `capInsets`·`blurRadius`·`overlayColor`·`defaultSource`는 지원하지 않는다. EXIF 방향 보정은 검증하지 않았다.

`Image`와 `Image.getSize`는 HTTPS GET도 처리한다. 중복 요청을 합치고, 마지막 사용처가 사라지면 전송을 취소한다. 리디렉션·사용자 지정 헤더·요청 본문과 인증은 지원하지 않는다. 일반 HTTP는 기본 차단하며, 로컬 테스트에 한해 `UNIKIT_DESKTOP_IMAGE_LOOPBACK_PORT`로 지정한 포트를 `127.0.0.1` 또는 `[::1]`에서 열 수 있다. 응답 본문은 최대 16MiB, 크기는 축별 최대 4096픽셀이다.

`Alert.alert()`는 앱 창 안에 대화상자를 연다. 버튼을 생략하면 OK가 나타난다. `isPreferred` 버튼을 우선 선택하고, Tab·Shift+Tab이나 위아래 방향키로 이동한 뒤 Enter·Space로 실행한다. Esc는 `cancel` 버튼이나 기본 OK에만 동작한다. 대화상자가 열리면 배경 입력과 파일 드롭을 막는다. 작은 창에서는 본문 여백을 줄이고, 그래도 공간이 부족하면 본문과 버튼 목록을 따로 스크롤할 수 있다. 일부만 보이는 버튼을 처음 클릭하면 실행하지 않고 전체를 보여 준다. 입력을 받는 `Alert.prompt()`는 지원하지 않는다.

`ActionSheetIOS.showActionSheetWithOptions()`는 창 안에 선택 목록을 연다. 비활성 항목은 건너뛰고, 선택하면 원래 배열에서 0부터 센 번호를 콜백으로 돌려준다. Esc는 활성화된 취소 항목이 있을 때만 동작한다. 일부만 보이는 항목은 처음 클릭하면 전체가 보이도록 스크롤하고, 다시 클릭하면 실행한다. `dismissActionSheet()`는 맨 앞 선택 목록을 콜백 없이 닫고, 앞에 열린 `Alert`는 닫지 않는다. 두 API를 합쳐 열린 것까지 8개, 각각 버튼 32개까지 요청할 수 있다. 범위를 벗어난 인덱스나 모든 항목이 비활성인 목록은 거절한다. `anchor`와 버튼별 색상 지정은 적용하지 않는다. 시스템 공유 창은 지원하지 않아 `Share.share()`는 거절되고 `showShareActionSheetWithOptions()`는 실패 콜백을 호출한다.

`Modal`이 열리면 첫 번째 Tab 대상에 포커스를 옮긴다. Tab은 최상위 모달 안에서만 순회하며 Esc는 `onRequestClose`를 호출한다. 닫힌 뒤 이전 대상이 유효하면 포커스를 돌려준다.

`Alt+Space`는 창 메뉴 단축키다. Wayland에서 앱이 이 키를 받으면 창 관리자에 메뉴를 요청한다. 표시 여부와 위치, 항목은 창 관리자가 정한다. X11에서는 창 관리자가 직접 처리한다. 어느 쪽이든 앱에 도착한 단축키는 입력란에 공백을 넣지 않는다. 앱 내부 메뉴·모달·대화상자가 열려 있거나 글자를 조합하거나 드래그하는 중에는 호스트가 창 메뉴를 요청하지 않는다.

`react-native-context-menu-view@1.21.0`은 오른쪽 클릭·Shift+F10·메뉴 키로 연다. 하위 메뉴는 같은 자리에서 열리며, 클릭이나 Enter·오른쪽 화살표로 들어간다. 뒤로 버튼·왼쪽 화살표·Esc는 한 단계 돌아가고, 최상위에서 Esc를 누르면 메뉴를 취소한다. 하위 메뉴가 없는 항목을 선택하면 `onPress`에 원래 배열의 `index`, 최상위부터의 `indexPath`, 항목 이름 `name`을 보낸다. 비활성 상위 항목은 열리지 않는다.

메뉴는 최상위부터 4단계, 전체 128개, 제목당 UTF-8 4096바이트까지 받는다. 한도를 넘기거나 제목이 문자열이 아니면 해당 메뉴를 열지 않는다. 별도 창, `inlineChildren`, 미리보기, 아이콘은 지원하지 않는다.

X11과 Wayland에서 기존 React Native 패키지로 로컬 파일을 선택하거나 사본을 저장할 수 있다. XDG FileChooser 포털이 필요하다. Wayland에서는 컴포지터가 `xdg-foreign` v2 내보내기를, 포털 백엔드가 부모 창 연결을 지원해야 한다. 부모 핸들을 얻지 못하면 부모 없는 창을 띄우지 않고 `PICKER_UNAVAILABLE`로 거절한다.

- `react-native-drag-drop-ios@0.1.1`(X11 전용): 시스템에서 앱으로 드롭한 일반 파일을 `public.file-url` 항목으로 전달한다. 앱 밖으로 드래그하거나 폴더를 받는 기능은 없다.
- `react-native-document-picker@9.3.1`: XDG FileChooser 포털에서 `pickSingle({mode: 'open'})`과 `pick({mode: 'open', allowMultiSelection: true})`으로 로컬 파일을 고른다. 파일은 MIME과 일부 iOS UTI로 필터링할 수 있다. `pickDirectory()`는 로컬 폴더 하나를 선택해 `{uri}`를 반환한다. 기본 import 모드, `copyTo`, 파일·폴더 혼합 선택, 복수 폴더 선택과 보안 접근 해제는 지원하지 않는다.
- `@react-native-documents/picker@12.1.0`: `pick({mode: 'open'})`으로 파일 하나 또는 여러 개를, `pickDirectory()`로 폴더 하나를 고른다. `isKnownType()`은 일부 확장자·MIME·UTI만 인식한다. 가상 파일, 기본 import, 장기 접근, `keepLocalCopy()`와 `releaseSecureAccess()`는 지원하지 않는다.

v12의 `saveDocuments({sourceUris: [uri], copy: true})`는 최대 16MiB의 로컬 일반 파일 한 개를 사용자가 고른 새 이름으로 복사한다. 원본을 옮기거나 삭제하지 않는다. `copy`를 생략하거나 `false`로 설정하면 요청을 거절한다. GTK 창에서 **바꾸기**를 눌러도 기존 파일을 덮어쓰지 않는다. 저장 결과는 `[{uri, name, error}]`이며, **`error === null`일 때만 성공**이다. 앱은 `error`가 있으면 실패를 알리고 다른 이름으로 다시 저장할 수 있게 해야 한다. 취소나 포털 연결 실패는 Promise 거절로 전달한다. 심볼릭 링크를 따라가는 경로로는 내보낼 수 없다. 대상 파일 시스템이 이름 없는 임시 파일(`O_TMPFILE`)을 지원하지 않으면 저장하지 않고 파일별 오류를 반환한다.

Skia는 기본적으로 CPU에서 그린다. `UNIKIT_DESKTOP_RENDERER=vulkan`은 개발 모드에서만 Vulkan을 시도한다. 초기화·그리기 실패 시 CPU로 전환하고 AOT에서는 Bun의 실행 메모리 보호를 유지하기 위해 처음부터 CPU를 쓴다. 기본 부분 갱신 대신 매번 전체 화면을 비교하려면 `UNIKIT_DESKTOP_DAMAGE=full`을 지정한다.

`react-native-screens`의 `activityState`는 비활성(0)일 때만 화면을 숨긴다. 전환 중이거나 다른 화면 뒤에 있을 때(1)와 최상단일 때(2)는 계속 그린다. 일반 문자와 Backspace는 변경 전에, Enter는 제출 전에 `onKeyPress`가 발생한다. 붙여넣기나 IME 조합·확정에는 키 이벤트를 추가하지 않는다. RN C++ Animated는 Fabric 커밋 경로를 사용한다. 직접 갱신 콜백이 없을 때 RN 0.89.1 생성자에서 `Animations will not work` 로그가 나오며 모든 애니메이션이 검증된 것은 아니다. 다른 버전, Expo, 하나의 JS 런타임을 공유하는 다중 창, macOS/Windows, 범용 네이티브 모듈 자동 연결은 아직 지원하지 않는다.

`react-native-reanimated@4.8.1`과 `react-native-worklets@0.14.1`은 앱의 `react-native-worklets/plugin` Babel 변환을 사용한다. `test/animated-live.py`는 일반 개발 창과 AOT에서 `useAnimatedStyle`의 `left`와 `width`를 `withTiming`·`withSpring`으로 바꾸고 중간 프레임과 종료를 확인한다. `test/animated-scroll.py`는 `Animated.ScrollView`에서 `useAnimatedScrollHandler`로 위치와 드래그·관성 이동의 시작과 끝을 받아 다른 뷰를 움직인다. `test/gesture-worklets.py`는 실제 `GestureDetector`에서 빌더와 훅 API의 Pan, 수동 활성화, 두 Pan의 동시 처리, 변환된 Tap, LongPress와 감지기 교체를 확인한다. `test/worklet-shutdown.py`는 Reanimated 사용 여부와 관계없이 창을 닫는 도중에도 UI → RN → UI 콜백이 완료되는지 검사한다. `test/worklet-restart.py`는 UI 콜백이 실행 중이거나 수동 Pan이 활성화됐거나 애니메이션이 반복되는 동안 F5로 표면을 재시작한다. 같은 VM에서의 F5 검사는 네이티브 Animated를 끈 별도 AOT 호스트에서만 실행한다. 일반 CLI의 Ctrl+R은 Metro 개발 창을 새 프로세스로 다시 연다. Worklet 코드의 Fast Refresh는 검증하지 않았다.

Reanimated는 초기화할 때 Linux의 `enable-animations` 설정을 읽는다. 동작 줄이기가 켜져 있으면 기본 `withTiming`과 `ReduceMotion.System`은 중간 동작을 건너뛴다. 애니메이션마다 `Always`나 `Never`로 바꿀 수 있다. 실행 중 설정이 바뀌면 `AccessibilityInfo`는 변경 이벤트를 보내지만 `useReducedMotion()`은 시작 값을 유지한다.

`LayoutAnimation.configureNext`는 RN의 Fabric 드라이버로 실행한다. `test/layout-animation.py`에서 위치·불투명도·크기 변화, 스프링, 지연, 진행 중 방향 전환과 삭제 중 창 닫기를 확인한다. JS 완료 콜백에는 RN 자체 타이머가 있어 긴 지연을 설정하면 실제로 그리기가 끝나기 전에 호출될 수 있다. JS가 멈춘 동안에도 애니메이션이 계속된다는 보장은 없다.

`test/rich-text.py`는 한 문단 안에서 한글과 서로 다른 색·크기·굵기를 섞고, RN `onLayout` 높이와 실제 픽셀을 비교한다. `numberOfLines={1}`의 `tail`·`clip`, 둥근 실선 테두리와 네 변의 색·두께도 검사한다. `test/typography.py`는 `onTextLayout`의 줄별 텍스트와 크기, 자간, 밑줄과 취소선, RTL 정렬, 점선·파선과 타원 모서리를 확인한다. `Text selectable`은 한 문단 안에서 드래그, Shift 확장, Ctrl+A·C와 Escape를 지원한다. `head`·`middle` 말줄임, 인라인 이미지와 여러 문단에 걸친 선택은 지원하지 않는다.

`react-native-svg@15.16.2`의 `Svg`, `G`, `Path`, `Rect`, `Circle`, `Ellipse`, `Line`, `Polygon`, `Polyline`으로 만든 아이콘을 그린다. `viewBox`, 채움·선 상속, `currentColor`, 변환과 투명도를 확인했다. `Defs`·그라디언트 참조·마스크·클립 경로·SVG 텍스트·도형별 터치·`toDataURL()`은 지원하지 않는다. `<Image>`로 SVG 파일을 읽는 기능과는 별개다.

`View`의 `boxShadow`는 문자열과 객체 배열, 바깥·안쪽 그림자를 지원한다. 기존 `shadowColor`·`shadowOffset`·`shadowOpacity`·`shadowRadius`는 콘텐츠 모양이 아닌 뷰 테두리를 기준으로 그린다. `backgroundImage`와 `experimental_backgroundImage`로 선형·방사형 그라디언트를 겹칠 수 있다. `backgroundSize`, `backgroundPosition`, `backgroundRepeat`는 그라디언트에 적용한다. 외부 URL 배경은 지원하지 않는다. `test/effects.py`에서 기본 검정과 명시한 투명색, 색 전환 지점, 테두리 안쪽 배치, 반복과 간격을 검사한다.

`View`의 `filter`는 최대 32개를 순서대로 적용한다. 흐림과 `dropShadow`의 표준편차는 최대 256 논리 단위다. `test/renderer.py`는 색상 회전, 반전, 회색조, 투명도, 흐림, 그림자와 필터 제거 후 복원을 픽셀로 대조한다.

## 긴 목록

`FlatList`, `@shopify/flash-list@2.3.3`의 `FlashList`, `@legendapp/list@3.10.0`의 `@legendapp/list/react-native` 진입점을 Linux에서 확인했다. 가상화와 행 재사용은 각 라이브러리가 담당한다. UniKit 전용 목록으로 바꾸거나 앱의 import를 치환하지 않는다.

`test/lists.py`는 1만 행을 사용한다. FlashList는 고정 높이와 40·56 교대 높이, 기본 재활용 설정, FlatList는 고정 높이와 `getItemLayout`, Legend List는 `recycleItems`를 켠 고정 높이와 교대로 다른 높이를 시험한다. 휠과 가운데 버튼 드래그, `scrollToIndex`, `scrollToEnd`, `scrollToOffset` 뒤 행 픽셀·클릭 대상·스크롤 위치를 확인한다. 가변 높이에서는 아직 측정하지 않은 항목의 추정 때문에 절대 오프셋이 실제 높이의 합과 다를 수 있다. `maintainVisibleContentPosition`을 켜고 비활성 화면의 목록 앞에 두 행을 추가해도 복귀 시 보던 행이 같은 자리에 남는다. FlatList와 FlashList의 `waitForInteraction`이 켜져 있을 때 첫 줄 단위 휠 입력 후 `onViewableItemsChanged`가 보고하는 항목과 애니메이션 이동 종료 콜백도 검사한다. FlashList는 가변 높이 목록에서 `stickyHeaderIndices`로 열 행마다 헤더를 고정하고, 다음 헤더가 이전 헤더를 밀어내는 위치와 클릭 대상, `onChangeStickyIndex`를 확인한다. 기본 네이티브 드라이버를 사용한다. `test/list-layouts.py`는 RN SectionList의 일반·역방향 고정 헤더와 12,000개 항목의 FlatList·FlashList 3열 그리드를 확인한다. FlashList의 `masonry`는 열 순서를 고정한 경우, 가장 짧은 열부터 채우는 경우, 두 열을 차지하는 항목을 섞은 경우에 각각 높이가 다른 항목의 색과 클릭 대상을 대조한다. 다른 버전, 임의 재정렬이나 실시간 채팅 전체 동작까지 보장하지 않는다.

`test/shelves.py`는 세로 FlatList 안에 가로 FlashList를 넣고 두 목록의 역할도 바꿔 본다. Shift+휠로 가로 목록을, 일반 휠로 바깥 목록을 이동한다. 화면에 60% 미만만 보이는 카드가 노출 목록에서는 빠지더라도 보이는 부분을 클릭하면 해당 카드가 눌리는지 확인한다.

`test/list-focus.py`는 FlashList가 버튼과 입력칸을 재활용할 때 이전 키보드 입력, AT-SPI 동작, 모달을 닫을 때의 포커스가 새 행으로 넘어가지 않는지 검사한다. `test/list-menu.py`는 재사용 전 열었던 메뉴의 동작을 차단하고, 일반 폼에서 앞뒤 요소의 높이를 맞바꾸면 같은 메뉴와 입력칸의 포커스·실행 취소 기록을 유지하는지 확인한다. Fabric이 항목 키를 제공하지 않아 위치와 인접 요소의 크기 변화로 판단한다. 같은 위치에서 데이터만 바뀌면 구분할 수 없고, 화면 밖에서 같은 행이 크게 이동해도 포커스가 해제될 수 있다. `test/lists.py`는 `viewPosition`과 `viewOffset`을 함께 지정한 위치, 미측정 행의 `onScrollToIndexFailed`도 확인한다.

## 검사

`bun run test`는 CLI, `bun run runtime:test`는 네이티브 검사다. [Fabric ABI 검사](../test/abi/README.md)는 별도다. `python3 -B test/abi/check.py --native`로 현재 OS와 CPU만 검사할 수도 있다. `test/inspector.py`는 `unshare`와 `ip`를 사용해 별도 네트워크에서 디버거 연결과 종료를 검사한다.

[macOS 예제](../test/macos/README.md)는 Linux 호스트와 별도로 실행한다.

`python3 -B test/package.py`는 현재 CPU용 앱을 패키징하고 임시 키로 서명해 설치한다. 서명 누락·잘못된 서명자·변조·기존 경로 덮어쓰기도 거부하는지 확인한다. x86_64에서 `python3 -B test/package.py --arm64 /path/to/arm64-runtime /path/to/arm64-sysroot`를 실행하면 ARM64 교차 패키징과 실행을 검사한다. `/usr/bin/qemu-aarch64-static`이 `binfmt_misc`에 `F` 플래그로 등록돼 있어야 한다. ARM64 로더와 X11·ICU 등 런타임 의존성은 sysroot의 `lib`와 `usr/lib`에서 가져온다. 검사 중에는 별도 Xvfb에서 원본 프로젝트를 제거한 앱을 두 경로로 옮겨 실행하고 이미지, 글꼴, 버튼 클릭, SQLite 저장과 재실행을 확인한다.

호스트 빌드 후 `bun run test:linux`로 저장소의 앱 픽스처를 별도 Xvfb에서 모두 실행한다. GTK 3·PyGObject, Xlib 개발 헤더, Fcitx5 한글 모듈, D-Bus·AT-SPI, `xdg-desktop-portal`과 GTK 백엔드가 필요하다. 파일 선택·저장 및 알림 검사에는 `bwrap`과 사용자 네임스페이스가 필요하다. 파일 검사는 별도 홈과 읽기 전용 루트를 사용하며, 알림 검사는 별도 세션 버스에서 격리된 Quickshell(`qs`)을 실행한다. Vulkan 검사는 `UNIKIT_TEST_VULKAN_ICD`로 Lavapipe 또는 SwiftShader의 JSON 경로를 지정해야 추가 실행한다. 지정하지 않으면 CPU와 드라이버 부재 시 복구만 검사한다. 원본 외부 앱 검사는 별도 경로를 지정해야 한다. Linux 통합 검사는 실행마다 `.build/test-tmp/` 아래에 임시 폴더를 만들고 성공하면 Metro 캐시와 캡처를 함께 지운다. 실패하면 `Failed test files:` 뒤에 남겨 둔 경로를 출력한다.

실행 중 Vulkan 오류 복구는 Linux x86_64에서 `UNIKIT_TEST_VULKAN_FAULTS=1`과 Lavapipe의 `UNIKIT_TEST_VULKAN_ICD`를 함께 지정해 `python3 -B test/renderer.py`로 검사한다. `/dev/dri`와 `/dev/input`이 없는 격리 환경에서 세션·디스플레이·동적 로더 환경 변수를 지우고, 임시 디렉터리 바로 아래에 별도 `HOME`(0700)과 그 안에 XDG 설정·캐시·데이터 경로를 둔다. 테스트용 로더가 펜스 대기, 큐 제출, 메모리 매핑에 각각 오류를 주입한다. 오류가 난 프레임부터 CPU 기준 이미지와 비교하며, 실제 GPU 정지나 화면 표시 실패는 검사하지 않는다.

```sh
bun run test
bun run runtime:test
bun run test:linux
```

개별 검사와 외부 앱 실행:

```sh
python3 -B test/animated-live.py
python3 -B test/animated-scroll.py
python3 -B test/reduced-motion.py
python3 -B test/gesture-worklets.py
python3 -B test/discrete-errors.py
python3 test/reanimated.py
python3 -B test/refresh.py
python3 -B test/viewport.py
python3 -B test/editor.py
python3 -B test/text-modes.py
python3 -B test/access.py
python3 -B test/overlays.py
python3 -B test/drop.py
python3 -B test/picker.py
python3 -B test/remote-images.py
python3 -B test/networking.py
python3 -B test/websocket.py
python3 -B test/renderer.py
python3 -B test/clipboard.py
python3 -B test/linking.py
python3 -B test/notifications.py
python3 -B test/navigation.py
python3 -B test/keyboard-scroll.py
python3 -B test/lists.py
python3 -B test/list-layouts.py
python3 -B test/shelves.py
python3 -B test/list-menu.py
python3 -B test/menu-path.py
python3 -B test/pointer.py
python3 -B test/images.py
python3 -B test/rich-text.py
python3 -B test/fonts.py
python3 -B test/appearance.py
python3 -B test/original-apps.py /path/to/HelloWorld /path/to/RiderApp /path/to/UzRatesApp
python3 -B test/template-resize.py /path/to/HelloWorld
python3 -B test/disconnect.py "$APP"
python3 test/smoke.py dev "$APP" 'Welcome to React Native'
python3 test/smoke.py run "$APP" 'Welcome to React Native'
```

`bash test/wayland.sh`는 별도 검사다. Sway·swaymsg, wtype, GTK 3 포털과 bubblewrap이 필요하다. Sway가 `/usr` 밖에 있다면 `UNIKIT_TEST_SWAY_PREFIX`를 `bin`과 `lib`가 있는 디렉터리로 지정한다. 개인 세션과 분리한 가상 화면에서 파일 선택·저장과 텍스트를 드래그하는 동안의 `Alt+Space` 입력을 검사한다. X11에서는 `test/editor.py`가 단축키를 누른 뒤에도 선택 영역이 유지되는지 확인한다. Sway 검사는 창 메뉴 요청을 확인하며, 메뉴 표시 여부는 판정하지 않는다.

기본 통합 검사는 독립 Xvfb에서 사용하지 않는 GLX 확장을 끄고 CLI를 실행한다. ImageMagick과 영어 Tesseract로 화면의 지정 문구를 확인한 뒤 X11 창 닫기와 정상 종료를 검사한다. `XVFB`로 서버 경로를 바꿀 수 있다. 가상 화면은 물리 디스플레이 성능 검사가 아니다. `test/original-apps.py`에는 의존성을 설치한 프로젝트 세 개를 순서대로 전달한다.

- [공식 템플릿 0.89.1](https://www.npmjs.com/package/@react-native-community/template/v/0.89.1): 창 크기와 테마 변경·복원, 개발 서버 연결 끊김, AOT 빌드와 캐시 재실행.
- [RiderApp 5c45395](https://github.com/prateek2302/RiderApp/tree/5c45395f4a88acc22cea1483e3db0575b871d123): 목적지 선택·잘라내기·붙여넣기·제출 후 원래 픽셀과 비교하고 Activity → Upcoming rides에서 JFK Airport를 확인한다.
- [UzRatesApp e8abc82](https://github.com/DeusRava/UzRatesApp/tree/e8abc82318e66989046293a7e77999850459fc79): 실시간 환율 시나리오는 `US Dollar`가 보여야 통과한다. `Exchange rates`, `Rates unavailable`, `Retry`가 함께 보이면 실행은 성공으로 세고 `curl`로 같은 CBU API를 별도 확인한다.

`LAUNCH`는 앱별 개발 모드 화면 표시와 정상 종료를, `SCENARIOS`는 위 사용자 시나리오를 집계한다. CBU 오류 화면과 함께 DNS·연결·시간 초과(HTTP 응답 없음) 또는 HTTP 408·429·5xx가 확인될 때만 `BLOCKED`다. API가 정상인데 환율이 없거나 검증 도구가 실패하면 `FAIL`이다. 세 시나리오가 모두 통과해야 `APPS_OK`(종료 코드 0)를 출력한다. 실패가 하나라도 있으면 `APPS_FAILED`(1), 실패 없이 보류만 남으면 `APPS_BLOCKED`(2)다.

실행 전후 템플릿의 `index.js`, `App.tsx`, `app.json`과 두 앱의 같은 파일, `src/`, Babel·Metro 설정, `package.json`과 `package-lock.json`을 고정한 원본 해시와 대조한다. 설치된 패키지나 앱 자체의 실행을 격리하는 샌드박스는 아니다.
