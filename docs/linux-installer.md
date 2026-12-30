# Linux x64 사용자별 설치 파일

Linux x64에서 기존 Hermes Fabric 패키지 디렉터리를 실행 가능한 `.run` 파일 하나로 만든다. 생성에는 Node.js와 `/usr/bin/python3`(3.9 이상, zlib 포함), 설치에는 `/bin/sh`와 같은 Python이 필요하다. 설치 대상에 Node.js, UniKit CLI, 관리자 권한은 필요 없다. 앱 자체의 시스템 라이브러리 요구사항은 패키지 실행 때와 같다.

```sh
unikit package "$APP" --id dev.example.notes --output ./Notes
unikit installer ./Notes --output ./Notes.run
```

소스 체크아웃의 `bin/unikit`을 사용한다. 출력 파일은 패키지 밖의 새 경로여야 한다. `runtime.json`에 생성 시점의 파일 목록이 있는 패키지만 받는다. 이전 버전으로 만든 앱 폴더나 파일이 추가되거나 사라진 폴더는 `unikit package`부터 다시 실행한다. 파일 목록과 체크섬은 서명이 아니므로 출처를 신뢰할 수 있는 설치 파일만 실행한다. 생성기는 `runtime.json`, 필수 파일과 경로를 확인하고 심볼릭 링크 및 특수 파일은 거부한다. 앱 ID는 데스크톱 파일 이름 길이를 고려해 최대 239자다. 빌드 중에는 원본 디렉터리를 변경하지 않는다.

```sh
chmod +x ./Notes.run  # 전송 중 실행 권한이 사라졌을 때만
./Notes.run
# 앱을 닫은 뒤, 같은 ID의 새 설치 파일로 업데이트
./Notes-v2.run
# 같은 ID의 설치 파일로 제거
./Notes.run --uninstall
```

신뢰하는 배포자의 설치 파일만 실행한다. 내장 SHA-256은 전송 중 패키지 손상을 찾기 위한 것으로, 실행 코드의 서명이나 배포자 인증이 아니다. 같은 ID의 설치 파일은 기존 버전을 교체하거나 제거할 수 있다. 설치 파일은 앱을 자동으로 실행하거나 의존성을 다운로드하지 않는다.

`DATA`는 절대 경로인 `$XDG_DATA_HOME` 또는 `$HOME/.local/share`다. 설치와 제거에 같은 환경을 사용한다. 본인 소유이며 다른 사용자가 쓸 수 없는 일반 디렉터리를 사용한다. 데스크톱 명령으로 안전하게 표현하기 위해 경로에 제어 문자나 `"`, 백틱, `$`, `%`, 역슬래시를 허용하지 않는다.

- 앱 메뉴: `DATA/applications/unikit-dev.example.notes.desktop`
- 직접 실행: `DATA/unikit-apps/dev.example.notes/start`
- 제거 후에도 유지되는 앱 데이터: `DATA/unikit-desktop/dev.example.notes/`

설치기는 `DATA/unikit-apps`에 새 버전을 전부 푼 다음 현재 버전을 가리키는 링크를 한 번의 rename으로 교체한다. 메뉴 항목도 이 링크를 통해 새 버전을 참조한다. 교체 전 오류가 나면 기존 버전이 유지된다. 교체 후 이전 파일을 삭제하므로 먼저 앱을 종료한다. 강제 종료나 전원 손실 시 임시 디렉터리가 남을 수 있다. 시스템 패키지 관리자 등록이나 자동 업데이트는 제공하지 않는다.

검사: `node --test test/linux-installer.test.mjs`는 임시 HOME/XDG에서 설치 중단 후 복구, 무관한 파일·링크·체크섬 오류 거부와 제거를 검사한다. `npm run test:clay:plugins -- --window`는 Xvfb에서 두 버전의 실제 RN 앱을 각각 설치 파일로 만들고 원본 폴더와 빌드 캐시 없이 실행한다. 별도 데이터 루트의 초기 상태, 업데이트 후 RNFS·AsyncStorage·MMKV 값, 제거 후 저장 파일 보존을 확인한다. 별도 배포판 또는 새 PC에서 시스템 라이브러리 설치까지 검증하는 검사는 아니다.
