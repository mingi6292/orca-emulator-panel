// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.

export type EmulatorState = 'on' | 'off' | 'booting'
/** An `emulator-*` line of `adb devices`; `avd` is what `adb -s <serial> emu avd name` answered, or null. */
export type EmulatorDevice = { serial: string; state: string; avd: string | null }
export type Busy = 'start' | 'stop' | null
export type LastResult = { line: string; ok: boolean; at: number }

export type EmulatorStatus = {
  /** The state of the target AVD's emulator (other emulators do not count). */
  state: EmulatorState
  /** Every emulator adb sees; real devices are never listed. */
  devices: EmulatorDevice[]
  /** A start or stop script running now (this worker's, or one a previous worker left running). */
  busy: Busy
  /** The last script result this worker saw. */
  last: LastResult | null
  /** The `avd` setting; empty means the first AVD of `emulator -list-avds`. */
  avd: string
  /** The AVD the buttons act on: the setting, or the first of `emulator -list-avds`; empty when unknown. */
  target: string
  /** Why a button press was turned down (already running, already booting, a job in progress). */
  notice?: string
  error?: string
  /** When the worker began reading this status, and a counter that breaks ties: the panel keeps the newest. */
  at: number
  seq: number
}

declare module 'orca' {
  interface PluginRequests {
    /** Reads `adb devices` now. */
    'emulator.status': { output: EmulatorStatus }
    /** Starts scripts/start-emulator.ps1 (with the `avd` setting) in the background and answers at once; `emulator.changed` follows. */
    'emulator.start': { output: EmulatorStatus }
    /** Starts scripts/stop-emulator.ps1 in the background and answers at once; `emulator.changed` follows. */
    'emulator.stop': { output: EmulatorStatus }
  }
  interface PluginPanelEvents {
    /** Posted when a script starts and when it finishes. */
    'emulator.changed': EmulatorStatus
  }
}
