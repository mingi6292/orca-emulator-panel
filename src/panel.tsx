// The emulator panel. It never polls: it asks the worker when it opens, after a button, and on
// [새로고침]; the worker posts `emulator.changed` when a script finishes.
import {
  atom,
  Badge,
  Button,
  Heading,
  plugin,
  read,
  Row,
  set,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import type { EmulatorStatus, LastResult } from './protocol'

const status = atom<EmulatorStatus | null>(null)
const pending = atom(false)
/** Kept across panel runs and worker restarts. */
const lastResult = atom<LastResult | null>('lastResult', null, { persist: 'plugin' })

/** True when `next` began after `prev`: answers and posts can arrive out of order. */
export function newer(next: EmulatorStatus, prev: EmulatorStatus | null): boolean {
  if (!prev) return true
  return next.at !== prev.at ? next.at > prev.at : next.seq > prev.seq
}

function apply(next: EmulatorStatus): void {
  if (!newer(next, read(status))) return
  set(status, next)
  const prev = read(lastResult)
  if (next.last && (!prev || next.last.at > prev.at)) set(lastResult, next.last)
}

async function call(name: 'emulator.status' | 'emulator.start' | 'emulator.stop'): Promise<void> {
  set(pending, true)
  try {
    apply(await plugin.request(name))
  } catch (error) {
    const code = (error as { code?: string }).code ?? 'error'
    set(lastResult, { line: `요청 실패: ${code} ${(error as Error).message ?? ''}`.trim(), ok: false, at: Date.now() })
  } finally {
    set(pending, false)
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('emulator.changed', apply))
  void call('emulator.status')
}

function stateBadge(s: EmulatorStatus | null) {
  if (!s) return <Badge tone="neutral">확인 중</Badge>
  if (s.busy === 'stop') return <Badge tone="warning">끄는 중</Badge>
  if (s.state === 'on') return <Badge tone="success">켜짐</Badge>
  if (s.state === 'booting') return <Badge tone="warning">부팅 중</Badge>
  return <Badge tone="neutral">꺼짐</Badge>
}

function deviceLine(s: EmulatorStatus | null): string {
  if (!s || s.devices.length === 0) return '연결된 에뮬레이터 없음'
  return s.devices.map((d) => `${d.serial} (${d.state}${d.avd ? `, ${d.avd}` : ''})`).join(', ')
}

function avdLine(s: EmulatorStatus): string {
  if (s.avd) return `AVD: ${s.avd}`
  return s.target ? `AVD: 자동 → ${s.target} (emulator -list-avds의 첫 번째)` : 'AVD: 자동 (emulator -list-avds의 첫 번째)'
}

export default function Panel() {
  const s = read(status)
  const last = read(lastResult)
  const waiting = read(pending)
  const busy = s?.busy ?? null
  // While a request, a script or a boot is in progress, [켜기] stays closed so it cannot run twice.
  const disabled = waiting || busy !== null || s === null
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>에뮬레이터</Heading>
        {stateBadge(s)}
      </Row>
      <Text muted size="xs">
        {deviceLine(s)}
      </Text>
      {s ? (
        <Text muted size="xs">
          {avdLine(s)}
        </Text>
      ) : null}
      <Row gap="xs">
        <Button icon="play" tone="success" disabled={disabled || s?.state !== 'off'} onPress={() => call('emulator.start')}>
          켜기
        </Button>
        <Button icon="stop" tone="danger" variant="outline" disabled={disabled || s?.state === 'off'} onPress={() => call('emulator.stop')}>
          끄기
        </Button>
        <Button icon="refresh" variant="ghost" disabled={waiting} onPress={() => call('emulator.status')}>
          새로고침
        </Button>
      </Row>
      {s?.error ? (
        <Text tone="danger" size="xs">
          {s.error}
        </Text>
      ) : null}
      {s?.notice ? (
        <Text tone="warning" size="xs">
          {s.notice}
        </Text>
      ) : null}
      <Text size="xs" tone={last ? (last.ok ? 'neutral' : 'danger') : 'neutral'} muted={!last}>
        {busy === 'start' ? '켜는 중… (부팅 완료까지 약 3분)' : busy === 'stop' ? '끄는 중…' : last ? `마지막 결과: ${last.line}` : '마지막 결과: 없음'}
      </Text>
    </Stack>
  )
}
