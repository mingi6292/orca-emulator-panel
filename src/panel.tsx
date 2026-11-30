// The emulator panel. It never polls: it asks the worker when it opens (reading the AVD list),
// after a button, and on [새로고침] (reading the AVD list again); the worker posts
// `emulator.changed` when a script finishes and when the `avd` setting changes.
import {
  atom,
  Badge,
  Button,
  Heading,
  List,
  ListItem,
  plugin,
  read,
  Row,
  set,
  Stack,
  Text,
  type PanelContext
} from 'orca'
import type { AvdStatus, EmulatorStatus, LastResult } from './protocol'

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

async function call(ask: () => Promise<EmulatorStatus>): Promise<void> {
  set(pending, true)
  try {
    apply(await ask())
  } catch (error) {
    const code = (error as { code?: string }).code ?? 'error'
    set(lastResult, { line: `요청 실패: ${code} ${(error as Error).message ?? ''}`.trim(), ok: false, at: Date.now() })
  } finally {
    set(pending, false)
  }
}

const refresh = () => call(() => plugin.request('emulator.status', { refresh: true }))

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('emulator.changed', apply))
  void refresh()
}

function badge(a: Pick<AvdStatus, 'state' | 'busy'> | null) {
  if (!a) return <Badge tone="neutral">확인 중</Badge>
  if (a.busy === 'stop') return <Badge tone="warning">끄는 중</Badge>
  if (a.state === 'on') return <Badge tone="success">켜짐</Badge>
  if (a.state === 'booting') return <Badge tone="warning">부팅 중</Badge>
  return <Badge tone="neutral">꺼짐</Badge>
}

function deviceLine(s: EmulatorStatus | null): string {
  if (!s || s.devices.length === 0) return '연결된 에뮬레이터 없음'
  return s.devices.map((d) => `${d.serial} (${d.state}${d.avd ? `, ${d.avd}` : ''})`).join(', ')
}

function avdLine(s: EmulatorStatus): string {
  if (!s.selected) return '선택한 기기: 없음 (emulator -list-avds가 비어 있음)'
  if (!s.avd) return `선택한 기기: ${s.selected} (설정이 비어 있어 목록의 첫 번째)`
  return `선택한 기기: ${s.selected}`
}

function progress(s: EmulatorStatus | null, last: LastResult | null): string {
  const working = (s?.avds ?? []).filter((a) => a.busy)
  if (working.length > 0) {
    return working.map((a) => (a.busy === 'start' ? `${a.name} 켜는 중… (부팅 완료까지 약 3분)` : `${a.name} 끄는 중…`)).join(' · ')
  }
  return last ? `마지막 결과: ${last.line}` : '마지막 결과: 없음'
}

export default function Panel() {
  const s = read(status)
  const last = read(lastResult)
  const waiting = read(pending)
  const selected = s?.avds.find((a) => a.name === s.selected) ?? null
  const busy = selected?.busy ?? null
  // While a request runs or the selected AVD has a job, its buttons stay closed so a script cannot run twice.
  const closed = waiting || busy !== null || !selected
  const avd = s?.selected ?? ''
  return (
    <Stack gap="md">
      <Row justify="between">
        <Heading>에뮬레이터</Heading>
        {badge(s ? selected : null)}
      </Row>
      {s && s.avds.length > 0 ? (
        <List label="기기 (AVD)">
          {s.avds.map((a) => (
            <ListItem
              title={a.name}
              description={a.listed ? undefined : 'emulator -list-avds에 없음'}
              icon="layers"
              current={a.name === s.selected}
              disabled={waiting}
              onPress={a.name === s.selected ? undefined : () => call(() => plugin.request('emulator.select', { avd: a.name }))}
            >
              {badge(a)}
            </ListItem>
          ))}
        </List>
      ) : s ? (
        <Text muted size="xs">
          AVD 없음: Android Studio의 Device Manager에서 만든 뒤 [새로고침]을 누르세요
        </Text>
      ) : null}
      {s ? (
        <Text muted size="xs">
          {avdLine(s)}
        </Text>
      ) : null}
      <Row gap="xs">
        <Button
          icon="play"
          tone="success"
          disabled={closed || selected?.state !== 'off'}
          onPress={() => call(() => plugin.request('emulator.start', { avd }))}
        >
          켜기
        </Button>
        <Button
          icon="stop"
          tone="danger"
          variant="outline"
          disabled={closed || selected?.state === 'off'}
          onPress={() => call(() => plugin.request('emulator.stop', { avd }))}
        >
          끄기
        </Button>
        <Button icon="refresh" variant="ghost" disabled={waiting} onPress={refresh}>
          새로고침
        </Button>
      </Row>
      <Text muted size="xs">
        {deviceLine(s)}
      </Text>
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
      <Text size="xs" tone={last && !last.ok && !(s?.avds ?? []).some((a) => a.busy) ? 'danger' : 'neutral'} muted={!last}>
        {progress(s, last)}
      </Text>
    </Stack>
  )
}
