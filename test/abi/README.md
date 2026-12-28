# Fabric ABI 교차 검사

프로젝트 루트에서 `python3 -B test/abi/check.py --native`로 현재 CPU와 OS만 빌드하고 호출한다. x86_64 또는 ARM64용 Python과 Rust의 아키텍처가 같아야 한다. Linux GNU, macOS, Windows MSVC를 구분한다. Windows에서는 `python`과 PATH의 `clang`을 사용한다. `llvm-tools-preview`가 설치돼 있으면 Rust 도구 체인의 `bin`도 검색한다. macOS·Windows에서는 각 라이브러리를 별도 Python 프로세스에서 로드해 `exercise() == 73`을 검사한다. 네이티브 실행 검증 범위는 [STATUS.md](../../STATUS.md#macos-및-windows-검사)를 참고한다.

Linux에서 두 CPU를 모두 검사하거나 데스크톱 라이브러리까지 교차 링크할 때는 다음 명령을 쓴다.

```sh
python3 -B test/abi/check.py
python3 -B test/abi/check.py --desktop-objects
python3 -B test/abi/check.py --desktop-libs .build/desktop-probes
```

기본 검사는 Linux GNU x86_64와 AArch64용 C17·C++20 호출 코드를 각각 Rust와 링크한다. 현재 CPU는 직접 실행하고 다른 CPU는 `/usr/bin/qemu-aarch64-static` 또는 `/usr/bin/qemu-x86_64-static`으로 실행한다. `client.c`는 실제 `fabric_bridge.h`를 포함하고 `probe.rs`는 런타임과 같은 `runtime/src/scene/wire.rs`를 사용한다. 매번 새 임시 디렉터리에 빌드한다.

- 두 언어의 오브젝트에 기록된 구조체 크기, 정렬, 필드 위치 32개를 비교한다. 네트워크와 파일 선택기 헤더는 C와 C++의 크기 검사만 한다.
- Linux에서는 배치 버전과 크기, payload 길이, 이미지 결과 배열, UTF-8 경계, 글자 크기, 스크롤 세대·epoch를 검사한다. 잘못된 입력을 거절할 때 결과를 쓰지 않는지, 정상 입력에서 양쪽 결과 구조체를 읽을 수 있는지 확인한다.
- `--desktop-objects`는 macOS와 Windows MSVC의 x86_64·AArch64 오브젝트도 비교하고, 각각 `.dylib`과 `.dll`로 링크한다. `exercise`, `abi_probe` 내보내기와 외부 심볼 의존성이 없는지 검사한다. Windows x64는 CRT를 링크하지 않아 `client.c`에서 부동소수점 사용 표시인 `_fltused`를 정의한다.
- `--desktop-libs DIR`는 같은 검사를 하면서 라이브러리 8개를 새 디렉터리에 남긴다. 실패한 실행의 출력은 사용하지 않는다. Linux의 링크 검사만으로 대상 OS의 로더나 호출 규약을 검증할 수 없다.

대상 OS에서 직접 빌드했거나 별도로 무결성을 확인한 파일만 사용한다. Python 프로세스와 CPU가 일치하는 파일을 골라 각각 새 프로세스에서 아래 명령을 실행한다. macOS는 13.0 이상을 대상으로 한다. Windows에서는 `python`과 `x86_64-pc-windows-msvc-c17.dll`처럼 해당 파일명을 사용한다. C++20은 `c17` 대신 `c++20`이다.

```sh
python3 -I -c "import ctypes,sys; code=ctypes.CDLL(sys.argv[1]).exercise(); print(code); sys.exit(code != 73)" ./x86_64-apple-darwin-c17.dylib
```

`runtime/rust-toolchain.toml`에 지정된 Rust와 `rust-lld`, Clang(Linux·macOS는 `/usr/bin/clang`), `llvm-readobj`, `llvm-nm`, `llvm-objdump`가 필요하다. Rust 대상은 `{x86_64,aarch64}-unknown-linux-gnu`, 추가 검사는 같은 두 아키텍처의 `apple-darwin`과 `pc-windows-msvc`다. 대상별 `core`와 `compiler_builtins`가 별도 디렉터리의 `lib/rustlib/<target>/lib`에 있다면 `--cross-sysroot <디렉터리>`로 지정한다. 검사 스크립트는 대상 라이브러리를 설치하지 않는다.

이 검사는 데이터 전달 규약의 일부만 확인한다. 실제 RN 트리 마운트, Skia, OS 창, Bun/JSC, Hermes, AOT는 실행하지 않는다. 다른 운영체제나 ARM64에서 데스크톱 앱이 동작한다는 의미가 아니다.
