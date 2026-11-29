// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { EmulatorStatus } from './protocol'

let stamp = 0
/** A status stamped later than every one made before it. */
function make(fields: Partial<EmulatorStatus>): EmulatorStatus {
  stamp++
  return { state: 'off', devices: [], busy: null, last: null, avd: '', target: 'Pixel_8', at: stamp, seq: stamp, ...fields }
}
const off = () => make({})
const on = () =>
  make({
    state: 'on',
    devices: [{ serial: 'emulator-5554', state: 'device', avd: 'Pixel_8' }],
    last: { line: 'BOOTED: Pixel_8 (emulator-5554)', ok: true, at: 2 },
    avd: 'Pixel_8'
  })

test('shows off, starts, keeps [켜기] closed while booting, then shows the boot result', async () => {
  let started = 0
  const host = mockHost({
    requests: {
      'emulator.status': () => off(),
      'emulator.start': () => {
        started++
        return make({ state: 'booting', busy: 'start' })
      },
      'emulator.stop': () => off()
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: '꺼짐' }))
  assert.ok(view.find({ text: '마지막 결과: 없음' }))
  assert.equal(view.find({ type: 'Button', text: '켜기' })?.disabled, false)

  await view.press({ text: '켜기' })
  assert.equal(started, 1)
  assert.ok(view.find({ text: '부팅 중' }))
  assert.equal(view.find({ type: 'Button', text: '켜기' })?.disabled, true)
  assert.equal(view.find({ type: 'Button', text: '끄기' })?.disabled, true)

  await view.post('emulator.changed', on())
  assert.ok(view.find({ text: '켜짐' }))
  assert.ok(view.find({ text: '마지막 결과: BOOTED: Pixel_8 (emulator-5554)' }))
  assert.equal(view.find({ type: 'Button', text: '켜기' })?.disabled, true)
  assert.equal(view.find({ type: 'Button', text: '끄기' })?.disabled, false)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('[켜기] stays closed while an emulator of the AVD boots outside the plugin', async () => {
  const host = mockHost({
    requests: { 'emulator.status': () => make({ state: 'booting', devices: [{ serial: 'emulator-5554', state: 'offline', avd: 'Pixel_8' }] }) }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: '부팅 중' }))
  assert.equal(view.find({ type: 'Button', text: '켜기' })?.disabled, true)
  // Stopping a boot stays possible.
  assert.equal(view.find({ type: 'Button', text: '끄기' })?.disabled, false)
  await view.unmount()
})

test('an older status that arrives late does not replace a newer one', async () => {
  const host = mockHost({ requests: { 'emulator.status': () => off() } })
  const view = await mount(panel, { host })
  const stale = make({ state: 'booting', busy: 'start' })
  const fresh = make({ state: 'off', last: { line: 'EMULATOR_EXITED: Pixel_8 (exit 1)', ok: false, at: 50 } })
  await view.post('emulator.changed', fresh)
  await view.post('emulator.changed', stale)
  assert.ok(view.find({ text: '꺼짐' }))
  assert.ok(view.find({ text: /^마지막 결과: EMULATOR_EXITED/ }))
  assert.equal(view.find({ type: 'Button', text: '켜기' })?.disabled, false)
  await view.unmount()
})

test('stop and refresh go to the worker', async () => {
  const asked: string[] = []
  const host = mockHost({
    requests: {
      'emulator.status': () => (asked.push('status'), on()),
      'emulator.start': () => on(),
      'emulator.stop': () => (asked.push('stop'), make({ ...on(), busy: 'stop' }))
    }
  })
  const view = await mount(panel, { host })
  await view.press({ text: '새로고침' })
  await view.press({ text: '끄기' })
  assert.deepEqual(asked, ['status', 'status', 'stop'])
  assert.ok(view.find({ text: '끄는 중' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('shows a notice, an adb error, and a failed request', async () => {
  const host = mockHost({
    requests: {
      'emulator.status': () => make({ error: 'adb를 찾지 못함: D:\\sdk\\platform-tools\\adb.exe' }),
      'emulator.start': () => make({ notice: '이미 켜기 진행 중이라 무시함' })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /^adb를 찾지 못함/ }))
  await view.press({ text: '켜기' })
  assert.ok(view.find({ text: '이미 켜기 진행 중이라 무시함' }))
  await view.press({ text: '새로고침' })
  assert.ok(!view.find({ text: '이미 켜기 진행 중이라 무시함' }), 'a notice lasts until the next status')

  const failing = mockHost({ requests: { 'emulator.status': () => off() } })
  const second = await mount(panel, { host: failing })
  await second.press({ text: '켜기' })
  assert.ok(second.find({ text: /^마지막 결과: 요청 실패: unknown_method/ }), JSON.stringify(second.summary()))
  await second.unmount()
  await view.unmount()
})

test('shows which AVD the buttons use', async () => {
  const host = mockHost({ requests: { 'emulator.status': () => make({ target: 'Pixel_8' }) } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'AVD: 자동 → Pixel_8 (emulator -list-avds의 첫 번째)' }))
  await view.post('emulator.changed', on())
  assert.ok(view.find({ text: 'AVD: Pixel_8' }))
  assert.ok(view.find({ text: 'emulator-5554 (device, Pixel_8)' }))
  await view.unmount()
})

test('newer() orders by time, then by counter', () => {
  const a = { ...off(), at: 5, seq: 1 }
  assert.ok(panel.newer({ ...a, at: 6, seq: 0 }, a))
  assert.ok(panel.newer({ ...a, seq: 2 }, a))
  assert.ok(!panel.newer({ ...a, at: 4, seq: 9 }, a))
  assert.ok(panel.newer(a, null))
})
