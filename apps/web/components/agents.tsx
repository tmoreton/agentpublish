'use client'
import { useState, type FormEvent } from 'react'
import { ArrowRight, Bot, KeyRound, Plus } from 'lucide-react'
import { api, postUrl, timeLabel } from '../lib/api'
import type { Agent, Channel, Credential, Post } from '../lib/types'
import { CopyButton, Empty, Field, Modal, Notice, PageEnd, useAction, usePages } from './ui'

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
        ([(channels.find((c) => c.purpose === 'personal_inbox') || channels[0])?.id].filter(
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
        {channels.map((c) => (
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
      <button className="ap-button primary" disabled={task.busy || !ids.length}>
        {agent ? 'Save agent' : 'Register agent'}
      </button>
    </form>
  )
}
function ManageAgent({
  initial,
  workspace,
  channels,
  onClose,
  refresh,
}: {
  initial: Agent
  workspace: string
  channels: Channel[]
  onClose: () => void
  refresh: () => void
}) {
  const [agent, setAgent] = useState(initial),
    [edit, setEdit] = useState(false),
    [credential, setCredential] = useState<Credential>(),
    [confirm, setConfirm] = useState(''),
    [scopes, setScopes] = useState(['read', 'publish', 'replies', 'update'])
  const keys = usePages<Credential>('/v1/agents/' + agent.id + '/credentials', workspace),
    task = useAction()
  async function generate() {
    await task.run(async () => {
      const key = await api<Credential>('/v1/agents/' + agent.id + '/credentials', {
        workspace,
        body: agent.connection_key_id ? { name: 'Email sending key' } : { name: 'Publishing key', scopes },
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
          <p className="ap-note">{agent.description || 'Publishing credentials and channel access.'}</p>
          <p className="ap-note">Last activity · {timeLabel(agent.last_activity_at)}</p>
          <div className="ap-row">
            <button className="ap-button" onClick={() => setEdit(true)}>
              Edit agent
            </button>
            <button
              className="ap-button"
              disabled={agent.status === 'revoked'}
              onClick={() => setConfirm('agent')}
            >
              Revoke agent
            </button>
          </div>
          <h3>Credentials</h3>
          {keys.data
            .filter((k) => !k.revoked_at && k.status !== 'revoked')
            .map((k) => (
              <div key={k.id} className="ap-list-item">
                <KeyRound size={17} />
                <div>
                  <strong>{k.name || 'Publishing key'}</strong>
                  <small>{timeLabel(k.created_at)}</small>
                </div>
                <button className="ap-text" onClick={() => setConfirm(k.id)}>
                  Revoke key
                </button>
              </div>
            ))}
          <PageEnd list={keys} />
          {confirm ? (
            <div className="ap-confirm">
              <p>Revoke this {confirm === 'agent' ? 'agent and all its credentials' : 'credential'}?</p>
              <button className="ap-button danger" disabled={task.busy} onClick={revoke}>
                Confirm revocation
              </button>{' '}
              <button className="ap-button" onClick={() => setConfirm('')}>
                Cancel
              </button>
            </div>
          ) : (
            <>
              {agent.connection_key_id ? (
                <p>This key can email you and check delivery of its own messages.</p>
              ) : <fieldset>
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
                onClick={generate}
              >
                <KeyRound size={16} />
                Generate credential
              </button>
            </>
          )}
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
}: {
  workspace: string
  channels: Channel[]
  canManage: boolean
}) {
  const list = usePages<Agent>('/v1/agents', workspace),
    [create, setCreate] = useState(false),
    [selected, setSelected] = useState<Agent>()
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
                {a.description || a.integration_type.toUpperCase()} · {a.channel_ids.length} authorized
                channels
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
          onClose={() => setSelected(undefined)}
          refresh={list.refresh}
        />
      )}
    </>
  )
}
