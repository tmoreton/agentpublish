'use client'
import { useState } from 'react'
import { PageEnd, usePages } from './ui'
export function DeliveryLog({ workspace }: { workspace: string }) {
  const [open, setOpen] = useState(false)
  const list = usePages<{ method: string; status: string }>(
    open ? '/v1/workspaces/' + workspace + '/deliveries' : undefined,
    workspace,
  )
  const counts: Record<string, number> = {}
  for (const item of list.data) {
    const label = item.method + ' · ' + item.status
    counts[label] = (counts[label] ?? 0) + 1
  }
  return (
    <details className="ap-receipts" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Workspace delivery statistics</summary>
      <p className="ap-note">
        Outcomes from the {list.data.length} most recent loaded delivery records.
      </p>
      <dl className="ap-stats">
        {Object.entries(counts).map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <PageEnd list={list} />
    </details>
  )
}
