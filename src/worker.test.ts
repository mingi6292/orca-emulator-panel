// The parsers the worker relies on, and the worker's handlers run with fake processes:
// nothing here starts PowerShell, adb or an emulator.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import {
  adbPath,
  describe,
  emulatorPid,
  FAILED_CODES,
  jobAvd,
  parseAvdList,
  parseAvdName,
  parseDevices,
  parseJob,
  parseProcesses,
  pidsToKill,
  resultLine,
  scriptArgs,
  scriptPath,
  sdkRoot,
  shorten,
  stateFor,
  validAvdName,
  type Job,
  type RunResult,
  type ScriptName
} from './emulator'
import type { EmulatorDevice, EmulatorStatus } from './protocol'
import { createWorker, resultText, SET_WAIT_MS, START_TIMEOUT_MS, type WorkerDeps } from './worker'

// --- parsers ---

test('reads only emulator lines and leaves real devices out', () => {
  const devices = parseDevices(
    'List of devices attached\r\nR3CN30XXXX\tdevice\r\n192.168.0.7:36585\tdevice\r\nadb-R3K-x._adb-tls-connect._tcp\tdevice\r\nemulator-5554\tdevice\r\nemulator-5556\toffline\r\n\r\n'
  )
  assert.deepEqual(
    devices.map((d) => d.serial),
    ['emulator-5554', 'emulator-5556']
  )
  assert.equal(devices[1].state, 'offline')
})

test('reads the AVD name and the AVD list', () => {
  assert.equal(parseAvdName('Pixel_8\r\r\nOK\r\r\n'), 'Pixel_8')
  assert.equal(parseAvdName('OK\r\n'), null)
  assert.equal(parseAvdName('KO: unknown command\r\n'), null)
  assert.deepEqual(parseAvdList('INFO    | Storing crashdata\r\nPixel_8\r\nTablet\r\n'), ['Pixel_8', 'Tablet'])
})

test('the state is the target AVD’s; other emulators do not count', () => {
  const d = (serial: string, state: string, avd: string | null): EmulatorDevice => ({ serial, state, avd })
  assert.equal(stateFor([d('emulator-5554', 'device', 'Pixel_8')], 'Pixel_8'), 'on')
  assert.equal(stateFor([d('emulator-5554', 'offline', 'Pixel_8')], 'Pixel_8'), 'booting')
  assert.equal(stateFor([d('emulator-5556', 'device', 'Tablet')], 'Pixel_8'), 'off')
  // A name adb cannot tell yet, not ready: maybe ours, so treat as booting.
  assert.equal(stateFor([d('emulator-5554', 'offline', null)], 'Pixel_8'), 'booting')
  // …unless another AVD is being started: then it is most likely that one.
  assert.equal(stateFor([d('emulator-5554', 'offline', null)], 'Pixel_8', true), 'off')
  assert.equal(stateFor([], 'Pixel_8'), 'off')
  // No target known: any emulator counts.
  assert.equal(stateFor([d('emulator-5556', 'device', 'Tablet')], ''), 'on')
})

test('finds the script result line, the emulator PID and the failure codes', () => {
  assert.deepEqual(resultLine('\uFEFF* daemon started\r\nEMULATOR_PID: 77\r\nBOOTED: Pixel_8 (emulator-5554)\r\n'), {
    code: 'BOOTED',
    line: 'BOOTED: Pixel_8 (emulator-5554)'
  })
  assert.equal(resultLine('STOPPED_FORCED: Pixel_8 (emulator-5554)').code, 'STOPPED_FORCED')
  assert.equal(resultLine('NOT_RUNNING: Pixel_8\n').code, 'NOT_RUNNING')
  assert.equal(resultLine('EMULATOR_EXITED: Pixel_8 (exit 1)').code, 'EMULATOR_EXITED')
  assert.equal(resultLine('').code, 'UNKNOWN')
  assert.equal(emulatorPid('EMULATOR_PID: 1234\r\n'), 1234)
  assert.equal(emulatorPid('BOOTED: x'), null)
  for (const code of ['NO_SDK', 'START_FAILED', 'EMULATOR_EXITED', 'STOP_FAILED', 'BUSY', 'UNKNOWN']) assert.ok(FAILED_CODES.has(code), code)
  for (const code of ['BOOTED', 'ALREADY_RUNNING', 'ALREADY_BOOTING', 'STOPPED', 'STOPPED_FORCED', 'NOT_RUNNING']) assert.ok(!FAILED_CODES.has(code), code)
  assert.ok(describe('NO_AVD', 'NO_AVD').startsWith('NO_AVD — '))
  assert.equal(describe('BOOTED', 'BOOTED: Pixel_8'), 'BOOTED: Pixel_8')
})

test('shortens stderr to one line', () => {
  assert.equal(shorten('a\r\n\r\nb\n'), 'a | b')
  const long = shorten('x'.repeat(1000), 300)
  assert.equal(long.length, 300)
  assert.ok(long.endsWith('…'))
})

test('finds the Android SDK where adb.exe is, from ANDROID_HOME, ANDROID_SDK_ROOT, then LOCALAPPDATA', () => {
  const hasAdb = (...roots: string[]) => (p: string) => roots.some((r) => p.startsWith(r) && p.endsWith('adb.exe'))
  const env = { ANDROID_HOME: 'D:\\sdk-home', ANDROID_SDK_ROOT: 'D:\\sdk-root', LOCALAPPDATA: 'C:\\Local' }
  assert.equal(sdkRoot(env, hasAdb('D:\\sdk-home', 'D:\\sdk-root')), 'D:\\sdk-home')
  // A stale ANDROID_HOME without adb is skipped.
  assert.equal(sdkRoot(env, hasAdb('D:\\sdk-root')), 'D:\\sdk-root')
  assert.ok(sdkRoot({ LOCALAPPDATA: 'C:\\Local' }, () => true)?.endsWith('Sdk'))
  // Nothing has adb: the first one set, so the error names it.
  assert.equal(sdkRoot(env, hasAdb()), 'D:\\sdk-home')
  assert.equal(sdkRoot({}, () => true), null)
  assert.equal(adbPath(null), null)
})

test('passes the AVD and SDK to the scripts only when set, and checks AVD names', () => {
  assert.deepEqual(scriptArgs('', 'D:\\sdk'), ['-Sdk', 'D:\\sdk'])
  assert.deepEqual(scriptArgs('  Pixel_8 ', null), ['-Avd', 'Pixel_8'])
  assert.deepEqual(scriptArgs(undefined, null), [])
  assert.ok(validAvdName('Pixel_8_API_35'))
  assert.ok(validAvdName('my.avd-2'))
  assert.ok(!validAvdName('-Sdk'))
  assert.ok(!validAvdName('a b'))
  assert.ok(!validAvdName('a;b'))
})

test('a timeout cleanup spares the emulator, its qemu and the adb server', () => {
  const rows = parseProcesses(
    JSON.stringify([
      { ProcessId: 10, ParentProcessId: 1, Name: 'Orca.exe', CommandLine: 'relay' },
      { ProcessId: 11, ParentProcessId: 10, Name: 'powershell.exe', CommandLine: 'powershell -File start-emulator.ps1' },
      { ProcessId: 12, ParentProcessId: 11, Name: 'adb.exe', CommandLine: 'adb devices' },
      { ProcessId: 13, ParentProcessId: 12, Name: 'adb.exe', CommandLine: 'adb -L tcp:5037 fork-server server' },
      { ProcessId: 14, ParentProcessId: 11, Name: 'emulator.exe', CommandLine: 'emulator.exe -avd Pixel_8' },
      { ProcessId: 15, ParentProcessId: 14, Name: 'qemu-system-x86_64.exe', CommandLine: 'qemu -avd Pixel_8' },
      { ProcessId: 16, ParentProcessId: 11, Name: 'crashpad.exe', CommandLine: '' },
      { ProcessId: 20, ParentProcessId: 1, Name: 'emulator.exe', CommandLine: 'unrelated' }
    ])
  )
  assert.deepEqual(pidsToKill(rows, 10, [14]).sort(), [10, 11, 12, 16])
  // Spared by name even when the PID is not known.
  assert.deepEqual(pidsToKill(rows, 10).sort(), [10, 11, 12, 16])
  // Kept PIDs are spared even under another name.
  assert.deepEqual(pidsToKill(rows, 10, [16]).sort(), [10, 11, 12])
  // One object (not an array) parses too; nonsense gives nothing.
  assert.equal(parseProcesses('{"ProcessId":5,"ParentProcessId":1,"Name":"a","CommandLine":null}').length, 1)
  assert.deepEqual(parseProcesses('not json'), [])
})

test('reads the per-AVD lock files the scripts hold', () => {
  assert.deepEqual(parseJob('{"kind":"start","pid":42,"avd":"Pixel_8_A"}'), { kind: 'start', pid: 42, avd: 'Pixel_8_A' })
  // The AVD comes from the file name when the file does not say; a v0.3.0 lock holds every AVD.
  assert.deepEqual(parseJob('﻿{"kind":"stop","pid":7}', 'Pixel_8_B'), { kind: 'stop', pid: 7, avd: 'Pixel_8_B' })
  assert.deepEqual(parseJob('{"kind":"start","pid":42}'), { kind: 'start', pid: 42, avd: null })
  assert.equal(parseJob('{"kind":"other","pid":42}'), null)
  assert.equal(parseJob('{'), null)
  assert.equal(jobAvd('job-Pixel_8_A.json'), 'Pixel_8_A')
  assert.equal(jobAvd('job.json'), null)
  assert.equal(jobAvd('notes.txt'), undefined)
  assert.equal(jobAvd('job-a b.json'), undefined)
})

test('ships the scripts inside the plugin', () => {
  const path = scriptPath('start-emulator.ps1').replaceAll('\\', '/')
  assert.ok(path.endsWith('/scripts/start-emulator.ps1'), path)
  assert.ok(!path.includes('/src/'), path)
})

test('puts stderr into the result when a script fails', () => {
  const r = (stdout: string, stderr = '', extra: Partial<RunResult> = {}): RunResult => ({ exitCode: 1, stdout, stderr, ...extra })
  const policy = resultText(r('', 'File C:\\x\\start-emulator.ps1 cannot be loaded because running scripts is disabled.\r\n'))
  assert.equal(policy.ok, false)
  assert.ok(policy.line.includes('(exit 1)'), policy.line)
  assert.ok(policy.line.includes('stderr: File C:\\x\\start-emulator.ps1 cannot be loaded'), policy.line)
  const ok = resultText(r('BOOTED: Pixel_8 (emulator-5554)', 'some warning', { exitCode: 0 }))
  assert.deepEqual([ok.ok, ok.line], [true, 'BOOTED: Pixel_8 (emulator-5554)'])
  const timeout = resultText(r('EMULATOR_PID: 9', '', { exitCode: null, error: '시간 초과 (360초)' }))
  assert.equal(timeout.ok, false)
  assert.ok(timeout.line.includes('시간 초과'), timeout.line)
})


// --- worker handlers with fake processes ---

type Run = { name: ScriptName; args: readonly string[]; timeoutMs: number; finish: (r: RunResult) => void; fail: (e: unknown) => void }

const A = 'Pixel_8_A'
const B = 'Pixel_8_B'

function fakes(devices: EmulatorDevice[] = []) {
  let clock = 1_000
  const runs: Run[] = []
  const state = { devices, jobs: [] as Job[], avds: [A, B], listed: 0 }
  const deps: WorkerDeps = {
    sdkRoot: () => 'D:\\sdk',
    readDevices: async () => ({ devices: state.devices.map((d) => ({ ...d })) }),
    listAvds: async () => (state.listed++, [...state.avds]),
    readJobs: () => [...state.jobs],
    runScript: (name, args, timeoutMs) =>
      new Promise<RunResult>((finish, fail) => {
        runs.push({ name, args, timeoutMs, finish, fail })
      }),
    now: () => ++clock
  }
  return { deps, runs, state }
}

async function start(deps: WorkerDeps, settings: Record<string, string> = {}) {
  return mountWorker({ default: createWorker(deps) }, { host: mockHost({ capabilities: ['settings:own'], settings }) })
}

/** Lets the script's completion (a promise chain with host calls) run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0))
}

const on = (avd = A, serial = 'emulator-5554'): EmulatorDevice => ({ serial, state: 'device', avd })
const offline = (avd: string | null = A, serial = 'emulator-5554'): EmulatorDevice => ({ serial, state: 'offline', avd })
const avdOf = (s: EmulatorStatus, name: string) => s.avds.find((a) => a.name === name)

test('lists every AVD with its own state, and picks the first when the setting is empty', async () => {
  const { deps } = fakes([on(B, 'emulator-5556')])
  const worker = await start(deps)
  const seen = await worker.request('emulator.status')
  assert.deepEqual(
    seen.avds.map((a) => [a.name, a.state, a.busy, a.listed]),
    [
      [A, 'off', null, true],
      [B, 'on', null, true]
    ]
  )
  assert.deepEqual([seen.selected, seen.avd, seen.state], [A, '', 'off'])
})

test('a setting that is not in the AVD list is still shown, marked unlisted', async () => {
  const { deps } = fakes()
  const worker = await start(deps, { avd: 'Old_Phone' })
  const seen = await worker.request('emulator.status')
  assert.equal(seen.selected, 'Old_Phone')
  assert.deepEqual(avdOf(seen, 'Old_Phone')?.listed, false)
  const answer = await worker.request('emulator.start')
  assert.ok(answer.notice?.includes('AVD 목록에 없음'), answer.notice)
})

test('the AVD list is read when the panel opens and on [새로고침] only', async () => {
  const { deps, state } = fakes()
  const worker = await start(deps)
  await worker.request('emulator.status', { refresh: true })
  assert.equal(state.listed, 1)
  await worker.request('emulator.status')
  await worker.request('emulator.start', { avd: A })
  assert.equal(state.listed, 1, 'status and buttons reuse the list')
  state.avds = [A, B, 'Tablet']
  const again = await worker.request('emulator.status', { refresh: true })
  assert.equal(state.listed, 2)
  assert.ok(avdOf(again, 'Tablet'))
})

test('select saves the AVD in the setting, and the status follows it', async () => {
  const { deps } = fakes()
  const worker = await start(deps)
  const picked = await worker.request('emulator.select', { avd: B })
  assert.deepEqual([picked.selected, picked.avd], [B, B])
  assert.equal(worker.host.data().settings.avd, B)
  const later = await worker.request('emulator.status')
  assert.equal(later.selected, B)
  // A name that is not an AVD, or looks like a parameter, is not saved.
  const unknown = await worker.request('emulator.select', { avd: 'Nope' })
  assert.ok(unknown.notice?.includes('AVD 목록에 없음'), unknown.notice)
  const bad = await worker.request('emulator.select', { avd: '-Sdk' })
  assert.ok(bad.notice?.includes('올바르지 않음'), bad.notice)
  assert.equal(worker.host.data().settings.avd, B)
})

test('a setting changed in Orca Settings shows on the next status', async () => {
  const { deps } = fakes()
  const worker = await start(deps, { avd: A })
  assert.equal((await worker.request('emulator.status')).selected, A)
  await worker.host.respond('settings.get', { settings: { avd: B } })
  assert.equal((await worker.request('emulator.status')).selected, B)
})

test('start runs the selected AVD’s script once, turns down a second press, then posts the result', async () => {
  const { deps, runs, state } = fakes()
  const worker = await start(deps, { avd: A })
  const first = await worker.request('emulator.start', { avd: A })
  assert.equal(runs.length, 1)
  assert.equal(runs[0].name, 'start-emulator.ps1')
  assert.deepEqual(runs[0].args, ['-Avd', A, '-Sdk', 'D:\\sdk'])
  assert.equal(runs[0].timeoutMs, START_TIMEOUT_MS)
  assert.deepEqual([first.busy, first.state, first.selected], ['start', 'booting', A])
  assert.deepEqual([avdOf(first, B)?.state, avdOf(first, B)?.busy], ['off', null], 'the other AVD is untouched')

  const second = await worker.request('emulator.start', { avd: A })
  assert.equal(runs.length, 1, 'no second script')
  assert.ok(second.notice?.includes('진행 중'), second.notice)
  const stop = await worker.request('emulator.stop', { avd: A })
  assert.equal(runs.length, 1, 'stop is turned down while starting too')
  assert.ok(stop.notice)

  state.devices = [on(A)]
  runs[0].finish({ exitCode: 0, stdout: 'EMULATOR_PID: 77\r\nBOOTED: Pixel_8_A (emulator-5554)\r\n', stderr: '' })
  await settle()
  const done = worker.posts.at(-1)?.payload as EmulatorStatus
  assert.equal(worker.posts.at(-1)?.event, 'emulator.changed')
  assert.deepEqual([done.busy, done.state, done.last?.ok, done.last?.line], [null, 'on', true, 'BOOTED: Pixel_8_A (emulator-5554)'])
  assert.ok(done.at > first.at, 'the result is newer than the answer')
})

test('two AVDs start at once, each with its own job, and stop one by one', async () => {
  const { deps, runs, state } = fakes()
  const worker = await start(deps)
  // Pressed together: one script per AVD, none twice.
  const [a, b, a2] = await Promise.all([
    worker.request('emulator.start', { avd: A }),
    worker.request('emulator.start', { avd: B }),
    worker.request('emulator.start', { avd: A })
  ])
  assert.deepEqual(
    runs.map((r) => r.args[1]),
    [A, B]
  )
  assert.equal(a.busy ?? a2.busy, 'start')
  assert.ok((a.notice ?? a2.notice)?.includes('진행 중'))
  assert.equal(avdOf(b, B)?.busy, 'start')

  // A boots while B is still starting; an emulator adb cannot name yet does not block A’s state.
  state.devices = [on(A), offline(null, 'emulator-5556')]
  runs[0].finish({ exitCode: 0, stdout: 'BOOTED: Pixel_8_A (emulator-5554)', stderr: '' })
  await settle()
  const mid = worker.posts.at(-1)?.payload as EmulatorStatus
  assert.deepEqual([avdOf(mid, A)?.state, avdOf(mid, A)?.busy, avdOf(mid, B)?.state, avdOf(mid, B)?.busy], ['on', null, 'booting', 'start'])

  state.devices = [on(A), on(B, 'emulator-5556')]
  runs[1].finish({ exitCode: 0, stdout: 'BOOTED: Pixel_8_B (emulator-5556)', stderr: '' })
  await settle()
  const both = worker.posts.at(-1)?.payload as EmulatorStatus
  assert.deepEqual(
    both.avds.map((x) => x.state),
    ['on', 'on']
  )

  // Stopping A leaves B on and passes only A to the script.
  const stopping = await worker.request('emulator.stop', { avd: A })
  assert.deepEqual([runs[2].name, runs[2].args], ['stop-emulator.ps1', ['-Avd', A, '-Sdk', 'D:\\sdk']])
  assert.deepEqual([avdOf(stopping, A)?.busy, avdOf(stopping, B)?.busy], ['stop', null])
  // B can stop while A is still stopping.
  await worker.request('emulator.stop', { avd: B })
  assert.equal(runs.length, 4)
  assert.equal(runs[3].args[1], B)
  state.devices = [on(B, 'emulator-5556')]
  runs[2].finish({ exitCode: 0, stdout: 'STOPPED: Pixel_8_A (emulator-5554)', stderr: '' })
  await settle()
  const oneLeft = worker.posts.at(-1)?.payload as EmulatorStatus
  assert.deepEqual([avdOf(oneLeft, A)?.state, avdOf(oneLeft, B)?.state, avdOf(oneLeft, B)?.busy], ['off', 'on', 'stop'])
  state.devices = []
  runs[3].finish({ exitCode: 0, stdout: 'STOPPED: Pixel_8_B (emulator-5556)', stderr: '' })
  await settle()
  const none = worker.posts.at(-1)?.payload as EmulatorStatus
  assert.deepEqual(
    none.avds.map((x) => [x.state, x.busy]),
    [
      ['off', null],
      ['off', null]
    ]
  )
})

test('start is turned down while the AVD is booting or on, but not for another AVD', async () => {
  for (const devices of [[offline()], [on()], [offline(null)]]) {
    const { deps, runs } = fakes(devices)
    const worker = await start(deps)
    const answer = await worker.request('emulator.start', { avd: A })
    assert.equal(runs.length, 0, JSON.stringify(devices))
    assert.ok(answer.notice?.includes('이미'), answer.notice)
    assert.equal(answer.busy, null)
  }
  const { deps, runs } = fakes([on(B)])
  const worker = await start(deps)
  const answer = await worker.request('emulator.start', { avd: A })
  assert.equal(runs.length, 1)
  assert.deepEqual(runs[0].args, ['-Avd', A, '-Sdk', 'D:\\sdk'])
  assert.equal(answer.state, 'booting')
})

test('without an AVD in the request, the buttons act on the selected one', async () => {
  const { deps, runs } = fakes([on(B)])
  const worker = await start(deps, { avd: B })
  await worker.request('emulator.stop')
  assert.deepEqual(runs[0].args, ['-Avd', B, '-Sdk', 'D:\\sdk'])
})

test('stop is turned down when the AVD is off', async () => {
  const { deps, runs } = fakes([on(B)])
  const worker = await start(deps)
  const answer = await worker.request('emulator.stop', { avd: A })
  assert.equal(runs.length, 0)
  assert.equal(answer.state, 'off')
  assert.ok(answer.notice)
})

test('a lock left by an earlier worker blocks only its AVD; a v0.3.0 lock blocks all', async () => {
  const { deps, runs, state } = fakes()
  state.jobs = [{ kind: 'start', pid: 4242, avd: A }]
  const worker = await start(deps)
  const seen = await worker.request('emulator.status')
  assert.deepEqual([avdOf(seen, A)?.busy, avdOf(seen, A)?.state, avdOf(seen, B)?.busy, avdOf(seen, B)?.state], ['start', 'booting', null, 'off'])
  const answer = await worker.request('emulator.start', { avd: A })
  assert.equal(runs.length, 0)
  assert.ok(answer.notice?.includes('작업이 진행 중'), answer.notice)
  await worker.request('emulator.start', { avd: B })
  assert.equal(runs.length, 1, 'the other AVD still starts')

  const legacy = fakes()
  legacy.state.jobs = [{ kind: 'stop', pid: 4243, avd: null }]
  const old = await start(legacy.deps)
  const blocked = await old.request('emulator.start', { avd: B })
  assert.equal(legacy.runs.length, 0)
  assert.ok(blocked.notice?.includes('작업이 진행 중'), blocked.notice)
})

test('a quick failure shows the code, the hint and stderr', async () => {
  const { deps, runs } = fakes()
  const worker = await start(deps)
  await worker.request('emulator.start', { avd: A })
  runs[0].finish({ exitCode: 1, stdout: 'EMULATOR_PID: 5\r\nEMULATOR_EXITED: Pixel_8_A (exit 1)\r\n', stderr: 'ERROR | x86_64 emulation currently requires hardware acceleration!' })
  await settle()
  const done = worker.posts.at(-1)?.payload as EmulatorStatus
  assert.equal(done.last?.ok, false)
  assert.ok(done.last?.line.startsWith('EMULATOR_EXITED: Pixel_8_A (exit 1) — '), done.last?.line)
  assert.ok(done.last?.line.includes('stderr: ERROR | x86_64 emulation'), done.last?.line)
  assert.equal(done.busy, null)
  // The button works again after a failure.
  await worker.request('emulator.start', { avd: A })
  assert.equal(runs.length, 2)
})

test('a script that throws still ends the job, without an unhandled rejection', async () => {
  const { deps, runs } = fakes()
  const worker = await start(deps)
  await worker.request('emulator.start', { avd: A })
  runs[0].fail(new Error('spawn EPERM'))
  await settle()
  const done = worker.posts.at(-1)?.payload as EmulatorStatus
  assert.deepEqual([done.busy, done.last?.ok], [null, false])
  assert.ok(done.last?.line.includes('spawn EPERM'), done.last?.line)
})

test('an AVD name that looks like a parameter is refused before any script runs', async () => {
  for (const settings of [{ avd: '-Sdk' }, {}] as Record<string, string>[]) {
    const { deps, runs } = fakes()
    const worker = await start(deps, settings)
    const answer = await worker.request('emulator.start', settings.avd ? undefined : { avd: '-Sdk' })
    assert.equal(runs.length, 0)
    assert.equal(answer.last?.ok, false)
    assert.ok(answer.last?.line.includes('AVD 이름이 올바르지 않음'), answer.last?.line)
    assert.equal(answer.busy, null)
  }
})

test('every status is stamped later than the one before', async () => {
  const { deps } = fakes()
  const worker = await start(deps)
  const a = await worker.request('emulator.status')
  const b = await worker.request('emulator.status')
  assert.ok(b.at > a.at && b.seq > a.seq)
})

test('a pick shows at once even when the host still answers the old setting', async () => {
  const { deps } = fakes()
  const worker = await start(deps, { avd: A })
  // Orca can keep answering the value from before the worker's own write.
  await worker.host.respond('settings.get', { settings: { avd: A } })
  const picked = await worker.request('emulator.select', { avd: B })
  assert.equal(picked.selected, B)
  assert.equal((await worker.request('emulator.status')).selected, B)
  // The change event of its own write (with the host still answering A) does not undo the pick.
  await settle()
  assert.equal((await worker.request('emulator.status')).selected, B)
  assert.equal((worker.posts.at(-1)?.payload as EmulatorStatus).selected, B, 'every panel hears the pick')
  const back = await worker.request('emulator.select', { avd: A })
  assert.equal(back.selected, A)
})

test('a pick answers the panel even when settings.set never answers', async () => {
  const { deps } = fakes()
  // Orca can write the setting and leave the worker's settings.set unanswered.
  const hanging = (orca: OrcaWorkerApi): void =>
    createWorker(deps)({ ...orca, settings: { ...orca.settings, get: (...args: []) => orca.settings.get(...args), set: () => new Promise<void>(() => undefined) } } as OrcaWorkerApi)
  const worker = await mountWorker({ default: hanging }, { host: mockHost({ capabilities: ['settings:own'], settings: { avd: A } }) })
  const began = Date.now()
  const picked = await worker.request('emulator.select', { avd: B })
  assert.equal(picked.selected, B)
  const took = Date.now() - began
  assert.ok(took >= SET_WAIT_MS - 100 && took < SET_WAIT_MS + 1_000, String(took))
  assert.ok(worker.logs.some((l) => l.includes('답하지 않음')), worker.logs.join(' | '))
  assert.equal((await worker.request('emulator.status')).selected, B)
})
