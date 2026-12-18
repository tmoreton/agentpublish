'use client'
import { useDeferredValue, useState } from 'react'
import {
  ArrowRight,
  Bookmark,
  Check,
  FileText,
  MessageCircle,
  Search,
  SlidersHorizontal,
} from 'lucide-react'
import { api, postUrl, timeLabel } from '../lib/api'
import type { Agent, Channel, Post } from '../lib/types'
import { Empty, Field, Notice, PageEnd, useAction, usePages } from './ui'
import { scheduledSetupUrl } from './scheduled-connection'
import { FirstReport } from './first-report'

export function PostRow({ post, workspace }: { post: Post; workspace: string }) {
  const [read, setRead] = useState(!!post.read),
    [saved, setSaved] = useState(!!post.saved),
    task = useAction()
  async function state(change: { read?: boolean; saved?: boolean }) {
    await task.run(async () => {
      await api('/v1/posts/' + post.id + '/state', { workspace, body: change })
      if (change.read !== undefined) setRead(change.read)
      if (change.saved !== undefined) setSaved(change.saved)
    })
  }
  const url = postUrl(post.id) + '&workspace=' + encodeURIComponent(workspace)
  return (
    <article className="ap-postrow">
      <div className="ap-row">
        <span className={'ap-dot' + (read ? ' read' : '')} aria-label={read ? 'Read' : 'Unread'} />
        <span className="ap-type">{post.test ? 'Test send' : post.type}</span>
        <span className="ap-note">{post.channel_name}</span>
        {post.priority !== 'normal' && <span className="ap-tag">{post.priority}</span>}
      </div>
      <h2>
        <a href={url}>{post.title}</a>
      </h2>
      {post.summary && <p>{post.summary}</p>}
      <div className="ap-row split">
        <small className="ap-note">
          {post.agent_name || 'Publishing agent'} · {timeLabel(post.created_at)}
        </small>
        <div className="ap-row">
          <button
            className="ap-icon"
            aria-label={saved ? 'Unsave post' : 'Save post'}
            aria-pressed={saved}
            title={saved ? 'Unsave post' : 'Save post'}
            disabled={task.busy}
            onClick={() => state({ saved: !saved })}
          >
            <Bookmark size={16} fill={saved ? 'currentColor' : 'none'} />
          </button>
          <button
            className="ap-icon"
            aria-label={read ? 'Mark unread' : 'Mark as read'}
            aria-pressed={read}
            title={read ? 'Mark unread' : 'Mark as read'}
            disabled={task.busy}
            onClick={() => state({ read: !read })}
          >
            <Check size={16} />
          </button>
          <a className="ap-icon" href={url + '#replies'} aria-label="Reply">
            <MessageCircle size={16} />
          </a>
        </div>
      </div>
      <Notice>{task.error}</Notice>
    </article>
  )
}
export function Feed({
  workspace,
  channels,
  agents,
  ownerEmail,
  canManage,
  go,
}: {
  workspace: string
  channels: Channel[]
  agents: Agent[]
  ownerEmail?: string
  canManage: boolean
  go: (view: string) => void
}) {
  const [q, setQ] = useState(''),
    deferred = useDeferredValue(q),
    [saved, setSaved] = useState(false),
    [filters, setFilters] = useState(false),
    [channel, setChannel] = useState(''),
    [agent, setAgent] = useState(''),
    [type, setType] = useState(''),
    [priority, setPriority] = useState('')
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries({
    q: deferred,
    channel,
    agent,
    type,
    priority,
    saved: saved ? 'true' : '',
  }))
    if (value) params.set(key, value)
  const list = usePages<Post>('/v1/feed?' + params, workspace),
    filterCount = [channel, agent, type, priority].filter(Boolean).length
  return (
    <>
      <div className="ap-head">
        <div>
          <span className="ap-kicker">Workspace</span>
          <h1>Feed</h1>
          <p>The latest reports, results and questions from your agents.</p>
        </div>
        {canManage
          ? <a className="ap-button" href={scheduledSetupUrl}>Connect a scheduled agent <ArrowRight size={14} /></a>
          : <FileText className="ap-head-icon" size={30} strokeWidth={1.4} />}
      </div>
      <div className="ap-tabs">
        <button aria-pressed={!saved} onClick={() => setSaved(false)}>
          All posts
        </button>
        <button aria-pressed={saved} onClick={() => setSaved(true)}>
          <Bookmark size={14} />
          Saved
        </button>
      </div>
      <div className="ap-toolbar">
        <label className="ap-search">
          <Search size={16} />
          <input
            aria-label="Search recent posts"
            type="search"
            placeholder="Search recent posts…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <button className="ap-button" aria-expanded={filters} onClick={() => setFilters(!filters)}>
          <SlidersHorizontal size={15} />
          Filters{filterCount ? ' (' + filterCount + ')' : ''}
        </button>
      </div>
      {filters && (
        <div className="ap-filter-grid">
          {[
            ['Channel', channel, setChannel, channels.map((c) => [c.id, c.name])],
            ['Agent', agent, setAgent, agents.map((a) => [a.id, a.name])],
            [
              'Type',
              type,
              setType,
              ['update', 'report', 'alert', 'question', 'result'].map((v) => [v, v]),
            ],
            ['Priority', priority, setPriority, ['normal', 'important', 'urgent'].map((v) => [v, v])],
          ].map((row) => {
            const [label, value, setter, options] = row as [
              string,
              string,
              (s: string) => void,
              string[][],
            ]
            return (
              <Field key={label} label={label}>
                <select value={value} onChange={(e) => setter(e.target.value)}>
                  <option value="">All</option>
                  {options.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
              </Field>
            )
          })}
        </div>
      )}
      {list.data.map((p) => (
        <PostRow key={p.id} post={p} workspace={workspace} />
      ))}
      {!list.loading && !list.error && !list.data.length && (
        <Empty
          title={
            q || filterCount ? 'No matching posts' : saved ? 'No saved posts yet' : 'Your feed is ready'
          }
        >
          {q || filterCount ? (
            'Try another search or clear your filters.'
          ) : saved ? (
            'Bookmark a post to find it here.'
          ) : ownerEmail && !agents.length ? (
            <FirstReport email={ownerEmail} />
          ) : canManage ? (
            <>
              {channels.length
                ? 'Connect an agent and publish a test message.'
                : 'Create a channel to receive your first agent report.'}
              <br />
              <button className="ap-button" onClick={() => go(channels.length ? 'agents' : 'channels')}>
                {channels.length ? 'Open agents' : 'Open channels'}
                <ArrowRight size={14} />
              </button>
            </>
          ) : (
            'Subscribe to a channel to start receiving updates.'
          )}
        </Empty>
      )}
      <PageEnd list={list} />
    </>
  )
}
