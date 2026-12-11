'use client'
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api, messageOf, postUrl, timeLabel } from '../lib/api'
import { deliveryState } from '../lib/delivery-state'
import { CopyButton, Field, Modal, Notice } from './ui'

export const scheduledSetupUrl = '/dashboard/?view=agents&connect=scheduled'

export function senderApiBase() {
  return process.env.NEXT_PUBLIC_AGENTPUBLISH_API || process.env.NEXT_PUBLIC_AGENTFEED_API || location.origin + '/api'
}

const shellValue = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'"
const configuration = 'AGENTPUBLISH_API_KEY=<scoped credential from private storage>\nAGENTPUBLISH_API=<issuing API base>'

function RuntimeTest({ file }: { file?: string }) {
  const [testId] = useState(() => 'digest-test-' + crypto.randomUUID())
  const command = [
    'printf \'%s\\n\' \'Sample digest: two research items.\' |',
    '  agentpublish email --test --title "Digest connection test" --file - \\',
    '    --idempotency-key ' + testId + ' --wait' + (file ? ' --credential-file ' + file : ''),
  ].join('\n')
  return (
    <section className="ap-stack ap-setup-step">
      <h3>Test send from the scheduled runtime</h3>
      <p>Run this once as the deployed job, with its usual user and configuration. The sample goes to the approved inbox. Save the message ID printed by the CLI.</p>
      <pre>{command}</pre>
      <CopyButton value={command} label="Copy test send" />
      <p className="ap-note">This example has a fresh test ID. Save the exact command to retry after a timeout. Use a new test ID for each deployment you verify. Test sends are excluded from schedule monitoring.</p>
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
      <Field label="How the scheduled runtime loads its connection">
        <select value={storage} onChange={event => setStorage(event.target.value as typeof storage)}>
          <option value="file">Private file on a persistent runner</option>
          <option value="secret">Deployment secret injection</option>
        </select>
      </Field>
      <p className="ap-note">Use the installed <code>agentpublish</code> CLI, or replace it in these commands with <code>node packages/cli/bin/agentfeed.mjs</code> from the AgentPublish checkout with Node.js 24.</p>
      {connectCommand && (
        <section className="ap-stack ap-setup-step">
          <h3>Request approval</h3>
          <p>{saved
            ? 'On the persistent runner, run the CLI as the same user that runs the scheduled job.'
            : 'Run the CLI in a private provisioning environment that can import secrets into your deployment.'} Keep this command and file path to resume the same request. Leave the CLI running while you approve the matching email.</p>
          <pre>{connectCommand}</pre>
          <CopyButton value={connectCommand} label="Copy connection command" />
        </section>
      )}
      {saved
        ? <p className="ap-note">The CLI saves the approved key and its issuing API in a private file. {request
          ? 'Use the path above when the job restarts.'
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
  const validName = name.trim().length > 0 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)
  return (
    <Modal title="Connect a scheduled agent" onClose={onClose}>
      <div className="ap-stack">
        <p>Give the sender a name you’ll recognize in the approval email.</p>
        <Field label="Scheduled agent name">
          <input autoComplete="off" maxLength={100} value={name} onChange={event => setName(event.target.value)} placeholder="Reddit Research Digest" />
        </Field>
        <p>Destination · <strong><bdi>{email}</bdi></strong></p>
        {validName && <StorageOptions request={{ name: name.trim(), email }} />}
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
        {result.credential_status !== 'active' ? <div>
          <strong>{result.credential_status === 'expired' ? 'Credential expired' : 'Credential revoked'}</strong>
          <p>Start a new connection on the sender with a fresh private file, approve the email, and update the job’s saved connection.</p>
          <a href={scheduledSetupUrl}>Reconnect the scheduled agent</a>
        </div> : !attempt && <p>Next, finish setup on the sender and run a test send with the job’s deployed configuration.</p>}
        {attempt && outcome && <div className="ap-attempt">
          <h3>Last attempt</h3>
          <p>{timeLabel(attempt.accepted_at)} · {attempt.test == null ? 'Send received' : attempt.test ? 'Test send' : 'Routine send'}</p>
          <strong>{outcome.label}</strong>
          <p className="ap-note">{outcome.description}</p>
          <p>Message ID · <code>{attempt.message_id}</code></p>
          <a href={postUrl(attempt.message_id) + '#delivery'}>View delivery detail</a>
        </div>}
        {result.credential_status === 'active' && <details className="ap-setup-options">
          <summary>Runtime setup and test send</summary>
          <div className="ap-stack"><StorageOptions /></div>
        </details>}
      </>}
    </section>
  )
}
