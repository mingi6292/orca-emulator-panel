# 에뮬레이터 패널 (Orca 플러그인)

[Orca](https://www.onorca.dev) 오른쪽 사이드바에 휴대폰 아이콘 패널을 하나 추가합니다. 패널의 **[켜기]** / **[끄기]**
버튼으로 Android 에뮬레이터를 켜고 끌 수 있습니다. 패널에 AVD(가상 기기) 목록이 나오고, 각 기기 옆에 상태(꺼짐 · 부팅 중 · 켜짐)가
표시됩니다. 목록에서 기기를 골라 그 기기만 켜고 끌 수 있고, 여러 기기를 동시에 켜 둘 수 있습니다.

> **Windows 전용입니다.** 버튼은 플러그인에 들어 있는 PowerShell 스크립트(`scripts/`)를 실행합니다.
> macOS·Linux에서는 동작하지 않습니다.

## 요구 사항

- Windows 10/11, Windows PowerShell 5.1 (Windows에 기본으로 들어 있음)
- Orca 1.4.274 이상
- Android SDK: `platform-tools`(adb)와 `emulator`가 설치돼 있어야 합니다. Android Studio를 설치하면 함께 들어옵니다.
  SDK 위치는 아래 순서로 찾고, `platform-tools\adb.exe`가 실제로 있는 첫 폴더를 씁니다.
  1. 환경 변수 `ANDROID_HOME`
  2. 환경 변수 `ANDROID_SDK_ROOT`
  3. `%LOCALAPPDATA%\Android\Sdk` (Android Studio 기본 위치)

  환경 변수는 Orca가 시작될 때의 값을 물려받습니다. 바꾼 뒤에는 Orca를 다시 시작하세요.
- AVD(가상 기기) 1개 이상: Android Studio → Device Manager에서 만듭니다. `emulator -list-avds`로 목록을 볼 수 있습니다.

## 설치

아래 블록을 PowerShell에 **통째로 붙여 넣으면** 설치, 승인, 패널 열기까지 한 번에 끝납니다. Orca가 켜져 있고
워크스페이스가 열려 있어야 합니다.

> **이 블록은 권한 목록을 묻지 않고 바로 승인합니다.** 붙여 넣기 전에 아래 권한에 동의하는지 확인하세요.
> 직접 보고 승인하려면 [확인하고 설치하기](#확인하고-설치하기)를 따르세요.

| 승인되는 항목 | 내용 |
| --- | --- |
| 실행 수준 | `trusted-worker`: 별도 Node.js 프로세스에서 **내 사용자 계정 권한으로** 플러그인 코드를 실행 (PowerShell과 adb 실행에 필요) |
| 기능(capability) | `settings:own`: 이 플러그인 자신의 설정(고른 AVD 이름)만 읽고 씀 |
| 기여 | 사이드바 패널 1개 (`에뮬레이터`) |

```powershell
$src = 'mingi6292/orca-emulator-panel'
$out = orca plugin install $src --json | Out-String
$fp = [regex]::Match($out, 'ap1-[0-9a-f]+').Value
if ($fp) {
  orca plugin install $src --approve $fp --json
  orca plugin list
  orca plugin open mingi6292.emulator-panel
} else {
  $out
}
```

- **성공 확인:** `orca plugin list`에 `mingi6292.emulator-panel`이 `running` 또는 `idle`로 보이고, 오른쪽 사이드바에
  에뮬레이터 패널이 열립니다. 나중에는 사이드바의 휴대폰 아이콘으로 엽니다.
- **지문이 나오지 않으면**(`$fp`가 빔) 승인하지 않고 Orca의 응답만 출력합니다. 그 안의 오류 내용을 확인하세요.
- **특정 버전:** 첫 줄을 `$src = 'mingi6292/orca-emulator-panel@v0.4.6'`처럼 바꿉니다. 버전을 적지 않으면 가장 새 버전 태그를
  설치합니다.

GitHub Release에 설치 파일은 없고, Orca가 저장소에서 직접 설치합니다.

### 확인하고 설치하기

**1번만 실행하면 설치되지 않습니다.** 2번까지 실행해야 합니다.

1. 설치를 요청합니다. `approval_required`(종료 코드 3)와 함께 권한 목록, 지문(`ap1-...`), 승인 명령이 나옵니다.

   ```powershell
   orca plugin install mingi6292/orca-emulator-panel --json
   ```

2. 권한 목록이 위 표와 같은지 확인한 뒤, 지문을 넣어 승인합니다.

   ```powershell
   orca plugin install mingi6292/orca-emulator-panel --approve <출력에 나온 지문> --json
   ```

`orca plugin list`로 설치를 확인합니다. 주소 자리에는 `mingi6292/orca-emulator-panel@v0.4.6`(특정 버전)이나
`https://github.com/mingi6292/orca-emulator-panel`(Git URL)도 쓸 수 있고, 1번과 2번에 같은 주소를 씁니다.

## 기기(AVD) 고르기

패널의 **기기 (AVD)** 목록은 `emulator -list-avds`가 보여 주는 AVD들이고, 각 기기 옆에 상태 배지가 붙습니다.
목록에서 기기를 누르면 그 기기가 선택되고(목록에 현재 항목으로 표시), **[켜기]·[끄기]는 고른 기기에만** 동작합니다.

- 고른 기기는 플러그인 설정 **Orca Settings → Plugins → 에뮬레이터 → AVD 이름**에 저장되므로 Orca를 다시 켜도 유지됩니다.
  Settings에서 이름을 직접 바꿔도 패널에 반영됩니다.
- 설정이 비어 있으면 목록의 **첫 번째 AVD**가 선택됩니다. AVD가 하나도 없으면 안내 문구를 보여 주고 버튼이 비활성화됩니다.
- 설정한 이름이 목록에 없으면 그 이름이 "emulator -list-avds에 없음"으로 함께 표시되고, [켜기]는 거절됩니다
  (스크립트도 `AVD_NOT_FOUND`와 있는 AVD 목록을 냅니다).
- AVD 목록은 **패널을 열 때와 [새로고침]을 누를 때만** 다시 읽습니다. Android Studio에서 AVD를 새로 만들었다면 [새로고침]을 누르세요.
- AVD 이름에는 영문, 숫자, `.`, `_`, `-`만 쓸 수 있고 `-`로 시작할 수 없습니다(그렇지 않으면 스크립트를 실행하지 않고 오류를 보여 줍니다).

## 동작 방식

- [켜기] → `scripts/start-emulator.ps1 -Avd <고른 기기>`, [끄기] → `scripts/stop-emulator.ps1 -Avd <고른 기기>`를 worker가 분리된 자식 프로세스로 실행합니다.
  요청에는 바로 답하고, 스크립트 결과는 `emulator.changed`로 패널에 알립니다. 부팅 완료(`sys.boot_completed`)까지
  2초 간격으로 90번, 약 3분 기다립니다.
- 에뮬레이터는 `Start-Process`로 Orca와 분리해 띄우므로 worker가 재시작돼도 꺼지지 않습니다.
- 상태는 `adb devices`의 `emulator-<포트>` 줄과, 각 에뮬레이터에 `adb -s <serial> emu avd name`으로 물은 AVD 이름으로 판단합니다.
  포트와 serial은 고정값(`emulator-5554` 등)을 가정하지 않고 매번 adb에서 찾습니다. 각 기기의 상태(꺼짐 · 부팅 중 · 켜짐)는
  **그 AVD의 에뮬레이터**만으로 정하고, 머리글의 배지는 고른 기기의 상태입니다. 두 기기를 동시에 켜면 각자 다른 포트(serial)를 받으며,
  이것도 adb에서 실제로 찾습니다.
- 폴링하지 않습니다. 패널을 열 때, 버튼 동작 뒤, 스크립트가 끝났을 때, 설정이 바뀌었을 때, [새로고침]을 누를 때만 갱신합니다.
  AVD 목록(`emulator -list-avds`)은 그중 패널을 열 때와 [새로고침] 때만 다시 읽습니다. 늦게 도착한 오래된 상태는 버립니다.

### 중복 실행 막기

- 중복 실행 방지는 **기기별**입니다. 한 기기를 켜는 동안 다른 기기를 켜거나 끌 수 있지만, 같은 기기에는 켜기·끄기가 한 번에 하나만 돕니다.
- 고른 기기의 켜기·끄기가 진행 중이거나 그 기기가 부팅 중·켜짐이면 [켜기]가 비활성화됩니다. 진행 중에는 [끄기]도 비활성화됩니다.
- worker도 같은 기기에 대한 겹친 요청을 거절합니다(패널에 안내 문구 표시). 스크립트는 실행 중에
  `%TEMP%\orca-emulator-panel\job-<AVD>.json` 잠금 파일을 잡으므로, worker가 재시작돼도 기기마다 진행 중인 작업을 알고,
  같은 기기의 스크립트끼리도 동시에 돌지 않습니다(`BUSY`). v0.3.0이 남긴 `job.json`이 살아 있으면 모든 기기를 막습니다.
- 같은 AVD가 다른 곳(예: Android Studio)에서 이미 켜져 있거나 부팅 중이면 다시 띄우지 않습니다(`ALREADY_RUNNING` / `ALREADY_BOOTING`).

### [끄기]가 끄는 범위

- **고른 기기(설정이 비어 있으면 `emulator -list-avds`의 첫 번째)의 에뮬레이터만** 끕니다. 함께 켜 둔 다른 기기는 그대로 둡니다.
- **실기기(USB·무선 디버깅)는 절대 건드리지 않습니다.** serial이 `emulator-<포트>`인 것만 대상으로 삼습니다.
- 먼저 `adb -s <serial> emu kill`로 정상 종료를 요청하고 30초 기다립니다.
- 그래도 안 꺼지면 **그 에뮬레이터의 프로세스만** 강제 종료합니다. 대상 PID는 그 serial의 콘솔 포트를 열고 있는
  `qemu-system-*.exe`와 그 부모 `emulator.exe`, 그리고 명령줄이 `-avd <AVD>`인 에뮬레이터 프로세스이며, 모두 사용 중인
  SDK의 `emulator` 폴더 아래 실행 파일이어야 합니다. 이름만 같은 다른 프로세스나 다른 SDK의 에뮬레이터는 끄지 않습니다.
  강제 종료 뒤 실제로 꺼졌는지 다시 확인해 `STOPPED_FORCED` 또는 `STOP_FAILED`를 냅니다.

### 실패와 시간 초과

- `Start-Process`가 실패하거나 에뮬레이터 프로세스가 곧 끝나면 3분을 기다리지 않고 바로 `START_FAILED` / `EMULATOR_EXITED`로 끝냅니다.
- 스크립트가 실패하면 결과 줄과 함께 stderr 앞부분(최대 300자)을 패널의 "마지막 결과"에 보여 줍니다.
  예: 그룹 정책으로 PowerShell 스크립트 실행이 막힌 경우.
- worker는 켜기 6분, 끄기 2분, adb 호출 15초가 지나면 시간 초과로 처리하고, 자신이 띄운 relay·PowerShell·adb 클라이언트
  프로세스를 정리합니다. 이때 에뮬레이터(`emulator.exe`, `qemu-system-*`)와 여러 도구가 함께 쓰는 adb 서버는 끄지 않습니다.

스크립트가 마지막 줄에 출력하는 결과 코드:

| 코드 | 뜻 |
| --- | --- |
| `BOOTED` / `ALREADY_RUNNING` | 켜짐 |
| `ALREADY_BOOTING` | 같은 AVD가 이미 부팅 중이라 다시 띄우지 않음 |
| `STARTED_NOT_BOOTED` | 띄웠지만 약 3분 안에 부팅 완료를 확인하지 못함 |
| `START_FAILED` / `EMULATOR_EXITED` | `emulator.exe`를 실행하지 못했거나 곧바로 끝남(하이퍼바이저, AVD 잠김 등) |
| `STOPPED` / `STOPPED_FORCED` / `NOT_RUNNING` | 꺼짐 (`FORCED`는 그 에뮬레이터의 프로세스를 강제로 끝냄) |
| `STOP_FAILED` | 강제 종료 뒤에도 꺼지지 않음 |
| `BUSY` | 같은 기기의 다른 켜기/끄기 스크립트가 실행 중 |
| `NO_SDK` | Android SDK(adb, emulator)를 찾지 못함 |
| `NO_AVD` / `AVD_NOT_FOUND` | AVD가 없거나 설정한 이름이 없음 |

## 개발

타입 검사 전에 `orca plugin types .`로 `.orca/types/`를 만들어야 합니다(`.gitignore` 대상이라 새로 clone하면 없습니다).
`tsconfig.json`은 `noEmit`이라 `tsc`가 `src/`에 `.js`를 만들지 않습니다.

```sh
orca plugin types .
npx -p typescript tsc -p .
orca plugin test . --json
orca plugin check . --json
orca plugin validate . --json
orca plugin dev watch . --check --shot ./.orca/shots --json
```

기기 선택·[새로고침]·설정 변경 때의 worker 판단을 `orca plugin logs mingi6292.emulator-panel`에서 보려면
환경 변수 `ORCA_EMULATOR_PANEL_DEBUG=1`을 둔 채 Orca를 시작하세요. 평소에는 켜기·끄기 결과와 오류만 남깁니다.

테스트는 PowerShell·adb·에뮬레이터를 실행하지 않습니다. worker 핸들러는 프로세스 함수를 가짜로 바꿔(`createWorker(deps)`) 검사합니다.

## 라이선스

[MIT](LICENSE)
