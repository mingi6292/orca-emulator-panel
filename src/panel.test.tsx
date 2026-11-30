// `orca plugin test .` runs this in Node with the same runtime and checks Orca uses.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { AvdStatus, EmulatorStatus } from './protocol'

const A = 'Pixel_8_A'
const B = 'Pixel_8_B'

let stamp = 0
const avd = (name: string, fields: Partial<AvdStatus> = {}): AvdStatus => ({ name, state: 'off', busy: null, listed: true, ...fields })

/** A status stamped later than every one made before it; `state` and `busy` follow the selected AVD. */
function make(fields: Partial<EmulatorStatus> = {}): EmulatorStatus {
  stamp++
  const avds = fields.avds ?? [avd(A), avd(B)]
  const selected = fields.selected ?? avds[0]?.name ?? ''
  const mine = avds.find((a) => a.name === selected)
  return { avds, selected, state: mine?.state ?? 'off', busy: mine?.busy ?? null, devices: [], last: null, avd: '', at: stamp, seq: stamp, ...fields }
}
const off = () => make()
const onA = () =>
  make({
    avds: [avd(A, { state: 'on' }), avd(B)],
    devices: [{ serial: 'emulator-5554', state: 'device', avd: A }],
    last: { line: 'BOOTED: Pixel_8_A (emulator-5554)', ok: true, at: 2 },
    avd: A
  })

const button = (view: Awaited<ReturnType<typeof mount>>, text: string) => view.find({ type: 'Button', text })

test('lists every AVD with its state and marks the selected one', async () => {
  const host = mockHost({
    requests: {
      'emulator.status': () =>
        make({ avds: [avd(A, { state: 'on' }), avd(B, { state: 'booting', busy: 'start' }), avd('Old', { listed: false })], selected: B, avd: B })
    }
  })
  const view = await mount(panel, { host })
  const items = view.findAll({ type: 'ListItem' })
  assert.deepEqual(
    items.map((i) => i.label),
    [A, B, 'Old']
  )
  assert.deepEqual(
    items.map((i) => i.props.current === true),
    [false, true, false]
  )
  assert.ok(view.find({ text: '켜짐' }))
  assert.ok(view.findAll({ text: '부팅 중' }).length >= 1)
  assert.ok(view.find({ text: /emulator -list-avds에 없음/ }))
  assert.ok(view.find({ text: `선택한 기기: ${B}` }))
  assert.ok(view.find({ text: /Pixel_8_B 켜는 중/ }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  await view.unmount()
})

test('pressing another AVD saves it through the worker; the buttons follow it', async () => {
  const picked: string[] = []
  let current = A
  const status = () => make({ avds: [avd(A, { state: 'on' }), avd(B)], selected: current, avd: current })
  const host = mockHost({
    requests: {
      'emulator.status': () => status(),
      'emulator.select': (input) => {
        const name = (input as { avd: string }).avd
        picked.push(name)
        current = name
        return status()
      }
    }
  })
  const view = await mount(panel, { host })
  // A is on: [켜기] closed, [끄기] open.
  assert.deepEqual([button(view, '켜기')?.disabled, button(view, '끄기')?.disabled], [true, false])
  await view.press({ type: 'ListItem', label: B })
  assert.deepEqual(picked, [B])
  assert.ok(view.find({ text: `선택한 기기: ${B}` }))
  // B is off: [켜기] open, [끄기] closed.
  assert.deepEqual([button(view, '켜기')?.disabled, button(view, '끄기')?.disabled], [false, true])
  await view.unmount()
})

test('a pick made in Settings (posted by the worker) shows in the panel', async () => {
  const host = mockHost({ requests: { 'emulator.status': () => off() } })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: `선택한 기기: ${A} (설정이 비어 있어 목록의 첫 번째)` }))
  await view.post('emulator.changed', make({ selected: B, avd: B }))
  assert.ok(view.find({ text: `선택한 기기: ${B}` }))
  await view.unmount()
})

test('[켜기] and [끄기] send the selected AVD, and another AVD’s job does not close them', async () => {
  const sent: unknown[] = []
  const bStarting = () => make({ avds: [avd(A, { state: 'on' }), avd(B, { state: 'booting', busy: 'start' })], selected: A, avd: A })
  const host = mockHost({
    requests: {
      'emulator.status': () => make({ avds: [avd(A), avd(B, { state: 'booting', busy: 'start' })], selected: A, avd: A }),
      'emulator.start': (input) => (sent.push(['start', input]), bStarting()),
      'emulator.stop': (input) => (sent.push(['stop', input]), make({ avds: [avd(A, { state: 'on', busy: 'stop' }), avd(B, { state: 'booting', busy: 'start' })], selected: A }))
    }
  })
  const view = await mount(panel, { host })
  assert.equal(button(view, '켜기')?.disabled, false, 'B starting does not close A’s [켜기]')
  await view.press({ text: '켜기' })
  await view.press({ text: '끄기' })
  assert.deepEqual(sent, [
    ['start', { avd: A }],
    ['stop', { avd: A }]
  ])
  assert.ok(view.find({ text: '끄는 중' }))
  assert.deepEqual([button(view, '켜기')?.disabled, button(view, '끄기')?.disabled], [true, true], 'A’s own job closes both')
  await view.unmount()
})

test('shows off, starts, keeps [켜기] closed while booting, then shows the boot result', async () => {
  let started = 0
  const host = mockHost({
    requests: {
      'emulator.status': () => off(),
      'emulator.start': () => {
        started++
        return make({ avds: [avd(A, { state: 'booting', busy: 'start' }), avd(B)] })
      }
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: '마지막 결과: 없음' }))
  assert.equal(button(view, '켜기')?.disabled, false)

  await view.press({ text: '켜기' })
  assert.equal(started, 1)
  assert.deepEqual([button(view, '켜기')?.disabled, button(view, '끄기')?.disabled], [true, true])

  await view.post('emulator.changed', onA())
  assert.ok(view.find({ text: '마지막 결과: BOOTED: Pixel_8_A (emulator-5554)' }))
  assert.deepEqual([button(view, '켜기')?.disabled, button(view, '끄기')?.disabled], [true, false])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('[새로고침] asks the worker to read the AVD list again', async () => {
  const asked: unknown[] = []
  const host = mockHost({ requests: { 'emulator.status': (input) => (asked.push(input), off()) } })
  const view = await mount(panel, { host })
  await view.press({ text: '새로고침' })
  assert.deepEqual(asked, [{ refresh: true }, { refresh: true }])
  await view.unmount()
})

test('an older status that arrives late does not replace a newer one', async () => {
  const host = mockHost({ requests: { 'emulator.status': () => off() } })
  const view = await mount(panel, { host })
  const stale = make({ avds: [avd(A, { state: 'booting', busy: 'start' }), avd(B)] })
  const fresh = make({ last: { line: 'EMULATOR_EXITED: Pixel_8_A (exit 1)', ok: false, at: 50 } })
  await view.post('emulator.changed', fresh)
  await view.post('emulator.changed', stale)
  assert.ok(view.find({ text: /^마지막 결과: EMULATOR_EXITED/ }))
  assert.equal(button(view, '켜기')?.disabled, false)
  await view.unmount()
})

test('shows an empty AVD list, a notice, an adb error, and a failed request', async () => {
  const empty = mockHost({ requests: { 'emulator.status': () => make({ avds: [], selected: '' }) } })
  const none = await mount(panel, { host: empty })
  assert.ok(none.find({ text: /^AVD 없음/ }))
  assert.equal(button(none, '켜기')?.disabled, true)
  await none.unmount()

  const host = mockHost({
    requests: {
      'emulator.status': () => make({ error: 'adb를 찾지 못함: D:\\sdk\\platform-tools\\adb.exe' }),
      'emulator.start': () => make({ notice: 'Pixel_8_A: 이미 켜기 진행 중이라 무시함' })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: /^adb를 찾지 못함/ }))
  await view.press({ text: '켜기' })
  assert.ok(view.find({ text: 'Pixel_8_A: 이미 켜기 진행 중이라 무시함' }))
  await view.press({ text: '새로고침' })
  assert.ok(!view.find({ text: 'Pixel_8_A: 이미 켜기 진행 중이라 무시함' }), 'a notice lasts until the next status')
  await view.unmount()

  const failing = mockHost({ requests: { 'emulator.status': () => off() } })
  const second = await mount(panel, { host: failing })
  await second.press({ text: '켜기' })
  assert.ok(second.find({ text: /^마지막 결과: 요청 실패: unknown_method/ }), JSON.stringify(second.summary()))
  await second.unmount()
})

test('newer() orders by time, then by counter', () => {
  const a = { ...off(), at: 5, seq: 1 }
  assert.ok(panel.newer({ ...a, at: 6, seq: 0 }, a))
  assert.ok(panel.newer({ ...a, seq: 2 }, a))
  assert.ok(!panel.newer({ ...a, at: 4, seq: 9 }, a))
  assert.ok(panel.newer(a, null))
})
