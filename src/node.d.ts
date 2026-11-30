// The few Node APIs the worker uses. The plugin ships no @types/node, so declare only these.
declare module 'node:child_process' {
  interface Readable {
    on(event: 'data', listener: (chunk: { toString(encoding?: string): string }) => void): this
    setEncoding(encoding: string): this
  }
  interface ChildProcess {
    readonly pid?: number
    readonly stdout: Readable | null
    readonly stderr: Readable | null
    kill(signal?: string): boolean
    on(event: 'exit', listener: (code: number | null, signal: string | null) => void): this
    on(event: 'error', listener: (error: Error) => void): this
  }
  interface SpawnOptions {
    detached?: boolean
    windowsHide?: boolean
    stdio?: readonly ('ignore' | 'pipe')[]
    env?: Record<string, string | undefined>
  }
  export function spawn(command: string, args: readonly string[], options?: SpawnOptions): ChildProcess
}

declare module 'node:fs' {
  export function existsSync(path: string): boolean
  export function readFileSync(path: string, encoding: 'utf8'): string
  export function readdirSync(path: string): string[]
}

declare module 'node:path' {
  export function join(...segments: string[]): string
}

declare module 'node:url' {
  export function fileURLToPath(url: string | URL): string
}

declare const process: {
  readonly env: Record<string, string | undefined>
  readonly execPath: string
  /** Signal 0 only tests that the process exists. */
  kill(pid: number, signal?: number | string): boolean
}
