// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { EmulatorStatus } from './protocol'

const off: EmulatorStatus = { state: 'off', devices: [], busy: null, last: null, avd: '' }
const on: EmulatorStatus = {
  state: 'on',
  devices: [{ serial: 'emulator-5554', state: 'device' }],
  busy: null,
  last: { line: 'BOOTED: Pixel_8', ok: true, at: 2 },
  avd: 'Pixel_8'
}

test('shows off, starts, then shows the boot result the worker posts', async () => {
  let started = 0
  const host = mockHost({
    requests: {
      'emulator.status': () => off,
      'emulator.start': () => {
        started++
        return { ...off, state: 'booting', busy: 'start' }
      },
      'emulator.stop': () => off
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: '꺼짐' }))
  assert.ok(view.find({ text: '마지막 결과: 없음' }))

  await view.press({ text: '켜기' })
  assert.equal(started, 1)
  assert.ok(view.find({ text: '부팅 중' }))

  await view.post('emulator.changed', on)
  assert.ok(view.find({ text: '켜짐' }))
  assert.ok(view.find({ text: '마지막 결과: BOOTED: Pixel_8' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('stop and refresh go to the worker', async () => {
  const asked: string[] = []
  const host = mockHost({
    requests: {
      'emulator.status': () => (asked.push('status'), on),
      'emulator.start': () => on,
      'emulator.stop': () => (asked.push('stop'), { ...on, busy: 'stop' })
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

test('shows which AVD the start button uses', async () => {
  const host = mockHost({ requests: { 'emulator.status': () => off } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'AVD: 자동 (emulator -list-avds의 첫 번째)' }))
  await view.post('emulator.changed', on)
  assert.ok(view.find({ text: 'AVD: Pixel_8' }))
  await view.unmount()
})
