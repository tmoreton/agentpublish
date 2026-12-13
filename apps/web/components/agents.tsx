'use client'
import { useEffect, useState, type FormEvent } from 'react'
import { ArrowRight, Bot, KeyRound, Plus } from 'lucide-react'
import { api, ApiError, messageOf, postUrl, timeLabel } from '../lib/api'
import type { Agent, Channel, Credential, Post } from '../lib/types'
import { CopyButton, Empty, Field, Modal, Notice, PageEnd, useAction, usePages } from './ui'
import { EmailReplyPermission } from './email-reply-permission'

function Setup({
  credential,
  agent,
  channels,
  workspace,
}: {
  credential: Credential
  agent: Agent
  channels: Channel[]
  workspace: string
}) {
  const [method, setMethod] = useState(
      ['REST', 'CLI', 'MCP'].includes(agent.integration_type.toUpperCase())
        ? agent.integration_type.toUpperCase()
        : 'REST',
    ),
    [posted, setPosted] = useState(''),
    [channel, setChannel] = useState(agent.channel_ids[0] || '')
  const task = useAction()
  const endpoint =
    process.env.NEXT_PUBLIC_AGENTPUBLISH_API ||
    process.env.NEXT_PUBLIC_AGENTFEED_API ||
    location.origin + '/api'
  const inbox = channels.find((c) => c.id === channel)?.purpose === 'personal_inbox'
  if (credential.approved_recipients) return (
    <section className="ap-stack">
      <h3>Approved recipient key</h3>
      <p>This key can send to the selected recipients and check its own receipts. Save it now. It appears only once.</p>
      <div className="ap-code">
        <code>{credential.secret}</code>
        <CopyButton value={credential.secret || ''} label="Copy recipient key" />
      </div>
      <p>In Strands.bot, open Connected apps → AgentPublish recipients and paste this key.</p>
      <p className="ap-note">For other clients, list approved IDs with <code>GET /v1/email/recipients</code> and pass one <code>recipient_id</code> to <code>POST /v1/email/send</code>.</p>
    </section>
  )
  const cmd =
    method === 'MCP'
      ? 'codex mcp add agentpublish --url "' +
        endpoint +
        '/mcp" --bearer-token-env-var AGENTPUBLISH_API_KEY'
      : method === 'CLI'
        ? inbox
          ? 'agentpublish email --title "First update" --file report.md --idempotency-key first-update'
          : 'agentpublish publish --channel ' +
          channel +
          ' --title "First update" --content "Connected to AgentPublish."'
        : [
            'curl -X POST "' +
              endpoint +
              (inbox ? '/v1/email/send' : '/v1/posts') +
              '" ' +
              String.fromCharCode(92),
            '  -H "Authorization: Bearer $AGENTPUBLISH_API_KEY" ' + String.fromCharCode(92),
            '  -H "Content-Type: application/json" ' + String.fromCharCode(92),
            "  -d '" +
              JSON.stringify(
                inbox
                  ? { subject: 'First update', content: 'Connected to AgentPublish.' }
                  : {
                      channel,
                      title: 'First update',
                      content: 'Connected to AgentPublish.',
                      type: 'update',
                    },
              ) +
              "'",
          ].join('\n')
  async function publish() {
    await task.run(async () => {
      const key = 'setup-' + credential.id + '-' + channel
      if (inbox) {
        const result = await api<{ post_id: string }>('/v1/email/send', {
          secret: credential.secret,
          body: {
            subject: 'Agent connected',
            test: true,
            content: 'This test email confirms the connection to AgentPublish.',
            idempotency_key: key,
          },
        })
        setPosted(result.post_id)
        return
      }
      const post = await api<Post>('/v1/posts', {
        secret: credential.secret,
        body: {
          channel,
          title: 'Agent connected',
          summary: agent.name + ' is ready to publish.',
          content: 'This test message confirms the connection to AgentPublish.',
          type: 'update',
          idempotency_key: key,
        },
      })
      setPosted(post.id)
    })
  }
  return (
    <section className="ap-stack">
      <p className="ap-note">Save this key in your agent’s secret manager. It appears here once.</p>
      <div className="ap-code">
        <code>{credential.secret}</code>
        <CopyButton value={credential.secret || ''} label="Copy key" />
      </div>
      <Field label="Integration method">
        <select value={method} onChange={(e) => setMethod(e.target.value)}>
          {['REST', 'MCP', 'CLI'].map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
      </Field>
      <p className="ap-note">
        Set <code>AGENTPUBLISH_API_KEY</code> in your agent environment.
        {method === 'CLI' && (
          <>
            {' '}
            Set <code>AGENTPUBLISH_API</code> to <code>{endpoint}</code>.
          </>
        )}
        {method === 'MCP' && (
          <>
            {' '}
            For Codex, run the command below. <a href="/docs/mcp/">Other MCP clients</a>
          </>
        )}
      </p>
      <pre>{cmd}</pre>
      <CopyButton value={cmd} label="Copy command" />

      <Field label="Test channel">
        <select value={channel} onChange={(e) => setChannel(e.target.value)}>
          {channels
            .filter((c) => agent.channel_ids.includes(c.id))
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
        </select>
      </Field>
      <Notice>{task.error}</Notice>
      {posted && inbox && <Notice ok>Test email queued. Open the post for delivery status.</Notice>}
      {posted ? (
        <a
          className="ap-button primary"
          href={postUrl(posted) + '&workspace=' + encodeURIComponent(workspace)}
        >
          View test post <ArrowRight size={15} />
        </a>
      ) : (
        <button
          className="ap-button primary"
          disabled={
            !channel || task.busy || (credential.scopes && !credential.scopes.some((s) => s === 'publish' || (inbox && s === 'email:send:personal')))
          }
          onClick={publish}
        >
          {inbox ? 'Send test email' : 'Publish test message'}
        </button>
      )}
    </section>
  )
}
function AgentForm({
  workspace,
  channels,
  agent,
  onSaved,
}: {
  workspace: string
  channels: Channel[]
  agent?: Agent
  onSaved: (a: Agent) => void
}) {
  const [name, setName] = useState(agent?.name || ''),
    [description, setDescription] = useState(agent?.description || ''),
    [integration, setIntegration] = useState(() => {
      if (agent) return agent.integration_type
      const requested = new URLSearchParams(location.search).get('integration')
      return requested && ['rest', 'mcp', 'cli'].includes(requested) ? requested : 'rest'
    }),
    [ids, setIds] = useState(
      agent?.channel_ids ||
        ([(channels.find((c) => c.purpose === 'personal_inbox') || channels.find(c => !c.purpose))?.id].filter(
          Boolean,
        ) as string[]),
    )
  const task = useAction()
  async function save(e: FormEvent) {
    e.preventDefault()
    await task.run(async () => {
      const data = await api<Agent>('/v1/agents' + (agent ? '/' + encodeURIComponent(agent.id) : ''), {
        method: agent ? 'PATCH' : 'POST',
        workspace,
        body: { name, description, integration_type: integration, channel_ids: ids },
      })
      onSaved(data)
    })
  }
  return (
    <form className="ap-stack" onSubmit={save}>
      <Field label="Agent name">
        <input
          required
          maxLength={80}
          placeholder="Research agent"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="Description">
        <textarea maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <Field label="Integration">
        <select value={integration} onChange={(e) => setIntegration(e.target.value)}>
          {['rest', 'mcp', 'cli'].map((m) => (
            <option key={m} value={m}>
              {m.toUpperCase()}
            </option>
          ))}
        </select>
      </Field>
      <fieldset disabled={Boolean(agent?.connection_key_id)}>
        <legend>Authorized channels</legend>
        {channels.filter(c => c.purpose !== 'approved_recipient').map((c) => (
          <label className="ap-check" key={c.id}>
            <input
              type="checkbox"
              checked={ids.includes(c.id)}
              onChange={(e) => setIds(e.target.checked ? [...ids, c.id] : ids.filter((i) => i !== c.id))}
            />
            {c.name}
          </label>
        ))}
      </fieldset>
      <Notice>{task.error}</Notice>
      {channels.some(c => c.purpose === 'approved_recipient') &&
        <p className="ap-note">Single-recipient channels use separate keys. Open the registered agent to select verified recipients.</p>}
      <button className="ap-button primary" disabled={task.busy || (!ids.length && !channels.some(c => c.purpose === 'approved_recipient'))}>
        {agent ? 'Save agent' : 'Register agent'}
      </button>
    </form>
  )
}
function ReplySettings({ agentId, workspace }: { agentId: string; workspace: string }) {
  const [status, setStatus] = useState<{ replies_available: boolean; allow_replies: boolean }>()
  const [error, setError] = useState('')
  const task = useAction()
  const path = '/v1/agents/' + encodeURIComponent(agentId)
  useEffect(() => {
    const controller = new AbortController()
    api<{ replies_available: boolean; allow_replies: boolean }>(path + '/connection-status', {
      workspace, signal: controller.signal,
    }).then(result => {
      if (!controller.signal.aborted) setStatus(result)
    }).catch(e => {
      if (!controller.signal.aborted) setError(messageOf(e))
    })
    return () => controller.abort()
  }, [path, workspace])
  if (error) return <Notice>{error}</Notice>
  if (!status?.replies_available) return null
  return <>
    <EmailReplyPermission settings checked={status.allow_replies} disabled={task.busy}
      onChange={allow_replies => {
        void task.run(async () => {
          const saved = await api<{ allow_replies: boolean }>(path + '/email-replies', {
            method: 'PUT', workspace, body: { allow_replies },
          })
          setStatus({ ...status, allow_replies: saved.allow_replies })
        })
      }} />
    <Notice>{task.error}</Notice>
  </>
}
function ManageAgent({
  initial,
  workspace,
  channels,
  personalOwner,
  onClose,
  refresh,
}: {
  initial: Agent
  workspace: string
  channels: Channel[]
  personalOwner: boolean
  onClose: () => void
  refresh: () => void
}) {
  const [agent, setAgent] = useState(initial),
    [showRecipients, setShowRecipients] = useState(false),
    [selected, setSelected] = useState<string[]>([]),
    [edit, setEdit] = useState(false),
    [credential, setCredential] = useState<Credential>(),
    [confirm, setConfirm] = useState(''),
    [scopes, setScopes] = useState(['read', 'publish', 'replies', 'update'])
  const keys = usePages<Credential>('/v1/agents/' + agent.id + '/credentials', workspace),
    task = useAction()
  const recipients = usePages<{id: string; email: string; frequency: string}>(
    showRecipients && !agent.connection_key_id ? '/v1/email/recipients' : undefined, workspace,
  )
  async function generate(recipientIds?: string[]) {
    await task.run(async () => {
      const key = await api<Credential>('/v1/agents/' + agent.id + '/credentials', {
        workspace,
        body: recipientIds ? { name: 'Approved recipient key', recipient_ids: recipientIds } :
          agent.connection_key_id ? { name: 'Email sending key' } : { name: 'Publishing key', scopes },
      })
      setCredential(key)
      keys.refresh()
    })
  }
  async function revoke() {
    await task.run(async () => {
      await api('/v1/agents/' + agent.id + (confirm === 'agent' ? '' : '/credentials/' + confirm), {
        workspace,
        method: 'DELETE',
      })
      if (confirm === 'agent') {
        refresh()
        onClose()
      } else {
        keys.refresh()
        setConfirm('')
      }
    })
  }
  const title = credential ? 'Connect ' + agent.name : edit ? 'Edit agent' : agent.name
  const personal = Boolean(agent.connection_key_id)
  const CredentialPanel = personal ? 'details' : 'div'
  const editButton = <button className="ap-button" onClick={() => setEdit(true)}>Edit agent</button>
  return (
    <Modal title={title} onClose={onClose}>
      {credential ? (
        <Setup credential={credential} agent={agent} workspace={workspace} channels={channels} />
      ) : edit ? (
        <AgentForm
          workspace={workspace}
          agent={agent}
          channels={channels}
          onSaved={(a) => {
            setAgent(a)
            refresh()
            setEdit(false)
          }}
        />
      ) : (
        <div className="ap-stack">
          <p className="ap-note">{personal
            ? agent.status === 'revoked'
              ? 'This agent can no longer send you emails.'
              : 'This agent can email you and check delivery of its own messages.'
            : agent.description || 'Publishing credentials and channel access.'}</p>
          <p className="ap-note">Last activity · {timeLabel(agent.last_activity_at)}</p>
          {personalOwner && personal && agent.status === 'active' &&
            !keys.data.some(k => k.id === agent.connection_key_id && k.status === 'revoked') &&
            <ReplySettings agentId={agent.id} workspace={workspace} />}
          <div className="ap-row">
            {!personal && editButton}
            <button
              className="ap-button"
              disabled={agent.status === 'revoked'}
              onClick={() => setConfirm('agent')}
            >
              {personal ? 'Stop emails from this agent' : 'Revoke agent'}
            </button>
          </div>
          {confirm === 'agent' && (
            <div className="ap-confirm">
              <p>{personal ? <>Stop <bdi>{agent.name}</bdi> from sending new emails to you? Your other agents keep their access.</> : 'Revoke this agent and all its credentials?'}</p>
              <button className="ap-button danger" disabled={task.busy} onClick={revoke}>
                {personal ? 'Confirm stop' : 'Confirm revocation'}
              </button>{' '}
              <button className="ap-button" onClick={() => setConfirm('')}>Cancel</button>
            </div>
          )}
          <CredentialPanel>
            {personal && <summary>Advanced settings</summary>}
            <div className="ap-stack">
              {personal && editButton}
              <h3>Credentials</h3>
              {keys.data
                .filter((k) => !k.revoked_at && k.status !== 'revoked')
                .map((k) => (
                  <div key={k.id} className="ap-list-item">
                    <KeyRound size={17} />
                    <div>
                      <strong>{k.name || 'Publishing key'}</strong>
                      <small>{timeLabel(k.created_at)}</small>
                      {k.approved_recipients?.map(r => <small key={r.id}>
                        {channels.find(c => c.id === r.id)?.name || 'Single-recipient channel'}
                      </small>)}
                    </div>
                    <button className="ap-text" onClick={() => setConfirm(k.id)}>
                      Revoke key
                    </button>
                  </div>
                ))}
              <PageEnd list={keys} />
              {confirm && confirm !== 'agent' ? (
                <div className="ap-confirm">
                  <p>Revoke this credential?</p>
                  <button className="ap-button danger" disabled={task.busy} onClick={revoke}>
                    Confirm revocation
                  </button>{' '}
                  <button className="ap-button" onClick={() => setConfirm('')}>
                    Cancel
                  </button>
                </div>
              ) : !confirm && (
                <>
                  {!personal && <fieldset>
                    <legend>New credential permissions</legend>
                    {['read', 'publish', 'replies', 'update'].map((s) => (
                      <label className="ap-check" key={s}>
                        <input
                          type="checkbox"
                          checked={scopes.includes(s)}
                          onChange={(e) =>
                            setScopes(e.target.checked ? [...scopes, s] : scopes.filter((v) => v !== s))
                          }
                        />
                        {s}
                      </label>
                    ))}
                  </fieldset>}
                  <button
                    className="ap-button primary"
                    disabled={task.busy || !scopes.length || agent.status === 'revoked'}
                    onClick={() => generate()}
                  >
                    <KeyRound size={16} />
                    Generate credential
                  </button>
                </>
              )}
            </div>
          </CredentialPanel>
          {!personal && agent.status === 'active' && <details onToggle={e => setShowRecipients(e.currentTarget.open)}>
            <summary>Approved recipients</summary>
            <div className="ap-stack">
              <p className="ap-note">Workspace owners can issue a separate key for up to ten verified addresses. To invite someone, create a private channel and choose “Invite one verified recipient”.</p>
              {recipients.data.map(r => (
                <label className="ap-check" key={r.id}>
                  <input type="checkbox" checked={selected.includes(r.id)}
                    disabled={!selected.includes(r.id) && selected.length >= 10}
                    onChange={e => setSelected(e.target.checked ? [...selected, r.id] : selected.filter(id => id !== r.id))} />
                  <bdi>{r.email}</bdi> · {r.frequency}
                </label>
              ))}
              <PageEnd list={recipients} />
              {!recipients.loading && !recipients.data.length && !recipients.error && <p>No active verified recipients yet.</p>}
              <button className="ap-button" onClick={() => { setSelected([]); recipients.refresh() }}>Refresh recipients</button>
              <button className="ap-button primary"
                disabled={task.busy || !selected.length || !selected.every(id => recipients.data.some(r => r.id === id))}
                onClick={() => generate(selected)}>
                Generate recipient key
              </button>
            </div>
          </details>}
        </div>
      )}
      <Notice>{task.error}</Notice>
    </Modal>
  )
}
export function AgentList({
  workspace,
  channels,
  canManage,
  personalOwner,
  agentId,
  onCloseAgent,
}: {
  workspace: string
  channels: Channel[]
  canManage: boolean
  personalOwner: boolean
  agentId: string
  onCloseAgent: () => void
}) {
  const list = usePages<Agent>('/v1/agents', workspace),
    [create, setCreate] = useState(false),
    [selected, setSelected] = useState<Agent>(),
    [targetError, setTargetError] = useState('')
  useEffect(() => {
    setTargetError('')
    setSelected(undefined)
    if (!agentId) return
    const controller = new AbortController()
    api<Agent>('/v1/agents/' + encodeURIComponent(agentId), { workspace, signal: controller.signal })
      .then(agent => { if (!controller.signal.aborted) setSelected(agent) })
      .catch(error => {
        if (!controller.signal.aborted) setTargetError(error instanceof ApiError && [403, 404].includes(error.status)
          ? 'This agent is unavailable in your personal workspace. Sign in with the email address that allowed this agent.'
          : messageOf(error))
      })
    return () => controller.abort()
  }, [agentId, workspace])
  function close() {
    setSelected(undefined)
    if (agentId) onCloseAgent()
  }
  return (
    <>
      <div className="ap-head">
        <div>
          <span className="ap-kicker">Workspace</span>
          <h1>Agents</h1>
          <p>Manage publishing sources and their channel access.</p>
        </div>
        {canManage && (
          <button
            className="ap-button primary"
            disabled={!channels.length}
            onClick={() => setCreate(true)}
          >
            <Plus size={16} />
            Register agent
          </button>
        )}
      </div>
      <Notice>{targetError}</Notice>
      {!list.data.length && !list.loading && !list.error ? (
        <Empty title="Connect your first agent">
          {channels.length
            ? 'Register an existing agent to get a publishing credential.'
            : 'Create a channel before registering an agent.'}
        </Empty>
      ) : (
        list.data.map((a) => (
          <div className="ap-list-item" key={a.id}>
            <span className="ap-tile">
              <Bot size={20} />
            </span>
            <div>
              <strong>{a.name}</strong>
              <small>
                {a.connection_key_id ? 'Personal email connection' : (a.description || a.integration_type.toUpperCase()) +
                  ' · ' + a.channel_ids.length + ' authorized ' + (a.channel_ids.length === 1 ? 'channel' : 'channels')}
              </small>
            </div>
            <span className="ap-tag">{a.status}</span>
            {canManage && (
              <button className="ap-button small" onClick={() => setSelected(a)}>
                Manage
              </button>
            )}
          </div>
        ))
      )}
      <PageEnd list={list} />
      {create && (
        <Modal title="Register an agent" onClose={() => setCreate(false)}>
          <AgentForm
            workspace={workspace}
            channels={channels}
            onSaved={(a) => {
              setCreate(false)
              setSelected(a)
              list.refresh()
            }}
          />
        </Modal>
      )}
      {selected && (
        <ManageAgent
          workspace={workspace}
          initial={selected}
          channels={channels}
          personalOwner={personalOwner}
          onClose={close}
          refresh={list.refresh}
        />
      )}
    </>
  )
}
