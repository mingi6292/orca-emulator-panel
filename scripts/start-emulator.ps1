# Android 에뮬레이터를 켜고 부팅 완료까지 기다린다. 마지막 줄에 결과 코드를 한 줄 출력한다.
# 결과 줄은 콘솔 코드 페이지와 상관없이 읽히도록 ASCII로만 쓴다.
#   BOOTED: <AVD> | ALREADY_RUNNING: <serial> | STARTED_NOT_BOOTED: <AVD>
#   NO_SDK: <경로> | NO_AVD | AVD_NOT_FOUND: <AVD>
param(
    # 비우면 `emulator -list-avds`의 첫 번째 AVD를 쓴다.
    [string]$Avd = "",
    # 비우면 ANDROID_HOME, ANDROID_SDK_ROOT, %LOCALAPPDATA%\Android\Sdk 순서로 찾는다.
    [string]$Sdk = ""
)

function Resolve-Sdk([string]$Given) {
    foreach ($candidate in @($Given, $env:ANDROID_HOME, $env:ANDROID_SDK_ROOT, (Join-Path $env:LOCALAPPDATA "Android\Sdk"))) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
    }
    return $null
}

$sdk = Resolve-Sdk $Sdk
if (-not $sdk) { Write-Output "NO_SDK: ANDROID_HOME / ANDROID_SDK_ROOT / %LOCALAPPDATA%\Android\Sdk"; exit 1 }
$adb = Join-Path $sdk "platform-tools\adb.exe"
$emulator = Join-Path $sdk "emulator\emulator.exe"
if (-not (Test-Path -LiteralPath $adb)) { Write-Output "NO_SDK: $adb"; exit 1 }
if (-not (Test-Path -LiteralPath $emulator)) { Write-Output "NO_SDK: $emulator"; exit 1 }

# 이미 켜져 있으면 다시 띄우지 않는다.
$running = & $adb devices 2>$null | Select-String "^emulator-\d+\s+device"
if ($running) {
    Write-Output "ALREADY_RUNNING: $(($running | ForEach-Object { ($_.Line -split '\s+')[0] }) -join ', ')"
    exit 0
}

$avds = @(& $emulator -list-avds 2>$null | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -notmatch '^(INFO|WARNING|ERROR)\b' })
if ($avds.Count -eq 0) { Write-Output "NO_AVD"; exit 1 }
if (-not $Avd) { $Avd = $avds[0] }
elseif ($avds -notcontains $Avd) { Write-Output "AVD_NOT_FOUND: $Avd (available: $($avds -join ', '))"; exit 1 }

# 세션·워크스페이스와 분리된 별도 프로세스로 띄운다.
Start-Process -FilePath $emulator -ArgumentList "-avd", $Avd -WindowStyle Hidden

# 새로 뜬 에뮬레이터의 serial을 찾고 sys.boot_completed가 1이 될 때까지 기다린다(약 3분).
for ($i = 0; $i -lt 90; $i++) {
    Start-Sleep -Seconds 2
    $serials = @(& $adb devices 2>$null | Select-String "^(emulator-\d+)\s+device" | ForEach-Object { $_.Matches[0].Groups[1].Value })
    foreach ($serial in $serials) {
        $boot = (& $adb -s $serial shell getprop sys.boot_completed 2>$null) -join ""
        if ($boot.Trim() -eq "1") { Write-Output "BOOTED: $Avd"; exit 0 }
    }
}
Write-Output "STARTED_NOT_BOOTED: $Avd"
exit 1
