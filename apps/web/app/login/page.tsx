'use client'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { Outer, Field, Notice } from '../../components/ui'
import { api, localPath, messageOf } from '../../lib/api'
import styles from './login.module.css'

type Challenge = {
  challenge: string
  dev_code?: string
  expires_at?: string
  code_length?: number
  trusted_device_days?: number
}
type Pending = {
  email: string
  challenge: string
  expiresAt: number
  resendAt: number
  length?: number
  trustAvailable: boolean
  switching: boolean
}
const storageKey = 'agentpublish.login.pending'
const lifetime = 10 * 60_000
const cooldown = 30_000

// Keep the challenge in this tab only. Never persist the OTP or a trust choice.
function remember(pending?: Pending) {
  try {
    if (pending) sessionStorage.setItem(storageKey, JSON.stringify(pending))
    else sessionStorage.removeItem(storageKey)
  } catch { /* Sign-in also works with storage blocked. */ }
}
function restore(switching: boolean): Pending | undefined {
  try {
    const raw = sessionStorage.getItem(storageKey)
    if (!raw) return
    const p: Pending = JSON.parse(raw)
    if (p.switching === switching && typeof p.email === 'string' && p.email.length <= 254 &&
        typeof p.challenge === 'string' && /^[\w-]{43}$/.test(p.challenge) &&
        Number.isFinite(p.resendAt) && Number.isFinite(p.expiresAt) &&
        p.resendAt <= Date.now() + cooldown && p.expiresAt <= p.resendAt - cooldown + lifetime &&
        (p.length === undefined || p.length === 6 || p.length === 8) && typeof p.trustAvailable === 'boolean')
      return p
  } catch { /* Discard invalid or unavailable storage. */ }
  remember()
}

export default function Login() {
  const [phase, setPhase] = useState<'checking' | 'ready' | 'sending' | 'verifying'>('checking')
  const [email, setEmail] = useState('')
  const [pending, setPending] = useState<Pending>()
  const [code, setCode] = useState('')
  const [dev, setDev] = useState('')
  const [trust, setTrust] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const destination = useRef('/dashboard/')
  const switching = useRef(false)
  const busy = phase !== 'ready'
  const complete = pending?.length ? code.length === pending.length : code.length === 6 || code.length === 8

  function changeEmail(message = '') {
    remember()
    setPending(undefined)
    setCode('')
    setDev('')
    setTrust(false)
    setError('')
    setStatus(message)
  }

  useEffect(() => {
    const params = new URLSearchParams(location.search)
    destination.current = localPath(params.get('next'))
    switching.current = params.get('switch') === '1'
    const controller = new AbortController()
    async function open() {
      setPhase('checking')
      if (!switching.current) {
        const user = await api<{ kind: string }>('/v1/me', { signal: controller.signal }).catch(() => undefined)
        if (controller.signal.aborted) return
        if (user?.kind === 'user') {
          remember()
          location.replace(destination.current)
          return
        }
      }
      const saved = restore(switching.current)
      setEmail(saved?.email ?? '')
      setCode('')
      setDev('')
      setTrust(false)
      setError('')
      setStatus('')
      if (saved && saved.expiresAt <= Date.now()) changeEmail('Your code expired. Request a new one.')
      else {
        setPending(saved)
        setSeconds(saved ? Math.max(0, Math.ceil((saved.resendAt - Date.now()) / 1000)) : 0)
      }
      setPhase('ready')
    }
    const onShow = (event: PageTransitionEvent) => { if (event.persisted) void open() }
    void open()
    window.addEventListener('pageshow', onShow)
    return () => {
      controller.abort()
      window.removeEventListener('pageshow', onShow)
    }
  }, [])

  useEffect(() => {
    if (!pending || busy) return
    let timer: number
    function tick() {
      const now = Date.now()
      if (pending!.expiresAt <= now) {
        changeEmail('Your code expired. Request a new one.')
        return
      }
      const left = Math.max(0, Math.ceil((pending!.resendAt - now) / 1000))
      setSeconds(left)
      timer = window.setTimeout(tick, Math.min(left ? 1000 : lifetime, pending!.expiresAt - now))
    }
    tick()
    return () => window.clearTimeout(timer)
  }, [pending, busy])

  async function send() {
    if (busy || (pending && pending.resendAt > Date.now())) return
    setPhase('sending')
    setError('')
    setStatus('')
    const started = Date.now()
    try {
      const result = await api<Challenge>('/auth/start', { body: { email } })
      const expires = Date.parse(result.expires_at ?? '')
      const length = result.code_length ?? result.dev_code?.length
      const next: Pending = {
        email, challenge: result.challenge, switching: switching.current,
        expiresAt: Math.min(started + lifetime, Number.isFinite(expires) ? expires : Infinity),
        resendAt: started + cooldown,
        length: length === 6 || length === 8 ? length : undefined,
        trustAvailable: result.trusted_device_days === 90,
      }
      remember(next)
      setPending(next)
      setSeconds(Math.max(0, Math.ceil((next.resendAt - Date.now()) / 1000)))
      setCode('')
      setDev(result.dev_code ?? '')
      setTrust(false)
      if (pending) setStatus('New code sent. Use the most recent email.')
    } catch (e) {
      setError(messageOf(e))
    } finally {
      setPhase('ready')
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!pending) return send()
    if (busy || !complete) return
    if (pending.expiresAt <= Date.now()) return changeEmail('Your code expired. Request a new one.')
    setPhase('verifying')
    setError('')
    setStatus('')
    try {
      await api('/auth/verify', { body: {
        email, challenge: pending.challenge, code,
        ...(pending.trustAvailable && trust && { trusted_device: true }),
      } })
      remember()
      location.replace(destination.current)
    } catch (e) {
      setError(messageOf(e))
      setPhase('ready')
    }
  }

  return (
    <Outer account>
      <div className="ap-auth">
        <h1>{pending ? <>Check your <em>email</em></> : <>Sign in to <em>AgentPublish</em></>}</h1>
        <p className="ap-intro" role="status">
          {phase === 'checking' ? 'Checking your session…' : pending
            ? <>Enter the {pending.length && pending.length + '-digit '}code sent to <bdi>{email}</bdi>.</>
            : 'Enter your email to open your publishing workspace.'}
        </p>
        {phase !== 'checking' && <form onSubmit={submit} className="ap-stack">
          {pending ? (
            <Field label="Verification code">
              <input
                key={pending.challenge}
                className={styles.code}
                autoFocus
                required
                readOnly={busy}
                autoComplete="one-time-code"
                inputMode="numeric"
                value={code}
                onChange={(e) => {
                  const digits = e.target.value.replace(/[\s\u2010-\u2015-]/g, '')
                  const valid = /^\d*$/.test(digits) && digits.length <= (pending.length ?? 8)
                  setCode(valid ? digits : '')
                  setError(valid ? '' : 'Enter only the digits in your sign-in code.')
                }}
              />
            </Field>
          ) : (
            <Field label="Email address">
              <input
                key="email"
                autoFocus
                readOnly={busy}
                required
                autoComplete="email"
                type="email"
                value={email}
                placeholder="you@company.com"
                onChange={(e) => { setEmail(e.target.value.trim()); setError(''); setStatus('') }}
              />
            </Field>
          )}
          {dev && (
            <p className="ap-note">
              Local mailbox code <strong data-testid="dev-code">{dev}</strong>
            </p>
          )}
          {pending?.trustAvailable && <div>
            <label className={styles.trust}>
              <input type="checkbox" checked={trust} onChange={e => setTrust(e.target.checked)}
                disabled={busy} aria-describedby="device-hint" />
              Keep me signed in for 90 days on this device
            </label>
            <p id="device-hint" className="ap-note">Use only on a personal device. The default is 30 days.</p>
          </div>}
          <Notice ok>{status}</Notice>
          <Notice>{error}</Notice>
          <button className="apub-btn apub-primary" disabled={busy || (pending ? !complete : !email)}>
            {phase === 'sending' ? 'Sending code…' : phase === 'verifying' ? 'Signing in…'
              : pending ? 'Open workspace' : 'Send sign-in code'}
            <ArrowRight size={16} />
          </button>
          {pending && <div className={styles.actions}>
            <button type="button" className="ap-text" disabled={busy} onClick={() => changeEmail()}>
              <ArrowLeft size={15} /> Change email
            </button>
            <button type="button" className="ap-text" disabled={busy || seconds > 0} onClick={send}>
              Resend code{seconds > 0 && ' in ' + seconds + 's'}
            </button>
          </div>}
        </form>}
      </div>
    </Outer>
  )
}
