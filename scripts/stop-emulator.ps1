# -Avd로 받은 AVD(비면 `emulator -list-avds`의 첫 번째)의 에뮬레이터만 끈다.
# 다른 AVD의 에뮬레이터와 실기기(USB·무선)는 건드리지 않는다.
# 마지막 줄 결과 코드:
#   STOPPED: <AVD> (<serial>) | STOPPED_FORCED: <AVD> (<serial>) | STOP_FAILED: <AVD> (<serial>)
#   NOT_RUNNING: <AVD> [(other emulators left running: <serial>)] | NO_SDK: <경로> | NO_AVD | AVD_NOT_FOUND | BUSY
param(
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
Enter-Job 'stop' $Avd

$all = @(Get-Emulators $adb)
$mine = @($all | Where-Object { $_.Avd -eq $Avd })
if ($mine.Count -eq 0) {
    $others = @($all | ForEach-Object { $_.Serial })
    if ($others.Count -gt 0) { Finish "NOT_RUNNING: $Avd (other emulators left running: $($others -join ', '))" 0 }
    Finish "NOT_RUNNING: $Avd" 0
}
$serials = @($mine | ForEach-Object { $_.Serial })
$label = "$Avd ($($serials -join ', '))"

function Get-Left { @(& $adb devices 2>$null | Select-String '^(emulator-\d+)\s' | ForEach-Object { $_.Matches[0].Groups[1].Value } | Where-Object { $serials -contains $_ }) }

# 프로세스 PID는 끄기 전에 잡아 둔다(꺼지는 중에는 포트가 닫혀 찾을 수 없다).
$pids = @()
foreach ($s in $serials) { $pids += Get-EmulatorPids $s $sdk }
$pids += @(Get-AvdProcesses $sdk $Avd | ForEach-Object { [int]$_.ProcessId })
$pids = @($pids | Sort-Object -Unique)

foreach ($s in $serials) { & $adb -s $s emu kill 2>$null | Out-Null }

for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 1
    if ((Get-Left).Count -eq 0) { Finish "STOPPED: $label" 0 }
}

# adb로 안 꺼지면 이 에뮬레이터의 프로세스(위에서 PID로 특정한 것)만 강제로 끝낸다.
foreach ($p in $pids) { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue }
for ($i = 0; $i -lt 10; $i++) {
    Start-Sleep -Seconds 1
    $alive = @($pids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
    if ((Get-Left).Count -eq 0 -and $alive.Count -eq 0) { Finish "STOPPED_FORCED: $label" 0 }
}
Finish "STOP_FAILED: $label" 1
