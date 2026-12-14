'use client'
import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api, messageOf, postUrl, timeLabel } from '../lib/api'
import { scheduledAgentPrompt } from '../lib/public-site/agent-connection'
import { deliveryState } from '../lib/delivery-state'
import { CopyButton, Field, Modal, Notice, useAction } from './ui'
import { EmailReplyPermission } from './email-reply-permission'

export const scheduledSetupUrl = '/dashboard/?view=agents&connect=scheduled'

export function senderApiBase() {
  return process.env.NEXT_PUBLIC_AGENTPUBLISH_API || process.env.NEXT_PUBLIC_AGENTFEED_API || location.origin + '/api'
}

const shellValue = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
const configuration = 'AGENTPUBLISH_API_KEY=<scoped credential from private storage>\nAGENTPUBLISH_API=<issuing API base>'

function RuntimeTest({ file }: { file?: string }) {
  const [testId] = useState(() => 'digest-test-' + crypto.randomUUID())
  const command = 'agentpublish email --test --idempotency-key ' + testId + ' --wait' +
    (file ? ' --credential-file ' + file : '')
  return (
    <section className="ap-stack ap-setup-step">
      <h3>Send a test from the scheduled job</h3>
      <p>Run this command as the deployed job, with its usual settings. It emails a sample to the approved inbox and prints the receipt.</p>
      <pre>{command}</pre>
      <CopyButton value={command} label="Copy test send" />
      <p className="ap-note">Keep this command for retries. The test does not count toward the daily schedule.</p>
    </section>
  )
}

function StorageOptions({ request }: { request?: { name: string; email: string } }) {
  const [storage, setStorage] = useState<'file' | 'secret'>('file')
  const [newFile] = useState(() => '"$HOME/.agentpublish-' + crypto.randomUUID() + '.json"')
  const saved = storage === 'file'
  const file = request ? newFile : '"${CONNECTION_FILE:?Set CONNECTION_FILE to your saved private file path}"'
  const connectCommand = request && [
    'export AGENTPUBLISH_API=' + shellValue(senderApiBase()),
    'agentpublish connect --email ' + shellValue(request.email) + ' --name ' + shellValue(request.name) + ' \\',
    '  --credential-file ' + file,
  ].join('\n')
  return (
    <>
      <Field label="Where will the job keep its connection?">
        <select value={storage} onChange={event => setStorage(event.target.value as typeof storage)}>
          <option value="file">Private file on the computer that runs the job</option>
          <option value="secret">Deployment secret manager</option>
        </select>
      </Field>
      <p className="ap-note">From a Node.js 24 checkout, use <code>node packages/cli/bin/agentfeed.mjs</code> in place of <code>agentpublish</code>.</p>
      {connectCommand && (
        <section className="ap-stack ap-setup-step">
          <h3>Request approval</h3>
          <p>{saved
            ? 'Run this on the job’s computer as the user that runs it.'
            : 'Run this where you can import a private file into your deployment’s secret manager.'} Leave the command running. Open the approval email and match the agent name and request ID.</p>
          <pre>{connectCommand}</pre>
          <CopyButton value={connectCommand} label="Copy connection command" />
        </section>
      )}
      {saved
        ? <p className="ap-note">The CLI saves the approved connection in this file. {request
          ? 'Keep its path for future runs.'
          : <>Set <code>CONNECTION_FILE</code> to the saved path from the CLI before running the test.</>}</p>
        : <><p>Use your deployment’s private secret import to read <code>api_key</code> and <code>api</code> from the saved connection. Map them to these variables in the scheduled job.</p>
            <pre>{configuration}</pre>
            <p className="ap-note">Use the API that issued this key, including its path. Keep the key in secret storage and turn off command tracing.</p></>}
      <RuntimeTest file={saved ? file : undefined} />
      <a href="/docs/scheduled-agents/">Scheduled sender guide and Python example</a>
    </>
  )
}

export function ScheduledSetup({ email, onClose }: { email: string; onClose: () => void }) {
  const [name, setName] = useState('')
  const nameInput = useRef<HTMLInputElement>(null)
  useEffect(() => { nameInput.current?.focus() }, [])
  const validName = name.trim().length > 0 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)
  const sender = { name: name.trim(), email }
  const prompt = validName && scheduledAgentPrompt(location.origin, senderApiBase(), sender)
  return (
    <Modal title="Connect a scheduled agent" onClose={onClose}>
      <div className="ap-stack">
        <Field label="Name to show in the approval email">
          <input ref={nameInput} autoComplete="off" maxLength={100} value={name} onChange={event => setName(event.target.value)} placeholder="Reddit Research Digest" />
        </Field>
        <p>Destination · <strong><bdi>{email}</bdi></strong></p>
        {!validName && <p>{name.trim() ? 'Use a single line of visible text for the agent name.' : 'Enter your agent’s name to get its setup instructions.'}</p>}
        {prompt && <>
          <section className="ap-stack ap-setup-step">
            <h3>Paste this into your agent’s chat</h3>
            <p className="ap-setup-prompt">{prompt}</p>
            <CopyButton value={prompt} label="Copy instructions for my agent" />
          </section>
          <details className="ap-setup-options">
            <summary>Set up from a terminal</summary>
            <div className="ap-stack"><StorageOptions request={sender} /></div>
          </details>
        </>}
      </div>
    </Modal>
  )
}

interface ConnectionStatus {
  approved_at: string
  destination: string
  first_send_received_at: string | null
  delivered_at: string | null
  delivery_history_pending?: boolean
  credential_status: 'active' | 'revoked' | 'expired'
  replies_available: boolean
  allow_replies: boolean
  last_attempt: null | {
    accepted_at: string
    message_id: string
    provider_confirmation: boolean
    status: string
    test: boolean | null
  }
}

export function ConnectionProgress({ workspace, agentId, version }: {
  workspace: string; agentId: string; version: number
}) {
  const [result, setResult] = useState<ConnectionStatus>(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(true),
    [revision, setRevision] = useState(0)
  const permission = useAction()
  const changePermission = (allow_replies: boolean) => {
    void permission.run(async () => {
      const saved = await api<{ allow_replies: boolean }>('/v1/agents/' + encodeURIComponent(agentId) + '/email-replies', {
        method: 'PUT', workspace, body: { allow_replies },
      })
      setResult(current => current && { ...current, allow_replies: saved.allow_replies })
      setRevision(v => v + 1)
    })
  }
  useEffect(() => {
    const ctl = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    setBusy(true)
    setError('')
    api<ConnectionStatus>('/v1/agents/' + encodeURIComponent(agentId) + '/connection-status', { workspace, signal: ctl.signal })
      .then(next => { if (!ctl.signal.aborted) setResult(next) })
      .catch(e => { if (!ctl.signal.aborted) setError(messageOf(e)) })
      .finally(() => {
        if (ctl.signal.aborted) return
        setBusy(false)
        timer = setTimeout(() => setRevision(v => v + 1), 30_000)
      })
    return () => { ctl.abort(); clearTimeout(timer) }
  }, [agentId, workspace, version, revision])
  const attempt = result?.last_attempt
  const outcome = attempt && deliveryState(attempt.status)
  return (
    <section className="ap-stack" aria-label="Connection progress">
      <div className="ap-row split">
        <h3>Connection progress</h3>
        <button className="ap-icon" aria-label="Refresh connection progress" disabled={busy} onClick={() => setRevision(v => v + 1)}><RefreshCw size={15} /></button>
      </div>
      <Notice>{error}</Notice>
      {!result && busy && <p role="status">Checking the connection…</p>}
      {result && <>
        <p>Destination · <strong><bdi>{result.destination}</bdi></strong></p>
        <dl className="ap-milestones">
          <div><dt>Approved</dt><dd>{timeLabel(result.approved_at)}</dd></div>
          <div><dt>First send received</dt><dd>{result.first_send_received_at ? timeLabel(result.first_send_received_at) : 'Waiting for the sender'}</dd></div>
          <div><dt>Delivered</dt><dd>{result.delivered_at ? timeLabel(result.delivered_at) :
            result.delivery_history_pending ? 'Checking earlier receipts' : 'No provider confirmation yet'}</dd></div>
        </dl>
        {result.credential_status === 'active' && result.replies_available && <>
          <EmailReplyPermission settings checked={result.allow_replies} disabled={busy || permission.busy}
            onChange={changePermission} />
          <Notice>{permission.error}</Notice>
        </>}
        {result.credential_status !== 'active' ? <div>
          <strong>{result.credential_status === 'expired' ? 'Credential expired' : 'Credential revoked'}</strong>
          <p>Start a new connection on the sender with a fresh private file, approve the email, and update the job’s saved connection.</p>
          <a href={scheduledSetupUrl}>Reconnect the scheduled agent</a>
        </div> : null}
        {attempt && outcome && <div className="ap-attempt">
          <h3>Last attempt</h3>
          <p>{timeLabel(attempt.accepted_at)} · {attempt.test == null ? 'Send received' : attempt.test ? 'Test send' : 'Routine send'}</p>
          <strong>{outcome.label}</strong>
          <p className="ap-note">{outcome.description}</p>
          <p>Message ID · <code>{attempt.message_id}</code></p>
          <a href={postUrl(attempt.message_id) + '#delivery'}>View delivery detail</a>
        </div>}
        {result.credential_status === 'active' && <details className="ap-setup-options" open={!attempt}>
          <summary>{attempt ? 'Set up or test the sender again' : 'Send your first test email'}</summary>
          <div className="ap-stack"><StorageOptions /></div>
        </details>}
      </>}
    </section>
  )
}
