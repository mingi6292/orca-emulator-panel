# 에뮬레이터 패널 (Orca 플러그인)

[Orca](https://www.onorca.dev) 오른쪽 사이드바에 휴대폰 아이콘 패널을 하나 추가합니다. 패널의 **[켜기]** / **[끄기]**
버튼으로 Android 에뮬레이터를 켜고 끌 수 있고, 지금 상태(꺼짐 · 부팅 중 · 켜짐)와 마지막 결과를 보여 줍니다.

> **Windows 전용입니다.** 버튼은 플러그인에 들어 있는 PowerShell 스크립트(`scripts/`)를 실행합니다.
> macOS·Linux에서는 동작하지 않습니다.

## 요구 사항

- Windows 10/11, Windows PowerShell 5.1 (Windows에 기본으로 들어 있음)
- Orca 1.4.274 이상
- Android SDK: `platform-tools`(adb)와 `emulator`가 설치돼 있어야 합니다. Android Studio를 설치하면 함께 들어옵니다.
  SDK 위치는 아래 순서로 찾습니다.
  1. 환경 변수 `ANDROID_HOME`
  2. 환경 변수 `ANDROID_SDK_ROOT`
  3. `%LOCALAPPDATA%\Android\Sdk` (Android Studio 기본 위치)
- AVD(가상 기기) 1개 이상: Android Studio → Device Manager에서 만듭니다. `emulator -list-avds`로 목록을 볼 수 있습니다.

## 설치

```sh
orca plugin install mingi6292/orca-emulator-panel --json
# 특정 버전:  orca plugin install mingi6292/orca-emulator-panel@v0.2.0 --json
# Git URL:    orca plugin install https://github.com/mingi6292/orca-emulator-panel --json
```

### 권한 승인

이 플러그인은 PowerShell과 adb를 실행해야 하므로 `trusted-worker`(내 사용자 계정 권한으로 Node.js 프로세스 실행)로
동작합니다. 그래서 처음 설치할 때 `approval_required`(종료 코드 3)가 나오고, 아래 권한 목록과 승인 명령이 함께 표시됩니다.

| 항목 | 내용 |
| --- | --- |
| 실행 수준 | `trusted-worker` — 별도 Node.js 프로세스에서 플러그인 코드를 실행 |
| 기능(capability) | `settings:own` — 이 플러그인 자신의 설정(AVD 이름)만 읽고 씀 |
| 기여 | 사이드바 패널 1개 (`에뮬레이터`) |

목록이 위와 같은지 확인한 뒤, 출력에 나온 명령을 그대로 다시 실행해 승인합니다.

```sh
orca plugin install mingi6292/orca-emulator-panel --approve <출력에 나온 지문> --json
```

설치 뒤 오른쪽 사이드바의 휴대폰 아이콘을 누르면 패널이 열립니다.

## AVD 설정

기본값은 비어 있고, 이때는 `emulator -list-avds`가 보여 주는 **첫 번째 AVD**를 켭니다. AVD가 하나도 없으면
`NO_AVD` 오류를 패널에 표시합니다.

다른 AVD를 쓰려면 **Orca Settings → Plugins → 에뮬레이터 → AVD 이름**에 AVD 이름(예: `Pixel_8`)을 적습니다.
없는 이름이면 `AVD_NOT_FOUND`와 함께 있는 AVD 목록을 보여 줍니다. 패널의 `AVD:` 줄에서 지금 쓰는 값을 볼 수 있습니다.

## 동작 방식

- [켜기] → `scripts/start-emulator.ps1`, [끄기] → `scripts/stop-emulator.ps1`을 worker가 분리된 자식 프로세스로 실행합니다.
  요청에는 바로 답하고, 스크립트 결과는 `emulator.changed`로 패널에 알립니다. 부팅 완료(`sys.boot_completed`)까지 최대 3분 기다립니다.
- 에뮬레이터는 `Start-Process`로 Orca와 분리해 띄우므로 worker가 재시작돼도 꺼지지 않습니다.
- 상태는 `adb devices`의 `emulator-*` 줄로만 판단합니다. USB로 연결된 실기기는 건드리지 않습니다.
- 폴링하지 않습니다. 패널을 열 때, 버튼 동작 뒤, [새로고침]을 누를 때만 갱신합니다.

스크립트가 마지막 줄에 출력하는 결과 코드:

| 코드 | 뜻 |
| --- | --- |
| `BOOTED` / `ALREADY_RUNNING` | 켜짐 |
| `STARTED_NOT_BOOTED` | 띄웠지만 3분 안에 부팅 완료를 확인하지 못함 |
| `STOPPED` / `STOPPED_FORCED` / `NOT_RUNNING` | 꺼짐 (`FORCED`는 프로세스를 강제로 끝냄) |
| `NO_SDK` | Android SDK(adb, emulator)를 찾지 못함 |
| `NO_AVD` / `AVD_NOT_FOUND` | AVD가 없거나 설정한 이름이 없음 |

## 개발

```sh
orca plugin test . --json
orca plugin check . --json
orca plugin validate . --json
npx -p typescript tsc -p .
orca plugin dev watch . --check --shot ./.orca/shots --json
```
