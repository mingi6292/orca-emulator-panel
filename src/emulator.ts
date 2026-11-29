// Pure parsing plus the one place that starts processes. The worker imports it; tests use the
// parsers directly.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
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
 * The first that exists wins; when none exists, the first that is set (so the error names it).
 */
export function sdkRoot(env: Env = process.env, exists: (path: string) => boolean = existsSync): string | null {
  const candidates = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Android', 'Sdk') : undefined]
    .map((c) => c?.trim())
    .filter((c): c is string => Boolean(c))
  return candidates.find((c) => exists(c)) ?? candidates[0] ?? null
}

export function adbPath(sdk: string | null = sdkRoot()): string | null {
  return sdk ? join(sdk, 'platform-tools', 'adb.exe') : null
}

/** The `emulator-*` lines of `adb devices`; real devices are left out on purpose. */
export function parseDevices(text: string): EmulatorDevice[] {
  const out: EmulatorDevice[] = []
  for (const raw of text.split(/\r?\n/)) {
    const match = /^(emulator-\d+)\s+(\S+)/.exec(raw.trim())
    if (match) out.push({ serial: match[1], state: match[2] })
  }
  return out
}

/** `device` is on; any other emulator line (offline, authorizing) is still booting. */
export function stateOf(devices: readonly EmulatorDevice[]): EmulatorState {
  if (devices.length === 0) return 'off'
  return devices.some((d) => d.state === 'device') ? 'on' : 'booting'
}

const KNOWN = [
  'BOOTED',
  'ALREADY_RUNNING',
  'STARTED_NOT_BOOTED',
  'STOPPED_FORCED',
  'STOPPED',
  'NOT_RUNNING',
  'NO_SDK',
  'NO_AVD',
  'AVD_NOT_FOUND'
]

/** Result codes that mean the button did not do what it says. */
export const FAILED_CODES: ReadonlySet<string> = new Set(['UNKNOWN', 'STARTED_NOT_BOOTED', 'NO_SDK', 'NO_AVD', 'AVD_NOT_FOUND'])

/** The script's result line (`BOOTED: Pixel_8`, `NOT_RUNNING`, ...), or the last line it printed. */
export function resultLine(stdout: string): { code: string; line: string } {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    const code = KNOWN.find((k) => lines[i] === k || lines[i].startsWith(`${k}:`))
    if (code) return { code, line: lines[i] }
  }
  return { code: 'UNKNOWN', line: lines.at(-1) ?? '(출력 없음)' }
}

const HINTS: Record<string, string> = {
  STARTED_NOT_BOOTED: '3분 안에 부팅 완료를 확인하지 못함',
  NO_SDK: 'Android SDK를 찾지 못함. ANDROID_HOME을 설정하거나 Android Studio로 SDK를 설치하세요',
  NO_AVD: 'AVD가 없음. Android Studio의 Device Manager에서 AVD를 만드세요',
  AVD_NOT_FOUND: 'Orca Settings → Plugins → 에뮬레이터의 AVD 이름을 확인하세요'
}

/** The result line plus a Korean hint for failures; the scripts print ASCII only. */
export function describe(code: string, line: string): string {
  const hint = HINTS[code]
  return hint ? `${line} — ${hint}` : line
}

/** Arguments for start-emulator.ps1. An empty AVD lets the script take the first of `-list-avds`. */
export function startArgs(avd: unknown, sdk: string | null): string[] {
  const args: string[] = []
  const name = typeof avd === 'string' ? avd.trim() : ''
  if (name) args.push('-Avd', name)
  if (sdk) args.push('-Sdk', sdk)
  return args
}

export type RunResult = { exitCode: number | null; stdout: string; stderr: string; error?: string }

/**
 * Runs a process detached from the worker (its own process group, no console window) and
 * collects its output without blocking. Resolves on exit: a server the child starts (adb's
 * daemon) can inherit the pipes and keep them open, so waiting for `close` could hang.
 */
export function run(command: string, args: readonly string[], timeoutMs: number, env?: Env): Promise<RunResult> {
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
      child = spawn(command, args, { detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...(env ? { env } : {}) })
    } catch (error) {
      resolve({ exitCode: null, stdout, stderr, error: String(error) })
      return
    }
    child.stdout?.on('data', (chunk) => (stdout += chunk.toString('utf8')))
    child.stderr?.on('data', (chunk) => (stderr += chunk.toString('utf8')))
    child.on('error', (error) => finish({ exitCode: null, error: error.message }))
    child.on('exit', (code) => finish({ exitCode: code }))
    const timer = setTimeout(() => finish({ exitCode: null, error: `시간 초과 (${Math.round(timeoutMs / 1000)}초)` }), timeoutMs)
  })
}

// Windows PowerShell 5.1 started with DETACHED_PROCESS (Node's `detached`) has no console and
// exits 0 at once without running the script. So a detached Node relay starts it instead: the
// relay is its own process group, and the PowerShell it starts gets its own hidden console.
const RELAY = [
  "const [cmd, ...args] = process.argv.slice(1)",
  "const c = require('child_process').spawn(cmd, args, { windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] })",
  "c.on('error', (e) => { console.error(String(e)); process.exit(1) })",
  "c.on('exit', (code) => process.exit(code ?? 1))"
].join(';')

export function runScript(name: ScriptName, scriptArgs: readonly string[], timeoutMs: number): Promise<RunResult> {
  const path = scriptPath(name)
  if (!existsSync(path)) return Promise.resolve({ exitCode: null, stdout: '', stderr: '', error: `스크립트가 없음: ${path}` })
  const ps = ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path, ...scriptArgs]
  // The worker may run inside Orca's own executable; ELECTRON_RUN_AS_NODE makes it plain Node.
  return run(process.execPath, ['-e', RELAY, ...ps], timeoutMs, { ...process.env, ELECTRON_RUN_AS_NODE: '1' })
}

export async function readDevices(adb: string | null = adbPath()): Promise<{ devices: EmulatorDevice[]; error?: string }> {
  if (!adb) return { devices: [], error: 'Android SDK를 찾지 못함: ANDROID_HOME, ANDROID_SDK_ROOT, LOCALAPPDATA가 모두 비어 있음' }
  if (!existsSync(adb)) return { devices: [], error: `adb를 찾지 못함: ${adb} (ANDROID_HOME을 확인하세요)` }
  const result = await run(adb, ['devices'], 15_000)
  if (result.error) return { devices: [], error: `adb devices 실패: ${result.error}` }
  return { devices: parseDevices(result.stdout) }
}
