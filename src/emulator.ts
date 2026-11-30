// Pure parsing plus the one place that starts processes. The worker imports it; tests use the
// parsers directly and give the worker fakes instead of the process functions.
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { EmulatorDevice, EmulatorState } from './protocol'

export type ScriptName = 'start-emulator.ps1' | 'stop-emulator.ps1'

/** A script shipped in this plugin's `scripts/` folder, next to `src/` wherever Orca installed it. */
export function scriptPath(name: ScriptName): string {
  return fileURLToPath(new URL(`../scripts/${name}`, import.meta.url))
}

type Env = Record<string, string | undefined>

/**
 * The Android SDK folder: `ANDROID_HOME`, then `ANDROID_SDK_ROOT`, then `%LOCALAPPDATA%\Android\Sdk`.
 * The first that holds `platform-tools\adb.exe` wins (a stale folder without adb is skipped); when
 * none does, the first that is set, so the error names it.
 */
export function sdkRoot(env: Env = process.env, exists: (path: string) => boolean = existsSync): string | null {
  const candidates = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Android', 'Sdk') : undefined]
    .map((c) => c?.trim())
    .filter((c): c is string => Boolean(c))
  return candidates.find((c) => exists(join(c, 'platform-tools', 'adb.exe'))) ?? candidates[0] ?? null
}

export function adbPath(sdk: string | null): string | null {
  return sdk ? join(sdk, 'platform-tools', 'adb.exe') : null
}

export function emulatorPath(sdk: string | null): string | null {
  return sdk ? join(sdk, 'emulator', 'emulator.exe') : null
}

/** The `emulator-*` lines of `adb devices`; real devices (USB serials, wireless `IP:port` or mDNS names) are left out on purpose. */
export function parseDevices(text: string): EmulatorDevice[] {
  const out: EmulatorDevice[] = []
  for (const raw of text.split(/\r?\n/)) {
    const match = /^(emulator-\d+)\s+(\S+)/.exec(raw.trim())
    if (match) out.push({ serial: match[1], state: match[2], avd: null })
  }
  return out
}

/** The AVD name from `adb -s <serial> emu avd name` (`Pixel_8\r\nOK`), or null. */
export function parseAvdName(text: string): string | null {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && l !== 'OK' && !l.startsWith('KO'))
  return line ?? null
}

/** The names `emulator -list-avds` prints, without its INFO/WARNING/ERROR lines. */
export function parseAvdList(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !/^(INFO|WARNING|ERROR)\b/.test(l))
}

/**
 * The target AVD's state. `device` is on; any other line of that AVD (offline, authorizing) is
 * still booting. An emulator whose name adb could not tell yet and is not ready counts as booting,
 * so [켜기] stays closed until it is known, unless `explained`: another AVD is being started and
 * that emulator is most likely it. Other AVDs do not count. Without a target, every emulator counts.
 */
export function stateFor(devices: readonly EmulatorDevice[], target: string, explained = false): EmulatorState {
  const mine = target ? devices.filter((d) => d.avd === target) : devices
  if (mine.some((d) => d.state === 'device')) return 'on'
  if (mine.length > 0) return 'booting'
  if (!explained && devices.some((d) => d.avd === null && d.state !== 'device')) return 'booting'
  return 'off'
}

/** AVD names are letters, digits, `.`, `_` and `-`, and never start with `-` (it would read as a script parameter). */
export function validAvdName(name: string): boolean {
  return /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(name)
}

const KNOWN = [
  'BOOTED',
  'ALREADY_RUNNING',
  'ALREADY_BOOTING',
  'STARTED_NOT_BOOTED',
  'START_FAILED',
  'EMULATOR_EXITED',
  'STOPPED_FORCED',
  'STOPPED',
  'STOP_FAILED',
  'NOT_RUNNING',
  'NO_SDK',
  'NO_AVD',
  'AVD_NOT_FOUND',
  'BUSY'
]

/** Result codes that mean the button did not do what it says. */
export const FAILED_CODES: ReadonlySet<string> = new Set([
  'UNKNOWN',
  'STARTED_NOT_BOOTED',
  'START_FAILED',
  'EMULATOR_EXITED',
  'STOP_FAILED',
  'NO_SDK',
  'NO_AVD',
  'AVD_NOT_FOUND',
  'BUSY'
])

function lines(text: string): string[] {
  return text
    .replace(/\uFEFF/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
}

/** The script's result line (`BOOTED: Pixel_8 (emulator-5554)`, `NOT_RUNNING: Pixel_8`, ...), or the last line it printed. */
export function resultLine(stdout: string): { code: string; line: string } {
  const all = lines(stdout)
  for (let i = all.length - 1; i >= 0; i--) {
    const code = KNOWN.find((k) => all[i] === k || all[i].startsWith(`${k}:`))
    if (code) return { code, line: all[i] }
  }
  return { code: 'UNKNOWN', line: all.at(-1) ?? '(출력 없음)' }
}

/** The PID start-emulator.ps1 prints right after Start-Process (`EMULATOR_PID: 1234`). */
export function emulatorPid(stdout: string): number | null {
  const match = /^EMULATOR_PID:\s*(\d+)/m.exec(stdout.replace(/\r/g, ''))
  return match ? Number(match[1]) : null
}

/** The first lines of stderr in one line, cut to `max` characters, for the panel. */
export function shorten(text: string, max = 300): string {
  const one = lines(text).join(' | ')
  return one.length > max ? `${one.slice(0, max - 1)}…` : one
}

const HINTS: Record<string, string> = {
  STARTED_NOT_BOOTED: '약 3분 안에 부팅 완료를 확인하지 못함',
  START_FAILED: 'emulator.exe를 실행하지 못함',
  EMULATOR_EXITED: '에뮬레이터가 곧바로 끝남. 하이퍼바이저(WHPX/AEHD) 설정이나, 다른 곳에서 같은 AVD를 쓰고 있는지 확인하세요',
  STOP_FAILED: '에뮬레이터가 꺼지지 않음',
  NO_SDK: 'Android SDK를 찾지 못함. ANDROID_HOME을 설정하거나 Android Studio로 SDK를 설치하세요',
  NO_AVD: 'AVD가 없음. Android Studio의 Device Manager에서 AVD를 만드세요',
  AVD_NOT_FOUND: 'AVD 목록에 없음. 패널의 [새로고침]으로 목록을 다시 읽거나 Orca Settings → Plugins → 에뮬레이터의 AVD 이름을 확인하세요',
  BUSY: '같은 AVD의 다른 켜기/끄기 작업이 진행 중'
}

/** The result line plus a Korean hint for failures. */
export function describe(code: string, line: string): string {
  const hint = HINTS[code]
  return hint ? `${line} — ${hint}` : line
}

/** Arguments for both scripts. An empty AVD lets the script take the first of `-list-avds`. */
export function scriptArgs(avd: unknown, sdk: string | null): string[] {
  const args: string[] = []
  const name = typeof avd === 'string' ? avd.trim() : ''
  if (name) args.push('-Avd', name)
  if (sdk) args.push('-Sdk', sdk)
  return args
}

export type RunResult = { exitCode: number | null; stdout: string; stderr: string; error?: string }
export type RunOptions = { env?: Env; onTimeout?: (pid: number, stdout: string) => void }

/**
 * Runs a process detached from the worker (its own process group, no console window) and
 * collects its output without blocking. Resolves on exit: a server the child starts (adb's
 * daemon) can inherit the pipes and keep them open, so waiting for `close` could hang.
 * On a timeout it hands the PID to `onTimeout` (by default [killTree], which spares emulators).
 */
export function run(command: string, args: readonly string[], timeoutMs: number, options: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let done = false
    const finish = (result: Omit<RunResult, 'stdout' | 'stderr'>) => {
      if (done) return
      done = true
      clearTimeout(timer)
      // Give the pipes a moment to drain what was written before the exit.
      setTimeout(() => resolve({ ...result, stdout, stderr }), 150)
    }
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(command, args, { detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...(options.env ? { env: options.env } : {}) })
    } catch (error) {
      resolve({ exitCode: null, stdout, stderr, error: String(error) })
      return
    }
    child.stdout?.on('data', (chunk) => (stdout += chunk.toString('utf8')))
    child.stderr?.on('data', (chunk) => (stderr += chunk.toString('utf8')))
    child.on('error', (error) => finish({ exitCode: null, error: error.message }))
    child.on('exit', (code) => finish({ exitCode: code }))
    const timer = setTimeout(() => {
      if (child.pid !== undefined) {
        const keep = emulatorPid(stdout)
        try {
          ;(options.onTimeout ?? ((pid: number) => void killTree(pid, keep === null ? [] : [keep])))(child.pid, stdout)
        } catch {
          // Cleanup is best effort; the timeout result still goes out.
        }
      }
      finish({ exitCode: null, error: `시간 초과 (${Math.round(timeoutMs / 1000)}초)` })
    }, timeoutMs)
  })
}

export type ProcessRow = { pid: number; parent: number; name: string; commandLine: string }

/** Rows of `Get-CimInstance Win32_Process | ConvertTo-Json` (one object or an array). */
export function parseProcesses(json: string): ProcessRow[] {
  let data: unknown
  try {
    data = JSON.parse(json.replace(/\uFEFF/g, '').trim() || '[]')
  } catch {
    return []
  }
  const rows = Array.isArray(data) ? data : [data]
  return rows
    .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null)
    .map((r) => ({
      pid: Number(r.ProcessId),
      parent: Number(r.ParentProcessId),
      name: String(r.Name ?? ''),
      commandLine: String(r.CommandLine ?? '')
    }))
    .filter((r) => Number.isInteger(r.pid))
}

/** Processes a cleanup must never end: the emulator (and its qemu), and the adb server other tools share. */
function spared(row: ProcessRow, keep: ReadonlySet<number>): boolean {
  if (keep.has(row.pid)) return true
  if (/^(emulator|qemu-system)/i.test(row.name)) return true
  return /^adb(\.exe)?$/i.test(row.name) && /fork-server/i.test(row.commandLine)
}

/** `root` and its descendants, leaving out whole subtrees of spared processes (the emulator, the adb server). */
export function pidsToKill(rows: readonly ProcessRow[], root: number, keep: readonly number[] = []): number[] {
  const keepSet = new Set(keep)
  const children = new Map<number, ProcessRow[]>()
  for (const row of rows) {
    if (row.pid === row.parent) continue
    children.set(row.parent, [...(children.get(row.parent) ?? []), row])
  }
  const out: number[] = []
  const seen = new Set<number>()
  const visit = (pid: number) => {
    if (seen.has(pid)) return
    seen.add(pid)
    out.push(pid)
    for (const child of children.get(pid) ?? []) if (!spared(child, keepSet)) visit(child.pid)
  }
  const rootRow = rows.find((r) => r.pid === root)
  if (!rootRow || !spared(rootRow, keepSet)) visit(root)
  return out
}

function system32(name: string): string {
  return join(process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows', 'System32', name)
}

export function powershellPath(): string {
  return join(system32('WindowsPowerShell'), 'v1.0', 'powershell.exe')
}

const PROCESS_LIST = 'ConvertTo-Json -Compress -InputObject @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine)'

/**
 * Ends a timed-out relay and what it started (PowerShell, adb clients), but not the emulator
 * (`keep`, and anything named emulator / qemu-system) nor the shared adb server.
 */
export async function killTree(root: number, keep: readonly number[] = []): Promise<void> {
  const list = await run(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', PROCESS_LIST], 30_000, { onTimeout: () => undefined })
  const pids = pidsToKill(parseProcesses(list.stdout), root, keep)
  if (pids.length === 0) return
  await run(system32('taskkill.exe'), ['/F', ...pids.flatMap((pid) => ['/PID', String(pid)])], 15_000, { onTimeout: () => undefined })
}

// Windows PowerShell 5.1 started with DETACHED_PROCESS (Node's `detached`) has no console and
// exits 0 at once without running the script. So a detached Node relay starts it instead: the
// relay is its own process group, and the PowerShell it starts gets its own hidden console.
const RELAY = [
  'const [cmd, ...args] = process.argv.slice(1)',
  "const c = require('child_process').spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] })",
  'c.on(\'error\', (e) => { console.error(String(e)); process.exit(1) })',
  "c.on('exit', (code) => process.exit(code ?? 1))"
].join(';')

export function runScript(name: ScriptName, args: readonly string[], timeoutMs: number): Promise<RunResult> {
  const path = scriptPath(name)
  if (!existsSync(path)) return Promise.resolve({ exitCode: null, stdout: '', stderr: '', error: `스크립트가 없음: ${path}` })
  const ps = [powershellPath(), '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path, ...args]
  // The worker may run inside Orca's own executable; ELECTRON_RUN_AS_NODE makes it plain Node.
  return run(process.execPath, ['-e', RELAY, ...ps], timeoutMs, { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } })
}

/** Every emulator adb sees, with the AVD name each one reports. */
export async function readDevices(sdk: string | null): Promise<{ devices: EmulatorDevice[]; error?: string }> {
  const adb = adbPath(sdk)
  if (!adb) return { devices: [], error: 'Android SDK를 찾지 못함: ANDROID_HOME, ANDROID_SDK_ROOT, LOCALAPPDATA가 모두 비어 있음' }
  if (!existsSync(adb)) return { devices: [], error: `adb를 찾지 못함: ${adb} (ANDROID_HOME을 확인하세요)` }
  const result = await run(adb, ['devices'], 15_000)
  if (result.error) return { devices: [], error: `adb devices 실패: ${result.error}` }
  const devices = parseDevices(result.stdout)
  await Promise.all(
    devices.map(async (d) => {
      const name = await run(adb, ['-s', d.serial, 'emu', 'avd', 'name'], 10_000)
      d.avd = name.error ? null : parseAvdName(name.stdout)
    })
  )
  return { devices }
}

/** `emulator -list-avds`; empty when the emulator is missing or prints nothing. */
export async function listAvds(sdk: string | null): Promise<string[]> {
  const emulator = emulatorPath(sdk)
  if (!emulator || !existsSync(emulator)) return []
  const result = await run(emulator, ['-list-avds'], 15_000)
  return result.error ? [] : parseAvdList(result.stdout)
}

/** A script's lock: `avd` is the AVD it holds; null for a v0.3.0 lock (`job.json`), which holds every AVD. */
export type Job = { kind: 'start' | 'stop'; pid: number; avd: string | null }

/** The folder of the locks the scripts hold while they run (`%TEMP%\orca-emulator-panel`): `job-<AVD>.json`, one per AVD. */
export function jobDir(env: Env = process.env): string | null {
  const temp = env.TEMP ?? env.TMP
  return temp ? join(temp, 'orca-emulator-panel') : null
}

/** The AVD a lock file holds: `job-Pixel_8.json` → `Pixel_8`, the v0.3.0 `job.json` → null (every AVD), anything else → undefined. */
export function jobAvd(file: string): string | null | undefined {
  if (file.toLowerCase() === 'job.json') return null
  const match = /^job-(.+)\.json$/i.exec(file)
  return match && validAvdName(match[1]) ? match[1] : undefined
}

export function parseJob(text: string, avd: string | null = null): Job | null {
  try {
    const data = JSON.parse(text.replace(/﻿/g, '')) as { kind?: unknown; pid?: unknown; avd?: unknown }
    if ((data.kind === 'start' || data.kind === 'stop') && Number.isInteger(data.pid)) {
      return { kind: data.kind, pid: Number(data.pid), avd: typeof data.avd === 'string' && data.avd ? data.avd : avd }
    }
  } catch {
    // A half-written or foreign file is no job.
  }
  return null
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as { code?: string }).code === 'EPERM'
  }
}

/** Start and stop scripts still running, even ones a previous worker started; empty when none. */
export function readJobs(): Job[] {
  const dir = jobDir()
  if (!dir || !existsSync(dir)) return []
  let files: string[]
  try {
    files = readdirSync(dir)
  } catch {
    return []
  }
  const jobs: Job[] = []
  for (const file of files) {
    const avd = jobAvd(file)
    if (avd === undefined) continue
    try {
      const job = parseJob(readFileSync(join(dir, file), 'utf8'), avd)
      if (job && alive(job.pid)) jobs.push(job)
    } catch {
      // A lock removed while it was read is no job.
    }
  }
  return jobs
}
