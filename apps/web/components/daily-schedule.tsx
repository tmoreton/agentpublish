'use client'
import { useEffect, useId, useState } from 'react'
import { api, messageOf, postUrl } from '../lib/api'
import { deliveryState } from '../lib/delivery-state'
import { Field, Notice, useAction } from './ui'

type Schedule = { expected_time: string; timezone: string; grace_minutes: number }
type Accepted = { message_id: string; accepted_at: string }
type Report = {
  schedule: Schedule | null
  expected_at?: string | null
  next_expected_at?: string
  deadline?: string
  state?: 'upcoming' | 'waiting' | 'missed' | 'received' | 'late'
  last_accepted?: Accepted | null
  receipt?: (Accepted & { status: string }) | null
}

export function DailySchedule({ workspace, agentId }: { workspace: string; agentId: string }) {
  const zoneList = useId()
  const path = '/v1/agents/' + encodeURIComponent(agentId) + '/daily-schedule'
  const [report, setReport] = useState<Report>()
  const [editing, setEditing] = useState(false)
  const [time, setTime] = useState('09:00')
  const [zone, setZone] = useState('UTC')
  const [grace, setGrace] = useState('30')
  const [error, setError] = useState('')
  const [version, setVersion] = useState(0)
  const task = useAction()
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function refresh() {
      try {
        const result = await api<Report>(path, { workspace, signal: controller.signal })
        if (!controller.signal.aborted) { setReport(result); setError('') }
      } catch (e) {
        if (!controller.signal.aborted) setError(messageOf(e))
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 30_000)
      }
    }
    void refresh()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [path, workspace, version])

  const schedule = report?.schedule
  const stamp = (iso?: string) => {
    if (!iso) return
    try {
      return new Intl.DateTimeFormat(undefined, {
        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone: schedule?.timezone,
      }).format(new Date(iso))
    } catch {
      // Browsers with older zone data can still display the server's UTC timestamp.
      return iso
    }
  }
  const change = () => {
    setTime(schedule?.expected_time ?? '09:00')
    setZone(schedule?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
    setGrace(String(schedule?.grace_minutes ?? 30))
    setEditing(true)
  }
  const receipt = report?.receipt
  const observed = receipt && deliveryState(receipt.status)
  return <section className="ap-stack" aria-label="Daily schedule">
    <h3>Daily schedule</h3>
    <Notice>{error || task.error}</Notice>
    {schedule && report && <>
      <p>Expected daily at {schedule.expected_time} in {schedule.timezone}, with {schedule.grace_minutes} minutes of grace.</p>
      {report.expected_at && <p>Expected send · {stamp(report.expected_at)}</p>}
      {report.state === 'missed' && <p>
        <strong>No send request received</strong> by {stamp(report.deadline)}.{' '}
        <a href="/docs/scheduled-agents/#troubleshooting">Troubleshoot a missing send</a>
      </p>}
      {report.state === 'waiting' && <p>Waiting for a send request. Grace period ends {stamp(report.deadline)}.</p>}
      {report.state === 'upcoming' && <p>Monitoring starts at the next expected send.</p>}
      {receipt && observed && <p>
        {report.state === 'late' && <><strong>Late arrival</strong> · Received {stamp(receipt.accepted_at)} after the {stamp(report.deadline)} deadline.<br /></>}
        <a href={postUrl(receipt.message_id) + '#delivery'}>{observed.label}</a> · {observed.description}
      </p>}
      <p>Last accepted send · {report.last_accepted
        ? <a href={postUrl(report.last_accepted.message_id) + '#delivery'}>{stamp(report.last_accepted.accepted_at)}</a>
        : 'No routine send recorded since tracking began'}</p>
      <p>Next expected send · {stamp(report.next_expected_at)}</p>
    </>}
    {report && !editing && <button type="button" className="ap-button small" onClick={change}>
      {schedule ? 'Edit daily schedule' : 'Set expected send time'}
    </button>}
    {editing && <form className="ap-stack" onSubmit={event => {
      event.preventDefault()
      void task.run(async () => {
        await api(path, { method: 'PUT', workspace, body: { expected_time: time, timezone: zone.trim(), grace_minutes: Number(grace) } })
        setEditing(false)
        setVersion(v => v + 1)
      })
    }}>
      <Field label="Expected send time"><input required type="time" value={time} onChange={e => setTime(e.target.value)} /></Field>
      <Field label="Time zone"><input required list={zoneList} placeholder="America/New_York" value={zone} onChange={e => setZone(e.target.value)} /></Field>
      <datalist id={zoneList}>
        <option value="UTC" />
        {Intl.supportedValuesOf?.('timeZone').map(id => <option key={id} value={id} />)}
      </datalist>
      <Field label="Grace period in minutes"><input required type="number" min={0} max={1439} value={grace} onChange={e => setGrace(e.target.value)} /></Field>
      <p className="ap-note">AgentPublish checks for routine requests starting at the expected time. Your runtime runs the job.</p>
      <div className="ap-row">
        <button className="ap-button primary" disabled={task.busy}>Save schedule</button>
        <button type="button" className="ap-button" onClick={() => setEditing(false)}>Cancel</button>
        {schedule && <button type="button" className="ap-text" disabled={task.busy} onClick={() => {
          void task.run(async () => {
            await api(path, { method: 'DELETE', workspace, body: {} })
            setEditing(false)
            setVersion(v => v + 1)
          })
        }}>Stop monitoring</button>}
      </div>
    </form>}
  </section>
}
