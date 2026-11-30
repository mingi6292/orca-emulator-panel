// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.

export type EmulatorState = 'on' | 'off' | 'booting'
/** An `emulator-*` line of `adb devices`; `avd` is what `adb -s <serial> emu avd name` answered, or null. */
export type EmulatorDevice = { serial: string; state: string; avd: string | null }
export type Busy = 'start' | 'stop' | null
export type LastResult = { line: string; ok: boolean; at: number }

/** One AVD the panel can pick, with its own state and its own job. */
export type AvdStatus = {
  name: string
  state: EmulatorState
  /** A start or stop script running now for this AVD (this worker's, or one a previous worker left running). */
  busy: Busy
  /** False for a setting that `emulator -list-avds` did not print. */
  listed: boolean
}

export type EmulatorStatus = {
  /** Every AVD of `emulator -list-avds` (read when the panel opens and on [새로고침]), plus the setting when it is not among them. */
  avds: AvdStatus[]
  /** The AVD the buttons act on: the `avd` setting, or the first of `emulator -list-avds`; empty when unknown. */
  selected: string
  /** The selected AVD's state and job, the same as its entry in `avds`. */
  state: EmulatorState
  busy: Busy
  /** Every emulator adb sees; real devices are never listed. */
  devices: EmulatorDevice[]
  /** The last script result this worker saw (any AVD). */
  last: LastResult | null
  /** The `avd` setting as stored; empty means the first AVD of `emulator -list-avds`. */
  avd: string
  /** Why a button press was turned down (already running, already booting, a job in progress). */
  notice?: string
  error?: string
  /** When the worker began reading this status, and a counter that breaks ties: the panel keeps the newest. */
  at: number
  seq: number
}

declare module 'orca' {
  interface PluginRequests {
    /** Reads `adb devices` now; `refresh` also reads `emulator -list-avds` again. */
    'emulator.status': { input: { refresh?: boolean } | undefined; output: EmulatorStatus }
    /** Saves the AVD in the `avd` setting. */
    'emulator.select': { input: { avd: string }; output: EmulatorStatus }
    /** Starts scripts/start-emulator.ps1 for `avd` (default: the selected one) in the background and answers at once; `emulator.changed` follows. */
    'emulator.start': { input: { avd?: string } | undefined; output: EmulatorStatus }
    /** Starts scripts/stop-emulator.ps1 for `avd` (default: the selected one) in the background and answers at once; `emulator.changed` follows. */
    'emulator.stop': { input: { avd?: string } | undefined; output: EmulatorStatus }
  }
  interface PluginPanelEvents {
    /** Posted when a script starts and finishes, and when the `avd` setting changes. */
    'emulator.changed': EmulatorStatus
  }
}
