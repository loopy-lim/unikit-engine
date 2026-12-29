# macOS·Windows RN에서 Clay 프레임 받기 (실험)

기본 CLI 경로는 바뀌지 않는다. `src/fabric-desktop-build.mjs`는 플랫폼 RN **소스 빌드**에만 쓰는 훅과 마운트 소스 사본을 `.build/mount-*/`에 만든다. 앱, 설치한 의존성, RN의 Hermes·Fabric 설정은 변경하지 않는다. 아래의 네이티브 빌드와 콜백 등록은 설치된 의존성까지 복사한 **별도 앱 사본**에서 한다. 프레임워크·NuGet 바이너리만 쓰는 앱에는 적용되지 않는다.

RN이 원래 창과 입력, 접근성, 네이티브 위젯과 표시를 계속 담당한다. Clay는 같은 프로세스에서 **화면 밖 버퍼**에 그린다. RN 창에 레이어를 추가하거나 RN 뷰를 숨기지 않는다. 이 경로로 macOS·Windows의 Clay 화면 표시나 입력 호환성을 검증할 수는 없다.

## 빌드

엔진 루트에서 `npm run clay:build`로 해당 OS·CPU의 SDK를 준비한다. Rust 라이브러리는 앱과 같은 아키텍처로 빌드한다. 생성기는 아카이브 이름만 확인하므로 다른 타깃의 결과물을 섞지 않는다.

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

## 프레임 콜백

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

픽셀은 흰색 배경에 합성한 `0x00RRGGBB` 정수로, 위에서 아래로 한 행에 `width`개다. 포인터는 콜백 안에서만 유효하다. 콜백에서 예외를 던지거나 UI 스레드를 막지 않는다. `View`와 `Paragraph`의 일부만 그리며 스크롤 오프셋, 변환, 애니메이션 중간값, 입력란·이미지 등 네이티브 하위 트리는 재현하지 않는다. 따라서 이 버퍼를 RN 창 위에 덮어쓰면 안 된다.

루트의 Fabric `Update`에서 크기와 배율을 읽는다. 마운트 완료 후 UI 타이머가 변경된 장면만 `fabric.lynxml`에 제출하고 SDK 작업과 프레임을 처리한다. SDK가 프로세스 전역이므로 동시에 한 표면만 그린다. 다른 표면은 마운트 내역만 유지하며 첫 표면 종료 후 다음 마운트 때 시작할 수 있다. 같은 ID로 다시 붙어도 이전 타이머의 티켓은 무효다. 다른 스레드에서 관리자가 해제되면 다음 UI 틱에 렌더러를 정리하므로 종료 전에 UI 큐를 비우도록 한다.

## 검증 범위

```sh
node --test test/clay-desktop-build.test.mjs test/clay-desktop-mount.test.mjs
cargo test --locked --manifest-path runtime/rust/Cargo.toml -p unikit-fabric-desktop
export UNIKIT_CLAY_LIBRARY="$PWD/runtime/rust/target/debug/clay-sdk/lib/liblynx.so"
export UNIKIT_CLAY_ICU="$PWD/runtime/rust/target/debug/clay-sdk/data/icudtl.dat"
xvfb-run -a cargo test --locked --manifest-path runtime/rust/Cargo.toml -p unikit-fabric-desktop mounted_frames -- --ignored
```

마지막 검사는 Linux SDK에서 FFI 마운트 갱신, 실제 색상 변경, 분리·재부착, 다른 스레드에서의 관리자 해제를 확인한다. 생성기 테스트는 예제 소스와 Ruby 대역을 쓴다.

macOS 14 이상에서 화면이 없는 세션은 Clay가 후속 프레임을 그릴 때 기다리는 `NSScreen` 디스플레이 링크가 없다. 이때만 변경된 장면마다 새 오프스크린 Clay 뷰를 열어 첫 프레임을 받고, UI 스레드에서 뷰와 작업 큐를 해제한다. 그리는 중에 들어온 마운트는 다음 틱에 최신 장면으로 반영한다. 화면이 있으면 기존 뷰를 유지하고 데이터만 갱신한다. 이 변경을 적용하려면 Rust 정적 라이브러리를 다시 빌드하고 마운트 사본도 새로 생성한다.

macOS에서는 해당 아키텍처의 SDK와 라이브러리를 준비한 뒤 아래처럼 메인 스레드에서 AppKit 타이머를 실행한다. 이 검사는 RN 앱 대신 테스트 마운트 데이터를 사용한다.

```sh
export UNIKIT_CLAY_LIBRARY="$PWD/runtime/rust/target/debug/clay-sdk/lib/libLynx.dylib"
export UNIKIT_CLAY_ICU="$PWD/runtime/rust/target/debug/clay-sdk/data/icudtl.dat"
xcrun clang++ -std=c++20 -fobjc-arc -fblocks -Iruntime/fabric/desktop \
  test/clay/desktop-frames.mm runtime/rust/target/release/libunikit_fabric_desktop.a \
  -framework AppKit -o .build/desktop-frames
.build/desktop-frames
```

Intel macOS VM의 Xcode 26에서 실제 `RCTMountingManager.mm` 사본을 컴파일하고 `ld -r`로 Rust 심벌을 연결했다. Xcodeproj 프로젝트에서 컴파일 참조 교체와 xcconfig 링크 설정 저장을 확인했다. `NSScreen.screens.count == 0`인 세션에서 첫 픽셀, 같은 크기에서 색상 갱신, 연속 마운트의 마지막 색상, 크기 변경, 뷰 삭제 후 흰 배경, 분리·재부착과 정상 종료를 확인했다. 실제 RN 앱의 최종 링크와 창 합성, Windows의 MSBuild와 타이머 실행은 별도 검증이 필요하다.
