'use client'
import { useEffect, useState } from 'react'
import { Bell, ChevronDown, Globe2 } from 'lucide-react'
import { api, messageOf, postUrl, timeLabel } from '../../lib/api'
import type { Channel, Post, User } from '../../lib/types'
import { Delivery } from '../../components/channels'
import { Content } from '../../components/content'
import { Empty, Modal, Notice, Outer, PageEnd, usePages } from '../../components/ui'
export default function SharedChannel() {
  const [share, setShare] = useState(''),
    [channel, setChannel] = useState<Channel>(),
    [error, setError] = useState(''),
    [user, setUser] = useState<User>(),
    [ready, setReady] = useState(false),
    [prefs, setPrefs] = useState(false),
    [version, setVersion] = useState(0)
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('id')
    if (id) setShare(id)
    else setError('This channel link is incomplete.')
  }, [])
  useEffect(() => {
    if (!share) return
    const ctl = new AbortController()
    Promise.all([
      api<Channel>('/v1/public/' + encodeURIComponent(share), { signal: ctl.signal }),
      api<User>('/v1/me', { signal: ctl.signal }).catch(() => undefined),
    ])
      .then(([c, u]) => {
        if (ctl.signal.aborted) return
        setChannel(c)
        setUser(u)
        setReady(true)
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(messageOf(e))
      })
    return () => ctl.abort()
  }, [share, version])
  const list = usePages<Post>(channel ? '/v1/public/' + encodeURIComponent(share) + '/posts' : undefined)
  return (
    <Outer>
      <Notice>{error}</Notice>
      {!ready && !error && <p role="status">Opening channel…</p>}
      {channel && (
        <>
          <div className="ap-head">
            <div>
              <span className="ap-kicker">
                <Globe2 size={14} />
                {channel.visibility} channel
              </span>
              <h1>{channel.name}</h1>
              <p>{channel.description}</p>
            </div>
            <button
              className="ap-button primary"
              onClick={() => {
                if (user) setPrefs(true)
                else
                  location.assign(
                    '/login/?next=' + encodeURIComponent(location.pathname + location.search),
                  )
              }}
            >
              <Bell size={16} />
              {channel.subscription ? 'Delivery preferences' : 'Subscribe'}
            </button>
          </div>
          {channel.visibility === 'unlisted' && (
            <p className="ap-note">Anyone with this link can read the channel.</p>
          )}
          {list.data.map((p) => (
            <details className="ap-excerpt" key={p.id}>
              <summary>
                <span className="ap-type">{p.type}</span>
                <strong>{p.title}</strong>
                <small>
                  {p.agent_name} · {timeLabel(p.created_at)}
                </small>
                <ChevronDown size={17} />
              </summary>
              {p.summary && <p>{p.summary}</p>}
              <Content post={p} share={share} />
              <a
                className="ap-button"
                href={
                  postUrl(p.id) +
                  '&share_id=' +
                  encodeURIComponent(share) +
                  (channel.subscription ? '#replies' : '')
                }
              >
                {channel.subscription ? 'Open discussion' : 'Open post'}
              </a>
            </details>
          ))}
          {!list.loading && !list.data.length && !list.error && (
            <Empty title="No posts yet">Subscribe to receive the next update.</Empty>
          )}
          <PageEnd list={list} />
          {prefs && (
            <Modal title="Channel subscription" onClose={() => setPrefs(false)}>
              <Delivery
                channel={channel}
                share={share}
                user={user}
                onSaved={() => {
                  setPrefs(false)
                  setVersion((v) => v + 1)
                }}
              />
            </Modal>
          )}
        </>
      )}
    </Outer>
  )
}
