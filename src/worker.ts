// The plugin's worker: runs the emulator scripts and reads adb. Requests answer at once and the
// script result arrives later as `emulator.changed`, so a 3-minute boot never blocks the panel
// or hits the request timeout. The scripts run detached and start the emulator with
// Start-Process, so a worker restart does not take the emulator down.
//
// Each AVD has its own job: two AVDs can start or stop at once, but one AVD never runs two
// scripts (this worker's `busy` map, and the scripts' per-AVD lock files across workers).
//
// Everything that starts a process comes in through `WorkerDeps`, so tests run the handlers with fakes.
import type { OrcaWorkerApi } from 'orca/worker'
import {
  describe,
  FAILED_CODES,
  listAvds,
  readDevices,
  readJobs,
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
import type { AvdStatus, Busy, EmulatorDevice, EmulatorStatus, LastResult } from './protocol'

// start-emulator.ps1 waits about 3 minutes for boot; stop-emulator.ps1 about 45 seconds.
export const START_TIMEOUT_MS = 6 * 60_000
export const STOP_TIMEOUT_MS = 2 * 60_000

type Kind = 'start' | 'stop'

/** How long [기기 선택] waits for `settings.set` before it answers the panel anyway. */
export const SET_WAIT_MS = 3_000

/** `promise`'s value, or `'slow'` when it takes longer than `ms`; the timer never outlives it. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | 'slow'> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const slow = new Promise<'slow'>((resolve) => {
    timer = setTimeout(() => resolve('slow'), ms)
  })
  return Promise.race([promise, slow]).finally(() => clearTimeout(timer))
}

export type WorkerDeps = {
  sdkRoot(): string | null
  readDevices(sdk: string | null): Promise<{ devices: EmulatorDevice[]; error?: string }>
  listAvds(sdk: string | null): Promise<string[]>
  /** Scripts still running, from this worker or an earlier one (their lock files). */
  readJobs(): Job[]
  runScript(name: ScriptName, args: readonly string[], timeoutMs: number): Promise<RunResult>
  now(): number
}

export const realDeps: WorkerDeps = {
  sdkRoot: () => sdkRoot(),
  readDevices,
  listAvds,
  readJobs,
  runScript,
  now: () => Date.now()
}

const LABEL = { start: '켜기', stop: '끄기' } as const

/** The `avd` setting from Orca Settings; empty means the first AVD `emulator -list-avds` prints. */
async function readAvdSetting(orca: OrcaWorkerApi): Promise<string> {
  try {
    const value = await orca.settings.get('avd')
    return typeof value === 'string' ? value.trim() : ''
  } catch (error) {
    orca.log(`avd 설정을 읽지 못함: ${String((error as Error).message ?? error)}`)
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

type Seen = { devices: EmulatorDevice[]; error?: string; avd: string; avds: string[]; selected: string }

export function createWorker(deps: WorkerDeps = realDeps): (orca: OrcaWorkerApi) => void {
  return function activate(orca) {
    /** This worker's running scripts, by AVD. */
    const busy = new Map<string, Kind>()
    let last: LastResult | null = null
    let seq = 0
    /** `emulator -list-avds`, read when the panel opens and on [새로고침] only. */
    let avdList: string[] | null = null
    /**
     * The AVD this worker last saved with [기기 선택]. On Orca 1.4.x the worker's `settings.get` can
     * keep answering the value from before its own `settings.set` (the file already holds the new
     * one), so the worker trusts what it wrote until the setting turns into a third value: a change
     * someone made in Orca Settings.
     */
    let picked: string | null = null
    /** What `settings.get` answered just before the worker's own write. */
    let hostBefore = ''

    async function configuredAvd(): Promise<string> {
      return picked ?? (await readAvdSetting(orca))
    }

    async function look(refresh = false): Promise<Seen> {
      const sdk = deps.sdkRoot()
      const avd = await configuredAvd()
      const listing = refresh || avdList === null ? deps.listAvds(sdk) : Promise.resolve(avdList)
      const [{ devices, error }, avds] = await Promise.all([deps.readDevices(sdk), listing])
      avdList = avds
      return { devices, avd, avds, selected: avd || avds[0] || '', ...(error ? { error } : {}) }
    }

    /** The job of one AVD: this worker's, or a lock file's (a v0.3.0 lock holds every AVD). */
    function jobOf(name: string, jobs: readonly Job[]): Busy {
      return busy.get(name) ?? jobs.find((j) => j.avd === name || j.avd === null)?.kind ?? null
    }

    function avdStates(seen: Seen, jobs: readonly Job[]): AvdStatus[] {
      const names = [...seen.avds]
      if (seen.selected && !names.includes(seen.selected)) names.push(seen.selected)
      const jobsOf = names.map((name) => jobOf(name, jobs))
      return names.map((name, i) => {
        const othersStarting = jobsOf.some((kind, j) => j !== i && kind === 'start')
        let state = stateFor(seen.devices, name, othersStarting)
        if (jobsOf[i] === 'start' && state === 'off') state = 'booting'
        return { name, state, busy: jobsOf[i], listed: seen.avds.includes(name) }
      })
    }

    /** Stamped when it begins, so the panel can drop an answer that started before a newer one. */
    async function status(notice?: string, refresh = false): Promise<EmulatorStatus> {
      const at = deps.now()
      const n = ++seq
      const lastNow = last
      const jobs = deps.readJobs()
      const seen = await look(refresh)
      const avds = avdStates(seen, jobs)
      const mine = avds.find((a) => a.name === seen.selected)
      return {
        avds,
        selected: seen.selected,
        state: mine?.state ?? stateFor(seen.devices, ''),
        busy: mine?.busy ?? null,
        devices: seen.devices,
        last: lastNow,
        avd: seen.avd,
        at,
        seq: n,
        ...(notice ? { notice } : {}),
        ...(seen.error ? { error: seen.error } : {})
      }
    }

    async function complete(kind: Kind, avd: string, result: RunResult): Promise<void> {
      const { code, ...text } = resultText(result)
      last = { ...text, at: deps.now() }
      orca.log(`${kind} ${avd}: exit=${result.exitCode} code=${code} ${text.line}${result.stderr ? ` stderr=${result.stderr.trim()}` : ''}`)
      busy.delete(avd)
      orca.panels.post('emulator.changed', await status())
    }

    /** One button press for one AVD. Turned down (with a notice) while that AVD has a job or when there is nothing to do. */
    async function press(kind: Kind, requested: string | undefined): Promise<EmulatorStatus> {
      const seen = await look()
      const avd = requested?.trim() || seen.selected
      if (!avd) return status('켜거나 끌 AVD가 없음. Android Studio의 Device Manager에서 AVD를 만든 뒤 [새로고침]을 누르세요')
      if (!validAvdName(avd)) {
        last = { line: `AVD 이름이 올바르지 않음: ${avd} — 영문, 숫자, '.', '_', '-'만 쓰고 '-'로 시작하지 않아야 함`, ok: false, at: deps.now() }
        return status()
      }
      // From the check to `busy.set` nothing awaits, so two presses for one AVD run one script.
      const notice = refusal(kind, avd, seen)
      if (notice) return status(notice)
      busy.set(avd, kind)
      let running: Promise<RunResult>
      try {
        const script: ScriptName = kind === 'start' ? 'start-emulator.ps1' : 'stop-emulator.ps1'
        running = deps.runScript(script, scriptArgs(avd, deps.sdkRoot()), kind === 'start' ? START_TIMEOUT_MS : STOP_TIMEOUT_MS)
      } catch (error) {
        busy.delete(avd)
        throw error
      }
      void running
        .catch((error: unknown): RunResult => ({ exitCode: null, stdout: '', stderr: '', error: String(error) }))
        .then((result) => complete(kind, avd, result))
        .catch((error: unknown) => {
          busy.delete(avd)
          orca.log(`${kind} ${avd}: 결과 처리 실패: ${String(error)}`)
        })
      return status()
    }

    /** Why a press for `avd` is turned down now, or null when its script may run. Synchronous on purpose. */
    function refusal(kind: Kind, avd: string, seen: Seen): string | null {
      const own = busy.get(avd)
      if (own) return `${avd}: 이미 ${LABEL[own]} 진행 중이라 무시함`
      const jobs = deps.readJobs()
      const job = jobs.find((j) => j.avd === avd || j.avd === null)
      if (job) return `${avd}: 다른 ${LABEL[job.kind]} 작업이 진행 중이라 무시함`
      if (seen.avds.length > 0 && !seen.avds.includes(avd)) return `${avd}: AVD 목록에 없음. [새로고침]으로 목록을 다시 읽으세요`
      const othersStarting = [...busy].some(([name, k]) => name !== avd && k === 'start') || jobs.some((j) => j.avd !== avd && j.kind === 'start')
      const state = stateFor(seen.devices, avd, othersStarting)
      if (kind === 'start' && state !== 'off') return `${avd}: ${state === 'on' ? '이미 켜져 있음' : '이미 부팅 중'}`
      if (kind === 'stop' && state === 'off') return `${avd}: 켜져 있는 에뮬레이터가 없음`
      return null
    }

    /** Saves the pick in the `avd` setting, so it survives an Orca restart and shows in Settings. */
    async function select(requested: string | undefined): Promise<EmulatorStatus> {
      const avd = typeof requested === 'string' ? requested.trim() : ''
      if (!validAvdName(avd)) return status(`AVD 이름이 올바르지 않음: ${avd || '(비어 있음)'}`)
      const known = avdList ?? (await look()).avds
      if (known.length > 0 && !known.includes(avd)) return status(`${avd}: AVD 목록에 없음. [새로고침]으로 목록을 다시 읽으세요`)
      const before = picked
      hostBefore = await readAvdSetting(orca)
      picked = avd
      // Orca 1.4.x can write the setting and never answer the worker's `settings.set`; waiting for it
      // would leave the panel's request (and every button) hanging. Wait briefly, then answer anyway.
      const saving = orca.settings.set('avd', avd).then(
        () => null,
        (error: unknown) => error
      )
      const outcome = await within(saving, SET_WAIT_MS)
      if (outcome === 'slow') {
        orca.log(`avd 설정 저장이 ${SET_WAIT_MS / 1000}초 안에 답하지 않음: ${avd}로 쓰고 계속함`)
        void saving.then((error) => {
          if (error === null) return
          orca.log(`avd 설정 저장 실패: ${String((error as Error).message ?? error)}`)
          if (picked === avd) picked = before
        })
      } else if (outcome !== null) {
        picked = before
        return status(`선택을 저장하지 못함: ${String((outcome as Error).message ?? outcome)}`)
      }
      const next = await status()
      orca.log(`select ${avd}: 저장 ${outcome === null ? 'ok' : outcome}, 설정(이전)=${hostBefore || '(비어 있음)'}, 선택=${next.selected}`)
      // Every open panel shows the pick, not just the one that made it.
      orca.panels.post('emulator.changed', next)
      return next
    }

    orca.panels.handle('emulator.status', async (input) => {
      const refresh = input?.refresh === true
      const next = await status(undefined, refresh)
      if (refresh) orca.log(`status: 선택=${next.selected}, 설정=${next.avd || '(비어 있음)'}, 기억한 선택=${picked ?? '없음'}`)
      return next
    })
    orca.panels.handle('emulator.select', (input) => select(input?.avd))

    async function answer(kind: Kind, avd: string | undefined): Promise<EmulatorStatus> {
      const result = await press(kind, avd)
      orca.panels.post('emulator.changed', result)
      return result
    }

    orca.panels.handle('emulator.start', (input) => answer('start', input?.avd))
    orca.panels.handle('emulator.stop', (input) => answer('stop', input?.avd))

    // A change in Orca Settings (or another panel's pick) reaches every open panel without polling.
    orca.settings.onDidChange(({ key }) => {
      if (key !== 'avd') return
      void readAvdSetting(orca)
        .then((now) => {
          orca.log(`설정 변경 이벤트: 설정=${now || '(비어 있음)'}, 기억한 선택=${picked ?? '없음'}`)
          // A third value is someone else's change (Orca Settings): read the setting from now on.
          if (picked !== null && now !== picked && now !== hostBefore) picked = null
        })
        .then(() => status())
        .then((next) => orca.panels.post('emulator.changed', next))
        .catch((error: unknown) => orca.log(`설정 변경 반영 실패: ${String(error)}`))
    })
  }
}

export default createWorker()
