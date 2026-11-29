# 켜져 있는 Android 에뮬레이터를 모두 끈다. 실기기는 건드리지 않는다.
# 마지막 줄 결과 코드(ASCII): STOPPED: <serial> | STOPPED_FORCED: <serial> | NOT_RUNNING | NO_SDK: <경로>
param(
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
if (-not (Test-Path -LiteralPath $adb)) { Write-Output "NO_SDK: $adb"; exit 1 }

$emus = @(& $adb devices 2>$null | Select-String "^(emulator-\d+)\s" | ForEach-Object { $_.Matches[0].Groups[1].Value })
if ($emus.Count -eq 0) {
    Write-Output "NOT_RUNNING"
    exit 0
}

foreach ($e in $emus) { & $adb -s $e emu kill 2>$null | Out-Null }

for ($i = 0; $i -lt 30; $i++) {
    Start-Sleep -Seconds 1
    $left = & $adb devices 2>$null | Select-String "^emulator-\d+\s"
    if (-not $left) { Write-Output "STOPPED: $($emus -join ', ')"; exit 0 }
}

# adb로 안 꺼지면 에뮬레이터 프로세스를 직접 끝낸다.
Get-Process -Name "qemu-system-*", "emulator" -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2
Write-Output "STOPPED_FORCED: $($emus -join ', ')"
exit 0
