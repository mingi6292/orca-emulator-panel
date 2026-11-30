# Android 에뮬레이터를 켜고 부팅 완료까지 기다린다. 마지막 줄에 결과 코드를 한 줄 출력한다.
#   BOOTED: <AVD> (<serial>) | ALREADY_RUNNING: <AVD> (<serial>) | ALREADY_BOOTING: <AVD>
#   STARTED_NOT_BOOTED: <AVD> | START_FAILED: <이유> | EMULATOR_EXITED: <AVD> (exit <코드>)
#   NO_SDK: <경로> | NO_AVD | AVD_NOT_FOUND: <AVD> | BUSY: <start|stop>
# 띄운 뒤에는 `EMULATOR_PID: <pid>`를 먼저 한 줄 출력한다. worker는 시간 초과로 이 스크립트를 정리할 때 그 PID를 남긴다.
param(
    # 비우면 `emulator -list-avds`의 첫 번째 AVD를 쓴다.
    [string]$Avd = "",
    # 비우면 ANDROID_HOME, ANDROID_SDK_ROOT, %LOCALAPPDATA%\Android\Sdk 순서로 찾는다.
    [string]$Sdk = ""
)

. (Join-Path $PSScriptRoot 'emulator-common.ps1')

$sdk = Resolve-Sdk $Sdk
if (-not $sdk) { Finish 'NO_SDK: ANDROID_HOME / ANDROID_SDK_ROOT / %LOCALAPPDATA%\Android\Sdk' 1 }
$adb = Join-Path $sdk 'platform-tools\adb.exe'
$emulator = Join-Path $sdk 'emulator\emulator.exe'
if (-not (Test-Path -LiteralPath $emulator)) { Finish "NO_SDK: $emulator" 1 }

$Avd = Resolve-Avd $emulator $Avd
# 이 AVD의 잠금만 잡는다. 다른 AVD의 켜기·끄기와는 동시에 돌 수 있다.
Enter-Job 'start' $Avd

# 같은 AVD가 이미 켜져 있거나 부팅 중이면 다시 띄우지 않는다. 다른 AVD의 에뮬레이터는 상관없다.
$mine = @(Get-Emulators $adb | Where-Object { $_.Avd -eq $Avd })
$ready = @($mine | Where-Object { $_.State -eq 'device' })
if ($ready.Count -gt 0) { Finish "ALREADY_RUNNING: $Avd ($($ready[0].Serial))" 0 }
if ($mine.Count -gt 0 -or @(Get-AvdProcesses $sdk $Avd).Count -gt 0) { Finish "ALREADY_BOOTING: $Avd" 0 }

# 세션·워크스페이스와 분리된 별도 프로세스로 띄운다.
try {
    $proc = Start-Process -FilePath $emulator -ArgumentList '-avd', $Avd -WindowStyle Hidden -PassThru -ErrorAction Stop
    $null = $proc.Handle  # 끝난 뒤에도 ExitCode를 읽을 수 있게 핸들을 잡아 둔다.
} catch {
    Finish "START_FAILED: $($_.Exception.Message)" 1
}
Say "EMULATOR_PID: $($proc.Id)"

# 이 AVD의 serial을 찾고 sys.boot_completed가 1이 될 때까지 기다린다(2초 간격 90회, 약 3분).
# 에뮬레이터가 곧 죽으면(하이퍼바이저 없음, AVD 잠김 등) 기다리지 않고 바로 끝낸다.
for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 2
    if ($proc.HasExited -and @(Get-AvdProcesses $sdk $Avd).Count -eq 0) {
        Finish "EMULATOR_EXITED: $Avd (exit $($proc.ExitCode))" 1
    }
    foreach ($e in @(Get-Emulators $adb | Where-Object { $_.Avd -eq $Avd -and $_.State -eq 'device' })) {
        $boot = (& $adb -s $e.Serial shell getprop sys.boot_completed 2>$null) -join ''
        if ($boot.Trim() -eq '1') { Finish "BOOTED: $Avd ($($e.Serial))" 0 }
    }
}
Finish "STARTED_NOT_BOOTED: $Avd" 1
