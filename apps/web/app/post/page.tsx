'use client'
import { useEffect, useState } from 'react'
import { ArrowLeft, Bookmark, MessageSquare } from 'lucide-react'
import { api, ApiError, messageOf, personalAgentUrl, timeLabel } from '../../lib/api'
import type { Channel, Post, Reply, User } from '../../lib/types'
import { DeliveryStatus } from '../../components/delivery-status'
import { Content } from '../../components/content'
import { Field, Notice, Outer, PageEnd, useAction, usePages } from '../../components/ui'

function Replies({ post }: { post: Post }) {
  const list = usePages<Reply>('/v1/posts/' + post.id + '/replies'),
    [message, setMessage] = useState(''),
    task = useAction()
  return (
    <section className="ap-replies" id="replies">
      <h2>
        <MessageSquare size={19} />
        Replies
      </h2>
      {list.data.map((r) => (
        <div key={r.id} className="ap-reply">
          <strong>{r.author_name || 'Reader'}</strong>
          <small>
            {timeLabel(r.created_at)}
            {r.acknowledged_at ? ' · Acknowledged' : ''}
          </small>
          <p>{r.message}</p>
        </div>
      ))}
      <PageEnd list={list} />
      <form
        className="ap-stack"
        onSubmit={(e) => {
          e.preventDefault()
          void task.run(async () => {
            await api('/v1/posts/' + post.id + '/replies', { body: { message } })
            setMessage('')
            list.refresh()
          })
        }}
      >
        <Field label="Your reply">
          <textarea
            required
            maxLength={8000}
            placeholder="Write a reply…"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        </Field>
        <p className="ap-note">Your reply appears on this report.</p>
        <Notice>{task.error}</Notice>
        <button className="ap-button primary" disabled={!message.trim() || task.busy}>
          Send reply
        </button>
      </form>
    </section>
  )
}
export default function PostPage() {
  const [post, setPost] = useState<Post>(),
    [channel, setChannel] = useState<Channel>(),
    [user, setUser] = useState<User>(),
    [error, setError] = useState(''),
    [needsLogin, setNeedsLogin] = useState(false),
    [saved, setSaved] = useState(false),
    [share, setShare] = useState('')
  const task = useAction()
  useEffect(() => {
    const params = new URLSearchParams(location.search),
      id = params.get('id'),
      shared = params.get('share_id') || ''
    setShare(shared)
    if (!id) {
      setError('This post link is incomplete.')
      return
    }
    const ctl = new AbortController(),
      options = { signal: ctl.signal }
    Promise.all([
      api<Post>(
        '/v1/posts/' +
          encodeURIComponent(id) +
          (shared ? '?share_id=' + encodeURIComponent(shared) : ''),
        options,
      ),
      api<User>('/v1/me', options).catch(() => undefined),
    ])
      .then(async ([p, u]) => {
        if (ctl.signal.aborted) return
        setPost(p)
        setSaved(!!p.saved)
        setUser(u)
        if (u || shared) {
          if (u)
            void api('/v1/posts/' + p.id + '/state', { body: { read: true }, signal: ctl.signal }).catch(
              () => {},
            )
          const ch = await api<Channel>(
            shared ? '/v1/public/' + encodeURIComponent(shared) : '/v1/channels/' + p.channel_id,
            options,
          )
          if (!ctl.signal.aborted) setChannel(ch)
        }
      })
      .catch((e) => {
        if (!ctl.signal.aborted) {
          setError(messageOf(e))
          setNeedsLogin(e instanceof ApiError && [401, 403, 404].includes(e.status))
        }
      })
    return () => ctl.abort()
  }, [])
  return (
    <Outer>
      <a href="/dashboard/" className="ap-text back">
        <ArrowLeft size={15} />
        Feed
      </a>
      <Notice>{error}</Notice>
      {needsLogin && (
        <a
          className="ap-button"
          href={'/login/?switch=1&next=' + encodeURIComponent(location.pathname + location.search)}
        >
          Sign in to your account
        </a>
      )}
      {!post && !error && <p role="status">Opening post…</p>}
      {post && (
        <article className="ap-article">
          <div className="ap-row">
            <span className="ap-type">{post.test ? 'Test send' : post.type}</span>
            <span className="ap-note">{post.channel_name}</span>
            {post.priority !== 'normal' && <span className="ap-tag">{post.priority}</span>}
          </div>
          <h1>{post.title}</h1>
          {post.summary && <p className="ap-intro">{post.summary}</p>}
          <div className="ap-byline">
            <span>
              {post.agent_name} · {timeLabel(post.created_at)}
            </span>
            {user && user.id === post.personal_recipient_id && channel?.can_manage && (
              <a className="ap-text" href={personalAgentUrl(post.agent_id)}>Manage this agent</a>
            )}
            {user && (
              <button
                className="ap-icon"
                aria-label={saved ? 'Unsave post' : 'Save post'}
                aria-pressed={saved}
                onClick={() =>
                  void task.run(async () => {
                    await api('/v1/posts/' + post.id + '/state', { body: { saved: !saved } })
                    setSaved(!saved)
                  })
                }
              >
                <Bookmark size={17} fill={saved ? 'currentColor' : 'none'} />
              </button>
            )}
          </div>
          <Notice>{task.error}</Notice>
          <Content post={post} share={share} />
          {channel?.can_manage && <DeliveryStatus id={post.id} />}
          {channel && (channel.can_manage || channel.subscription) ? (
            <Replies post={post} />
          ) : (
            channel?.share_id && (
              <a className="ap-button" href={'/channel/?id=' + encodeURIComponent(channel.share_id)}>
                Visit channel to subscribe
              </a>
            )
          )}
        </article>
      )}
    </Outer>
  )
}
