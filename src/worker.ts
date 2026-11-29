// The plugin's worker: runs the emulator scripts and reads adb. Requests answer at once and the
// script result arrives later as `emulator.changed`, so a 3-minute boot never blocks the panel
// or hits the request timeout. The scripts run detached and start the emulator with
// Start-Process, so a worker restart does not take the emulator down.
import type { OrcaWorkerApi } from 'orca/worker'
import { adbPath, describe, FAILED_CODES, readDevices, resultLine, runScript, sdkRoot, startArgs, stateOf } from './emulator'
import type { Busy, EmulatorStatus, LastResult } from './protocol'

// start-emulator.ps1 waits up to ~3 minutes for boot; stop-emulator.ps1 about 35 seconds.
const START_TIMEOUT_MS = 6 * 60_000
const STOP_TIMEOUT_MS = 2 * 60_000

/** The `avd` setting from Orca Settings; empty means the first AVD `emulator -list-avds` prints. */
async function configuredAvd(orca: OrcaWorkerApi): Promise<string> {
  try {
    const value = await orca.settings.get('avd')
    return typeof value === 'string' ? value.trim() : ''
  } catch {
    return ''
  }
}

export default function activate(orca: OrcaWorkerApi): void {
  let busy: Busy = null
  let last: LastResult | null = null

  async function status(): Promise<EmulatorStatus> {
    const sdk = sdkRoot()
    const [{ devices, error }, avd] = await Promise.all([readDevices(adbPath(sdk)), configuredAvd(orca)])
    const state = busy === 'start' && stateOf(devices) !== 'on' ? 'booting' : stateOf(devices)
    return { state, devices, busy, last, avd, ...(error ? { error } : {}) }
  }

  async function begin(kind: 'start' | 'stop'): Promise<void> {
    busy = kind
    const sdk = sdkRoot()
    const args = kind === 'start' ? startArgs(await configuredAvd(orca), sdk) : sdk ? ['-Sdk', sdk] : []
    const script = kind === 'start' ? 'start-emulator.ps1' : 'stop-emulator.ps1'
    void runScript(script, args, kind === 'start' ? START_TIMEOUT_MS : STOP_TIMEOUT_MS).then(async (result) => {
      const { code, line } = resultLine(result.stdout)
      const failed = result.error !== undefined || FAILED_CODES.has(code)
      const text = result.error ? `${line} (${result.error})` : describe(code, line)
      last = { line: text, ok: !failed, at: Date.now() }
      orca.log(`${kind}: exit=${result.exitCode} ${text}${result.stderr ? ` stderr=${result.stderr.trim()}` : ''}`)
      busy = null
      orca.panels.post('emulator.changed', await status())
    })
  }

  orca.panels.handle('emulator.status', () => status())

  orca.panels.handle('emulator.start', async () => {
    if (!busy) await begin('start')
    const answer = await status()
    orca.panels.post('emulator.changed', answer)
    return answer
  })

  orca.panels.handle('emulator.stop', async () => {
    if (!busy) await begin('stop')
    const answer = await status()
    orca.panels.post('emulator.changed', answer)
    return answer
  })
}
