// The plugin's worker: runs the emulator scripts and reads adb. Requests answer at once and the
// script result arrives later as `emulator.changed`, so a 3-minute boot never blocks the panel
// or hits the request timeout. The scripts run detached and start the emulator with
// Start-Process, so a worker restart does not take the emulator down.
//
// Everything that starts a process comes in through `WorkerDeps`, so tests run the handlers with fakes.
import type { OrcaWorkerApi } from 'orca/worker'
import {
  describe,
  FAILED_CODES,
  listAvds,
  readDevices,
  readJob,
  resultLine,
  runScript,
  scriptArgs,
  sdkRoot,
  shorten,
  stateFor,
  validAvdName,
  type Job,
  type RunResult,
  type ScriptName
} from './emulator'
import type { Busy, EmulatorDevice, EmulatorStatus, LastResult } from './protocol'

// start-emulator.ps1 waits about 3 minutes for boot; stop-emulator.ps1 about 45 seconds.
export const START_TIMEOUT_MS = 6 * 60_000
export const STOP_TIMEOUT_MS = 2 * 60_000

export type WorkerDeps = {
  sdkRoot(): string | null
  readDevices(sdk: string | null): Promise<{ devices: EmulatorDevice[]; error?: string }>
  listAvds(sdk: string | null): Promise<string[]>
  /** A script still running from an earlier worker (its lock file), or null. */
  readJob(): Job | null
  runScript(name: ScriptName, args: readonly string[], timeoutMs: number): Promise<RunResult>
  now(): number
}

export const realDeps: WorkerDeps = {
  sdkRoot: () => sdkRoot(),
  readDevices,
  listAvds,
  readJob,
  runScript,
  now: () => Date.now()
}

const LABEL = { start: '켜기', stop: '끄기' } as const

/** The `avd` setting from Orca Settings; empty means the first AVD `emulator -list-avds` prints. */
async function configuredAvd(orca: OrcaWorkerApi): Promise<string> {
  try {
    const value = await orca.settings.get('avd')
    return typeof value === 'string' ? value.trim() : ''
  } catch {
    return ''
  }
}

/** What the panel shows for a finished script: the result line, a hint, and stderr when it failed. */
export function resultText(result: RunResult): LastResult & { code: string } {
  const { code, line } = resultLine(result.stdout)
  const failed = result.error !== undefined || FAILED_CODES.has(code)
  let text = describe(code, line)
  if (code === 'UNKNOWN' && result.exitCode !== null) text += ` (exit ${result.exitCode})`
  if (result.error) text += ` (${result.error})`
  const stderr = shorten(result.stderr)
  if (failed && stderr) text += ` — stderr: ${stderr}`
  return { code, line: text, ok: !failed, at: 0 }
}

export function createWorker(deps: WorkerDeps = realDeps): (orca: OrcaWorkerApi) => void {
  return function activate(orca) {
    let busy: Busy = null
    let last: LastResult | null = null
    let seq = 0

    /** adb's emulators, the setting and the AVD the buttons act on. */
    async function look(): Promise<{ devices: EmulatorDevice[]; error?: string; avd: string; target: string }> {
      const sdk = deps.sdkRoot()
      const avd = await configuredAvd(orca)
      const [{ devices, error }, avds] = await Promise.all([deps.readDevices(sdk), avd ? Promise.resolve([]) : deps.listAvds(sdk)])
      return { devices, avd, target: avd || avds[0] || '', ...(error ? { error } : {}) }
    }

    /** Stamped when it begins, so the panel can drop an answer that started before a newer one. */
    async function status(notice?: string): Promise<EmulatorStatus> {
      const at = deps.now()
      const n = ++seq
      const ownBusy = busy
      const lastNow = last
      const job = ownBusy ? null : deps.readJob()
      const seen = await look()
      const nowBusy: Busy = ownBusy ?? job?.kind ?? null
      let state = stateFor(seen.devices, seen.target)
      if (nowBusy === 'start' && state === 'off') state = 'booting'
      return {
        state,
        devices: seen.devices,
        busy: nowBusy,
        last: lastNow,
        avd: seen.avd,
        target: seen.target,
        at,
        seq: n,
        ...(notice ? { notice } : {}),
        ...(seen.error ? { error: seen.error } : {})
      }
    }

    async function complete(kind: 'start' | 'stop', result: RunResult): Promise<void> {
      const { code, ...text } = resultText(result)
      last = { ...text, at: deps.now() }
      orca.log(`${kind}: exit=${result.exitCode} code=${code} ${text.line}${result.stderr ? ` stderr=${result.stderr.trim()}` : ''}`)
      busy = null
      orca.panels.post('emulator.changed', await status())
    }

    /** One button press. Turned down (with a notice) while a job runs or when there is nothing to do. */
    async function press(kind: 'start' | 'stop'): Promise<EmulatorStatus> {
      if (busy) return status(`이미 ${LABEL[busy]} 진행 중이라 무시함`)
      // Taken before the first await, so two panels pressing at once run one script.
      busy = kind
      let launched = false
      try {
        const job = deps.readJob()
        if (job) {
          busy = null
          return await status(`다른 ${LABEL[job.kind]} 작업이 진행 중이라 무시함`)
        }
        const seen = await look()
        if (seen.avd && !validAvdName(seen.avd)) {
          busy = null
          last = { line: `AVD 이름이 올바르지 않음: ${seen.avd} — 영문, 숫자, '.', '_', '-'만 쓰고 '-'로 시작하지 않아야 함`, ok: false, at: deps.now() }
          return await status()
        }
        const state = stateFor(seen.devices, seen.target)
        if (kind === 'start' && state !== 'off') {
          busy = null
          return await status(state === 'on' ? '이미 켜져 있음' : '이미 부팅 중')
        }
        if (kind === 'stop' && state === 'off') {
          busy = null
          return await status('켜져 있는 대상 에뮬레이터가 없음')
        }
        const script: ScriptName = kind === 'start' ? 'start-emulator.ps1' : 'stop-emulator.ps1'
        const running = deps.runScript(script, scriptArgs(seen.avd, deps.sdkRoot()), kind === 'start' ? START_TIMEOUT_MS : STOP_TIMEOUT_MS)
        launched = true
        void running
          .catch((error: unknown): RunResult => ({ exitCode: null, stdout: '', stderr: '', error: String(error) }))
          .then((result) => complete(kind, result))
          .catch((error: unknown) => {
            busy = null
            orca.log(`${kind}: 결과 처리 실패: ${String(error)}`)
          })
        return await status()
      } finally {
        if (!launched && busy === kind) busy = null
      }
    }

    orca.panels.handle('emulator.status', () => status())

    async function answer(kind: 'start' | 'stop'): Promise<EmulatorStatus> {
      const result = await press(kind)
      orca.panels.post('emulator.changed', result)
      return result
    }

    orca.panels.handle('emulator.start', () => answer('start'))
    orca.panels.handle('emulator.stop', () => answer('stop'))
  }
}

export default createWorker()
