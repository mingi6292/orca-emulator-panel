// The panel <-> worker contract, declared once: src/panel.tsx and src/worker.ts both read it.

export type EmulatorState = 'on' | 'off' | 'booting'
export type EmulatorDevice = { serial: string; state: string }
export type Busy = 'start' | 'stop' | null
export type LastResult = { line: string; ok: boolean; at: number }

export type EmulatorStatus = {
  /** From the `emulator-*` lines of `adb devices`. */
  state: EmulatorState
  devices: EmulatorDevice[]
  /** A start or stop script the worker is running now. */
  busy: Busy
  /** The last script result this worker saw, or an adb error. */
  last: LastResult | null
  /** The `avd` setting; empty means the first AVD of `emulator -list-avds`. */
  avd: string
  error?: string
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
