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

`doctor`는 직접 의존성에서 `unikitRustra`를 발견해도 `rustraPlugins[].status`에 `disabled`로 표시한다. 대상 이름·버전·플랫폼과 현재 선택한 모듈의 충돌을 검사해 `metadataMatch`와 선택 인수 `selectArgs` 또는 불일치 사유 `reason`을 제공한다. 후보별 결과이며 여러 후보의 동시 호환성이나 파일 검증 결과는 아니다. `--rustra-plugin 패키지명`을 지정하면 설치 경로, 대상 패키지의 실제 버전, 플랫폼과 필수 파일을 검사한다. `selected`와 `nativePackages[].support: "plugin"`은 연결 대상이라는 뜻이다. `hostBuilt`는 해당 실행 파일의 존재 여부이며, Rust 컴파일·JS 실행·API 전체의 호환성을 보증하지 않는다. `doctor`는 어댑터나 Cargo를 실행하지 않는다.

**검토한 패키지만 명시적으로 선택한다.** 선택 후 빌드하면 Cargo 의존성, 빌드 스크립트, 스키마 생성기와 네이티브 코드가 사용자 권한으로 실행된다. 샌드박스가 아니다. 여러 플러그인은 옵션을 반복하거나 `--rustra-plugin unikit-rustra-fs,unikit-rustra-netinfo`처럼 공백 없이 쉼표로 구분한다. 두 표기법은 같은 순서에서 동일한 호스트 키를 만든다. `build`, `run`, `package`에도 같은 순서로 전달한다. 앱 위치와 선택 목록·설치 경로·버전으로 구분한 `.build/rustra-plugins/<키>/`에 생성 크레이트와 Cargo 잠금 파일, 코덱, CMake 빌드, 실행 파일을 둔다. 기본 호스트를 덮어쓰지 않는다. 플러그인 `build` 결과에는 번들과 짝을 이룬 실행 파일과 SDK도 보관한다. `run`은 로컬 플러그인의 소스가 바뀌어도 새 네이티브 코드만 따로 빌드하지 않는다. 변경을 반영하려면 `build`를 다시 실행한다. 최초 빌드 시 RN C++ 코어도 별도로 컴파일한다. 배포 폴더의 `start`는 빌드 때 선택한 네이티브 코드와 번들을 포함하므로 앱의 `node_modules`나 CLI 옵션이 필요 없다. 배포자는 추가한 플러그인과 의존성의 라이선스도 확인해야 한다.

기존 앱은 다음과 같이 원래 패키지 API를 쓴다.

```js
require('react-native-get-random-values');
const bytes = crypto.getRandomValues(new Uint8Array(32));
```

[예제](../examples/rustra-random)는 `RNGetRandomValues.getRandomBase64(size)`를 `linuxRandom` 명령에 연결한다. Rust는 요청당 최대 65,536바이트를 `/dev/urandom`에서 읽는다. OS 오류를 가짜 값으로 대체하지 않는다.

[사진 선택 예제](../examples/rustra-picker)는 `react-native-image-picker` 8.3.0·8.3.1의 `launchImageLibrary`를 `--rustra-plugin unikit-rustra-picker`로 연결한다. XDG Desktop Portal에서 사용자가 고른 PNG 또는 JPEG 한 장만 읽고 앱에는 경로 대신 PNG 데이터 URI를 반환한다. 입력은 4 MiB, 한 변 4,096픽셀, 총 8,388,608픽셀까지다. `maxWidth`, `maxHeight`로 축소할 수 있고 변환 후 PNG는 700 KiB까지 허용한다. `includeBase64`를 사용할 수 있다. 동영상·복수 선택·카메라 촬영·원본 메타데이터는 지원하지 않는다. `--picker` 통합 검사는 `dbus-run-session`, Python D-Bus·GLib, ImageMagick, Xvfb가 필요하다. 개인 세션 대신 전용 버스의 모의 포털과 생성한 이미지를 사용한다.

[네트워크 상태 예제](../examples/rustra-netinfo)는 `@react-native-community/netinfo` 11.5.2·12.1.2·12.1.5·12.1.6에 `RNCNetInfo`를 연결한다. Linux 기본 경로와 동작 중인 인터페이스 주소를 확인하고, 구독 중에는 1초마다 변경을 검사한다. IPv4 기본 경로를 우선하며 정책 라우팅·기본 경로가 없는 로컬망은 판별하지 않는다. 요금 정보가 없어 데이터 사용을 제한하는 쪽으로 `isConnectionExpensive: true`를 반환한다. SSID와 신호 강도는 제공하지 않는다. 연결과 인터넷 도달 가능성은 별개다. 후자는 패키지의 `reachabilityUrl`과 `reachabilityTest` 설정을 따른다. 기본값을 쓰면 패키지가 외부 요청을 할 수 있다.

[앱 문서 예제](../examples/rustra-fs)는 `react-native-fs@2.20.0`과 `--rustra-plugin unikit-rustra-fs`를 사용한다. `DocumentDirectoryPath`는 사용자 홈이 아닌 앱 전용 `Documents`를 가리키는 가상 경로다. 바로 아래 일반 파일에만 `writeFile`, `readFile`, `exists`, `unlink`를 제공한다. 한 파일은 최대 512 KiB이고 심볼릭 링크·하드 링크·하위 폴더는 거부한다. 쓰기는 임시 파일을 동기화한 뒤 교체한다. Promise API지만 Rust 호출은 동기식이므로 대용량 전송이나 반복 스트리밍 용도가 아니다. 다운로드와 업로드는 지원하지 않는다.

[메모리 조회 예제](../examples/rustra-device-info)는 `react-native-device-info@15.0.2`의 `getTotalMemory[Sync]`와 `getUsedMemory[Sync]`를 `linuxMemory` 명령에 연결한다. `/proc/meminfo`의 시스템 전체 메모리와 `/proc/self/status`의 Hermes 프로세스 RSS를 바이트로 반환한다. 창 프로세스나 시스템 전체의 사용량을 나타내지 않는다. 장치 이벤트 구독은 지원하지 않는다. 두 예제를 모두 설치했다면 `--rustra-plugin unikit-rustra-random --rustra-plugin unikit-rustra-device-info`로 함께 선택한다.

## 추가 패키지

| RN 패키지 | Linux x64에서 연결한 기능 | 제한 |
| --- | --- | --- |
| [react-native-mmkv 4.3.2](rustra-mmkv.md) | 앱·ID별 값, 타입, 변경 구독 | SQLite 기반이다. 모바일 MMKV 파일·암호화·다중 프로세스 미지원 |
| [react-native-sqlite-storage 6.0.1, @op-engineering/op-sqlite 19.0.8](rustra-sqlite.md) | 바인딩된 SQL과 원자적 배치 | BLOB·사용자 지정 경로·콜백 트랜잭션 미지원 |
| [react-native-keychain 11.0.0](rustra-keychain.md) | Secret Service의 일반 사용자 이름·암호 저장, 조회, 삭제 | 생체 인증과 접근 제어 옵션 미지원 |
| [react-native-webview 13.16.0](rustra-webview.md) | 격리한 WebKitGTK로 정적 HTML을 그려 RN Image로 표시 | URL, 스크립트, 입력, 탐색 미지원. 대화형 브라우저가 아니다 |

## 새 패키지 작성

네이티브 객체를 직접 요구하는 패키지는 `unikitRustra.packageEntry`로 플러그인 내 상대 경로의 `.js` 파일을 지정할 수 있다. 명시적으로 선택했을 때만 Metro가 해석한 대상이 설치된 패키지 안인지 확인한 뒤 정확한 패키지 이름의 import를 바꾼다. 하위 경로는 바꾸지 않는다. 앱 자체의 바인딩과 함께 쓸 수 없다. 이 경우 원래 모듈의 JS 구현이 아니라 플러그인이 공개 API를 제공한다.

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

- 기본 `scope`는 `package`다. 이때 `target`은 앱에 설치된 직접 의존성, `versions`는 허용할 정확한 버전 목록이다. Metro가 같은 이름의 다른 패키지 사본을 해석하면 빌드를 중단한다. `module`은 RN에서 조회하는 네이티브 모듈 이름이다. 같은 대상이나 모듈을 중복 등록하거나 활성 내장 어댑터를 덮어쓸 수 없다.
- `cargo`는 Cargo 패키지 이름이다. `unikit-bridge = "0.13.1"`을 사용하고 `pub fn register_commands(builder: PackageBuilder) -> PackageBuilder`에서 `register!`로 명령을 추가한다. 독자적인 `native_entry!`를 만들지 않는다. 엔진과 플러그인이 같은 `PackageBuilder`를 사용하므로 명령 이름도 고유해야 한다. 생성된 크레이트가 엔진의 잠금 파일을 바탕으로 의존성을 해석하며, 동일한 명령 스키마로 JSI 코덱과 정적 라이브러리를 만든다.
- `adapter`는 패키지 내부의 `.js` 파일이다. `module.exports = invoke => ({ ... })` 형식으로 네이티브 모듈 객체를 반환한다. Metro가 어댑터를 번들에 넣고, Hermes가 앱 진입점보다 먼저 등록한다. `invoke('linuxRandom', {size})`는 Rustra의 동기 `invokeTyped` 호출이다. 이 경로는 구조체를 주고받는 `#[command]`용이다. 새 `#[export]`의 위치 인자 함수는 같은 C++ 코덱을 생성하지 않으므로 `invokeTyped`로 호출할 수 없다.

## 앱 자체의 네이티브 모듈

[Notes 예제](../examples/rustra-notes/)는 `scope: "app"`을 선언한다. 이때 `target`과 `versions`는 설치 패키지가 아니라 앱 `package.json`의 이름과 버전(`voice-note-android@0.0.1`)에 맞춘다. 플러그인 자체는 여전히 앱 사본의 직접 의존성으로 설치하고 `--rustra-plugin unikit-rustra-notes`로 선택해야 한다. 앱 진입점이나 패키지 경로를 치환하지 않는다.

Linux 호스트가 `UNIKIT_ENGINE_APP_DATA`에 지정한 앱 저장소에서 `Notes.loadNotes`와 `Notes.saveNotes`가 `notes.json`을 읽고 쓴다. 최대 1 MiB의 JSON 배열만 받고, 같은 디렉터리의 임시 파일을 동기화한 뒤 교체하고 디렉터리도 동기화한다. 녹음, 음성 인식, 암호화 저장소는 제공하지 않는다. [원본 앱 검사](clay.md#원본-앱-회귀-검사)의 `--notes-plugin`으로 재실행과 복원을 확인한다.

### 앱별 바인딩

`scope: "app"`인 플러그인은 선택적으로 `appBinding`에 `{source, sha256, replacement}` 하나 또는 배열을 선언한다. Metro가 `src/` 아래의 지정 JS·TS·JSX·TSX 모듈을 해석할 때만 플러그인의 `.js` 어댑터를 대신 번들에 넣는다. 원본 파일을 덮어쓰지 않는다. 소스 경로의 심볼릭 링크, `node_modules`, 해시 불일치와 중복 바인딩은 거부한다. 버전이 같아도 앱의 권한 로직이나 뷰 계약이 달라지면 다시 검토해야 한다. `unikitRustra` 자체가 배열이면 앱 이름에 맞는 `scope: "app"` 항목이 정확히 하나여야 한다. `linuxLibraries`에는 최종 C++ 링크에 필요한 시스템 라이브러리 이름만 적는다. 이 라이브러리는 배포물에 자동으로 포함되지 않는다.

- [Gallery](../examples/rustra-gallery/)는 `AdFreeGallery@0.0.1`에서 Android 권한 분기와 `GalleryModule`을 연결한다. 앱 데이터 폴더에 `Photos`가 없으면 `denied`, 사용자가 직접 만들고 파일을 넣으면 그 디렉터리에 한해 `limited`다. 갤러리에서 접근 허용을 누르면 다시 검사한다. 홈의 사진 폴더를 검색하지 않는다. 첫 512개 항목에서 일반 PNG·JPEG만 최대 32장 읽으며 파일당 4 MiB, 4096픽셀/변, 8,388,608픽셀까지다. 256픽셀 이내의 축소판을 PNG 합계 1 MiB까지 표시한다. 즐겨찾기는 파일명으로 저장한다. 고해상도 원본 열기, 삭제, 공유, 편집, 위젯은 지원하지 않는다.
- [Peer](../examples/rustra-peer/)는 `com.devanshu.peercall@0.0.1`의 `PeerCall`과 `AssignmentApp@0.0.1`의 `LocalPeerCall` 중 하나를 연결한다. `--rustra-plugin unikit-rustra-peer`로 빌드한다. libdatachannel 0.24(libjuice·미디어 활성화), Opus, ALSA와 FFmpeg(libavcodec의 libx264, libavutil, libswscale) 개발 파일·공유 라이브러리가 필요하다. 권한과 영상 뷰 외에 AssignmentApp의 `src/utils/roomId.ts`도 해시로 고정해 PeerCall에서 직접 입력할 수 있는 `ABC-234` 형식의 코드를 만든다. 기본값은 같은 계정의 비공개 `XDG_RUNTIME_DIR`에서 방을 검색하고 `127.0.0.1`에서만 TCP로 연결한다. 원본 화면의 Wi-Fi·Android NSD·WebSocket 안내와 달리 Android와 호환되지 않는다.
- 통화용 미디어는 기본적으로 비활성이다. `UNIKIT_PEER_SOURCE=test`는 서로 다른 합성 음과 이동하는 테스트 영상을 쓴다. `UNIKIT_PEER_SOURCE=alsa-rgb`는 **실제 기본 ALSA 입력·출력**을 사용하고 앱 데이터 폴더의 `camera.rgb` FIFO에서 160×120 RGB24 프레임을 읽는다. 별도 영상 공급자가 필요하며 실제 장치로는 검증하지 않았다. 두 모드 모두 [WebRTC 전송](../examples/rustra-peer/media/README.md)은 Opus 48 kHz 모노와 H.264, 영상은 최대 5 fps다. 카메라 전환·스피커 경로 변경은 지원하지 않는다. 실시간 품질, 장시간 연결과 백그라운드 통화는 보장하지 않는다.

실제 카메라를 직접 선택하려면 앱을 한 번 실행해 데이터 디렉터리를 만든 뒤 해당 디렉터리에서 `mkfifo -m 600 camera.rgb`를 실행한다. `UNIKIT_PEER_SOURCE=alsa-rgb`로 실행하고 사용자가 선택한 영상 장치의 경로를 `CAMERA`로 지정한다. 아래 명령은 본인이 사용을 허가한 장치에만 실행한다. 송출을 끝낼 때 공급자도 종료한다.

```sh
test -p camera.rgb && test ! -L camera.rgb && ffmpeg -nostdin -f v4l2 -i "$CAMERA" -vf 'fps=5,scale=160:120' -pix_fmt rgb24 -f rawvideo pipe:1 > camera.rgb
```

### Linux 두 대에서 수동 참가 (실험)

두 Linux 호스트에서 같은 버전의 플러그인과 신뢰하는 Tailscale 네트워크를 사용한다. 실행 시 `UNIKIT_PEER_LOCAL`에는 자신의 Tailscale IPv4, `UNIKIT_PEER_REMOTE`에는 상대의 주소를 지정한다. 상대 쪽은 두 값을 반대로 설정한다. 두 주소는 서로 다른 `100.64.0.0/10` 주소여야 한다. 처음에는 양쪽 모두 `UNIKIT_PEER_SOURCE=test`를 사용한다. 호스트가 방을 연 뒤 상대가 호스트의 IP·포트·방 코드를 직접 입력한다. 자동 검색은 끈다.

TCP 시그널링은 `tailscale0`에 바인딩하며 지정한 상대만 받는다. 방 코드는 VPN 인증을 대체하지 않는다. WebRTC 라이브러리는 루프백에만 바인딩한다. 플러그인이 ICE·DTLS·SRTP 데이터그램을 `tailscale0`에 바인딩된 UDP 소켓으로 전달한다. 상대의 후보 주소와 두 트랙의 연결 주소가 지정한 상대와 일치해야 한다. VPN이 없으면 일반 LAN으로 전환하지 않는다. 두 기기 사이의 TCP 서버 포트와 동적 UDP 포트가 허용돼야 한다. 공용 인터넷에 포트를 열지 않는다. 실제 두 기기의 VPN 연결은 미검증이다.

## 검사

- `bash test/clay/peer-netns.sh`: 사용자·네트워크 네임스페이스를 지원하는 Linux에서 서로 다른 두 프로세스를 격리된 가상 링크에 연결한다. 실제 Tailscale 데몬이 아닌 가상 인터페이스로 TCP 협상과 양방향 Opus·H.264를 검사한다.
- `python3 -B test/clay/peer-devices.py`: 임시 ALSA 파일 장치에서 PCM 읽기·쓰기와 `camera.rgb` FIFO의 분할 프레임 복원을 검사한다. 실물 마이크·스피커·카메라는 사용하지 않는다.

저장소 루트에서 `node --test test/clay-rustra-plugins.test.mjs`는 탐색, 선택, 거부 조건과 크레이트 생성을 검사한다. `node test/clay/rustra-plugins.mjs`는 별도의 임시 RN 앱에 실제 패키지와 예제를 설치하고, `doctor`, 패키지 빌드, 잘못된 `run` 옵션 거부, 패키지의 `unikit-hermes`가 반환한 Fabric 커밋을 검사한다. 개발용 `build` 뒤에는 플러그인 캐시의 실행 파일을 지우고 `run`이 번들에 고정된 Hermes를 실행하는지도 확인한다. `npm run test:clay:plugins -- --window --netns`는 Xvfb에서 패키지의 `start`를 실행한다. 원본 앱을 옮기고 호스트 빌드 캐시를 지운 뒤 데이터 경로 A → B → A 순으로 실행한다. 마지막 실행은 같은 앱 ID의 다른 JS 번들이다. RNFS의 저장된 횟수가 1 → 1 → 2인지, AsyncStorage 3.2.1 기본·이름별 저장값이 유지되는지 확인한다. `--netns`는 별도 사용자·네트워크 네임스페이스에서 가상 기본 경로를 추가하고 제거하며, 도달 가능성은 루프백 HEAD 요청의 204 응답으로 검사한다. 창 픽셀이나 난수의 통계적 품질을 검사하는 테스트는 아니다.
