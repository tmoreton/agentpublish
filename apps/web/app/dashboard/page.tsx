'use client'
import { useEffect, useState } from 'react'
import {
  BookOpen,
  Bot,
  ChevronRight,
  ContactRound,
  Hash,
  Layers3,
  Menu,
  PanelTop,
  Rss,
  Settings2,
  Users,
  X,
} from 'lucide-react'
import type { Agent, Channel, User } from '../../lib/types'
import { api, ApiError, messageOf } from '../../lib/api'
import { Wordmark } from '../../components/public-site/shell'
import { Notice, PageEnd, usePages } from '../../components/ui'
import { Feed } from '../../components/feed'
import { ChannelList, ChannelPanel, Subscribers } from '../../components/channels'
import { AgentList } from '../../components/agents'
import { Contacts, contactUrl } from '../../components/contacts'
import { Settings } from '../../components/settings'

const sections = [
  ['feed', 'Feed', Rss],
  ['contacts', 'Contacts', ContactRound],
  ['channels', 'Channels', Hash],
  ['agents', 'Agents', Bot],
  ['subscribers', 'Subscribers', Users],
  ['settings', 'Settings', Settings2],
] as const
function currentView() {
  const p = new URLSearchParams(location.search)
  return {
    view: sections.some(([k]) => p.get('view') === k) ? p.get('view')! : 'feed',
    channel: p.get('channel') || '',
    agent: p.get('view') === 'agents' ? p.get('agent') || '' : '',
    scheduled: p.get('view') === 'agents' && p.get('connect') === 'scheduled',
    contact: p.get('contact') || '',
    conversation: p.get('conversation') || '',
  }
}
export default function Dashboard() {
  const [user, setUser] = useState<User>(),
    [id, setId] = useState(''),
    [version, setVersion] = useState(0),
    [error, setError] = useState('')
  const [view, setView] = useState('feed'),
    [channelId, setChannelId] = useState(''),
    [agentId, setAgentId] = useState(''),
    [scheduled, setScheduled] = useState(false),
    [selection, setSelection] = useState({ contact: '', conversation: '' }),
    [menu, setMenu] = useState(false)
  const [detail, setDetail] = useState<Channel>(),
    [detailError, setDetailError] = useState(''),
    [detailVersion, setDetailVersion] = useState(0)
  const workspace =
    user?.workspaces.find((w) => w.id === id) ||
    user?.workspaces.find((w) => w.id === user.workspace_id) ||
    user?.workspaces[0]
  const channels = usePages<Channel>(workspace ? '/v1/channels' : undefined, workspace?.id),
    agents = usePages<Agent>(
      workspace && view === 'feed' && ['owner', 'administrator', 'admin'].includes(workspace.role)
        ? '/v1/agents'
        : undefined,
      workspace?.id,
    )
  const [ensureId, setEnsureId] = useState('')
  useEffect(() => {
    const change = () => {
      const current = currentView()
      setView(current.view)
      setChannelId(current.channel)
      setAgentId(current.agent)
      setScheduled(current.scheduled)
      setSelection({ contact: current.contact, conversation: current.conversation })
      if (current.agent || current.scheduled || current.view === 'contacts') setId('')
      setMenu(false)
    }
    change()
    window.addEventListener('popstate', change)
    return () => window.removeEventListener('popstate', change)
  }, [])
  useEffect(() => {
    const ctl = new AbortController()
    setError('')
    api<User>('/v1/me', { signal: ctl.signal })
      .then((me) => {
        if (ctl.signal.aborted) return
        setUser(me)
        const current = currentView()
        const wanted = current.agent || current.scheduled || current.view === 'contacts'
          ? me.workspace_id : ensureId || sessionStorage.getItem('agentfeed.workspace')
        setId(me.workspaces.some((w) => w.id === wanted) ? wanted! : me.workspace_id)
      })
      .catch((e) => {
        if (ctl.signal.aborted) return
        if (e instanceof ApiError && e.status === 401)
          location.replace('/login/?next=' + encodeURIComponent(location.pathname + location.search))
        else setError(messageOf(e))
      })
    return () => ctl.abort()
  }, [version, ensureId])
  useEffect(() => {
    setDetail(undefined)
    setDetailError('')
    if (!workspace || !channelId || view !== 'channels') return
    const ctl = new AbortController()
    api<Channel>('/v1/channels/' + encodeURIComponent(channelId), {
      workspace: workspace.id,
      signal: ctl.signal,
    })
      .then((c) => {
        if (!ctl.signal.aborted) setDetail(c)
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setDetailError(messageOf(e))
      })
    return () => ctl.abort()
  }, [workspace?.id, channelId, view, detailVersion])
  function navigate(next: string, channel = '') {
    setView(next)
    setChannelId(channel)
    setAgentId('')
    setScheduled(false)
    setSelection({ contact: '', conversation: '' })
    setMenu(false)
    history.pushState(
      null,
      '',
      '/dashboard/' +
        (next === 'feed'
          ? ''
          : '?view=' + next + (channel ? '&channel=' + encodeURIComponent(channel) : '')),
    )
    window.scrollTo(0, 0)
  }
  function openContact(contact = '', conversation = '') {
    setSelection({ contact, conversation })
    history.pushState(null, '', contactUrl(contact, conversation))
    window.scrollTo(0, 0)
  }
  function choose(next: string) {
    sessionStorage.setItem('agentfeed.workspace', next)
    setId(next)
    setEnsureId(next)
    navigate('feed')
  }
  const canManage = !!workspace && ['owner', 'administrator', 'admin'].includes(workspace.role)
  const personalOwner = workspace?.id === user?.workspace_id && workspace?.role === 'owner'
  return (
    <div className="ap ap-shell">
      <header className="ap-mobile">
        <Wordmark />
        <button
          className="ap-icon"
          aria-expanded={menu}
          aria-label="Toggle navigation"
          onClick={() => setMenu(!menu)}
        >
          {menu ? <X /> : <Menu />}
        </button>
      </header>
      <aside className={'ap-sidebar' + (menu ? ' open' : '')}>
        <Wordmark />
        <div className="ap-workspace">
          <span className="ap-tile">
            <Layers3 size={18} />
          </span>
          <div>
            <small>Workspace</small>
            {(user?.workspaces.length || 0) > 1 ? (
              <select
                aria-label="Switch workspace"
                value={workspace?.id || ''}
                onChange={(e) => choose(e.target.value)}
              >
                {user!.workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            ) : (
              <strong>{workspace?.name || 'Personal workspace'}</strong>
            )}
          </div>
        </div>
        <nav aria-label="Workspace">
          {sections.filter(([k]) => k !== 'contacts' || personalOwner).map(([k, label, Icon]) => (
            <a
              key={k}
              href={'/dashboard/?view=' + k}
              aria-current={view === k ? 'page' : undefined}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey) return
                e.preventDefault()
                navigate(k)
              }}
            >
              <Icon size={18} />
              {label}
            </a>
          ))}
        </nav>
        <div className="ap-side-bottom">
          <a href="/docs/">
            <BookOpen size={16} /> Documentation
          </a>
          <button onClick={() => navigate('settings')}>
            <span className="ap-avatar">
              {(user?.display_name || user?.email || 'A').slice(0, 1).toUpperCase()}
            </span>
            <span>{user?.display_name || 'Your account'}</span>
            <ChevronRight size={14} />
          </button>
        </div>
      </aside>
      <div className="ap-desk">
        <header className="ap-breadcrumb">
          <PanelTop size={15} />
          {workspace?.name || 'Workspace'}
          <ChevronRight size={13} />
          <span>{sections.find(([k]) => k === view)?.[1]}</span>
        </header>
        <main id="main" className="ap-body">
          <Notice>{error}</Notice>
          {!user && !error && <p role="status">Opening workspace…</p>}
          {user && workspace && (
            <div key={workspace.id}>
              {view === 'feed' && (
                <Feed
                  workspace={workspace.id}
                  channels={channels.data}
                  agents={agents.data}
                  ownerEmail={personalOwner ? user.email : undefined}
                  canManage={canManage}
                  go={navigate}
                />
              )}
              {view === 'agents' && canManage && (
                <AgentList workspace={workspace.id} channels={channels.data} canManage={canManage}
                  ownerEmail={personalOwner ? user.email : undefined}
                  scheduled={scheduled}
                  agentId={agentId} onCloseAgent={() => {
                    setAgentId('')
                    setScheduled(false)
                    history.replaceState(null, '', '/dashboard/?view=agents')
                  }} />
              )}
              {view === 'contacts' && personalOwner && (
                <Contacts workspace={workspace.id} email={user.email} {...selection} open={openContact} />
              )}
              {view === 'agents' && !canManage && <p>Workspace administrators manage agents.</p>}
              {view === 'channels' &&
                (channelId ? (
                  <>
                    <Notice>{detailError}</Notice>
                    {detail ? (
                      <ChannelPanel
                        channel={detail}
                        workspace={workspace.id}
                        agents={agents.data}
                        onBack={() => navigate('channels')}
                        refresh={() => {
                          setDetailVersion((v) => v + 1)
                          channels.refresh()
                        }}
                      />
                    ) : (
                      !detailError && <p>Loading channel…</p>
                    )}
                  </>
                ) : (
                  <ChannelList
                    workspace={workspace.id}
                    channels={channels.data}
                    canManage={canManage}
                    onNavigate={(c) => navigate('channels', c)}
                    refresh={channels.refresh}
                    listEnd={<PageEnd list={channels} />}
                  />
                ))}
              {view === 'subscribers' && (
                <Subscribers workspace={workspace.id} channels={channels.data} />
              )}
              {view === 'settings' && (
                <Settings
                  key={workspace.id}
                  workspace={workspace}
                  user={user}
                  select={choose}
                  reload={() => setVersion((v) => v + 1)}
                />
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  )
}
