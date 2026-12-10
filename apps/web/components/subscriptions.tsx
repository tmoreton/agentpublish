'use client'
import { useEffect, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { api, messageOf } from '../lib/api'
import type { Channel, Subscription } from '../lib/types'
import { Notice, PageEnd, usePages } from './ui'

export function Subscriptions({ onOpen }: { onOpen: (id: string) => void }) {
  const list = usePages<Subscription>('/v1/subscriptions'),
    [names, setNames] = useState<Record<string, string>>({}),
    [error, setError] = useState('')
  useEffect(() => {
    const ctl = new AbortController()
    setError('')
    const channels = Array.from(new Set(list.data.map((s) => s.channel_id)))
    Promise.all(
      channels.map((id) =>
        api<Channel>('/v1/channels/' + encodeURIComponent(id), { signal: ctl.signal }).then((c) => [
          id,
          c.name,
        ]),
      ),
    )
      .then((rows) => {
        if (!ctl.signal.aborted) setNames(Object.fromEntries(rows))
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(messageOf(e))
      })
    return () => ctl.abort()
  }, [list.data])
  return (
    <section className="ap-subscriptions">
      <h2>Your subscriptions</h2>
      {list.data.map((s) => (
        <button key={s.id} className="ap-list-item clickable" onClick={() => onOpen(s.channel_id)}>
          <div>
            <strong>{names[s.channel_id] || 'Channel subscription'}</strong>
            <small>
              {s.frequency === 'none' ? 'Web feed only' : s.frequency + ' email'} · {s.timezone}
            </small>
          </div>
          <ArrowRight size={15} />
        </button>
      ))}
      <PageEnd list={list} />
      <Notice>{error}</Notice>
      {!list.loading && !list.data.length && !list.error && (
        <p className="ap-note">No active subscriptions.</p>
      )}
    </section>
  )
}
