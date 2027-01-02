# 검증 범위

UniKit Engine은 개발 중인 실험판이다. Linux와 macOS 호스트의 지원 범위가 다르다. 카운터 예제, ABI 검사, 앱 실행을 서로 다른 검증 단계로 구분한다. 아직 남은 RN 공통 호환성 격차와 다음 작업은 [공통 호환성 격차](docs/compatibility-gaps.md)에 정리한다.

## 모바일 Clay 실험 종료

UniKit Engine의 실행·빌드 대상은 macOS, Linux, Windows다. 기존 모바일 RN 앱을 데스크톱에서 실행하는 것이 목표이며 Android와 iOS 앱 자체는 기존 RN 도구로 빌드한다.

Android와 iOS Simulator에서 Clay로 그리는 경로를 시험했다. Android 실기기에서는 GPU에 직접 그려도 목록 스크롤이 60 FPS에 미치지 못했다. 모바일에서는 이미 RN이 네이티브 화면과 입력을 처리하므로 별도 렌더링 경로를 유지할 이점이 작다고 판단했다. 아래 모바일 관련 내용은 과거 실험 기록이며 현재 지원 범위가 아니다.

Android는 RN 0.89.1의 표준 Gradle 프로젝트와 UzRatesApp 소스·의존성을 조합한 테스트 앱에서 확인했다. 원본 UzRatesApp의 불완전한 `android/`를 그대로 빌드했다는 뜻은 아니다. 빌드한 ARM64 APK를 API 35 x86_64 전용 에뮬레이터에서 `libndk_translation`으로 실행했다. RN과 Hermes, Fabric, Screens·Safe Area의 codegen, 실제 AsyncStorage를 사용했다. 설정 탭의 다크 모드 변경과 스크롤, 프로세스 종료 후 복원을 확인했다. 원격 환율 데이터 로드는 확인하지 못했다.

`test/clay/fabric-android.mjs`는 별도 테스트 진입점에서 Hermes·bridgeless·Fabric 확인 후 Clay 화면의 픽셀, 탭과 네이티브 애니메이션의 50%·100% 투명도 픽셀, 스크롤과 영역 잘림, Android `TextInput` 위를 덮는 불투명한 사각형과 입력 필드의 픽셀, `123` 입력, AsyncStorage 저장과 새 프로세스 복원을 검사했다. SDK·ICU 일치, 16 KiB 정렬, JNI 심볼 5개도 확인했다. ARM64 실기기, 임의의 네이티브 위젯 합성과 모든 RN 레이아웃·입력 동작을 검증한 것은 아니다. [구조와 제한](docs/clay.md#모바일-rn-프로젝트-통합)

iOS는 Xcode 26에서 RN 0.89.1 템플릿을 사용했다. CocoaPods가 AsyncStorage·Screens·Safe Area를 자동 연결하고, 앱의 codegen과 Hermes 번들 생성을 거쳐 ARM64와 x86_64 Simulator 실행 파일을 빌드했다. 새 소스 빌드의 ARM64 Clay 라이브러리 ABI 40개와 앱에 포함한 뒤의 `codesign --verify --deep --strict` 검사를 통과했다. ARM64 앱은 실행하지 않았다. Intel에서는 x86_64 ABI 40개와 `lifecycle`을 통과했다. iOS 26의 iPhone 17 시뮬레이터에서 실제 RN 앱의 1206×2622 Clay 프레임과 화면 픽셀을 확인했다. XCTest로 탭, 네이티브 애니메이션의 50%·100% 투명도, 스크롤과 영역 잘림, `TextInput`과 그 위에 겹친 사각형의 픽셀, `123` 입력, AsyncStorage 저장과 프로세스 재실행 후 복원을 검사했다. 별도 `test/clay/fabric-ios-tree.sh`는 UIKit 테스트 뷰로 한글·혼합 텍스트, 스크롤 좌표, 배율·투명도, 비밀번호 비노출을 검사했다. 실제 iPhone용 산출물이 아니다.

별도의 iOS 템플릿에 UzRatesApp 소스와 의존성을 넣고 네이티브 등록명을 맞췄다. `--engine`·`--entry`·`--id` 없이 `package`와 `run`으로 실행해 설정에서 다크 모드를 선택하고 Converter 탭으로 전환한 뒤 재실행해 테마가 유지됨을 확인했다. `Retry`의 마지막 글자가 잘리던 문제를 수정하고 화면에서 확인했다. 원격 환율은 불러오지 못했다. 두 iOS 테스트 프로젝트 모두 설치된 의존성을 포함한 파일 해시가 빌드 전후 일치했다.

## Linux x64 기본 경로: RN + Hermes + Fabric + Yoga → Skia (`unikit-skia`)

소스 체크아웃의 Linux x64 기본 엔진은 단일 프로세스 `unikit-skia` (`--engine skia`)다. Hermes, React Native Fabric·Yoga, Rustra, `SkParagraph` 텍스트 측정·그리기, Skia 래스터·효과(`skia-effects.cpp`), `winit`·`accesskit_winit` 창 호스트를 한 실행 파일로 통합해 IPC 직렬화와 Base64 이미지 변환을 없앴다.

- `bun run skia:linux`는 `runtime/portable/setup-skia-linux.sh`로 고정 SHA-256의 `rust-skia/skia-binaries` 0.159.0과 `m159.1` 헤더를 자동 준비(기존 캐시 우선)한 뒤 `unikit-skia`를 빌드한다. 클린 환경(`env -i`, 빈 `HOME`, `.build/cargo` 없음)에서 다운로드·검증·컴파일을 확인했고, 손상된 캐시 파일이 체크섬 실패 뒤 제거되고 재다운로드·재검증되는지는 격리 임시 캐시 하네스로 확인했다. 둘 다 `bun run test`에 포함되지 않는다.
- `bun run test:skia:hermes -- --ime`: 기본 엔진 `doctor`, 6종 라이선스(`HERMES`/`RN`/`REANIMATED`/`WORKLETS`/`RUSTRA`/`SKIA`) 패키지 구성, 이동한 패키지 `./start` 실행, 클릭, RN `Animated`, 번들 PNG·`Image.getSize`, 휠·영역 잘림, `scrollTo`/`scrollToEnd`, Reanimated `withTiming`·`scheduleOnRN`, UTF-16 제어 입력·커서·클립보드·Fcitx5 두벌식 조합/확정, `Ctrl+R` 리로드 뒤 저장값 복원과 입력, 저장값 재실행 복원, 그리고 Skia 시각 요소(`dashed`/`dotted` 테두리, `boxShadow`, `filter` `blur`/`brightness`, `ActivityIndicator`, `ScrollView` 스크롤바, `overflow: hidden` + `transform` 잘림, 문단 줄바꿈 높이)를 Xvfb에서 확인한다. 같은 세션에서 형제 `Modal` 두 개를 동시에 띄워 둘 다 그려지는지, 겹친 영역에서 두 번째(최상위) 모달이 위인지, 최상위 모달의 버튼 클릭과 `TextInput` 포커스·입력, 해제 뒤 남은 모달의 클릭을 확인하고, 공통 기능(`zIndex` 그리기·히트 순서, `hitSlop`, 양수·음수 `outlineOffset`, `Image.blurRadius`와 `source` 배열 배율 선택·`method`/`body`/`headers` 요청·`defaultSource` 대체 표시·`capInsets` 9-slice·`fadeDuration` 페이드, `pagingEnabled` 스냅, `flashScrollIndicators` 표시·만료 소멸, 짧은 콘텐츠 `RefreshControl` 당겨서 새로고침·스피너 렌더, `overflow: hidden` 내부 `<Text selectable>` 선택 하이라이트·`Ctrl+C` 복사, `TextInput` `Ctrl+Backspace`/`Ctrl+Z`/`Ctrl+Y` 및 `secureTextEntry` Undo 차단, `Text` `head`/`middle` 말줄임·인라인 이미지, 애니메이션 GIF/WebP 프레임 재생, Modal `animationType`/`presentationStyle` 전환과 표시·해제 콜백, 키보드 `Tab`/`Enter` 활성화, 중첩 `Modal` `Escape` 역순 닫기, `Blob`/`FileReader`, `Linking.canOpenURL`(비ASCII 포함), `Alert.prompt` 입력·콜백, `AccessibilityInfo`, `LayoutAnimation` 크기 변화·완료 콜백, `Platform.constants.interfaceIdiom`, `mixBlendMode`·`isolation`, `PerformanceObserver` mark·measure, 코어 `SafeAreaView` `--safe-area` inset, `textTransform`, `textShadow`, `fontVariant`, `adjustsFontSizeToFit`/`minimumFontScale`)도 함께 확인한다. `--ime`에서는 일반 입력란 → `secureTextEntry` → 일반 입력란 순서로 한글을 조합해 보안 입력란의 `onChangeText`가 한 번도 호출되지 않고 입력란이 비어 있는지, 그 뒤 일반 입력란에서 다시 `한글`이 확정되는지(XIM IC 유지)를 확인한다. 사전 패키지 인자는 이 구성 요소가 든 번들이어야 한다.
- `bun run test:skia:compat`: 전용 Worklets/Reanimated UI 스레드에서 Gesture Handler 탭·롱프레스·팬, `withTiming` 중단·`withSpring` 완료, 스크롤 경쟁, native-stack 기본·사용자 지정 헤더 및 뒤로 가기, SVG `Defs` 선형·방사형 그라데이션, `@2x` JPEG, 정적 WebP, 번들 TTF를 확인했다.
- `bun run test:skia:plugins`: `--rustra-plugin`으로 선택한 외부 패키지를 `unikit-skia` 호스트에 연결해 `doctor`·패키징·호스트 불일치 거부·Hermes→Rustra→Fabric 커밋을 Xvfb에서 확인했다.
- 구현과 검증 계층을 구분한다. `cargo test -p unikit-skia-window`는 AT-SPI JSON → `accesskit` 트리 변환(잘못된 그래프 거부, 고아 노드 제거, `readOnly`/`placeholder`/`live` `polite`·`assertive` 매핑), Wayland `set_ime_allowed(true/false)` 전환과 X11 IC 규칙, `ime_allowed` 관문을 단위 검사한다. `cargo test --manifest-path runtime/portable/core/Cargo.toml`은 Linux `Linking` URL 검증(비ASCII 경계·자격 증명·제어 문자 거부)을 단위 검사한다. `bun run test`는 `watchBundle`과 `unikit dev`의 Skia 호스트 리로드를 검사한다. macOS Portable용 `image.mm` ImageIO 다중 프레임 GIF/WebP 구현(실기기 미검증), `appendDesktopEffects`·`apple-fonts.cpp` `fontFamily` 연결, SVG `vectorEffect`/`fx`·`fy`/중첩 `SvgView`, 스크롤바 썸 드래그, `maintainVisibleContentPosition`은 소스 구현 및 ABI/빌드까지 확인했으며 별도 Xvfb/macOS 실기기 통합 검사는 남아 있다. 실제 AT-SPI D-Bus 클라이언트 왕복, 실기기 Wayland/Xcb 스왑체인 출력, 실기기 Wayland `zwp_text_input_v3` IME, 우클릭 `ContextMenu`·파일 드래그앤드롭, macOS·Windows 네이티브 실행은 미검증이다.
- GPU 출력: 기본값은 CPU Skia + `softbuffer`이며 `UNIKIT_SKIA_GPU=1`로 Vulkan Ganesh·`VkSwapchainKHR` 직접 출력(CPU `readPixels` 없음)을 켠다. Xlib `VkSwapchainKHR` 직접 출력·리사이즈·분리는 사설 `Xwayland :2` + RADV 하네스에서 확인했고, DRI3가 없는 Xvfb에서는 자동으로 `softbuffer`로 폴백함을 확인했다. 실기기 Wayland/Xcb 스왑체인 출력과 실기기 Wayland `zwp_text_input_v3` IME, macOS·Windows 네이티브 실행은 미검증이다.

## Linux x64 비교 경로: RN + Hermes + Fabric + Yoga → Clay (`--engine clay`)

`--engine clay`로 기존 두 프로세스(`unikit-fabric` + `unikit-hermes` + Lynx Clay) 경로를 명시 선택할 수 있다. `bun run test:clay:hermes`로 RN 0.89.1의 AppRegistry 자동 선택, Hermes와 Fabric 초기화, Rustra `runtimeInfo`, Yoga의 창 크기별 배치, Rust 네트워크의 루프백 XHR·`fetch` 응답을 확인했다. Xvfb에서 이동한 패키지의 `start`와 CLI `run`을 실행해 클릭, RN 네이티브 투명도 애니메이션, 번들 PNG와 `Image.getSize`, 휠과 영역 잘림, 즉시 `scrollTo`, 애니메이션 `scrollToEnd`, 재실행 후 저장값 복원을 검사했다. GIF 데이터 URI 이미지의 두 프레임 교대 픽셀도 확인했다.

- Reanimated 4.8.1과 Worklets 0.14.1: `withTiming`으로 이동하는 뷰의 중간·마지막 픽셀, UI Worklet에서 `scheduleOnRN`으로 보낸 완료 콜백, 스크롤 핸들러, 애니메이션 도중 창 종료를 확인했다. 별도 UI 스레드에서의 독립 실행과 레이아웃 애니메이션은 검증하지 않았다.
- `bun run test:clay:compat`: Gesture Handler 3.5.1에서 탭·롱프레스·팬, `withTiming` 중단과 `withSpring` 완료, 수동 활성화와 스크롤 경쟁을 확인했다. React Navigation의 native-stack 7.21.2와 Screens 4.31.0에서 전환 효과를 끄고 기본 헤더의 제목·뒤로 가기 아이콘·색상과 사용자 지정·숨김 헤더를 검사했다. 애니메이션 중 화면 이동과 복귀 후 상태 유지도 확인했다. SVG 15.16.2의 원·경로·사각형·뷰박스·잘림, `Defs`의 선형·방사형 그라데이션, 정적 WebP와 번들 TTF 별칭을 픽셀로 검사했다.
- [외부 Rustra 플러그인](docs/rustra-plugins.md): `--rustra-plugin`으로 선택한 패키지로 별도 Linux 호스트를 빌드했다. `react-native-get-random-values@1.11.0`, `react-native-device-info@15.0.2`, `react-native-fs@2.20.0`을 함께 연결해 난수, 전체 메모리와 Hermes RSS 조회, 앱 문서의 한글·이모지 쓰기·읽기·삭제 및 Fabric 커밋을 확인했다. 플러그인 옵션이 다른 `run`은 거부한다. `--netns`에서는 NetInfo 12.1.6으로 가상 기본 경로 추가·제거와 루프백 HEAD 응답을 확인했다. `--picker`에서는 `react-native-image-picker@8.3.1`과 전용 D-Bus 모의 포털로 취소, 링크·비파일 URI 거부와 선택한 PNG의 축소·표시 픽셀을 확인했다. 실제 사용자 파일이나 카메라를 사용하지 않았다.
- 이미지: 위쪽이 빨강, 아래쪽이 파랑인 PNG의 위쪽 절반을 가렸을 때 파랑만 남고 부모 영역 밖은 배경색을 유지하는지 확인했다. `@2x` JPEG는 `resizeMode="center"`에서 배율을 반영한 중앙 픽셀과 바깥 배경색을 검사했다.
- 원격 이미지: `bun run test:clay:hermes -- --ime --https`에서 외부 HTTPS PNG의 크기와 표시 픽셀, 루프백 PNG의 요청 공유·캐시·실패 이벤트를 검사했다. Rust가 PNG·JPEG·정적 WebP를 검증하고 WebP는 PNG로 바꿔 인라인으로 전달한다. 애니메이션 GIF/WebP는 프레임 단위로 전달하며, 리디렉션은 지원하지 않는다.
- [Linux 사용자별 설치 파일](docs/linux-installer.md): `unikit installer DIR --output App.run`으로 만든 두 버전을 격리된 HOME/XDG에 설치하고 실행했다. 같은 ID의 업데이트 후 저장값과 제거 후 데이터 보존을 확인했다. 서명·자동 업데이트·다른 배포판 검증은 별도다.
- [추가 Rustra 패키지](docs/rustra-plugins.md#추가-패키지): MMKV 4.3.2 호환 저장소, SQLite Storage 6.0.1, OP-SQLite 19.0.8에서 각각 다른 앱의 방문 기록이 복원됐다. Keychain 11.0.0의 일반 암호 API는 사설 GNOME Keyring에서, WebView 13.16.0은 WebKitGTK의 정적 HTML 스냅샷과 최종 Clay 창의 픽셀로 확인했다. MMKV 원본 파일과 브라우저 상호작용은 지원하지 않는다.
- AsyncStorage 3.2.1: 기존 `RNCAsyncStorage`의 SQLite 데이터를 기본 저장소에서 읽고, `createAsyncStorage(name)`은 이름별 테이블 키로 분리한다. 같은 ID의 새 패키지로 교체한 후 기본·이름별 저장소와 RNFS 데이터를 다시 읽었다. 기존 Android·iOS 저장 파일을 가져오는 기능은 아니다.
- 입력: 앱이 지정한 UTF-16 커서 위치에 문자가 들어가고 `onKeyPress`가 `onChangeText`보다 먼저 한 번 호출되는지 확인했다. Backspace와 Enter도 검사했다. X11에서 RN `Clipboard`와 `@react-native-clipboard/clipboard@1.17.2`의 텍스트 읽기·쓰기, Rustra를 통한 한글·이모지 왕복, Shift 선택과 복사·잘라내기·붙여넣기를 확인했다. 복합 이모지 삭제와 비밀번호 마스킹은 호스트 메시지로 검사했다. `bun run test:clay:hermes -- --ime`로 격리된 Fcitx5에서 두벌식 조합 표시, 확정 전 변경 이벤트 억제와 `한글` 확정을 확인했다.
- 공통 ABI의 `zIndex`·`hitSlop`·`outlineWidth`/`outlineStyle`/`outlineColor`·`mixBlendMode`/`isolation`, Image 요청 옵션·대체 이미지·`capInsets` 9-slice·`fadeDuration` 페이드와 `TextInput` 타이포그래피는 Clay 트리에도 반영한다. Clay도 공통 `DesktopLayoutDriver`로 `LayoutAnimation`을 처리한다. `outlineOffset`, `Image.blurRadius`, `boxShadow`·`filter`·배경 그라데이션은 Clay가 그리지 않는다.

`bun run test:clay:originals`로 HelloWorld, RiderApp, UzRatesApp의 입력 해시를 대조하고 이동한 패키지를 실행했다. 원본 UzRatesApp에서 CBU의 USD 환율을 ICU `Intl.NumberFormat`으로 표시하고 Converter·Settings 이동과 재실행 후 다크 모드 복원을 확인했다. RiderApp에서 Ride → Activity → JFK Airport 화면 전환을 반복했다. RiderApp 탭 왕복 중 Hermes 힙 용량은 초반에 커졌다가 줄었다. Lynx의 비활성 백그라운드 JS 기록, 소멸한 뷰의 커서 캐시와 불필요한 노출 추적을 수정했다. [4,000회 왕복 검사](docs/clay.md#원본-앱-회귀-검사)에서는 수정 전과 달리 1,500회 이후 호스트 RSS가 계속 증가하지 않았다. 다른 앱의 장시간 안정성은 미확인이다. 외부 SVG 리소스, 접근성, 클립보드 변경 구독은 지원하지 않는다. macOS·Windows의 소스 체크아웃 Clay 경로는 아래 독립 호스트다. 이전 Linux 독립 호스트는 `--standalone`으로 선택한다.

Linux x64에서 **원본 RN 프로젝트 30개의 지정 시나리오를 통과**했다. [기존 11개](docs/clay.md#원본-앱-회귀-검사)와 [추가 19개](docs/clay.md#추가-원본-앱-19개)를 나눠 검사했다. 예제·재현 앱도 포함하며 앱 전체 기능을 인증한 것은 아니다. 추가 검사에서 NestGst의 가입 화면 클릭 위치를 보정한 뒤 해당 앱을 별도로 세 번 재검사했다. 원본 파일의 해시를 대조했고 네 앱은 사본에 [앱별 플러그인](docs/rustra-plugins.md#앱별-바인딩)을 설치했다. FieldVisit 사본에는 범용 NetInfo 플러그인을 연결해 native-stack 7.22.0 화면 이동과 AsyncStorage 3.2.1 방문 기록 저장·재실행 복원을 확인했다. 세 앱에서는 해시로 고정한 플랫폼별 JS 모듈도 Metro에서 대체한다. 플러그인 없는 기본 호환성이나 전체 기능 통과를 뜻하지 않는다.

- ReactNativeBootcamp의 원격 상품 썸네일·검색, PaymentTrackerApp의 거래 내역 이동, videoCallApp의 호스트 설정 화면을 확인했다. 결제 쓰기와 videoCallApp의 통화는 검증하지 않았다.
- VoiceNote는 테스트 진입점에서 저장한 메모를 원본 진입점에서 복원했다. 녹음은 제외했다. AdFreeGallery는 접근 거부 후 앱 전용 폴더로 가져온 PNG의 픽셀과 사진 탭 이동을 확인했다. 시스템 사진 전체에 접근하지 않는다.
- AssignmentApp과 PeerCall은 같은 Linux 계정에서 서버 시작, 자동 탐색과 수동 입력으로 각각 참가, 거절 후 재발신·수락, 양방향 Opus 음성·H.264 영상, 영상 끄기·켜기, 종료·연결 해제를 확인했다. 입력은 합성 미디어다. 별도로 두 네트워크 네임스페이스에서 [고정 상대 VPN 모드](docs/rustra-plugins.md#linux-두-대에서-수동-참가-실험)의 TCP 협상과 양방향 미디어를 확인했다. ALSA 파일 장치와 RGB FIFO를 검사했지만 실제 카메라·마이크, 다른 컴퓨터나 Android와의 통화는 검증하지 않았다.

## macOS·Windows: 플랫폼 RN 마운트 브리지 실험

[마운트 소스 준비 명령](docs/clay.md#macoswindows의-rn-마운트-브리지-개발-중)으로 `react-native-macos@0.83.2`와 `react-native-windows@0.85.4`의 소스 사본에 관찰 코드를 넣었다. 원본과 설치된 의존성은 바꾸지 않는다. [CocoaPods·MSBuild 훅](docs/desktop-fabric.md)으로 소스 교체와 라이브러리 링크를 준비할 수 있다. 오프스크린 프레임 콜백을 포함한 Rust 정적 라이브러리는 macOS x64와 Windows x64로 교차 빌드했다. macOS ARM64에서는 `7823c40`의 RGB 브리지와 실제 RN 앱을 링크했다.

Linux에서 두 조합의 ReactCommon C++ 헤더로 공통 어댑터를 컴파일했다. 픽셀 검사는 별도로 Linux의 RN 0.89.1 테스트 트랜잭션과 Clay SDK를 사용해 뷰 추가·색상 변경·스크롤 오프셋·부모 영역 잘림·삭제를 확인했다. 프로세스 내 렌더러의 RGB 콜백, ARGB 레이어에서 네이티브 영역의 투명 처리와 이동, 분리·재부착과 다른 스레드에서의 해제도 Linux에서 검사했다. 현재 한 번에 한 surface만 오프스크린으로 렌더링한다. Intel macOS VM에서 실제 RN macOS 마운트 소스의 Xcode 컴파일과 Rust 부분 링크를 확인했다. 화면이 없는 AppKit 세션에서는 변경된 장면마다 새 Clay 뷰로 한 프레임을 그려 후속 색상 갱신, 크기 변경, 뷰 삭제, 분리·재부착과 정상 종료를 검증했다.

실물 Apple Silicon Mac에서 비활성 오프스크린 패널의 React Native 앱을 실행했다. 테스트용 RGB 합성 경로에서 AppKit 클릭 뒤 Clay 색 변경, 네이티브 입력란 포커스와 `kit` 입력 후 RN 상태 변경, 리사이즈·재클릭을 확인했다. 공식 SDK에서 실행당 2회 발생하던 `destroyed thread host` 진단은 `shutdown.patch`로 빌드한 SDK에서 사라졌다. JS의 `onEndEditing` 수신 후 종료도 두 번 확인했다. 새 ARGB AppKit 도우미의 투명 영역과 입력 통과는 별도로 검사했다. 생성 훅의 `--present`가 두 플랫폼의 레이어를 연결한다. `3038ea4`의 `--present`로 Apple Silicon Retina 실화면에서 RN 검증 앱의 ARGB 합성·투명 영역·클릭·합성 키 입력과 리사이즈를 확인했다. 전체 화면 `DebuggingOverlay`와 `SafeAreaProvider`를 통과·자동 컨테이너로 처리한 뒤 react-native-macos 0.83.2·RN 0.83.10 HelloWorld 앱의 1716×2086 `--present` 레이어가 99.3% 불투명하게 표시되고 80×80 로고 `Image`만 네이티브 영역으로 남았다. 같은 앱의 프로브 화면에서 탭 클릭, `TextInput` 입력과 스크롤에 따른 레이어 갱신을 확인했다. Clay 글꼴 메트릭 차이와 반투명 합성 제약은 남아 있다. 마우스 포커스 이후 재클릭은 합성 이벤트 큐를 보정한 화면 밖 창에서만 재확인했다. 물리 입력·한글 IME와 Windows WinUI Composition 컴파일·실행은 미검증이다. 일반 `unikit dev`는 아직 아래 독립 호스트를 사용한다.

Apple Silicon에서 `Animated.timing`의 너비를 연속으로 바꿀 때 RN의 중간 변경은 있었지만 Clay 레이어에는 처음과 끝만 표시됐다. 마운트가 갱신돼도 표면·뷰포트·네이티브 가림 영역이 같으면 완성된 프레임을 표시하도록 수정했다. 화면 밖 RN 창에서 `useNativeDriver: false`로 고정 TextInput이 있는 경우와 없는 경우를 각각 두 번 실행해 중간 너비와 최종 완료 표시, 입력란 투명 영역, 레이어 제거 및 정상 종료를 확인했다. 이전 구현은 고정 입력란 뒤에 겹치지 않는 불투명 뷰가 계속 바뀌어도 프레임을 버려 같은 검사에서 실패했다. 이동하는 위젯과의 동시 애니메이션은 미검증이다.

## Clay 독립 실행 경로

소스 체크아웃의 `bin/unikit`은 기존 RN 0.89.1 앱과 설치된 의존성을 사용한다. `doctor`가 보고하는 패키지 탐색과 플랫폼 구현은 구분한다. `bun run audit:clay -- --strict`에서 데스크톱 TurboModule 56개 중 29개가 등록됐고 4개는 시그니처가 불완전하다. 이 수치는 모바일 RN 통합 경로에 적용하지 않는다. `PushNotificationIOS`와 `Vibration`은 로드하지 못한다. 전체 호환 상태가 아니다.

아래 데스크톱 결과는 macOS ARM64·x64, Windows x64와 Linux x64 `--standalone`의 [Clay 독립 호스트](docs/clay.md)에 한정한다. `bun run clay:build`는 Lynx 4.3.0에 종료 순서 패치를 적용해 SDK를 빌드한다. macOS ARM64에서 빈 창·커밋 대기·편집 중 종료 검사를 각각 5회 반복해 `destroyed thread host` 경고가 사라진 것을 확인했다. macOS ARM64와 Linux x64 컨테이너(Xvfb, 에뮬레이션)에서 RN 앱의 클릭, 상태 변경, 스크롤, PNG 픽셀, 크기 변경, 입력 메시지와 패키지 이동 후 실행을 검증했다. macOS에서는 원본 RouteWishlist 앱에 `Nike`를 입력해 상품이 3개에서 1개로 줄고 장바구니 수량이 1로 바뀌는 것을 확인했다.

Linux x64에서도 [빈 작업 디렉터리에서 패치 SDK를 네이티브 빌드](docs/linux-handoff.md)했다. Xvfb에서 종료 검사를 5회 반복했다. Fcitx5 두벌식 조합과 Fontconfig의 한글 표시, 이모지·결합 문자 삭제를 확인했다. RiderApp `5c45395`의 `dev`와 이동한 패키지에서 목적지 편집과 Activity 탭 전환을 확인했다. 호스트와 SDK가 없는 경로에서 `unikit build --platform linux`로 자동 빌드하고, 관리 중인 SDK의 Fontconfig 파일을 손상시킨 뒤 자동 복구도 확인했다. RiderApp의 네이티브 애니메이션 완료 콜백, 별도 앱의 이동·투명도 중간 픽셀과 SVG 원·사각형·경로·선형 그라데이션을 확인했다. 별도 RN 픽스처에서는 이미지 70개, 재실행 후 저장값 복원과 SIGTERM·SIGINT 종료 코드 143·130을 확인했다.

모바일 독립 호스트는 `--standalone`으로 선택한다. Android ARM64는 별도 Lynx 소스 타깃을 사용한다. API 36 에뮬레이터에서 RN 카운터 APK의 탭·키보드·제어 입력·마지막 행 이동·재실행 후 저장값과 HTTPS·WebSocket을 확인했다. 이전 Android와 iOS Simulator ARM64 빌드에서 각각 ABI 심볼 39개와 네이티브 표면 재생성·종료 검사를 통과했다. 문자 삭제에 쓰는 `napi_create_uint32_weak` 추가 후 Linux에서 Android SDK 심볼 40개와 Counter·RiderApp APK의 ARM64 JNI 심볼 5개, 16 KiB LOAD 정렬을 확인했다. 최신 독립 Android APK 실행과 ARM64 iOS `lifecycle` 재검사는 남아 있다. [iOS 실험](docs/clay.md#ios-simulator-실험-인계)의 네이티브 프로브는 RN 앱 실행과 구분한다. Windows x64는 교차 빌드까지만 확인했다. Linux ARM64에는 공식 Clay SDK가 없다. 아래 기존 엔진의 테스트 결과는 Clay 지원 범위에 포함하지 않는다.

## Linux

| 대상 | 확인한 동작 | 확인하지 못한 범위 |
| --- | --- | --- |
| x86_64 | Metro·Fast Refresh, AOT, 앱 폴더 패키징, 임시 키를 이용한 서명·설치, SQLite 재실행 | 임의의 RN 모듈, 설치 파일의 공식 배포 |
| ARM64 | 새 호스트 빌드 디렉터리에서 교차 컴파일, QEMU Cortex-A53·A55·max에서 실행·입력·종료와 재배치 | 빈 엔진 캐시에서 ARM64 네이티브 호스트 빌드, 실기기 앱 실행 |
| 그래픽 | Xvfb와 헤드리스 Wayland, Lavapipe 대기·제출·매핑 실패 후 CPU 복구, 부분 갱신과 크기 변경 | 물리 GPU, DRM, 120Hz, 다중 모니터 성능 |

네이티브 94개, CLI 28개, Linux 앱 픽스처 52개, 헤드리스 Wayland 8개 모드를 검사했다. ARM64 교차 빌드는 대상 엔진·sysroot·Skia·도구 체인을 미리 준비한 환경에서 실행했다. 세 QEMU 모델에서 각각 Metro·Fast Refresh, 통신 정책, 요청 중 종료, 경고창, 재시작, 보안 입력을 포함한 12개 시나리오를 통과했다. Metro 서버는 x86_64에서 실행했다.

### 원본 앱

앱의 소스와 설정을 바꾸지 않고 다음 시나리오를 검사했다. [사용한 버전과 판정 기준](docs/linux.md#검사)을 참고한다.

| 앱 | 실행·정상 종료 | 사용자 시나리오 |
| --- | --- | --- |
| HelloWorld | 통과 | 크기·테마 복원, Metro 연결 해제, AOT 빌드와 재실행 통과 |
| RiderApp | 통과 | 목적지 편집과 Activity → Upcoming rides → JFK Airport 통과 |
| UzRatesApp | 통과 | 실제 환율 표시 보류. 오류 화면, 재시도와 Settings → Rates 복귀는 확인 |

최근 실행에서 UzRatesApp이 `Rates unavailable`과 `Retry`를 표시했고 별도 CBU API 요청도 연결 시간 초과로 끝났다. 애플리케이션 실행은 3/3이지만 실시간 환율은 확인하지 못했다. `test/original-apps.py`는 이 경우 `APPS_BLOCKED`로 종료한다. `US Dollar`가 실제로 표시되고 세 앱 모두 통과하기 전에는 전체 승인으로 간주하지 않는다.

### 알려진 제약

- 이미지 캐시의 32MiB·128개 한도에는 표시 중인 노드와 임시 디코드 버퍼가 포함되지 않는다. 정적 GIF·WebP만 지원한다. 같은 프로세스에서 설정 객체를 닫고 다시 열 때 GIO 메모리 경고 수신이 끊긴 사례가 있다. F5는 객체를 유지하고 Ctrl+R은 프로세스를 교체한다.
- 병렬 검사에서 Wayland의 저장 취소 응답과 F5 재마운트를 간헐적으로 확인하지 못했다. 이후 전체 검사에서 통과했지만 원인은 확정하지 못했다. 딥링크는 실행 파일의 동일성을 검사하므로 실행 중 호스트 파일을 교체하지 않는다.
- `dev --inspect`는 Bun/JSC 디버거용이다. RN DevTools React 패널, Hermes Worklet 디버깅과 단일 VM 다중 창은 지원하지 않는다.

## RN + Rust 실행 경로

- [실험용 `--engine rust`](docs/rust.md)는 RN의 JS 렌더러와 자체 Rust 레이아웃·래스터·입력을 쓴다. macOS와 Debian ARM64 컨테이너(Xvfb) 각각에서 Node·Metro·Rust 창을 함께 실행했다. 클릭·창 크기·로컬/원격 이미지·스위치·모달·알림·스크롤·목록·한글 IME 메시지·패키지 재실행 및 HTTP/WebSocket을 검사했다. 실제 OS 두벌식 입력과 Windows 창은 미검증이다. Windows x64는 데스크톱·네트워크 실행 파일 교차 빌드까지 확인했다.
- Android API 36 ARM64 에뮬레이터에서 디버그 APK를 설치했다. RN 카운터 탭·드래그, `scrollToEnd` 애니메이션으로 마지막 행까지 이동, 시스템 테마 전환, 화면 키보드 터치와 프로세스 재시작 후 저장값 복원을 확인했다. 원본 RouteWishlist에 `Nike`를 입력해 상품이 3개에서 1개로 줄고, 장바구니에 추가한 뒤 배지가 1로 바뀌는 것을 확인했다. SVG 아이콘은 누락된다. 네이티브 View에 Rust 픽셀을 표시한다. JS 실행용 WebView Worker의 외부 연결은 차단하지만 APK는 Rust 네트워크용 `INTERNET` 권한을 요청한다.
- iOS 26.4 시뮬레이터용 `.app`을 빌드하고 설치했다. 시스템 앱 부팅 대기로 SpringBoard를 통한 실행은 확인하지 못했다. `test/rust/ios/host.sh`로 시뮬레이터에서 JavaScriptCore·RN·Rust를 함께 실행해 테마 변경, 탭·스크롤·한글 조합과 이모지 입력·삭제·제출 주입, `scrollToEnd` 중간·마지막 프레임, 회전 크기 변경, 저장소 재마운트 결과를 확인했다. UIKit 창의 실제 터치나 iPhone 실기기 검증은 아니다.
- `test/macos/network.mjs`의 `--android --https`와 `--ios --https`에서 RN의 fetch·XHR·Blob·FileReader·FormData·쿠키·요청 취소·WebSocket 및 원격 이미지의 크기·로드·요청 공유를 확인했다. Android는 설치된 APK, iOS는 시뮬레이터의 JavaScriptCore 하네스다. 외부 HTTPS와 테스트용 루프백 HTTP·WS를 구분한다.
- Linux의 독립 Rust 경로에서 `bun run audit:rust`로 RN 0.89.1 기본 명세의 고유 이름 56개 중 27개를 조회했다. 29개는 미등록이다. `ExceptionsManager`와 `NativeReactNativeFeatureFlagsCxx`에는 선택 메서드가 빠져 있다. 플랫폼 전용·개발용·선택 명세를 포함한 수치다. 공개 속성 99개 중 `Vibration`과 `PushNotificationIOS`는 접근 시 예외가 난다. `DevMenu`·`DevSettings`는 RN 프로덕션 번들의 비활성 동작만 확인했다. 32개 실행 시나리오에서 종료 표식까지 도달한 것이 모든 기능의 동작을 뜻하지는 않는다.
- 기존 macOS 엔진도 `src/rn/`의 공통 UI를 번들에 포함한다. 비치명적인 `console.error`가 앱을 종료시키지 않도록 수정했다. 실험용 Rust 호스트와 기존 엔진의 지원 범위는 다르다.

## macOS 및 Windows 검사

- [macOS 로컬 npm 패키지와 `--engine legacy`](docs/macos.md)는 Hermes + Rustra가 기본이다. 앱의 HBC만 서명해 교체할 수 있다. 소스 빌드에서는 `--engine bun`으로 Bun을 선택할 수 있다. 두 엔진 모두 워커의 RN 0.89.1 및 C++ Fabric·Yoga와 메인 스레드의 Skia·Metal을 분리한다. 첫 장면 이후에는 변경된 노드와 삭제된 태그만 전달한다. 워커의 전체 장면과 UI의 픽셀 일치, JS 점유 중 드래그·관성 이동, JS 재개 후 RN 이벤트 순서와 최종 위치를 검사했다. Linux의 Rust 렌더러와 통합하거나 iOS·Android에서 실행한 상태는 아니다.
- `bun run test:macos:network -- --https`로 Hermes + Rustra, Hermes 단독 및 로컬 `.tgz` 설치 앱의 외부 HTTPS 요청과 로컬 통신을 확인했다. 한글 JSON·바이너리·DELETE, `Blob`·`FileReader`, 중복 필드·번들 파일·바이너리의 multipart 업로드, 잘못된 파일 경로 거부, 세션 쿠키 저장·생략·삭제, XHR 타임아웃, `AbortController`, WebSocket 텍스트·Blob 왕복과 요청 중 종료를 검사했다. `Platform.Version`과 `Appearance` 앱 테마 변경·복원도 확인했다. [네트워크 제한](docs/macos.md#hermes-네트워크)
- 기존 RN 0.89.1 앱 8개를 별도 어댑터 없이 기본 Hermes + Rustra로 빌드했다. UzRatesApp, RouteWishlist, AdFreeGallery, VoiceNote, videoCallApp, fooddeliverylex는 창 표시와 정상 종료를 확인했다. 녹음·통화·실시간 환율 등 앱별 기능은 승인 범위가 아니다. AssignmentApp과 PeerCall은 각각 앱 전용 `LocalPeerCall`, `PeerCall` 모듈이 없어 실행에 실패했다.
- `bun run test:macos:hermes`는 기본 코어의 `runtimeInfo` 호출, 서명된 HBC의 HTTPS 적용, CLI 및 앱의 변조 거부, 실패·강제 종료 뒤 복구, 내장 코드와 앱 서명 보존을 검사한다.
- `bun run test:macos:bun`은 Node-API 모듈과 TypeScript 어댑터 호출, 네이티브 모듈을 포함한 독립 실행 앱, 한글 SQLite 값 재조회, 루프백 HTTPS에서 받은 서명된 JS 교체, 다른 빌드·재전송 거부와 실패 뒤 다음 실행 복구를 검사한다. Bun 일반 빌드는 실행기 바이트코드이며, `bun run test:macos:aot`는 Bun 1.5.0의 `bun compile`로 앱 진입점까지 컴파일한 `--aot` 빌드를 별도로 검사한다. 서명한 OTA는 두 경우 모두 JS로 실행한다.
- `node test/macos/fabric.mjs`는 Skia 레이어 캐시와 부분 합성 결과를 전체 렌더링과 비교한다. `bun run test:macos:aot`에서도 JS 점유 중 애니메이션과 관성 스크롤의 Metal 픽셀 일치를 검사한다. 최종 drawable 복사는 전체 화면 단위다. GPU 비용이나 FPS 개선 폭은 측정하지 않았다.
- [Bun 워커 성능 검사](docs/macos.md#bun-워커와-metal-표시-성능)에서 React 작업을 다음 화면 주기까지 미루지 않도록 수정했다. M1 Max 내장 120Hz 화면에서 `Motion` 부분 합성의 실제 표시 속도는 5회 중앙값 59.90fps에서 118.03fps로 올랐다. 전체 그리기와 부분 합성의 FPS 차이는 측정 변동 범위 안이었다.
- 시스템 JSC 비교 경로에서는 다음을 확인했다. Skia 픽셀, 크기 변경, 클릭, 스크롤 이벤트와 해제를 검사했다. M1 Max 내장 120Hz 화면에서 Metal 표시 속도는 5회 중앙값 115.29fps(110.31~119.20)였다. 120fps 지속은 확인하지 못했다. 성능 측정은 `Motion` 전용 앱에서 했다.
- 소스·설정을 변경하지 않은 HelloWorld 0.89.1과 RiderApp `5c45395`가 macOS의 Hermes + Rustra, Hermes 단독, Bun, 시스템 JSC에서 실행되고 정상 종료했다. HelloWorld는 환영 문구와 PNG 로고의 Metal 픽셀을 확인했다. RiderApp은 AppKit 편집기로 목적지를 `The High Line`에서 `서울역 🚆`로 바꾸고 Return으로 편집을 끝낸 뒤 표시 픽셀이 달라졌는지 확인했다. 시스템 JSC 경로에서는 macOS 두벌식 입력기에 앱 내부 키 이벤트를 보내 `한글` 조합, 받침 삭제·재입력, Return과 React 상태 반영도 확인했다. 물리 키보드 직접 입력과 RiderApp의 다른 탭은 검증하지 않았다.
- 추가 외부 앱 8개의 Bun `.app`을 빌드했다. Cravely, RouteWishlist, AdFreeGallery, VoiceNote, videoCallApp, UzRatesApp 6개에서 첫 화면과 종료를 확인했다. 사진 권한, 메모 로드, 녹음, 영상 통화, 환율 조회 성공을 의미하지 않는다. UzRatesApp은 로딩 화면까지 확인했다. AssignmentApp과 PeerCall은 각각 `LocalPeerCall`과 `PeerCall` 네이티브 모듈이 없어 실패한다.
- M1 Max에서 사전 빌드한 npm `.tgz`를 별도 HelloWorld 프로젝트에 오프라인 설치했다. `dev`, `.app` 빌드·재실행과 DMG 생성을 확인했다. DMG에서 `~/Applications` 아래로 앱을 복사하고 마운트를 해제한 뒤, 프로젝트 경로를 옮겨도 설치된 앱의 창이 표시됐다. Hermes를 포함한 시스템 외 동적 라이브러리 18개를 동봉했다. 최소 macOS 26.0, ARM64용 로컬 서명이다. npm 공개 배포, Developer ID 서명·공증과 다른 Mac 설치는 검증하지 않았다.
- 원격 `Image`와 `Image.getSize`는 외부 HTTPS PNG의 크기와 Metal 표시를 확인했다. 루프백 서버에서 중복 전송 병합, 교체·삭제 시 취소, HTTP 기본 차단과 잘못된 응답 거부를 확인했다.

- [macOS 카운터](test/macos/README.md)는 Metro에서 빌드한 RN 0.89.1 예제를 시스템 JavaScriptCore로 실행한다. M1 Max MacBook Pro(macOS 26.6.2 ARM64)와 macOS 15.8.2 x86_64 VM에서 AppKit 창의 마운트·크기 변경, 두 번의 `performClick:`, Rust 명령 호출과 React 상태 변경, 표면 해제를 확인했다. 범용 C++ Fabric·Skia 호스트가 아니다.
- [Windows 카운터](test/windows/README.md)는 같은 컴포넌트와 Rust 명령을 Node.js·Win32에 연결한다. [Windows Server 2025 x64](https://github.com/loopy-lim/unikit-engine/actions/runs/52274080949/job/161657903986)에서 숨긴 창의 실제 버튼 위치·제목, 크기 변경, `BM_CLICK` 두 번과 해제를 확인했다. 두 OS 모두 자동 클릭 검사이며 물리 마우스를 사용한 검사는 아니다.
- [ABI 검사](test/abi/README.md)는 C17·C++20과 Rust 구조체의 레이아웃 32개 항목과 함수 호출을 검사한다. macOS는 Apple Silicon과 x86_64 VM에서, [Linux와 Windows의 x86_64·ARM64](https://github.com/loopy-lim/unikit-engine/actions/runs/52274080949)는 GitHub 호스팅 러너에서 네이티브로 실행했다. 이 결과에는 앱 마운트나 렌더링이 포함되지 않는다.

## 다음 검증

1. Rust 경로에서 macOS 물리 키보드와 Windows 창·입력·패키지 실행을 검증하고, iOS 앱을 SpringBoard에서 시작해 실제 UIKit 입력을 확인한다.
2. Linux ARM64에서 빈 캐시로 `bootstrap` → `runtime:build` → `runtime:test`를 실행한 뒤 앱을 검증한다.
3. CBU 연결 복구 후 원본 앱 검사를 다시 수행한다. 바이너리 배포 전에는 [서명 키와 재배포 조건](docs/third-party.md)을 별도로 검토한다.
