'use client'
import { useState } from 'react'
import { api } from '../lib/api'
import type { User, Workspace } from '../lib/types'
import { WorkspaceLimits } from './workspace-limits'
import { Field, Modal, Notice, PageEnd, useAction, usePages } from './ui'

export function Settings({
  user,
  workspace,
  reload,
  select,
}: {
  user: User
  workspace: Workspace
  reload: () => void
  select: (id: string) => void
}) {
  const [name, setName] = useState(user.display_name),
    [zone, setZone] = useState(user.timezone || 'UTC'),
    [modal, setModal] = useState(''),
    [workspaceName, setWorkspaceName] = useState(''),
    [confirmation, setConfirmation] = useState(''),
    [notice, setNotice] = useState('')
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || 'system'),
    [email, setEmail] = useState(''),
    [role, setRole] = useState('viewer'),
    [statistics, setStatistics] = useState<Record<string, unknown>>()
  const manage = ['owner', 'administrator', 'admin'].includes(workspace.role),
    members = usePages<{ id?: string; user_id?: string; email?: string; role: string }>(
      manage ? '/v1/workspaces/' + workspace.id + '/members' : undefined,
      workspace.id,
    )
  const task = useAction()
  async function analytics() {
    let cursor: string | undefined
    const totals: Record<string, number> = {},
      labels: Record<string, string> = {}
    do {
      const result = await api<Record<string, unknown>>(
        '/v1/admin/analytics' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
      )
      for (const [key, value] of Object.entries(result)) {
        if (['next_cursor', 'publishing_success_rate', 'subscriber_retention'].includes(key)) continue
        if (typeof value === 'number') totals[key] = (totals[key] || 0) + value
        if (typeof value === 'string') labels[key] = value
      }
      cursor = typeof result.next_cursor === 'string' ? result.next_cursor : undefined
    } while (cursor)
    const attempts = (totals.publish_successes || 0) + (totals.publish_errors || 0)
    setStatistics({
      ...labels,
      ...totals,
      subscriber_retention: totals.subscriptions_created
        ? Math.round((totals.subscriptions_active / totals.subscriptions_created) * 100) + '%'
        : '—',
      publishing_success_rate: attempts
        ? Math.round((totals.publish_successes / attempts) * 100) + '%'
        : '—',
    })
  }
  async function download(scope: 'account' | 'workspace') {
    const base = scope === 'account' ? '/v1/me/export' : '/v1/workspaces/' + workspace.id + '/export'
    let cursor: string | undefined,
      all: unknown[] = [],
      result: Record<string, unknown>
    do {
      result = await api<Record<string, unknown>>(
        base + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
        { workspace: workspace.id },
      )
      if (Array.isArray(result.items)) all = all.concat(result.items)
      cursor = typeof result.next_cursor === 'string' ? result.next_cursor : undefined
    } while (cursor)
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(all.length ? all : result, null, 2)], { type: 'application/json' }),
    )
    const a = document.createElement('a')
    a.href = url
    a.download = 'agentpublish-' + scope + '.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <>
      <div className="ap-head">
        <div>
          <span className="ap-kicker">Workspace</span>
          <h1>Settings</h1>
          <p>Manage your profile, appearance and workspace.</p>
        </div>
      </div>
      <div className="ap-settings">
        <section>
          <h2>Profile</h2>
          <form
            className="ap-stack"
            onSubmit={(e) => {
              e.preventDefault()
              void task.run(async () => {
                await api('/v1/me', { method: 'PATCH', body: { display_name: name, timezone: zone } })
                setNotice('Profile saved.')
                reload()
              })
            }}
          >
            <Field label="Email address">
              <input value={user.email} readOnly />
            </Field>
            <Field label="Display name">
              <input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="Time zone">
              <input required value={zone} onChange={(e) => setZone(e.target.value)} />
            </Field>
            <button className="ap-button" disabled={task.busy}>
              Save profile
            </button>
          </form>
        </section>
        <section>
          <h2>Appearance</h2>
          <Field label="Color mode">
            <select
              value={theme}
              onChange={(e) => {
                const v = e.target.value
                if (v === 'system') delete document.documentElement.dataset.theme
                else document.documentElement.dataset.theme = v
                localStorage.setItem('agentfeed.theme', v)
                setTheme(v)
              }}
            >
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </Field>
        </section>
        <section>
          <h2>{workspace.name}</h2>
          <p className="ap-note">Your role · {workspace.role}</p>
          <button className="ap-button" onClick={() => setModal('workspace')}>
            Create another workspace
          </button>
          {manage && (
            <>
              <h3>Members</h3>
              {members.data.map((m) => (
                <div className="ap-list-item" key={m.user_id || m.id}>
                  <div>
                    <strong>{m.email || m.user_id || m.id}</strong>
                    <small>{m.role}</small>
                  </div>
                  {workspace.role === 'owner' && m.role !== 'owner' && (
                    <button
                      className="ap-text"
                      disabled={task.busy}
                      onClick={() =>
                        void task.run(async () => {
                          await api(
                            '/v1/workspaces/' + workspace.id + '/members/' + (m.user_id || m.id),
                            { method: 'DELETE', workspace: workspace.id },
                          )
                          members.refresh()
                        })
                      }
                    >
                      Remove
                    </button>
                  )}
                </div>
              ))}
              <PageEnd list={members} />
              {workspace.role === 'owner' && (
                <form
                  className="ap-stack"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void task.run(async () => {
                      await api('/v1/workspaces/' + workspace.id + '/members', {
                        workspace: workspace.id,
                        body: { email, role },
                      })
                      setEmail('')
                      members.refresh()
                      setNotice('Workspace membership saved.')
                    })
                  }}
                >
                  <Field label="Member email">
                    <input
                      required
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </Field>
                  <Field label="Workspace role">
                    <select value={role} onChange={(e) => setRole(e.target.value)}>
                      {['viewer', 'member', 'administrator'].map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </select>
                  </Field>
                  <button className="ap-button" disabled={task.busy}>
                    Add existing user
                  </button>
                </form>
              )}
            </>
          )}
        </section>
        {user.platform_admin && (
          <section>
            <h2>Operational analytics</h2>
            <button className="ap-button" disabled={task.busy} onClick={() => void task.run(analytics)}>
              Load analytics
            </button>
            {statistics && (
              <dl className="ap-stats">
                {Object.entries(statistics).map(([k, v]) => (
                  <div key={k}>
                    <dt>{k.replaceAll('_', ' ')}</dt>
                    <dd>{String(v)}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
        )}
        {user.platform_admin && <WorkspaceLimits workspace={workspace.id} />}
        <section>
          <h2>Data and access</h2>
          <div className="ap-row">
            <button
              className="ap-button"
              disabled={task.busy}
              onClick={() => void task.run(() => download('account'))}
            >
              Export account
            </button>
            {workspace.role === 'owner' && (
              <button
                className="ap-button"
                disabled={task.busy}
                onClick={() => void task.run(() => download('workspace'))}
              >
                Export workspace
              </button>
            )}
            <button
              className="ap-button"
              disabled={task.busy}
              onClick={() =>
                void task.run(async () => {
                  await api('/auth/logout', { body: {} })
                  sessionStorage.removeItem('agentfeed.workspace')
                  location.replace('/login/')
                })
              }
            >
              Sign out
            </button>
          </div>
          <div className="ap-row">
            {workspace.role === 'owner' && workspace.id !== user.workspace_id && (
              <button
                className="ap-text danger"
                onClick={() => {
                  setConfirmation('')
                  setModal('delete-workspace')
                }}
              >
                Delete workspace
              </button>
            )}
            <button
              className="ap-text danger"
              onClick={() => {
                setConfirmation('')
                setModal('delete-account')
              }}
            >
              Delete account
            </button>
          </div>
        </section>
        <Notice>{task.error}</Notice>
        <Notice ok>{notice}</Notice>
      </div>
      {modal === 'workspace' && (
        <Modal title="Create a workspace" onClose={() => setModal('')}>
          <form
            className="ap-stack"
            onSubmit={(e) => {
              e.preventDefault()
              void task.run(async () => {
                const ws = await api<Workspace>('/v1/workspaces', { body: { name: workspaceName } })
                setModal('')
                setWorkspaceName('')
                select(ws.id)
                reload()
              })
            }}
          >
            <Field label="Workspace name">
              <input value={workspaceName} required onChange={(e) => setWorkspaceName(e.target.value)} />
            </Field>
            <Notice>{task.error}</Notice>
            <button className="ap-button primary" disabled={task.busy}>
              Create workspace
            </button>
          </form>
        </Modal>
      )}
      {modal.startsWith('delete-') && (
        <Modal
          title={modal === 'delete-account' ? 'Delete your account?' : 'Delete this workspace?'}
          onClose={() => setModal('')}
        >
          <p>
            This permanently removes the selected data. Enter{' '}
            <strong>{modal === 'delete-account' ? user.email : workspace.id}</strong> to confirm.
          </p>
          <Field label="Confirmation">
            <input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
          </Field>
          <Notice>{task.error}</Notice>
          <button
            className="ap-button danger"
            disabled={
              task.busy || confirmation !== (modal === 'delete-account' ? user.email : workspace.id)
            }
            onClick={() =>
              void task.run(async () => {
                await api(modal === 'delete-account' ? '/v1/me' : '/v1/workspaces/' + workspace.id, {
                  workspace: workspace.id,
                  method: 'DELETE',
                  body: { confirm: confirmation },
                })
                location.replace(modal === 'delete-account' ? '/login/' : '/dashboard/')
              })
            }
          >
            Confirm deletion
          </button>
        </Modal>
      )}
    </>
  )
}
