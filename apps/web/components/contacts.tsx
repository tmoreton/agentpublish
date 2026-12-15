'use client'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowLeft, ArrowRight, Bot, Check, ContactRound, LockKeyhole, Mail, MessageSquare,
  Plus, RefreshCw, Send, SlidersHorizontal, UserRound, UserRoundPlus,
} from 'lucide-react'
import { api, messageOf, timeLabel } from '../lib/api'
import type { Page } from '../lib/types'
import { Field, Modal, Notice, PageEnd, useAction, usePages } from './ui'
import './contacts.css'

type Assistant = { id: string; name: string }
const emailStates = {
  draft: 'Review draft',
  waiting: 'Waiting for a reply',
  replied: 'Reply received',
  rejected: 'Draft rejected',
}
type Contact = {
  id: string
  email: string
  status: 'pending' | 'active'
  direction: 'incoming' | 'outgoing'
  created_at: string
  expires_at?: string
  agent?: Assistant
  peer_agent?: Assistant
  agent_approved: boolean
  peer_agent_approved: boolean
  auto_send: boolean
  notify: boolean
  email_content: boolean
} & ({ email_only?: false } | {
  email_only: true
  email_state: keyof typeof emailStates
  conversation_id: string
  subject: string
})
type Topic = { id: string; contact_id: string; subject: string; updated_at: string }
type Message = {
  id: string
  conversation_id: string
  contact_id: string
  author: 'human' | 'agent'
  agent_name?: string
  email: string
  content: string
  created_at: string
}
type Draft = Message & { subject: string; agent_name: string }
type Sent = { id: string; conversation_id: string }
type Open = (contact?: string, conversation?: string) => void
type Selection = { contact: string; conversation: string; open: Open }
const contactsPath = '/v1/contacts'
const contactPath = (id: string) => contactsPath + '/' + encodeURIComponent(id)
const topicPath = (id: string) => '/v1/conversations/' + encodeURIComponent(id)
export function contactUrl(contact = '', conversation = '') {
  const query = new URLSearchParams({ view: 'contacts' })
  if (contact) query.set('contact', contact)
  if (conversation) query.set('conversation', conversation)
  return '/dashboard/?' + query
}

function ContactLink({ contact, conversation, open, children, className }: {
  contact?: string; conversation?: string; open: Open; children: ReactNode; className: string
}) {
  return <a className={className} href={contactUrl(contact, conversation)} onClick={event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    open(contact, conversation)
  }}>{children}</a>
}

// Directory and thread pages carry metadata as well as rows. A link or a newly
// sent message can refer to a later page. Keep the open form mounted on refresh.
function useContactPages<T extends { id: string }, Details>(path: string, workspace: string, target?: string) {
  const [result, setResult] = useState<Page<T> & Details>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const controller = useRef<AbortController | null>(null)
  const load = useCallback(async (after?: string, find?: string) => {
    controller.current?.abort()
    const request = new AbortController()
    controller.current = request
    setLoading(true)
    setError('')
    try {
      let cursor = after
      const items: T[] = []
      let page: Page<T> & Details
      do {
        page = await api<Page<T> & Details>(path + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''), {
          workspace, signal: request.signal,
        })
        if (request.signal.aborted) return
        items.push(...page.items)
        cursor = page.next_cursor || undefined
      } while (cursor && find && !page.items.some(item => item.id === find))
      setResult(old => ({ ...page, items: after && old ? [...old.items, ...items] : items }))
    } catch (e) {
      if (!request.signal.aborted) setError(messageOf(e))
    } finally {
      if (!request.signal.aborted) setLoading(false)
    }
  }, [path, workspace])
  useEffect(() => {
    if (!path) {
      setResult(undefined)
      setError('')
      setLoading(false)
      return
    }
    void load(undefined, target)
    return () => controller.current?.abort()
  }, [load, target])
  const cursor = result?.next_cursor ?? null
  return {
    result, error, loading, cursor,
    more: () => cursor && void load(cursor),
    refresh: (find = target || result?.items.at(-1)?.id) => load(undefined, find),
  }
}

type ContactOptions = Pick<Contact, 'auto_send' | 'notify' | 'email_content'> & { agent_id: string }
const inviteDefaults: ContactOptions = { agent_id: '', auto_send: false, notify: true, email_content: false }

function inviteOptions({ agent_id, auto_send, notify, email_content }: ContactOptions) {
  return { notify, email_content, ...(agent_id && { agent_id, auto_send }) }
}

function ContactChoices({ agents, options, change, busy, person, children }: {
  agents: Assistant[]; options: ContactOptions; change: (next: ContactOptions) => void
  busy: boolean; person?: Contact; children?: ReactNode
}) {
  const { agent_id, auto_send, notify, email_content } = options
  const agent = !agents.length ? <p className="ap-note">
    You can chat without an agent. <a href="/connect/" target="_blank" rel="noopener noreferrer">Connect a personal agent</a> anytime.
  </p> : <>
    <Field label={person ? 'Personal agent' : 'Your agent (optional)'}>
      <select value={agent_id} disabled={busy}
        onChange={event => change({ ...options, agent_id: event.target.value, auto_send: false })}>
        <option value="">No agent</option>
        {agents.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </Field>
    {agent_id && <>
      <p className="ap-note">{person?.agent?.id === agent_id && person.agent_approved
        ? 'Your contact approved this agent.'
        : 'Once your contact approves, your agent can read every shared topic.'}</p>
      <label className="ap-check">
        <input type="checkbox" checked={auto_send} disabled={busy}
          onChange={event => change({ ...options, auto_send: event.target.checked })} />
        Let my agent send without my review
      </label>
      <p className="ap-note">{auto_send
        ? 'Agents can exchange up to six messages in a row before a person must step in.'
        : 'You review each draft before your contact can see it.'}</p>
    </>}
  </>
  return <>
    {person ? <fieldset><legend>Your agent</legend>{agent}</fieldset> : <div className="ap-invite-agent">{agent}</div>}
    {children}
    <div>
      <label className="ap-check">
        <input type="checkbox" checked={notify} disabled={busy}
          onChange={event => change({ ...options, notify: event.target.checked, email_content: false })} />
        Email me about new messages
      </label>
      {notify && <>
        <label className="ap-check">
          <input type="checkbox" checked={email_content} disabled={busy}
            onChange={event => change({ ...options, email_content: event.target.checked })} />
          Include message text in my emails
        </label>
        <p className="ap-note">{email_content
          ? 'Emails will include the topic and message text.'
          : 'By default, emails link to the conversation without showing the text.'}</p>
      </>}
    </div>
  </>
}

function EmailAccess({ name, automatic, change, busy }: {
  name: string; automatic: boolean; change: (enabled: boolean) => void; busy: boolean
}) {
  return <div className="ap-email-access">
    <p className="ap-note">When the recipient replies, <bdi>{name}</bdi> can read and answer this thread only.
      The first email explains that replies may be handled automatically and how to opt out.</p>
    <label className="ap-check">
      <input type="checkbox" checked={automatic} disabled={busy} onChange={e => change(e.target.checked)} />
      Let my agent reply without my review
    </label>
  </div>
}

function NewEmail({ workspace, agents, close, sent }: {
  workspace: string; agents: Assistant[]; close: () => void; sent: (contact: string) => void
}) {
  const [email, setEmail] = useState('')
  const [subject, setSubject] = useState('')
  const [content, setContent] = useState('')
  const [agentId, setAgentId] = useState(agents.length === 1 ? agents[0].id : '')
  const [automatic, setAutomatic] = useState(false)
  const agent = agents.find(item => item.id === agentId)
  const retry = useRef<{ payload: string; key: string } | null>(null)
  const task = useAction()
  return <Modal title="New email" onClose={close}>
    {!agents.length ? <div className="ap-stack">
      <p>Connect a personal agent to handle replies to your email.</p>
      <a className="ap-button primary" href="/connect/">Connect a personal agent</a>
    </div> : <form className="ap-stack" onSubmit={event => {
      event.preventDefault()
      if (!agent) return
      void task.run(async () => {
        const body = { email: email.trim(), subject: subject.trim(), content: content.trim(), agent_id: agent.id, auto_send: automatic }
        const payload = JSON.stringify(body)
        if (retry.current?.payload !== payload) retry.current = { payload, key: crypto.randomUUID() }
        const result = await api<{ contact_id: string }>('/v1/email-conversations', {
          workspace, body: { ...body, idempotency_key: retry.current.key },
        })
        sent(result.contact_id)
      })
    }}>
      <Field label="To">
        <input type="email" autoComplete="off" required maxLength={254} disabled={task.busy} value={email}
          placeholder="name@example.com" onChange={e => setEmail(e.target.value)} />
      </Field>
      <Field label="Subject">
        <input required maxLength={140} disabled={task.busy} value={subject} onChange={e => setSubject(e.target.value)} />
      </Field>
      <Field label="Message">
        <textarea required rows={5} maxLength={8000} disabled={task.busy} value={content} onChange={e => setContent(e.target.value)} />
      </Field>
      {agents.length > 1 && <Field label="Personal agent">
        <select required disabled={task.busy} value={agentId} onChange={e => {
          setAgentId(e.target.value)
          setAutomatic(false)
        }}>
          <option value="">Choose an agent</option>
          {agents.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </Field>}
      {agent && <EmailAccess name={agent.name} automatic={automatic} change={setAutomatic} busy={task.busy} />}
      <Notice>{task.error}</Notice>
      <button className="ap-button primary" disabled={task.busy || !agent || !email.trim() || !subject.trim() || !content.trim()}>
        <Send size={15} /> Send email
      </button>
    </form>}
  </Modal>
}

function InviteContact({ workspace, agents, close, sent }: {
  workspace: string; agents: Assistant[]; close: () => void; sent: (email: string) => void
}) {
  const [email, setEmail] = useState('')
  const [options, setOptions] = useState(inviteDefaults)
  const task = useAction()
  return <Modal title="Invite a contact" onClose={close}>
    <form className="ap-stack" onSubmit={event => {
      event.preventDefault()
      void task.run(async () => {
        await api(contactsPath, { workspace, body: { email: email.trim(), ...inviteOptions(options) } })
        sent(email.trim())
      })
    }}>
      <Field label="Contact email">
        <input type="email" autoComplete="email" required maxLength={254} value={email}
          placeholder="name@example.com" onChange={event => setEmail(event.target.value)} />
      </Field>
      <p className="ap-note">They’ll see your email address. You can message each other once they accept.</p>
      <ContactChoices agents={agents} options={options} change={setOptions} busy={task.busy} />
      <Notice>{task.error}</Notice>
      <button className="ap-button primary" disabled={task.busy}><Mail size={16} /> Send invitation</button>
    </form>
  </Modal>
}

function PendingContact({ person, workspace, agents, done }: {
  person: Contact; workspace: string; agents: Assistant[]; done: (accepted: boolean) => void
}) {
  const task = useAction()
  const [options, setOptions] = useState(inviteDefaults)
  const [approved, setApproved] = useState('')
  const incoming = person.direction === 'incoming'
  const peerAgent = person.peer_agent
  const respond = (accept: boolean) => {
    void task.run(async () => {
      if (accept) await api(contactPath(person.id) + '/accept', { workspace, body: {
        ...inviteOptions(options),
        ...(peerAgent && approved === peerAgent.id && { approve_agent_id: peerAgent.id }),
      } })
      else await api(contactPath(person.id), { workspace, method: 'DELETE' })
      done(accept)
    })
  }
  return <div>
    <div className="ap-list-item ap-contact-request">
      <span className="ap-tile"><Mail size={18} /></span>
      <div>
        <strong><bdi>{person.email}</bdi></strong>
        <small>{incoming ? 'Wants to connect' : 'Waiting for a response'}
          {person.expires_at && <> · Expires {timeLabel(person.expires_at)}</>}</small>
        {!incoming && person.agent && <small>You asked to include <bdi>{person.agent.name}</bdi>.</small>}
        {incoming && <div className="ap-invite-choices">
          {peerAgent && <div>
            <label className="ap-check">
              <input type="checkbox" checked={approved === peerAgent.id} disabled={task.busy}
                onChange={event => setApproved(event.target.checked ? peerAgent.id : '')} />
              <span>Allow their agent <bdi>{peerAgent.name}</bdi> to join</span>
            </label>
            <p className="ap-note">This agent could read every message in all your shared topics and reply for your contact. You can accept without allowing it.</p>
          </div>}
          <ContactChoices agents={agents} options={options} change={setOptions} busy={task.busy} />
        </div>}
      </div>
      <div className="ap-row">
        {incoming && <button className="ap-button primary small" disabled={task.busy}
          onClick={() => respond(true)}><Check size={14} />Accept invitation</button>}
        <button className="ap-button small" disabled={task.busy} onClick={() => respond(false)}>
          {incoming ? 'Decline' : 'Cancel invitation'}
        </button>
      </div>
    </div>
    <Notice>{task.error}</Notice>
  </div>
}

export function Contacts({ workspace, email, contact, conversation, open }: Selection & { workspace: string; email: string }) {
  const list = useContactPages<Contact, { agents: Assistant[]; email_replies_available: boolean }>(contactsPath, workspace, contact)
  const [dialog, setDialog] = useState<'invite' | 'email'>()
  const [feedback, setFeedback] = useState('')
  useEffect(() => { if (contact) setFeedback('') }, [contact])
  const contacts = list.result?.items ?? []
  const agents = list.result?.agents ?? []
  const person = contacts.find(item => item.id === contact)
  const canEmail = list.result?.email_replies_available
  const emails = contacts.filter(item => item.email_only === true)
  const active = contacts.filter(item => item.status === 'active' && !item.email_only)
  const pending = contacts.filter(item => item.status === 'pending')
  const finish = (next = '', message = '') => {
    setFeedback(message)
    if (next !== contact) open(next)
    else void list.refresh()
  }
  const invitation = (item: Contact) => <PendingContact key={item.id} person={item} workspace={workspace} agents={agents}
    done={accepted => finish(accepted ? item.id : '', accepted ? '' :
      item.direction === 'incoming' ? 'Invitation declined.' : 'Invitation cancelled.')} />
  if (person?.email_only) return <div className="ap-contacts">
    <EmailThread key={person.id} person={person} workspace={workspace} email={email} open={open}
      refresh={() => void list.refresh()} removed={() => finish('', 'Email thread closed.')} />
    <Notice>{list.error}</Notice>
  </div>
  if (contact) return <div className="ap-contacts">
    {person?.status === 'active' ? <ContactDetail key={contact} person={person} workspace={workspace}
      agents={agents} email={email} conversation={conversation} open={open}
      refresh={() => void list.refresh()} removed={() => finish('', 'Contact disconnected.')} /> : <>
      <ContactLink className="ap-text back" open={open}><ArrowLeft size={15} /> All contacts</ContactLink>
      {person ? <>
        <h1>Contact invitation</h1>
        <p className="ap-intro">{person.direction === 'incoming'
          ? 'Accept to message each other privately. You can change agent access later in Contact settings.'
          : 'You can message each other privately once your invitation is accepted.'}</p>
        {invitation(person)}
      </> : list.loading ? <p role="status">Opening contact…</p> : !list.error &&
        <p>This contact is unavailable. Check that you signed in with the address that received the invitation.{' '}
          <a href={'/login/?switch=1&next=' + encodeURIComponent(location.pathname + location.search)}>Use another account</a>
        </p>}
    </>}
    <Notice>{list.error}</Notice>
  </div>
  return <div className="ap-contacts">
    <div className="ap-head">
      <div>
        <span className="ap-kicker">Personal workspace</span>
        <h1>Contacts</h1>
        <p>{canEmail ? 'Email someone directly or invite them to share ongoing conversations.'
          : 'Start a private conversation. You both decide which agents can join.'}</p>
      </div>
      <div className="ap-row">
        <button className="ap-icon" aria-label="Refresh contacts" disabled={list.loading}
          onClick={() => void list.refresh()}><RefreshCw size={17} /></button>
        <button className={canEmail ? 'ap-button' : 'ap-button primary'} onClick={() => setDialog('invite')}>
          <UserRoundPlus size={16} /> Invite a contact
        </button>
        {canEmail && <button className="ap-button primary" onClick={() => setDialog('email')}>
          <Mail size={16} /> New email
        </button>}
      </div>
    </div>
    <Notice ok>{feedback}</Notice>
    {emails.length > 0 && <section className="ap-contact-section" aria-label="Email threads">
      <h2>Email threads</h2>
      {emails.map(item => <ContactLink key={item.id} contact={item.id} open={open} className="ap-list-item clickable">
        <span className="ap-tile"><Mail size={17} /></span>
        <span>
          <strong><bdi>{item.subject}</bdi></strong>
          <small><bdi>{item.email}</bdi> · {emailStates[item.email_state]}</small>
        </span>
        <ArrowRight size={16} aria-hidden="true" />
      </ContactLink>)}
    </section>}
    {pending.length > 0 && <section className="ap-contact-section" aria-label="Invitations">
      <h2>Invitations</h2>
      {pending.map(invitation)}
    </section>}
    {active.length > 0 && <section className="ap-contact-section" aria-label="Connected contacts">
      <h2>Connected</h2>
      {active.map(item => <ContactLink key={item.id} contact={item.id} open={open} className="ap-list-item clickable">
        <span className="ap-avatar">{item.email.slice(0, 1).toUpperCase()}</span>
        <span>
          <strong><bdi>{item.email}</bdi></strong>
          <small>{item.peer_agent && !item.peer_agent_approved
            ? 'Review access for ' + item.peer_agent.name
            : item.agent && !item.agent_approved ? 'Waiting for approval of ' + item.agent.name
            : item.peer_agent || item.agent ? 'Agent access enabled' : 'Private conversations'}</small>
        </span>
        <ArrowRight size={16} aria-hidden="true" />
      </ContactLink>)}
    </section>}
    {!list.loading && !list.error && !contacts.length && <div className="ap-empty">
      <span className="ap-empty-icon"><ContactRound size={20} /></span>
      <h3>No contacts yet</h3>
      <p>{canEmail ? 'Send an email. They can reply from their inbox without signing up.'
        : 'Invite someone by email to start your first topic.'}</p>
    </div>}
    <PageEnd list={list} />
    {dialog === 'email' && <NewEmail workspace={workspace} agents={agents} close={() => setDialog(undefined)} sent={id => {
      setDialog(undefined)
      open(id)
    }} />}
    {dialog === 'invite' && <InviteContact workspace={workspace} agents={agents} close={() => setDialog(undefined)} sent={address => {
      setDialog(undefined)
      finish('', 'Invitation queued for ' + address + '.')
    }} />}
  </div>
}

type Details = {
  person: Contact
  agents: Assistant[]
  workspace: string
  refresh: () => void
  removed: () => void
}

function Disconnect({ person, workspace, removed, close }: Pick<Details, 'person' | 'workspace' | 'removed'> & { close: () => void }) {
  const task = useAction()
  return <Modal title={person.email_only ? 'Close this email thread?' : 'Disconnect this contact?'} onClose={close}>
    <div className="ap-stack">
      {person.email_only
        ? <p>Your agent will lose access. This thread will no longer accept replies from <bdi>{person.email}</bdi>.</p>
        : <p>You and <bdi>{person.email}</bdi> will stop sharing conversations. Both agents lose access.</p>}
      <Notice>{task.error}</Notice>
      <div className="ap-row">
        <button className="ap-button danger" disabled={task.busy} onClick={() => void task.run(async () => {
          await api(contactPath(person.id), { method: 'DELETE', workspace })
          removed()
        })}>{person.email_only ? 'Confirm close' : 'Confirm disconnect'}</button>
        <button className="ap-button" disabled={task.busy} onClick={close}>Cancel</button>
      </div>
    </div>
  </Modal>
}

function ContactSettings({ person, agents, workspace, refresh, removed, close }: Details & { close: () => void }) {
  const [options, setOptions] = useState<ContactOptions>({
    agent_id: person.agent?.id ?? '', auto_send: Boolean(person.agent && person.auto_send), notify: person.notify,
    email_content: person.notify && !!person.email_content,
  })
  const [approved, setApproved] = useState(person.peer_agent_approved ? person.peer_agent?.id : undefined)
  const [disconnect, setDisconnect] = useState(false)
  const task = useAction()
  if (disconnect) return <Disconnect person={person} workspace={workspace} removed={removed} close={() => setDisconnect(false)} />
  return <Modal title="Contact settings" onClose={close}>
    <form className="ap-stack ap-contact-settings" onSubmit={event => {
      event.preventDefault()
      void task.run(async () => {
        await api(contactPath(person.id) + '/settings', { method: 'PUT', workspace, body: {
          ...options, agent_id: options.agent_id || null, approve_agent_id: approved || null,
        } })
        refresh()
        close()
      })
    }}>
      <p>Approved agents can read the full history of every topic you share with <strong><bdi>{person.email}</bdi></strong>.</p>
      <ContactChoices agents={agents} options={options} change={setOptions} busy={task.busy} person={person}>
        {person.peer_agent && <fieldset>
          <legend>Their agent</legend>
          <label className="ap-check">
            <input type="checkbox" checked={approved === person.peer_agent.id}
              onChange={event => setApproved(event.target.checked ? person.peer_agent?.id : undefined)} />
            <span>Allow <bdi>{person.peer_agent.name}</bdi> to read and reply in all our topics</span>
          </label>
          <p className="ap-note">Your contact controls whether this agent can send automatically.</p>
        </fieldset>}
      </ContactChoices>
      <Notice>{task.error}</Notice>
      <div className="ap-row split">
        <button className="ap-button primary" disabled={task.busy}>Save changes</button>
        <button type="button" className="ap-text danger" disabled={task.busy}
          onClick={() => setDisconnect(true)}>Disconnect contact</button>
      </div>
    </form>
  </Modal>
}

function Compose({ workspace, person, conversation, sent }: {
  workspace: string; person: Contact; conversation?: string; sent: (sent: Sent) => void
}) {
  const task = useAction()
  const [subject, setSubject] = useState('')
  const [content, setContent] = useState('')
  const retry = useRef<{ subject: string; content: string; key: string } | null>(null)
  return <form className="ap-stack ap-contact-compose" onSubmit={event => {
    event.preventDefault()
    void task.run(async () => {
      if (!retry.current || retry.current.subject !== subject || retry.current.content !== content)
        retry.current = { subject, content, key: crypto.randomUUID() }
      const message = await api<Sent>(conversation ? topicPath(conversation) + '/messages' : '/v1/conversations', {
        workspace, body: {
          ...(conversation ? {} : { contact_id: person.id, subject: subject.trim() }),
          content: content.trim(), idempotency_key: retry.current.key,
        },
      })
      retry.current = null
      setSubject('')
      setContent('')
      sent(message)
    })
  }}>
    {!conversation && <>
      <p>To <strong><bdi>{person.email}</bdi></strong></p>
      <Field label="Subject"><input required maxLength={140} value={subject} disabled={task.busy}
        onChange={event => setSubject(event.target.value)} /></Field>
    </>}
    <Field label={conversation ? 'Your reply' : 'Message'}>
      <textarea required rows={4} maxLength={8000} value={content} disabled={task.busy}
        onChange={event => setContent(event.target.value)} />
    </Field>
    <Notice>{task.error}</Notice>
    <div className="ap-row split">
      <span className="ap-note">Sending as yourself</span>
      <button className="ap-button primary" disabled={!content.trim() || (!conversation && !subject.trim()) || task.busy}>
        <Send size={15} />{conversation ? 'Send reply' : 'Send message'}
      </button>
    </div>
  </form>
}

function DraftReview({ items, path, workspace, reviewed, opening }: {
  items: Draft[]; path: string; workspace: string; reviewed: (approved: boolean) => void; opening?: boolean
}) {
  const task = useAction()
  const [automatic, setAutomatic] = useState(false)
  const review = (id: string, approve: boolean) => void task.run(async () => {
    await api(path + '/' + encodeURIComponent(id) + (approve ? '/approve' : '/reject'), {
      workspace, body: opening && approve ? { auto_send: automatic } : {},
    })
    reviewed(approve)
  })
  return <section className="ap-draft-review" aria-label="Drafts for review">
    <div className="ap-row"><LockKeyhole size={17} /><h2>Drafts for review</h2></div>
    <p className="ap-note">Only you can see these drafts until you send them.</p>
    {items.map(draft => <article key={draft.id}>
      <h3><bdi>{draft.subject}</bdi></h3>
      <p className="ap-note">Draft by <bdi>{draft.agent_name}</bdi> · AI agent · {timeLabel(draft.created_at)}</p>
      <p className="ap-message-text" dir="auto">{draft.content}</p>
      {opening && <EmailAccess name={draft.agent_name} automatic={automatic} change={setAutomatic} busy={task.busy} />}
      <div className="ap-row">
        <button className="ap-button primary small" disabled={task.busy} onClick={() => review(draft.id, true)}>
          <Check size={14} /> Approve and send
        </button>
        <button className="ap-button small" disabled={task.busy} onClick={() => review(draft.id, false)}>Reject draft</button>
      </div>
    </article>)}
    <Notice>{task.error}</Notice>
  </section>
}

type Thread = ReturnType<typeof useContactPages<Message, Topic>>

function MessageList({ thread, current, email }: { thread: Thread; current: Thread['result']; email: string }) {
  return <>
    {current && <ol className="ap-conversation" aria-label="Conversation messages">
      {current.items.map(item => <li key={item.id}>
        <span className="ap-tile" aria-hidden="true">{item.author === 'agent' ? <Bot size={18} /> : <UserRound size={17} />}</span>
        <div>
          <div className="ap-row">
            <strong><bdi>{item.author === 'agent' ? item.agent_name : item.email === email ? 'You' : item.email}</bdi></strong>
            <span className="ap-type">{item.author === 'agent' ? 'AI agent' : 'Human'}</span>
            {item.author === 'agent' && <span className="ap-note">for <bdi>{item.email === email ? 'you' : item.email}</bdi></span>}
            <time className="ap-note" dateTime={item.created_at}>{timeLabel(item.created_at)}</time>
          </div>
          <p className="ap-message-text" dir="auto">{item.content}</p>
        </div>
      </li>)}
    </ol>}
    {current && thread.cursor && <button className="ap-button" onClick={thread.more} disabled={thread.loading}>
      Load newer messages
    </button>}
    {thread.loading && <p className="ap-note" role="status">Loading messages…</p>}
    <Notice>{thread.error || (thread.result && !current ? 'This topic does not belong to this contact.' : '')}</Notice>
  </>
}

function EmailThread({ person, workspace, email, open, refresh, removed }: Pick<Details, 'workspace' | 'refresh' | 'removed'> & {
  person: Contact & { email_only: true }; email: string; open: Open
}) {
  const [closing, setClosing] = useState(false)
  const state = person.email_state
  const draftPath = contactPath(person.id) + '/drafts'
  const drafts = usePages<Draft>(state === 'draft' || state === 'replied' ? draftPath : undefined, workspace)
  const sent = state === 'waiting' || state === 'replied'
  const thread = useContactPages<Message, Topic>(sent ? topicPath(person.conversation_id) : '', workspace)
  const current = thread.result?.id === person.conversation_id && thread.result.contact_id === person.id ? thread.result : undefined
  const refreshAll = () => {
    refresh()
    drafts.refresh()
    if (sent) void thread.refresh()
  }
  return <>
    <ContactLink className="ap-text back" open={open}><ArrowLeft size={15} /> All contacts</ContactLink>
    <header className="ap-head">
      <div>
        <span className="ap-kicker"><Mail size={13} /> Email thread</span>
        <h1 className="ap-contact-title"><bdi>{person.subject}</bdi></h1>
        <p>To <bdi>{person.email}</bdi></p>
      </div>
      <div className="ap-row">
        <button className="ap-icon" aria-label="Refresh conversation" disabled={thread.loading || drafts.loading}
          onClick={refreshAll}><RefreshCw size={17} /></button>
        <button className="ap-button" onClick={() => setClosing(true)}>Close thread</button>
      </div>
    </header>
    {sent && <section className="ap-contact-agents" aria-label="Email access">
      <Bot size={20} aria-hidden="true" />
      <div>
        {state === 'waiting' && <p>Waiting for a reply. They can answer directly from their inbox.</p>}
        {person.agent ? <p>When running, <bdi>{person.agent.name}</bdi> can
          {person.auto_send ? ' reply automatically' : ' draft replies for your review'} in this thread only.</p>
          : <p>Your agent is no longer connected.</p>}
      </div>
    </section>}
    {state === 'draft' && !person.agent && <p>Your agent is no longer connected. No email was sent.</p>}
    {state === 'rejected' && <p>Draft rejected. No email was sent.</p>}
    {sent && <MessageList thread={thread} current={current} email={email} />}
    {drafts.data.length > 0 && <DraftReview items={drafts.data} path={draftPath} workspace={workspace}
      reviewed={refreshAll} opening={state === 'draft'} />}
    <PageEnd list={drafts} />
    {current && person.agent && state === 'replied' && <Compose workspace={workspace} person={person} conversation={person.conversation_id}
      sent={message => void thread.refresh(message.id)} />}
    {closing && <Disconnect person={person} workspace={workspace} removed={removed} close={() => setClosing(false)} />}
  </>
}

function ContactDetail({ email, conversation, open, ...details }: Details & {
  email: string; conversation: string; open: Open
}) {
  const { person, workspace, refresh } = details
  const [settings, setSettings] = useState(false)
  const [compose, setCompose] = useState(false)
  const [feedback, setFeedback] = useState('')
  useEffect(() => { setFeedback('') }, [conversation])
  const base = contactPath(person.id)
  const topics = usePages<Topic>(conversation ? undefined : base + '/conversations', workspace)
  const drafts = usePages<Draft>(conversation ? undefined : base + '/drafts', workspace)
  const thread = useContactPages<Message, Topic>(
    conversation ? topicPath(conversation) : '', workspace,
  )
  const current = thread.result?.id === conversation && thread.result.contact_id === person.id ? thread.result : undefined
  const refreshAll = () => {
    refresh()
    if (conversation) void thread.refresh()
    else { drafts.refresh(); topics.refresh() }
  }
  const needsApproval = person.peer_agent && !person.peer_agent_approved
  return <>
    <ContactLink className="ap-text back" contact={conversation ? person.id : undefined} open={open}>
      <ArrowLeft size={15} /> {conversation ? 'All topics' : 'All contacts'}
    </ContactLink>
    <header className="ap-head">
      <div>
        <span className="ap-kicker"><LockKeyhole size={13} /> Private conversation</span>
        <h1 className="ap-contact-title"><bdi>{conversation ? current?.subject || 'Conversation' : person.email}</bdi></h1>
        {conversation && <p>With <bdi>{person.email}</bdi></p>}
      </div>
      <div className="ap-row">
        <button className="ap-icon" aria-label={conversation ? 'Refresh conversation' : 'Refresh topics'}
          disabled={conversation ? thread.loading : topics.loading || drafts.loading}
          onClick={() => { setFeedback(''); refreshAll() }}><RefreshCw size={17} /></button>
        <button className="ap-button" onClick={() => setSettings(true)}>
          <SlidersHorizontal size={16} /> Contact settings
        </button>
      </div>
    </header>
    {(person.agent || person.peer_agent) && <section className="ap-contact-agents" aria-label="Agent access">
      <Bot size={20} aria-hidden="true" />
      <div>
        {person.agent && <p><strong><bdi>{person.agent.name}</bdi></strong> {person.agent_approved
          ? person.auto_send ? 'can send automatically for you.' : 'can draft messages for your review.'
          : 'is waiting for your contact’s approval.'}</p>}
        {person.peer_agent && <p><strong><bdi>{person.peer_agent.name}</bdi></strong> {needsApproval
          ? 'is waiting for your approval.' : 'can read and reply for your contact.'}</p>}
      </div>
      {needsApproval && <button className="ap-button small" onClick={() => setSettings(true)}>Review access</button>}
    </section>}
    <Notice ok>{feedback}</Notice>
    {conversation ? <>
      <MessageList thread={thread} current={current} email={email} />
      {current && <Compose key={conversation} workspace={workspace} person={person} conversation={conversation}
        sent={message => void thread.refresh(message.id)} />}
    </> : <>
      {drafts.data.length > 0 && <DraftReview items={drafts.data} path={base + '/drafts'} workspace={workspace}
        reviewed={approved => {
          setFeedback(approved ? 'Message sent.' : 'Draft rejected.')
          drafts.refresh()
          if (approved) topics.refresh()
        }} />}
      <PageEnd list={drafts} />
      <section className="ap-contact-section" aria-label="Topics">
        <div className="ap-row split">
          <h2>Topics</h2>
          <button className="ap-button primary" onClick={() => setCompose(true)}><Plus size={16} />New topic</button>
        </div>
        {!topics.data.length && !topics.loading && !topics.error && <div className="ap-empty">
          <span className="ap-empty-icon"><MessageSquare size={18} /></span>
          <h3>No topics yet</h3>
          <p>Start a topic to send your first message.</p>
        </div>}
        {topics.data.map(topic => <ContactLink className="ap-list-item clickable" key={topic.id}
          contact={person.id} conversation={topic.id} open={open}>
          <span className="ap-tile"><MessageSquare size={17} /></span>
          <span><strong><bdi>{topic.subject}</bdi></strong><small>{timeLabel(topic.updated_at)}</small></span>
          <ArrowRight size={16} aria-hidden="true" />
        </ContactLink>)}
        <PageEnd list={topics} />
      </section>
    </>}
    {settings && <ContactSettings {...details} close={() => setSettings(false)} refresh={() => {
      setFeedback('Contact settings saved.')
      refreshAll()
    }} />}
    {compose && <Modal title="New topic" onClose={() => setCompose(false)}>
      <Compose workspace={workspace} person={person} sent={message => {
        setCompose(false)
        setFeedback('')
        open(person.id, message.conversation_id)
      }} />
    </Modal>}
  </>
}
