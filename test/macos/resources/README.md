# macOS 앱 자원 비교

같은 화면을 UniKit Engine의 Bun 빌드, Electron의 DOM, NSH의 QuickJS·AppKit으로 각각 실행한다. 세 앱은 별도의 UI 구현을 사용하며 `work.js`로 갱신 횟수와 시점을 맞춘다. 엔진 자체의 고정 비용이나 같은 React 코드를 실행한 결과로 해석하지 않는다.

## Hermes + Rustra: 흰 여백을 제외한 Metal 버퍼

`fc3c90c`와 변경 후 앱을 M1 Max, macOS 26.6.2, AC 전원, Release `-O3`에서 5회씩 교차 실행했다. 창은 425×1075포인트, 2배율이었다. 시작 시 BTLEServer가 한 코어의 87%, WindowServer가 46%를 사용했고 열 경고는 없었다. 앱 HBC의 소스 해시와 실행 코드가 같고 디버그 경로는 달랐다. Rustra 호출과 100회 갱신을 10회 모두 확인했다. 대기·진행·완료 캡처 30장 중 대기·완료 화면은 제목 표시줄 아래 RGB 픽셀을 전후 대조해 모두 일치했다.

| physical footprint (MiB) | 변경 전 중앙값 (범위) | 변경 후 중앙값 (범위) |
| --- | ---: | ---: |
| 대기 | 43.47 (43.20~43.56) | 34.74 (34.53~37.70) |
| 갱신 | 49.68 (49.33~49.81) | 41.81 (41.55~43.99) |
| 갱신 후 | 46.42 (46.02~46.53) | 38.64 (38.42~40.89) |
| 시작부터 갱신 후까지 최고치 | 55.44 (55.22~55.63) | 43.13 (42.91~48.61) |

갱신 중 50MiB 초과 표본은 70개 중 22개에서 0개로 줄었다. 갱신 후 수치는 창 확인 10.5초 뒤에 측정했다. 최고치는 그때까지 macOS가 기록한 단일 프로세스의 `ri_lifetime_max_phys_footprint`로, 250ms 표본 사이의 피크도 포함한다. 갱신 CPU는 10.93%(9.75~11.45)와 10.07%(9.29~11.06)로 범위가 겹쳤다.

별도 계측에서 창 관리자가 시작 직후 창을 재배치할 때 이전 크기와 새 크기의 Metal 버퍼가 겹쳤다. 흰 여백을 Core Animation이 채우면 같은 배율에서 이 화면의 버퍼 높이를 절반까지 줄일 수 있다. 화면 전체를 사용하는 앱, 다른 창 크기, 장시간 사용이나 OTA 적용 시에도 50MiB 이하라는 뜻은 아니다.

별도 800×600포인트 Motion 검사는 가장자리까지 그리므로 버퍼가 줄지 않는다. 내장 120Hz에서 변경 전 118.81fps(117.25~120.00), 변경 후 119.20fps(119.20~119.60)로 표시 속도 차이는 뚜렷하지 않았다. 두 구성 모두 5회, 이동·GPU 명령 버퍼 각 1,500건과 픽셀 검사를 확인했다. 표시 시각 누락은 전후 7/9건, 중복은 없었고 12.5ms 초과 간격은 14/1493과 8/1491이었다.

비교 전 `fc3c90c`에서 아래 `prepare.mjs --default`로 만든 `.build/resources/default/ResourceProbe.app`과 `.build/portable/rustra-app-test`를 별도 폴더 `BEFORE`에 복사한다. 새 호스트를 빌드한 뒤 다음을 실행한다.

```sh
node test/macos/resources/prepare.mjs --default
python3 -B test/macos/resources/measure.py --compare-memory "$BEFORE"
node test/macos/fabric.mjs --benchmark-default "$BEFORE"
```

## 이전 비교: 기존 Hermes + Rustra와 선택형 Bun

`prepare.mjs --default`의 `default`는 이 측정 당시의 기본값인 `--engine legacy`다. 현재 소스 체크아웃의 Clay를 측정하는 명령은 아니다.

```sh
bash runtime/portable/build-macos.sh
node test/macos/resources/prepare.mjs --default
python3 -B test/macos/resources/measure.py --compare-default
node test/macos/fabric.mjs --benchmark-default
```

M1 Max, AC 전원, 열 경고 없음, Release `-O3`, Bun 1.4.5, Hermes HBC 99에서 두 구성을 5회씩 교차 실행했다. BTLEServer가 한 코어를 사용했고 WindowServer와 시뮬레이터 등도 실행 중이었다. 두 앱 모두 425×1075포인트, 2배율 창에 100셀을 표시했다. 10회 모두 대기·진행·완료 캡처와 총 240개 자원 표본을 확인했다. 기본 앱은 시작할 때 Rustra `runtimeInfo` 호출도 검사했다. 반복 갱신 자체는 같은 RN 코드다.

| 구성 | 대기 MiB | 갱신 MiB | 대기 CPU % | 갱신 CPU % |
| --- | ---: | ---: | ---: | ---: |
| Hermes + Rustra | 43.13 (42.34~43.30) | 49.49 (49.34~49.84) | 0.005 (0.002~0.006) | 10.84 (5.32~11.85) |
| Bun | 76.44 (75.66~76.89) | 85.56 (85.36~85.75) | 0.192 (0.148~0.207) | 13.36 (13.13~13.64) |

괄호는 실행별 값의 범위다. 기본 앱의 갱신 표본 70개 중 21개가 50MiB를 넘었고 최대는 50.81MiB였다. `sample`이 시간 안에 끝나지 않아 CPU 차이의 원인은 확인하지 못했다. 표는 JS 엔진 단독이나 Rust 계산 속도 비교가 아니다. 서명 업데이트를 적용한 앱의 메모리도 별도다.

별도 Motion 검사(800×600포인트, 내장 120Hz)에서는 Hermes + Rustra 직접 그리기가 119.60fps(118.41~120.00), Bun 부분 합성이 119.20fps(118.80~119.60)로 범위가 겹쳤다. 프레임 제출 p50의 중앙값은 각각 1.111ms(0.487~1.128), 0.596ms(0.199~0.662)였다. 표시 주기 8.33ms보다 짧았고 표시 속도는 화면 주사율 근처였다. 양쪽 모두 이동 1,500건, GPU 버퍼 1,500개와 워밍업 픽셀 대조를 확인했다. 표시 시각 누락 6/8건, 중복 0/0건, 12.5ms 초과 4/1494와 9/1492건이었다.

## 이전 비교: Hermes와 Rustra 계산기 코어

M1 Max, macOS 26.6.2, AC 전원, 425×1075포인트, 2배율에서 앱을 표 순서대로 5회 교차 실행했다. 시작 시 BTLEServer가 한 코어의 약 84%, WindowServer가 약 48%를 썼고 열 경고는 없었다. 앱 20회, 자원 표본 480개, 캡처 60개를 확인했다. 표는 5회 중앙값(최소~최대)이다. 메모리는 physical footprint(MiB), CPU는 코어 하나의 사용률(%)이다.

| 앱 | 메모리 대기 | 메모리 갱신 | CPU 대기 | CPU 갱신 |
| --- | ---: | ---: | ---: | ---: |
| Bun AOT | 62.64 (61.72~63.00) | 69.91 (69.41~70.17) | 0.127 (0.059~0.178) | 8.04 (7.53~8.61) |
| Hermes | 43.30 (43.11~43.49) | 49.73 (49.25~49.77) | 0.005 (0.005~0.006) | 9.33 (4.50~9.75) |
| Hermes + Rustra | 43.56 (43.24~43.78) | 49.98 (49.58~50.20) | 0.005 (0.005~0.006) | 9.42 (6.32~9.60) |
| NSH | 21.99 (21.45~22.14) | 21.97 (21.41~22.11) | 0.003 (0.001~0.004) | 2.72 (2.49~2.86) |

Hermes 두 구성 모두 대기 표본 50개가 모두 50MiB 이하였다. 갱신 중에는 Hermes 단독 70개 중 22개(최대 50.72MiB), Rustra 포함 70개 중 33개(최대 51.14MiB)가 50MiB를 넘었다. 시작 시점과 표본 사이의 최대치는 측정하지 않았다. 앱 파일 크기는 표 순서대로 90.08, 33.79, 38.24, 17.63MiB였다.

Hermes는 번들을 HBC로 미리 컴파일하고 Metal drawable에 직접 그렸다. Bun은 부분 합성용 표면을 보관했다. JS 엔진만 교체한 비교가 아니다. 별도 시험에서 Hermes의 보존 합성과 직접 그리기의 미매핑 그래픽 메모리는 각각 약 11MiB와 3.7MiB였다. 최종 경량 빌드는 글리프 캐시 텍스처도 256KiB로 줄였다. Rustra 빌드는 `unikit-bridge` 0.13.0(`bb7f2df`)의 계산기 코어와 생성 코덱을 정적으로 연결했다. 시작할 때 `invokeTyped('addNumbers', {a: 35, b: 7})` 결과가 42인지 검사한다. 반복 갱신은 같은 RN 코드로 하며 Rust 호출 처리량을 재지 않는다.

별도 `node test/macos/fabric.mjs --benchmark-hermes`에서는 800×600포인트, 120Hz에서 기본 Bun 부분 합성과 Hermes 단독 직접 그리기를 5회 교차했다. 표시 중앙값은 둘 다 119.20fps(각각 118.42~119.60, 116.49~119.60)였다. 그리기 시작부터 제출까지의 p50은 0.481ms와 0.854ms였다. 양쪽 모두 이동 1,500건과 GPU 버퍼 1,500개, 픽셀 대조를 확인했다. 표시 시각 누락은 각각 5건, 중복은 2건과 0건, 12.5ms 초과 간격은 12/1493과 16/1495였다. 이전 비교에서 계산기 코어 포함 빌드의 FPS는 측정하지 않았다.

재현하려면 아래 `prepare.mjs`와 AOT 빌드를 먼저 실행한다. `RUSTRA`는 해당 버전의 `unikit-bridge` 저장소 절대 경로다. 예제 계산기 코어를 실제 사용자 앱용 호스트에 넣지 않는다.

```sh
cargo build --manifest-path "$RUSTRA/examples/calculator/Cargo.toml" --locked --release --lib --target-dir "$PWD/.build/hermes/rust"
bash runtime/portable/setup-hermes.sh "$RUSTRA" "$PWD/.build/hermes/rust/release/libunikit_calculator_example.a" \
  "$RUSTRA/examples/react-native-bare-calculator/modules/unikit-bridge/generated"
node test/macos/hermes.mjs --rustra
node bin/unikit-engine.mjs build .build/resources/rn --engine hermes --output .build/resources/hermes --id dev.unikit.resources.hermes
node bin/unikit-engine.mjs build .build/resources/rn --engine hermes-rustra --entry rustra.js --output .build/resources/hermes-rustra --id dev.unikit.resources.hermes
python3 -B test/macos/resources/measure.py --compare-hermes
```

## 유휴 최적화 전후

M1 Max 내장 화면에서 기존 Bun(`60a574b`), 변경 후 Bun, 변경 후 실험적 AOT, NSH 순으로 5회씩 실행했다. 실제 창은 모두 425×1075포인트, 배율은 2였다. 전원은 AC이며 열 경고가 없었다. 시작 시 BTLEServer가 한 코어, Safari SafeBrowsing과 WindowServer가 각각 반 코어 정도를 사용했다. 20회 모두 화면 3장과 자원 표본 24개를 확인했다. 기존·변경 후 Bun의 Metro 앱 번들 SHA-256은 같았다.

각 칸은 5회 중앙값(최소~최대)이다. 메모리는 physical footprint(MiB), CPU는 코어 하나의 사용률(%)이다.

| 앱 | 메모리 대기 | 메모리 갱신 | CPU 대기 | CPU 갱신 |
| --- | ---: | ---: | ---: | ---: |
| 기존 Bun 1.4.5 | 87.6 (87.3~87.8) | 96.4 (96.1~103.4) | 2.336 (2.034~2.448) | 10.31 (6.69~10.58) |
| 변경 후 Bun 1.4.5 | 76.7 (76.0~76.9) | 85.3 (85.2~85.9) | 0.135 (0.112~0.136) | 10.37 (9.61~10.74) |
| 변경 후 AOT 1.5.0+9749a871a | 62.8 (62.5~62.9) | 70.2 (69.9~70.3) | 0.151 (0.029~0.183) | 7.28 (5.32~7.50) |
| NSH 0.9.0 | 21.9 (21.9~22.1) | 21.8 (21.8~22.0) | 0.003 (0.003~0.004) | 2.81 (1.54~2.91) |

기본 Bun의 대기 CPU 중앙값은 94%, 대기 메모리는 12.5% 줄었다. 갱신 중 CPU는 범위가 겹친다. AOT는 Bun 버전과 앱 코드 실행 방식이 모두 다르므로 차이 전체를 AOT 효과로 볼 수 없다. 가장 작은 UniKit 빌드도 대기 메모리가 NSH의 2.9배였다.

비교와 별도로 대기 중인 앱을 `sample`로 관찰했다. 기존에는 `FrameBridge::pump`, `Host::update`, `DesktopView frame:`이 보였고, 변경 후 Bun과 AOT의 각 1초 표본에서는 보이지 않았다. 두 빌드 모두 `footprint`로 한 번씩 확인한 IOSurface와 미매핑 그래픽 메모리가 각각 약 15MiB와 11MiB였다. 이 둘만으로도 NSH 전체보다 컸다. 이 분류는 OS의 메모리 귀속 기준이며 Skia 할당만 분리한 수치나 반드시 필요한 최소량은 아니다.

[120Hz 화면 표시 검사](../../../docs/macos.md#bun-워커와-metal-표시-성능)는 별도 800×600포인트 창에서 실행했다.

## 이전 비교: Electron과 NSH

macOS 26.6.2 arm64, AC 전원, 내장 120Hz 디스플레이에서 UniKit `60a574b`와 Bun 1.4.5, RN 0.89.1, Electron 45.8.2, NSH 0.9.0을 비교했다. 창은 800×600포인트로 요청했지만 창 관리자가 배치한 실제 크기는 3종 모두 창 테두리를 포함해 425×1075포인트, 캡처는 850×2150픽셀이었다. 시작 시 10코어 중 BTLEServer가 약 한 코어를 사용했다. 세 앱을 순서대로 교차 실행했고 15회 모두 화면과 프로세스 트리 검사를 통과했다. 프로파일링 실행은 아래 결과에서 제외했다.

아래 값은 5회 중앙값(최소~최대)이다. 메모리 단위는 MiB, CPU 단위는 코어 하나의 사용률(%)이다.

| 앱 | 메모리 대기 | 메모리 갱신 | CPU 대기 | CPU 갱신 |
| --- | ---: | ---: | ---: | ---: |
| UniKit · Bun | 87.3 (86.9~88.1) | 96.1 (95.7~96.6) | 2.24 (2.19~2.42) | 11.01 (9.88~11.51) |
| Electron | 98.6 (94.4~105.1) | 102.9 (102.0~103.3) | 0.12 (0.09~0.16) | 10.71 (9.79~11.75) |
| NSH | 22.0 (21.9~22.2) | 22.0 (21.8~22.1) | 0.004 (0.001~0.004) | 2.38 (1.41~2.86) |

화면 갱신 중 RSS 합계의 중앙값은 각각 156.1, 377.0, 94.0MiB였다. Electron은 본체와 하위 프로세스 3개를 합산했다. 공유 페이지를 중복해서 셀 수 있어 이 차이를 실제 RAM 절감량으로 해석하지 않는다. 앱 안의 일반 파일 크기 합계는 각각 115.1, 252.8, 17.6MiB다. 설치 후 생성되는 캐시와 사용자 데이터는 제외했다.

이 화면에서 NSH가 메모리와 CPU를 가장 적게 사용했다. UniKit은 Electron보다 메모리를 적게 사용했으나 갱신 중 CPU의 범위는 겹쳤다. UniKit의 대기 CPU가 더 높았다. 별도 대기 상태 프로파일에서 `FrameBridge::pump`와 `Host::update` 호출을 확인했다. 4ms 워커 타이머와 디스플레이 링크를 따로 꺼 본 결과는 아니므로 각각의 기여도는 알 수 없다.

## 실행

Apple Silicon Mac의 2배율 디스플레이, Xcode, Node.js, Bun, `nsh`, Python 3과 Pillow가 필요하다. [macOS 호스트](../../../docs/macos.md)를 먼저 빌드한다. 앱별 화면 검증에는 터미널의 화면 기록 권한이 필요하다. 대상 PID의 창만 캡처한다. 창을 가리거나 조작하지 않는다.

저장소 루트에서 실행한다.

```sh
node test/macos/resources/prepare.mjs
python3 -B test/macos/resources/measure.py bun electron nsh
python3 -B test/macos/resources/measure.py
```

유휴 최적화 전후를 비교하려면 **기존 빌드를 덮어쓰기 전에** `60a574b`의 동일한 `ResourceProbe.app`을 `.build/resources/before/ResourceProbe.app`으로 복사해 둔다. 이후 새 빌드로 첫 명령을 실행하고 다음 두 명령을 쓴다. 이 비교의 파일 이름은 `idle-`로 시작한다.

```sh
node bin/unikit-engine.mjs build .build/resources/rn --output .build/resources/aot --aot --id dev.unikit.resources.aot
python3 -B test/macos/resources/measure.py --compare-idle
```

`prepare.mjs`는 `.build/resources`에 별도 프로젝트를 만든다. UniKit은 `build`의 기본 실행기 바이트코드를 사용한다. NSH는 `nsh package --target macos`로 최적화한 앱을 만든다. Electron은 고정한 버전의 macOS 배포본을 복사해 `Contents/Resources/app`에 로컬 HTML과 JS를 넣는다. Electron의 사용자 데이터도 `.build/resources`에 격리한다. 앱 서명과 공증을 위한 배포 절차가 아니다.

`measure.py bun electron nsh`는 한 번씩 실행해 `sample`로 프로세스를 관찰한다. 이 결과는 비교에서 제외한다. 인수 없이 실행하면 한 번에 한 앱씩, 세 앱을 번갈아 5회 실행한다. 빌드 도구와 개발 서버는 측정하지 않는다. 측정마다 새 프로세스를 쓰며 첫 실행의 다운로드나 디스크 캐시가 비었을 때의 시작 비용은 비교하지 않는다.

## 구간과 지표

- 숫자 셀 100개를 표시한다. 앱 초기화 후 4.2초간 그대로 둔 뒤 5초 동안 50ms 간격을 목표로 진행 막대와 숫자를 100번 갱신한다.
- 창이 처음 나타난 시점 기준으로 1.25~3.50초와 5.25~8.50초에 각각 250ms마다 프로세스 트리를 읽는다. 대기·진행·완료 화면은 측정 구간 밖에서 확인한다. 셀의 파란 픽셀 면적, 진행 막대 길이, 창 크기와 배율을 검사한다. 모든 중간 프레임이 실제로 표시됐는지는 판정하지 않는다.
- `proc_listchildpids`로 하위 프로세스를 재귀 탐색한다. `proc_pid_rusage`의 사용자·시스템 누적 CPU 시간을 Mach 시간 단위에서 초로 환산하고, 구간 차이를 경과 시간으로 나눈다. 한 코어를 계속 쓰면 100%다. CPU 합계에 WindowServer와 외부 측정 도구는 포함하지 않는다.
- 메모리는 같은 시각의 프로세스별 `ri_phys_footprint` 합계를 우선 사용한다. 앱에 귀속된 메모리 비용이며, GPU 메모리만 따로 재거나 시스템 전체 가용 RAM 감소량을 잰 값은 아니다. `ri_resident_size` 합계인 RSS에는 공유 페이지가 중복될 수 있다. 각 구간의 표본 중앙값을 구한 뒤 5회 중앙값과 범위를 출력한다.
- 각 실행의 PID, 표본과 계산 결과는 `.build/resources/{회차}-{앱}.json`에, 화면은 같은 접두사의 PNG에 남는다. 프로세스 구성 변화, 앱 조기 종료, 시간 초과, 해상도 불일치, 잘못된 픽셀은 실패로 처리한다. 측정이 끝나면 실행한 앱에만 종료 신호를 보낸다.
