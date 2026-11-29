// The parsers the worker relies on. The worker's handlers run real processes, so they are
// exercised against Orca with `orca plugin dev request` instead.
import { assert, test } from 'orca/testing'
import { adbPath, describe, FAILED_CODES, parseDevices, resultLine, scriptPath, sdkRoot, startArgs, stateOf } from './emulator'

test('reads only emulator lines and leaves real devices out', () => {
  const devices = parseDevices(
    'List of devices attached\r\nR3CN30XXXX\tdevice\r\nemulator-5554\tdevice\r\nemulator-5556\toffline\r\n\r\n'
  )
  assert.deepEqual(devices, [
    { serial: 'emulator-5554', state: 'device' },
    { serial: 'emulator-5556', state: 'offline' }
  ])
  assert.equal(stateOf(devices), 'on')
  assert.equal(stateOf([{ serial: 'emulator-5554', state: 'offline' }]), 'booting')
  assert.equal(stateOf(parseDevices('List of devices attached\nR3CN30XXXX\tdevice\n')), 'off')
})

test('finds the script result line', () => {
  assert.deepEqual(resultLine('* daemon started\r\nBOOTED: Pixel_8\r\n'), { code: 'BOOTED', line: 'BOOTED: Pixel_8' })
  assert.deepEqual(resultLine('STOPPED_FORCED: emulator-5554'), { code: 'STOPPED_FORCED', line: 'STOPPED_FORCED: emulator-5554' })
  assert.deepEqual(resultLine('NOT_RUNNING\n'), { code: 'NOT_RUNNING', line: 'NOT_RUNNING' })
  assert.equal(resultLine('').code, 'UNKNOWN')
})

test('finds the Android SDK from ANDROID_HOME, ANDROID_SDK_ROOT, then LOCALAPPDATA', () => {
  const has = (...paths: string[]) => (p: string) => paths.includes(p)
  const env = { ANDROID_HOME: 'D:\\sdk-home', ANDROID_SDK_ROOT: 'D:\\sdk-root', LOCALAPPDATA: 'C:\\Local' }
  assert.equal(sdkRoot(env, has('D:\\sdk-home', 'D:\\sdk-root')), 'D:\\sdk-home')
  assert.equal(sdkRoot(env, has('D:\\sdk-root')), 'D:\\sdk-root')
  assert.ok(sdkRoot({ LOCALAPPDATA: 'C:\\Local' }, () => true)?.endsWith('Sdk'))
  // Nothing exists: the first one set, so the error names it.
  assert.equal(sdkRoot(env, has()), 'D:\\sdk-home')
  assert.equal(sdkRoot({}, () => true), null)
  assert.equal(adbPath(null), null)
})

test('passes the AVD setting to the start script only when set', () => {
  assert.deepEqual(startArgs('', 'D:\\sdk'), ['-Sdk', 'D:\\sdk'])
  assert.deepEqual(startArgs('  Pixel_8 ', null), ['-Avd', 'Pixel_8'])
  assert.deepEqual(startArgs(undefined, null), [])
})

test('reads the new failure codes and adds a hint', () => {
  assert.equal(resultLine('NO_AVD\r\n').code, 'NO_AVD')
  assert.equal(resultLine('AVD_NOT_FOUND: Foo (available: Pixel_8)').code, 'AVD_NOT_FOUND')
  assert.ok(FAILED_CODES.has('NO_SDK'))
  assert.ok(!FAILED_CODES.has('BOOTED'))
  assert.ok(describe('NO_AVD', 'NO_AVD').startsWith('NO_AVD — '))
  assert.equal(describe('BOOTED', 'BOOTED: Pixel_8'), 'BOOTED: Pixel_8')
})

test('ships the scripts inside the plugin', () => {
  const path = scriptPath('start-emulator.ps1').replaceAll('\\', '/')
  assert.ok(path.endsWith('/scripts/start-emulator.ps1'), path)
  assert.ok(!path.includes('/src/'), path)
})
