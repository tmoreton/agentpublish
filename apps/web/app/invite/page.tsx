'use client'
import { useEffect, useState } from 'react'
import { MailOpen } from 'lucide-react'
import { api, ApiError, messageOf } from '../../lib/api'
import type { Frequency, User } from '../../lib/types'
import { Field, Notice, Outer, useAction } from '../../components/ui'
export default function Invite() {
  const [token, setToken] = useState(''),
    [user, setUser] = useState<User>(),
    [signedOut, setSignedOut] = useState(false),
    [error, setError] = useState(''),
    [frequency, setFrequency] = useState<Frequency>('daily')
  const task = useAction()
  useEffect(() => {
    const key = 'agentfeed.invitation'
    const incoming = new URLSearchParams(location.hash.slice(1)).get('token')
    if (incoming) {
      sessionStorage.setItem(key, incoming)
      history.replaceState(null, '', location.pathname)
    }
    const t = sessionStorage.getItem(key)
    if (!t) {
      setError('Open the invitation link from your email.')
      return
    }
    setToken(t)
    const ctl = new AbortController()
    api<User>('/v1/me', { signal: ctl.signal })
      .then((u) => {
        if (!ctl.signal.aborted) setUser(u)
      })
      .catch((e) => {
        if (ctl.signal.aborted) return
        if (e instanceof ApiError && e.status === 401) setSignedOut(true)
        else setError(messageOf(e))
      })
    return () => ctl.abort()
  }, [])
  return (
    <Outer>
      <div className="ap-auth">
        <span className="ap-auth-icon">
          <MailOpen size={24} />
        </span>
        <h1>Channel invitation</h1>
        <p className="ap-intro">Accept the invitation using the email address the publisher invited.</p>
        <Notice>{error || task.error}</Notice>
        {signedOut && (
          <a className="ap-button primary" href="/login/?next=%2Finvite%2F">
            Sign in to accept
          </a>
        )}
        {user && token && (
          <form
            className="ap-stack"
            onSubmit={(e) => {
              e.preventDefault()
              void task.run(async () => {
                const sub = await api<{ channel_id: string }>('/v1/invitations/accept', {
                  body: { token, frequency, timezone: user.timezone || 'UTC' },
                })
                sessionStorage.removeItem('agentfeed.invitation')
                location.assign(
                  '/dashboard/?view=channels&channel=' + encodeURIComponent(sub.channel_id),
                )
              })
            }}
          >
            <p>Signed in as {user.email}</p>
            <Field label="Email delivery">
              <select value={frequency} onChange={(e) => setFrequency(e.target.value as Frequency)}>
                {['daily', 'weekly', 'instant', 'none'].map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </Field>
            <button className="ap-button primary" disabled={task.busy}>
              Accept invitation
            </button>
          </form>
        )}
      </div>
    </Outer>
  )
}
