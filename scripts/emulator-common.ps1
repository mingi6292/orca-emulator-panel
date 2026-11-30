# start-emulator.ps1과 stop-emulator.ps1이 같이 쓰는 함수. 두 스크립트가 dot-source한다.
# 결과 줄은 UTF-8로 쓴다(AVD 이름이 ASCII가 아니어도 worker가 그대로 읽는다).
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false

# 결과 줄은 파이프라인이 아니라 stdout에 바로 쓴다. 함수 안에서 써도 반환값에 섞이지 않는다.
function Say([string]$Line) { [Console]::Out.WriteLine($Line); [Console]::Out.Flush() }
$ErrorActionPreference = 'Continue'

# ANDROID_HOME, ANDROID_SDK_ROOT, %LOCALAPPDATA%\Android\Sdk 중 adb.exe가 실제로 있는 첫 폴더.
# 폴더만 있고 adb가 없는 낡은 경로는 건너뛴다.
function Resolve-Sdk([string]$Given) {
    $local = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Android\Sdk' } else { $null }
    foreach ($candidate in @($Given, $env:ANDROID_HOME, $env:ANDROID_SDK_ROOT, $local)) {
        if ($candidate -and (Test-Path -LiteralPath (Join-Path $candidate 'platform-tools\adb.exe'))) { return $candidate }
    }
    return $null
}

# 작업 잠금: 한 AVD에는 켜기·끄기 스크립트가 한 번에 하나만 돈다(AVD마다 job-<AVD>.json).
# 다른 AVD의 스크립트와는 동시에 돌 수 있다. worker가 재시작돼도 이 파일로 진행 중인 작업을 안다.
# v0.3.0의 job.json(모든 AVD를 잡는 잠금)이 살아 있으면 그것도 존중한다.
$script:JobDir = Join-Path $env:TEMP 'orca-emulator-panel'
$script:JobFile = $null
$script:HoldsJob = $false

function Test-JobAlive($job) {
    if (-not $job -or -not $job.pid) { return $false }
    $p = Get-Process -Id ([int]$job.pid) -ErrorAction SilentlyContinue
    return [bool]($p -and $p.ProcessName -like 'powershell*')
}

function Read-Job([string]$Path) {
    try { return Get-Content -Raw -LiteralPath $Path -ErrorAction Stop | ConvertFrom-Json } catch { return $null }
}

# $Avd의 잠금을 잡는다. 같은 AVD의 다른 스크립트가 살아 있으면 BUSY로 끝낸다.
function Enter-Job([string]$Kind, [string]$Avd) {
    New-Item -ItemType Directory -Force -Path $script:JobDir | Out-Null
    $script:JobFile = Join-Path $script:JobDir "job-$Avd.json"
    for ($try = 0; $try -lt 2; $try++) {
        try {
            # CreateNew: 이미 있으면 실패하므로 같은 AVD의 두 스크립트가 동시에 잠금을 잡을 수 없다.
            $stream = [System.IO.File]::Open($script:JobFile, 'CreateNew', 'Write', 'None')
            $bytes = [System.Text.Encoding]::UTF8.GetBytes((@{ kind = $Kind; pid = $PID; avd = $Avd } | ConvertTo-Json -Compress))
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Close()
            $script:HoldsJob = $true
            $legacy = Read-Job (Join-Path $script:JobDir 'job.json')
            if (Test-JobAlive $legacy) { Finish "BUSY: $($legacy.kind)" 1 }
            return
        } catch {
            $job = $null
            try { $job = Get-Content -Raw -LiteralPath $script:JobFile -ErrorAction Stop | ConvertFrom-Json } catch { }
            if (Test-JobAlive $job) { Say "BUSY: $($job.kind)"; exit 1 }
            # 주인이 없는 잠금(강제 종료된 스크립트)은 지우고 한 번 더 잡는다.
            Remove-Item -LiteralPath $script:JobFile -Force -ErrorAction SilentlyContinue
        }
    }
    Say "BUSY: unknown"
    exit 1
}

# 결과 줄을 쓰고 잠금을 풀고 끝낸다. 결과를 내는 곳은 모두 이 함수를 쓴다.
function Finish([string]$Line, [int]$Code) {
    Say $Line
    if ($script:HoldsJob) { Remove-Item -LiteralPath $script:JobFile -Force -ErrorAction SilentlyContinue }
    exit $Code
}

# `emulator -list-avds`의 이름 목록.
function Get-AvdList([string]$Emulator) {
    return @(& $Emulator -list-avds 2>$null | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -notmatch '^(INFO|WARNING|ERROR)\b' })
}

# 설정한 AVD(비면 목록의 첫 번째). 없으면 NO_AVD / AVD_NOT_FOUND로 끝낸다.
function Resolve-Avd([string]$Emulator, [string]$Avd) {
    $avds = @(Get-AvdList $Emulator)
    if ($avds.Count -eq 0) { Finish 'NO_AVD' 1 }
    if (-not $Avd) { return $avds[0] }
    if ($avds -notcontains $Avd) { Finish "AVD_NOT_FOUND: $Avd (available: $($avds -join ', '))" 1 }
    return $Avd
}

# adb에 보이는 에뮬레이터(serial, 상태, AVD 이름). 실기기(USB·무선)는 serial이 emulator-<포트>가 아니어서 빠진다.
# AVD 이름은 콘솔 포트로 묻는 `adb -s <serial> emu avd name`의 첫 줄이다. 답이 없으면 $null.
function Get-Emulators([string]$Adb) {
    $list = @()
    foreach ($m in @(& $Adb devices 2>$null | Select-String '^(emulator-\d+)\s+(\S+)')) {
        $serial = $m.Matches[0].Groups[1].Value
        $name = @(& $Adb -s $serial emu avd name 2>$null | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -ne 'OK' }) | Select-Object -First 1
        $list += [pscustomobject]@{ Serial = $serial; State = $m.Matches[0].Groups[2].Value; Avd = $name }
    }
    return $list
}

function Test-UnderSdk($Process, [string]$Sdk) {
    $prefix = (Join-Path $Sdk 'emulator').TrimEnd('\') + '\'
    return [bool]($Process.ExecutablePath -and $Process.ExecutablePath.StartsWith($prefix, [System.StringComparison]::OrdinalIgnoreCase))
}

# serial(emulator-<포트>)의 콘솔 포트를 열고 있는 에뮬레이터 프로세스와, 그 부모 emulator.exe의 PID.
# 이 SDK의 emulator 폴더 아래 실행 파일만 고른다. 이름만 같은 다른 프로그램은 고르지 않는다.
function Get-EmulatorPids([string]$Serial, [string]$Sdk) {
    $port = [int]($Serial -replace '^emulator-', '')
    $pids = @()
    $owners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
    foreach ($owner in $owners) {
        $p = Get-CimInstance Win32_Process -Filter "ProcessId = $owner" -ErrorAction SilentlyContinue
        if (-not $p -or -not (Test-UnderSdk $p $Sdk)) { continue }
        $pids += [int]$p.ProcessId
        $parent = Get-CimInstance Win32_Process -Filter "ProcessId = $($p.ParentProcessId)" -ErrorAction SilentlyContinue
        if ($parent -and $parent.Name -eq 'emulator.exe' -and (Test-UnderSdk $parent $Sdk)) { $pids += [int]$parent.ProcessId }
    }
    return $pids
}

# 이 SDK의 emulator.exe / qemu-system-*.exe 가운데 명령줄이 `-avd <AVD>`인 프로세스(아직 adb에 안 잡힌 부팅 초기 포함).
function Get-AvdProcesses([string]$Sdk, [string]$Avd) {
    $pattern = '(^|\s)-avd\s+"?' + [regex]::Escape($Avd) + '"?(\s|$)'
    return @(Get-CimInstance Win32_Process -Filter "Name = 'emulator.exe' OR Name LIKE 'qemu-system-%'" -ErrorAction SilentlyContinue |
        Where-Object { (Test-UnderSdk $_ $Sdk) -and $_.CommandLine -and $_.CommandLine -match $pattern })
}
