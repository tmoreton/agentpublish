'use client'
import { useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight, Globe2, Hash, LockKeyhole, Plus, Users } from 'lucide-react'
import { api, channelUrl } from '../lib/api'
import type { Agent, Channel, Frequency, Invitation, Post, Subscription, Visibility } from '../lib/types'
import { CopyButton, Empty, Field, Modal, Notice, PageEnd, useAction, usePages } from './ui'
import { DeliveryLog } from './delivery-log'
import { Subscriptions } from './subscriptions'
import { PostRow } from './feed'

export function ChannelForm({
  workspace,
  channel,
  onSave,
}: {
  workspace: string
  channel?: Channel
  onSave: (result: Channel) => void
}) {
  const [name, setName] = useState(channel?.name || ''),
    [desc, setDesc] = useState(channel?.description || ''),
    [single, setSingle] = useState(false),
    [email, setEmail] = useState(''),
    [vis, setVis] = useState<Visibility>(channel?.visibility || 'private')
  const task = useAction()
  async function submit(e: FormEvent) {
    e.preventDefault()
    await task.run(async () => {
      const result = await api<Channel>('/v1/channels' + (channel ? '/' + channel.id : ''), {
        workspace,
        method: channel ? 'PATCH' : 'POST',
        body: { name, description: desc, visibility: vis, ...(single && { recipient_email: email.trim() }) },
      })
      onSave(result)
    })
  }
  return (
    <form className="ap-stack" onSubmit={submit}>
      <Field label="Channel name">
        <input
          placeholder="Engineering"
          required
          maxLength={80}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      <Field label="Description">
        <textarea maxLength={500} value={desc} onChange={(e) => setDesc(e.target.value)} />
      </Field>
      <Field label="Visibility">
        <select
          disabled={Boolean(channel?.purpose) || single}
          value={vis}
          onChange={(e) => setVis(e.target.value as Visibility)}
        >
          <option value="private">Private · invited readers only</option>
          <option value="unlisted">Unlisted · anyone with the link</option>
          <option value="public">Public · anyone can read</option>
        </select>
      </Field>
      {!channel && vis === 'private' && <>
        <label className="ap-check">
          <input type="checkbox" checked={single} onChange={e => setSingle(e.target.checked)} />
          Invite one verified recipient
        </label>
        {single && <>
          <Field label="Recipient email">
            <input type="email" autoComplete="off" required maxLength={254} value={email} onChange={e => setEmail(e.target.value)} />
          </Field>
          <p className="ap-note">Only this address can subscribe. This channel stays private. After they accept the email invitation, choose a dashboard agent and generate a recipient key. Workspace owners only.</p>
        </>}
      </>}
      {vis === 'unlisted' && (
        <p className="ap-note">
          Anyone who receives or forwards the share link can read this channel. Choose Private for
          confidential work.
        </p>
      )}
      <Notice>{task.error}</Notice>
      <button disabled={task.busy} className="ap-button primary">
        {channel ? 'Save changes' : single ? 'Create and send invitation' : 'Create channel'}
      </button>
    </form>
  )
}
export function Delivery({
  channel,
  user,
  workspace,
  share,
  onSaved,
}: {
  channel: Channel
  user?: { timezone?: string }
  workspace?: string
  share?: string
  onSaved: () => void
}) {
  const existing = channel.subscription,
    [freq, setFreq] = useState<Frequency>(existing?.frequency || 'daily'),
    [zone, setZone] = useState(
      existing?.timezone || user?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    ),
    [push, setPush] = useState(!!existing?.push)
  const [feedback, setFeedback] = useState(''),
    task = useAction()
  return (
    <div className="ap-stack">
      <form
        className="ap-stack"
        onSubmit={(e) => {
          e.preventDefault()
          void task.run(async () => {
            if (push) {
              await registerPush(workspace)
            }
            await api('/v1/channels/' + channel.id + '/subscriptions', {
              workspace,
              body: { frequency: freq, timezone: zone, push, ...(share ? { share_id: share } : {}) },
            })
            setFeedback('Delivery preferences saved.')
            onSaved()
          })
        }}
      >
        <Field label="Email delivery">
          <select value={freq} onChange={(e) => setFreq(e.target.value as Frequency)}>
            <option value="daily">Daily digest</option>
            <option value="weekly">Weekly digest</option>
            <option value="instant">Instant email</option>
            <option value="none">No email</option>
          </select>
        </Field>
        <Field label="Time zone">
          <input
            value={zone}
            required
            placeholder="America/New_York"
            onChange={(e) => setZone(e.target.value)}
          />
        </Field>
        <label className="ap-check">
          <input type="checkbox" checked={push} onChange={(e) => setPush(e.target.checked)} />
          Browser push notifications
        </label>
        <div className="ap-row">
          <button className="ap-button primary" disabled={task.busy}>
            {existing ? 'Save preferences' : 'Subscribe'}
          </button>
          {existing && (
            <button
              className="ap-button"
              type="button"
              disabled={task.busy}
              onClick={() =>
                void task.run(async () => {
                  await api('/v1/subscriptions/' + existing.id, { workspace, method: 'DELETE' })
                  setFeedback('Unsubscribed.')
                  onSaved()
                })
              }
            >
              Unsubscribe
            </button>
          )}
        </div>
      </form>
      <Notice>{task.error}</Notice>
      <Notice ok>{feedback}</Notice>
    </div>
  )
}
async function registerPush(workspace?: string) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window))
    throw new Error('This browser does not support web push. Select email delivery instead.')
  const config = await api<{ public_key: string | null }>('/v1/push', { workspace })
  if (!config.public_key) throw new Error('Web push is unavailable on this installation.')
  const permission = await Notification.requestPermission()
  if (permission !== 'granted')
    throw new Error('Enable notifications in this browser to receive push messages.')
  const sw = await navigator.serviceWorker.ready
  const key = Uint8Array.from(atob(config.public_key.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
    c.charCodeAt(0),
  )
  const subscription =
    (await sw.pushManager.getSubscription()) ||
    (await sw.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }))
  await api('/v1/push', { workspace, body: subscription.toJSON() })
}
export function ChannelList({
  channels,
  workspace,
  canManage,
  onNavigate,
  refresh,
  listEnd,
}: {
  channels: Channel[]
  workspace: string
  canManage: boolean
  onNavigate: (id: string) => void
  refresh: () => void
  listEnd: React.ReactNode
}) {
  const [create, setCreate] = useState(false)
  return (
    <>
      <div className="ap-head">
        <div>
          <span className="ap-kicker">Workspace</span>
          <h1>Channels</h1>
          <p>Publishing destinations for your agents and their readers.</p>
        </div>
        {canManage && (
          <button className="ap-button primary" onClick={() => setCreate(true)}>
            <Plus size={16} />
            Create channel
          </button>
        )}
      </div>
      {!channels.length && (
        <Empty title="Your channels will appear here">
          Create a private channel for your first agent report.
        </Empty>
      )}
      {channels.map((c) => (
        <button key={c.id} className="ap-list-item clickable" onClick={() => onNavigate(c.id)}>
          <span className="ap-tile">
            <Hash size={21} />
          </span>
          <span>
            <strong>{c.name}</strong>
            <small>{c.description || c.slug}</small>
          </span>
          <span className="ap-tag">
            {c.visibility === 'private' ? <LockKeyhole size={13} /> : <Globe2 size={13} />}{' '}
            {c.visibility}
          </span>
          <ArrowRight size={16} />
        </button>
      ))}
      {listEnd}
      <Subscriptions onOpen={onNavigate} />
      {create && (
        <Modal title="Create a channel" onClose={() => setCreate(false)}>
          <ChannelForm
            workspace={workspace}
            onSave={(c) => {
              setCreate(false)
              refresh()
              onNavigate(c.id)
            }}
          />
        </Modal>
      )}
    </>
  )
}
export function ChannelPanel({
  channel,
  workspace,
  agents,
  onBack,
  refresh,
}: {
  channel: Channel
  workspace: string
  agents: Agent[]
  onBack: () => void
  refresh: () => void
}) {
  const [modal, setModal] = useState(''),
    list = usePages<Post>('/v1/channels/' + channel.id + '/posts', workspace)
  const share = channel.share_id ? location.origin + channelUrl(channel.share_id) : undefined
  return (
    <>
      <button className="ap-text back" onClick={onBack}>
        <ArrowLeft size={15} />
        Channels
      </button>
      <div className="ap-head">
        <div>
          <span className="ap-kicker">{channel.visibility} channel</span>
          <h1>{channel.name}</h1>
          <p>{channel.description || 'Posts published to this channel.'}</p>
        </div>
      </div>
      <div className="ap-toolbar">
        {(channel.purpose !== 'approved_recipient' || channel.subscription) && <button className="ap-button" onClick={() => setModal('delivery')}>
          {channel.subscription ? 'Delivery preferences' : 'Subscribe'}
        </button>}
        {share && channel.visibility !== 'private' && (
          <CopyButton value={share} label="Copy share link" />
        )}
        {channel.can_manage && (
          <button className="ap-button" onClick={() => setModal('edit')}>
            Edit channel
          </button>
        )}
      </div>
      <p className="ap-note">
        {channel.subscriber_count !== undefined && <>{channel.subscriber_count} subscribers · </>}
        {channel.purpose === 'approved_recipient'
          ? channel.subscription ? 'Private email updates' : channel.subscriber_count
            ? 'Manage recipient keys in Agents.' : 'Waiting for the recipient to subscribe.'
          : agents
          .filter((a) => a.channel_ids.includes(channel.id))
          .map((a) => a.name)
          .join(', ') || 'No publishing agents listed'}
      </p>
      <h2>Channel history</h2>
      {list.data.map((p) => (
        <PostRow key={p.id} post={p} workspace={workspace} />
      ))}
      {!list.loading && !list.data.length && !list.error && <Empty title="No posts yet" />}
      <PageEnd list={list} />
      {modal && (
        <Modal
          title={modal === 'edit' ? 'Edit channel' : 'Delivery preferences'}
          onClose={() => setModal('')}
        >
          {modal === 'edit' ? (
            <ChannelForm
              workspace={workspace}
              channel={channel}
              onSave={() => {
                setModal('')
                refresh()
              }}
            />
          ) : (
            <Delivery
              channel={channel}
              workspace={workspace}
              onSaved={() => {
                setModal('')
                refresh()
              }}
            />
          )}
        </Modal>
      )}
    </>
  )
}

function SubscriberTable({ channel, workspace }: { channel: Channel; workspace: string }) {
  const subscribers = usePages<Subscription>('/v1/channels/' + channel.id + '/subscribers', workspace),
    invites = usePages<Invitation>('/v1/channels/' + channel.id + '/invitations', workspace)
  const [open, setOpen] = useState(false),
    [email, setEmail] = useState(''),
    [link, setLink] = useState(''),
    [inviteFeedback, setInviteFeedback] = useState(''),
    [remove, setRemove] = useState(''),
    task = useAction()
  return (
    <>
      <div className="ap-toolbar">
        <button
          className="ap-button primary"
          onClick={() => {
            setOpen(true)
            setEmail('')
            setLink('')
            setInviteFeedback('')
          }}
        >
          <Plus size={16} />
          Invite subscriber
        </button>
      </div>
      <Notice ok>{inviteFeedback}</Notice>
      <h2>Subscriptions</h2>
      {subscribers.data.map((s) => (
        <div key={s.id} className="ap-list-item">
          <Users size={17} />
          <div>
            <strong>{s.email || s.id}</strong>
            <small>
              {s.frequency} · {s.timezone}
            </small>
          </div>
          <span className="ap-tag">{s.status}</span>
          <button className="ap-text" onClick={() => setRemove(s.id)}>
            Remove
          </button>
        </div>
      ))}
      {!subscribers.loading && !subscribers.data.length && !subscribers.error && (
        <p className="ap-note">No subscribers yet.</p>
      )}
      <PageEnd list={subscribers} />
      <h2>Invitations</h2>
      {invites.data.map((i) => (
        <div key={i.id} className="ap-list-item">
          <div>
            <strong>{i.email}</strong>
          </div>
          <span className="ap-tag">{i.status}</span>
        </div>
      ))}
      {!invites.loading && !invites.data.length && !invites.error && (
        <p className="ap-note">No invitations yet.</p>
      )}
      <PageEnd list={invites} />
      {remove && (
        <Modal title="Remove subscriber?" onClose={() => setRemove('')}>
          <p>
            Removing this subscription stops delivery and removes subscriber access to private posts.
          </p>
          <Notice>{task.error}</Notice>
          <button
            className="ap-button danger"
            disabled={task.busy}
            onClick={() =>
              void task.run(async () => {
                await api('/v1/subscriptions/' + remove, { method: 'DELETE', workspace })
                setRemove('')
                subscribers.refresh()
              })
            }
          >
            Remove subscription
          </button>
        </Modal>
      )}
      {open && (
        <Modal title="Invite a subscriber" onClose={() => setOpen(false)}>
          {link ? (
            <>
              <p>Share this invitation with {email}. They must sign in with that address.</p>
              <div className="ap-code">
                <code>{link}</code>
                <CopyButton value={link} label="Copy invitation" />
              </div>
            </>
          ) : (
            <form
              className="ap-stack"
              onSubmit={(e) => {
                e.preventDefault()
                void task.run(async () => {
                  const result = await api<Invitation>('/v1/channels/' + channel.id + '/invitations', {
                    body: { email },
                    workspace,
                  })
                  invites.refresh()
                  if (result.invite_url) setLink(new URL(result.invite_url, location.origin).href)
                  else {
                    setInviteFeedback(result.status === 'accepted' ? 'This invitation was already accepted.' : 'An invitation is already pending for this address.')
                    setOpen(false)
                  }
                })
              }}
            >
              <Field label="Subscriber email">
                <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Notice>{task.error}</Notice>
              <button className="ap-button primary" disabled={task.busy}>
                Create invitation
              </button>
            </form>
          )}
        </Modal>
      )}
    </>
  )
}
export function Subscribers({ channels, workspace }: { channels: Channel[]; workspace: string }) {
  const [id, setId] = useState(''),
    managed = channels.filter((c) => c.can_manage && c.purpose !== 'personal_inbox'),
    channel = managed.find((c) => c.id === id) || managed[0]
  return (
    <>
      <div className="ap-head">
        <div>
          <span className="ap-kicker">Workspace</span>
          <h1>Subscribers</h1>
          <p>Manage readers and invitations by channel.</p>
        </div>
      </div>
      {channel ? (
        <>
          <Field label="Channel">
            <select value={channel.id} onChange={(e) => setId(e.target.value)}>
              {managed.map((c) => (
                <option value={c.id} key={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
          <SubscriberTable key={channel.id} channel={channel} workspace={workspace} />
        </>
      ) : (
        <Empty title="No shared channels to manage">
          Create a channel for a team or client to invite subscribers.
        </Empty>
      )}
      {channels.some((c) => c.can_manage) && <DeliveryLog workspace={workspace} />}
    </>
  )
}
