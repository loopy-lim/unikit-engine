# macOS·Windows RN에서 Clay 프레임 받기 (실험)

기본 CLI 경로는 바뀌지 않는다. `src/fabric-desktop-build.mjs`는 플랫폼 RN **소스 빌드**에만 쓰는 훅과 마운트 소스 사본을 `.build/mount-*/`에 만든다. 앱, 설치한 의존성, RN의 Hermes·Fabric 설정은 변경하지 않는다. 아래의 네이티브 빌드와 콜백 등록은 설치된 의존성까지 복사한 **별도 앱 사본**에서 한다. 프레임워크·NuGet 바이너리만 쓰는 앱에는 적용되지 않는다.

RN이 원래 창과 입력, 접근성, 네이티브 위젯을 계속 담당한다. Clay는 같은 프로세스에서 **화면 밖 버퍼**에 그린다. 기본 빌드 훅은 콜백만 제공한다. `--present`로 훅을 생성한 경우에는 마운트한 표면에 합성 레이어도 연결한다. 기본 CLI 경로는 바뀌지 않는다.

## 빌드

엔진 루트에서 `bun run clay:build`로 해당 OS·CPU의 SDK를 준비한다. Rust 라이브러리는 앱과 같은 아키텍처로 빌드한다. 생성기는 아카이브 이름만 확인하므로 다른 타깃의 결과물을 섞지 않는다.

```sh
cargo build --locked --release --manifest-path runtime/rust/Cargo.toml -p unikit-fabric-desktop
node src/fabric-desktop-build.mjs macos /absolute/app-copy runtime/rust/target/release/libunikit_fabric_desktop.a
```

macOS는 `react-native-macos@0.83.2`와 RN `0.83.10`을 사용한다. 사본의 Podfile에서 출력 JSON의 `hook` 절대 경로를 `require`하고 **기존** `post_install do |installer|`의 `react_native_post_install` 다음, 마지막 줄에서 `unikit_desktop_install(installer)`를 호출한다. `pod install` 후 기존 워크스페이스를 빌드한다. 단일 Pods 프로젝트의 `React-RCTFabric` 타깃에서 컴파일 참조 하나를 바꾸고, 원본 헤더 경로와 소비 앱의 생성된 xcconfig에 라이브러리를 추가한다. 한 아키텍처만 빌드한다. 실행할 스킴에 `UNIKIT_CLAY_LIBRARY=/absolute/engine/runtime/rust/target/debug/clay-sdk/lib/libLynx.dylib`, `UNIKIT_CLAY_ICU=/absolute/engine/runtime/rust/target/debug/clay-sdk/data/icudtl.dat`를 지정한다. SDK의 리소스 번들은 그대로 유지한다.

Windows는 `react-native-windows@0.85.4`와 RN `0.85.3`을 사용한다. x64 Native Tools PowerShell에서 다음과 같이 실행한다.

```powershell
cargo build --locked --release --manifest-path runtime/rust/Cargo.toml -p unikit-fabric-desktop
$mount = node src/fabric-desktop-build.mjs windows C:\work\app-copy runtime/rust/target/release/unikit_fabric_desktop.lib | ConvertFrom-Json
msbuild C:\work\app-copy\windows\Example.sln /restore /p:Platform=x64 /p:Configuration=Release "/p:ForceImportAfterCppTargets=$($mount.hook)"
$env:UNIKIT_CLAY_LIBRARY = (Resolve-Path runtime/rust/target/debug/clay-sdk/lib/lynx.dll).Path
$env:UNIKIT_CLAY_ICU = (Resolve-Path runtime/rust/target/debug/clay-sdk/data/icudtl.dat).Path
```

`Shared/Shared.vcxitems`를 가져오는 `Microsoft.ReactNative.vcxproj`가 실제로 빌드되는지 확인한다. 빌드 로그에는 `UniKitCheckMount`와 생성된 `FabricUIManagerModule.cpp`, `ReactNativeIsland.cpp`가 있어야 한다. 프로세스가 두 환경 변수를 상속하도록 같은 셸에서 실행한다. 기존 `ForceImportAfterCppTargets`를 쓰는 앱이라면 덮어쓰지 말고 별도 사본에서 두 훅을 순서대로 가져온다.

## 프레임 콜백 (`--present` 없이)

출력 JSON의 `header`를 사본의 네이티브 앱 타깃에서 포함한다. Windows에서는 빌드된 `Microsoft.ReactNative` DLL의 import 라이브러리에 연결한다. 첫 마운트 전에 UI 스레드에서 등록하고 종료 전에 `UniKitDesktopSetFrameHandler(nullptr)`로 해제한다.

```cpp
#include "UniKitFrames.h"
#include <cstdio>

void receiveFrame(int32_t surface, const uint32_t *pixels, size_t width, size_t height) {
  std::fprintf(stderr, "Clay surface %d: %zux%zu, center=%06x\n", surface,
               width, height, (unsigned)pixels[(height / 2) * width + width / 2]);
}

void startProbe() { UniKitDesktopSetFrameHandler(receiveFrame); }
```

`UniKitDesktopSetFrameHandler`의 픽셀은 흰색 배경에 합성한 `0x00RRGGBB` 정수로, 위에서 아래로 한 행에 `width`개다. 포인터는 콜백 안에서만 유효하다. 콜백에서 예외를 던지거나 UI 스레드를 막지 않는다. `View`·`Paragraph`·`ScrollView`와 `BaseViewProps`를 상속한 미지원 컨테이너 컴포넌트를 그린다. `DebuggingOverlay`는 투명 통과하므로 DevTools 요소 하이라이트는 표시되지 않는다. 자식이 없는 미지원 `BaseViewProps` 컴포넌트와 `ModalHostView`·`InputAccessoryView`·`RNSVGSvgView`는 네이티브 영역으로 비워 RN이 표시하게 한다. 그 밖의 미지원 컴포넌트는 하위 트리를 그리지 않는다. `Paragraph`는 일반 텍스트와 첫 조각의 크기·색·굵기(100~900)·기울기·가운데/오른쪽 정렬을 반영하고, 패딩·테두리를 뺀 내용 높이가 한 줄이면 줄바꿈 없이 그린다. 마운트 시점의 스크롤 오프셋을 누적하고 부모 영역과 직사각형을 교차시킨다. 경계에 걸친 텍스트는 생략한다. 마운트가 없는 네이티브 스크롤, 변환, 움직이는 네이티브 위젯의 애니메이션 중간값, 입력란·이미지 등 네이티브 하위 트리는 재현하지 않는다. 글꼴 패밀리·행간·자간·여러 조각 서식·텍스트 내부 패딩은 재현하지 않는다. `unikit_desktop_mount_v2`를 사용하는 헤더와 정적 라이브러리를 함께 갱신해야 한다. 따라서 이 버퍼를 RN 창 위에 덮어쓰면 안 된다.

대신 첫 마운트 전에 `UniKitDesktopSetLayerHandler(receiveFrame)`을 등록하면 `0xAARRGGBB` 레이어를 받는다. 두 콜백은 동시에 사용하지 않는다. 마운트된 네이티브 하위 트리의 사각형을 스크롤·부모 클립에 맞추고 배율을 적용한 뒤 바깥으로 반올림해 투명하게 비운다. 이외 영역은 불투명하다. 네이티브 위젯의 텍스트나 픽셀은 읽지 않는다. 마운트 순서상 나중에 그리는 불투명 사각형은 겹치는 영역을 다시 채운다. 다른 장면의 픽셀과 위젯 위치가 섞이지 않도록 레이어 모드에서는 장면마다 새 오프스크린 뷰로 한 프레임만 받고, 그동안 마운트가 바뀌어도 같은 표면·크기·배율에서 네이티브 영역과 그 위를 덮는 불투명 사각형 목록이 그대로면 완성한 프레임을 표시한다. 그 외에는 이전 출력을 버린다. 새 마운트는 다음 제출 때 반영한다. 위젯이나 가림 영역이 계속 이동하면 중간 프레임이 생략될 수 있다. `UniKitDesktopSetLayerHandler(nullptr)`로 해제한다. 새 헤더와 `unikit_desktop_tick_layer` 심벌이 있는 라이브러리가 필요하다. 이 버퍼는 네이티브 합성용 중간 결과다. Apple Silicon의 react-native-macos 0.83.2·RN 0.83.10 HelloWorld 앱에서는 `--present` 레이어의 1716×2086픽셀 중 99.3%가 불투명하게 표시되고 80×80 로고 `Image`만 네이티브 영역으로 남았다. 프로브 화면에서 탭 클릭, `TextInput` 입력과 스크롤에 따른 레이어 갱신을 확인했다. Clay 글꼴 메트릭이 RN보다 넓어 일부 제목 폭이 다르다. Clay SDK가 alpha<255 픽셀을 흰색과 합성하고 `masked()`가 네이티브 영역 밖을 alpha 255로 채우므로 반투명 배경·글자는 불투명하게 합성되며, 네이티브 뷰와 겹치는 경우는 지원하지 않는다. 복잡한 변환, Windows Composition 레이어와 물리 키보드·IME는 검증하지 않았다.

루트의 Fabric `Update`에서 크기와 배율을 읽는다. 마운트 완료 후 UI 타이머가 변경된 장면만 `fabric.lynxml`에 제출하고 SDK 작업과 프레임을 처리한다. SDK가 프로세스 전역이므로 동시에 한 표면만 그린다. 다른 표면은 마운트 내역만 유지하며 첫 표면 종료 후 다음 마운트 때 시작할 수 있다. 같은 ID로 다시 붙어도 이전 타이머의 티켓은 무효다. 다른 스레드에서 관리자가 해제되면 다음 UI 틱에 렌더러를 정리하므로 종료 전에 UI 큐를 비우도록 한다.

## 창에 붙이기

위 `node src/fabric-desktop-build.mjs` 명령의 정적 라이브러리 경로 뒤에 `--present`를 추가한다. PowerShell에서는 `| ConvertFrom-Json` 앞에 넣는다. JSON의 `present`가 `true`인지 확인하고 새 훅으로 다시 빌드한다. 생성된 마운트 소스에서 `layer` 헤더를 포함한다. 앱에서 별도로 콜백을 등록하거나 레이어를 추가하지 않는다. 각 UI 타이머가 자기 표면의 레이어를 소유한다. AppKit은 같은 컨테이너에 바로 다시 붙일 수 있도록 RN 루트를 분리하기 전에 레이어를 제거한다. 타이머는 티켓이 무효가 된 다음 틱에 정리한다.

- **AppKit:** `UniKitAppKitLayer`를 RN 루트 뷰 바로 위의 형제 뷰로 추가한다. 픽셀을 복사하고 마우스와 포커스를 받지 않는다. 배율이나 창 크기가 달라지면 이전 이미지를 지우고 새 크기의 프레임을 기다린다.
- **WinUI 3 Composition:** 마운트된 `RootComponentView`의 `ReactNativeIsland`에서 루트를 찾는다. RNW의 `ICompositionContext`와 `AutoDrawDrawingSurface`로 BGRA 표면을 그려 루트 위의 `SpriteVisual`에 연결한다. RN 마운트 자식이나 입력 대상으로 등록하지 않는다. Windows 네이티브 컴파일·표시는 미검증이다.

## 검증 범위

```sh
node --test test/clay-desktop-build.test.mjs test/clay-desktop-mount.test.mjs
cargo test --locked --manifest-path runtime/rust/Cargo.toml -p unikit-fabric-desktop
export UNIKIT_CLAY_LIBRARY="$PWD/runtime/rust/target/debug/clay-sdk/lib/liblynx.so"
export UNIKIT_CLAY_ICU="$PWD/runtime/rust/target/debug/clay-sdk/data/icudtl.dat"
xvfb-run -a cargo test --locked --manifest-path runtime/rust/Cargo.toml -p unikit-fabric-desktop mounted_frames -- --ignored
```

마지막 검사는 Linux SDK에서 FFI 마운트 갱신, 실제 색상 변경, 분리·재부착, 다른 스레드에서의 관리자 해제를 확인한다. 생성기 테스트는 예제 소스와 Ruby 대역을 쓴다.

macOS 14 이상에서 화면이 없는 세션은 Clay가 후속 프레임을 그릴 때 기다리는 `NSScreen` 디스플레이 링크가 없다. 이때만 변경된 장면마다 새 오프스크린 Clay 뷰를 열어 첫 프레임을 받고, UI 스레드에서 뷰와 작업 큐를 해제한다. 그리는 중에 들어온 마운트는 다음 틱에 최신 장면으로 반영한다. 화면이 있는 RGB 모드는 기존 뷰를 유지하고 데이터만 갱신한다. ARGB 모드는 화면 유무와 무관하게 장면마다 뷰를 새로 만든다. 이 변경을 적용하려면 Rust 정적 라이브러리를 다시 빌드하고 마운트 사본도 새로 생성한다.

macOS에서는 해당 아키텍처의 SDK와 라이브러리를 준비한 뒤 아래처럼 메인 스레드에서 AppKit 타이머를 실행한다. 이 검사는 RN 앱 대신 테스트 마운트 데이터를 사용한다.

```sh
export UNIKIT_CLAY_LIBRARY="$PWD/runtime/rust/target/debug/clay-sdk/lib/libLynx.dylib"
export UNIKIT_CLAY_ICU="$PWD/runtime/rust/target/debug/clay-sdk/data/icudtl.dat"
xcrun clang++ -std=c++20 -fobjc-arc -fblocks -Iruntime/fabric/desktop \
  test/clay/desktop-frames.mm runtime/rust/target/release/libunikit_fabric_desktop.a \
  -framework AppKit -framework CoreGraphics -o .build/desktop-frames
.build/desktop-frames
```

Intel macOS VM의 Xcode 26에서 실제 `RCTMountingManager.mm` 사본을 컴파일하고 `ld -r`로 Rust 심벌을 연결했다. Xcodeproj 프로젝트에서 컴파일 참조 교체와 xcconfig 링크 설정 저장을 확인했다. `NSScreen.screens.count == 0`인 세션에서 첫 픽셀, 같은 크기에서 색상 갱신, 연속 마운트의 마지막 색상, 크기 변경, 뷰 삭제 후 흰 배경, 분리·재부착과 정상 종료를 확인했다. Apple Silicon에서는 `7823c40`의 RGB 브리지와 공식 ARM64 SDK를 사용해 RN 0.83.10·react-native-macos 0.83.2 앱을 다시 링크했다. 비활성 오프스크린 NSPanel에서 Hermes·Fabric 실행, 앱 내부 클릭 후 빨강→초록 변경, 네이티브 입력란에 `kit`을 넣은 뒤 파란색 표시, 640×480→800×520 크기 조정과 재클릭을 두 번 확인했다. 이 실험은 별도 테스트 마스크를 사용했다. 공식 SDK에서 `destroyed thread host`가 AppKit 프레임 검사에선 4회, 실제 RN 앱에선 실행당 2회 기록됐다. 동일 리비전에 `shutdown.patch`를 적용해 만든 ARM64 SDK로 교체한 뒤 두 검사 모두 0회였고 기본 종료 검사도 통과했다. RN 패널은 입력 종료 후 JS의 `onEndEditing` 수신까지 기다리고 해제하는 방식으로 두 번 정상 종료했다. 별도로 `UniKitAppKitLayer`에 불투명 픽셀과 투명 영역을 넣어 아래 뷰의 픽셀, 입력 통과, 프레임 복사와 리사이즈 시 제거를 확인했다.

`3038ea4`에서는 Apple Silicon·macOS 26.6.2·Retina 2배율에서 `--present`를 적용한 Xcode 워크스페이스를 빌드했다. 새 Fabric 라이브러리와 RN 테스트 번들을 연결한 검증 앱의 비활성 실화면 창에서 ARGB 레이어 표시·숨김 대조, 입력란 위치의 투명 픽셀, 클릭, 창 내부 합성 키 `kit`, 리사이즈를 확인했다. 입력란 마우스 포커스 후 재클릭은 레이어 표시 여부와 관계없이 실패했다. AppKit 추적 루프가 소비한 `mouseUp`을 RN 제스처가 시작 상태에 남았을 때만 다시 큐에 넣는 **검사 하네스**로 화면 밖에서 표시·숨김 각각 두 번 통과했다. 엔진에서 이벤트를 중복 전달하지 않는다. 빈 창·첫 레이어 대기 중·편집 종료 후 해제를 숨긴 창에서 각각 5회 검사해 종료 경고가 없었다. 물리 키보드·IME, 보정된 재클릭의 실화면 검사, Windows MSBuild와 타이머 실행은 미검증이다.

이 변경 뒤 `--present` ARGB 레이어는 Apple Silicon에서 react-native-macos 0.83.2·RN 0.83.10 HelloWorld 앱을 다시 빌드해 검증했다. 전체 화면 `DebuggingOverlay`와 `SafeAreaProvider`가 통과·자동 컨테이너로 처리된 뒤 레이어 1716×2086픽셀 중 99.3%가 불투명하게 표시되고 80×80 로고 `Image`만 네이티브 영역으로 남았고, 같은 앱의 프로브 화면에서 탭 클릭·`TextInput` 입력·스크롤에 따른 레이어 갱신을 확인했다.
