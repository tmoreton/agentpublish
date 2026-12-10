'use client'
import { useState } from 'react'
import { api } from '../lib/api'
import { Field, Notice, useAction } from './ui'

const limitNames = {
  agents: 'Active agents',
  channels: 'Channels',
  subscribers: 'Subscribers per channel',
  monthly_posts: 'Posts per month',
  monthly_emails: 'Email deliveries per month',
  attachment_bytes: 'Attachment storage in bytes',
}
export function WorkspaceLimits({ workspace }: { workspace: string }) {
  const [fields, setFields] = useState<Record<string, string>>({}),
    [feedback, setFeedback] = useState(''),
    task = useAction()
  return (
    <section>
      <h2>Workspace limits</h2>
      <p className="ap-note">Enter the allowances to update for this workspace.</p>
      <form
        className="ap-stack"
        onSubmit={(e) => {
          e.preventDefault()
          void task.run(async () => {
            const changes = Object.fromEntries(
              Object.entries(fields)
                .filter(([, v]) => v !== '')
                .map(([k, v]) => [k, Number(v)]),
            )
            const result = await api<{ limits: Record<string, number> }>(
              '/v1/admin/workspaces/' + workspace + '/limits',
              { method: 'PATCH', body: changes },
            )
            setFields(Object.fromEntries(Object.entries(result.limits).map(([k, v]) => [k, String(v)])))
            setFeedback('Workspace limits saved.')
          })
        }}
      >
        <div className="ap-limit-grid">
          {Object.entries(limitNames).map(([key, label]) => (
            <Field key={key} label={label}>
              <input
                type="number"
                min="0"
                step="1"
                placeholder="Current allowance"
                value={fields[key] ?? ''}
                onChange={(e) => setFields({ ...fields, [key]: e.target.value })}
              />
            </Field>
          ))}
        </div>
        <Notice>{task.error}</Notice>
        <Notice ok>{feedback}</Notice>
        <button className="ap-button" disabled={task.busy || !Object.values(fields).some(Boolean)}>
          Save limits
        </button>
      </form>
    </section>
  )
}
