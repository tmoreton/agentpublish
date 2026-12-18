'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { Field, Notice, useAction } from '../../../components/ui'
import { AirmailArt, ConnectionShell } from '../../../components/public-site/shell'
import { EmailReplyPermission } from '../../../components/email-reply-permission'
import styles from './approval.module.css'
import { api, ApiError, messageOf, personalAgentUrl, timeLabel } from '../../../lib/api'

type RequestDetails = {
  request_id: string
  agent_name: string
  agent_id?: string
  email: string
  expires_at: string
  poll_expires_at?: string
  claim_pending?: boolean
  client?: 'strands_bot'
  status: 'pending' | 'approved'
  replies_available: boolean
}

async function reviewKey(proof: string) {
  if (/^\d{8}$/.test(proof))
    throw new Error('Use the eight-digit code with the agent that requested access. Here, open the email link or copy the longer confirmation key.')
  if (!/^[A-Za-z0-9_-]{43}$/.test(proof))
    throw new Error('Copy the entire confirmation key from your AgentPublish email and paste it here.')
  try {
    return await api<RequestDetails>('/v1/agent-connections/review', { body: { verification_token: proof } })
  } catch (error) {
    if (error instanceof ApiError && error.status === 410)
      throw new Error('This key could not open an active request. Check that you copied it in full. If the email is over 15 minutes old, ask your agent to start a new connection.')
    throw error
  }
}

export default function ApproveConnection() {
  const proof = useRef<{ verification_token: string } | { request_id: string } | undefined>(undefined)
  const [signIn, setSignIn] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const [manual, setManual] = useState(false)
  const [keyInput, setKeyInput] = useState('')
  const [request, setRequest] = useState<RequestDetails>()
  const [allowReplies, setAllowReplies] = useState(false)
  const [error, setError] = useState('')
  const [cancelled, setCancelled] = useState(false)
  const [recovery, setRecovery] = useState<'settings' | 'support'>()
  const task = useAction()

  useEffect(() => {
    const incoming = new URLSearchParams(location.hash.slice(1)).get('token')
    const request_id = new URLSearchParams(location.search).get('request')
    if (incoming) {
      proof.current = { verification_token: incoming }
      history.replaceState(null, '', location.pathname)
    } else if (request_id) {
      proof.current = { request_id }
    }
    if (!proof.current) {
      setManual(true)
      return
    }
    const controller = new AbortController()
    api<RequestDetails>('/v1/agent-connections/review', {
      body: proof.current, signal: controller.signal,
    }).then(details => {
      if (!controller.signal.aborted) setRequest(details)
    }).catch(error => {
      if (controller.signal.aborted) return
      if (!incoming && request_id && error instanceof ApiError && [401, 410].includes(error.status)) {
        const next = encodeURIComponent('/connect/approve/?request=' + request_id)
        setSignIn('/login/?' + (error.status === 410 ? 'switch=1&' : '') + 'next=' + next)
        if (error.status === 410) setError('This request is unavailable for this account or has expired.')
      } else setError(messageOf(error))
    })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (request?.request_id) heading.current?.focus()
  }, [request?.request_id])

  const approved = request?.status === 'approved'
  const waiting = approved && request?.claim_pending
  useEffect(() => {
    if (!waiting) return
    const controller = new AbortController()
    let timer: number
    const refresh = async () => {
      try {
        const details = await api<RequestDetails>('/v1/agent-connections/review', {
          body: proof.current, signal: controller.signal,
        })
        if (controller.signal.aborted) return
        setError('')
        setRequest(details)
        if (!details.claim_pending) return
      } catch (cause) {
        if (controller.signal.aborted) return
        if (cause instanceof ApiError && [401, 410].includes(cause.status)) {
          setRequest(undefined)
          setError('This request is no longer available. Check your app before starting again.')
          return
        }
        setError('Could not check the connection. Retrying…')
      }
      timer = window.setTimeout(refresh, 5000)
    }
    timer = window.setTimeout(refresh, 2000)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [waiting])
  return (
    <ConnectionShell approval>
      <div className={styles.confirmation}>
        <AirmailArt compact />
        <h1 ref={heading} tabIndex={-1}>
          {cancelled ? 'Request cancelled'
            : waiting ? 'Email access approved'
            : approved ? <>Emails <em>allowed</em></>
            : request ? <>Allow emails from <em>this agent?</em></>
            : signIn && !error ? <>Check your <em>email</em></>
            : <>Email <em>confirmation</em></>}
        </h1>
        {!manual && <Notice>{error || task.error}</Notice>}
        {recovery === 'settings' && <p><a href="/dashboard/?view=channels" target="_blank" rel="noopener noreferrer">Open delivery settings in a new tab</a></p>}
        {recovery === 'support' && <p><a href="/support/" target="_blank" rel="noopener noreferrer">Contact support</a></p>}
        <noscript>Enable JavaScript and reopen the confirmation link in your email.</noscript>
        {cancelled && <p role="status">The agent can’t use this request. You can close this page.</p>}
        {signIn && (
          <>
            <p>Choose <strong>Review request</strong> in your AgentPublish email to continue without signing in.</p>
            <a className={styles.link} href={signIn}>{signIn.includes('switch=1') ? 'Switch account' : 'Sign in to review'} <ArrowRight size={16} aria-hidden="true" /></a>
          </>
        )}
        {manual && !request && !cancelled && (
          <form className="ap-stack" onSubmit={event => {
            event.preventDefault()
            void task.run(async () => {
              setError('')
              const verification_token = keyInput.trim()
              const details = await reviewKey(verification_token)
              proof.current = { verification_token }
              setManual(false)
              setKeyInput('')
              setRequest(details)
            })
          }}>
            <p id="key-help">Open the link in your AgentPublish email or paste the long confirmation key here.</p>
            <Field label="Confirmation key"><input type="password" required autoComplete="off" aria-describedby={error || task.error ? 'key-help key-error' : 'key-help'} value={keyInput} onChange={e => setKeyInput(e.target.value)} /></Field>
            {(error || task.error) && <p className="ap-notice" id="key-error" role="alert">{error || task.error}</p>}
            <button className="apub-btn apub-primary" disabled={task.busy}>Review request</button>
          </form>
        )}
        {!manual && !cancelled && !request && !error && !signIn && <p role="status">Loading your request…</p>}
        {request && (waiting ? (
          <>
            <p role="status">Waiting for <bdi>{request.agent_name}</bdi> to finish connecting.</p>
            <p>{request.client === 'strands_bot'
              ? <a href="https://strands.bot/#apps" rel="noreferrer">Return to Strands.bot → Connected apps</a>
              : 'Return to your agent'}{request.poll_expires_at && <> before {timeLabel(request.poll_expires_at)}</>}.</p>
            <button className="apub-btn apub-secondary" type="button" disabled={task.busy} onClick={() => {
              void task.run(async () => {
                await api('/v1/agent-connections/cancel', { body: proof.current })
                proof.current = undefined
                setError('')
                setCancelled(true)
                setRequest(undefined)
              })
            }}>Cancel connection</button>
          </>
        ) : approved ? (
          <>
            <p role="status"><strong><bdi>{request.agent_name}</bdi></strong> can now email <strong><bdi>{request.email}</bdi></strong>. You can return to your agent.</p>
            <a className={styles.link} href={request.agent_id ? personalAgentUrl(request.agent_id) : '/dashboard/?view=agents'}>Manage this agent <ArrowRight size={16} aria-hidden="true" /></a>
            <p className="ap-note">For a scheduled job, <a href="/docs/scheduled-agents/">run a test from the job</a>.</p>
          </>
        ) : (
          <>
            <p><strong><bdi>{request.agent_name}</bdi></strong> wants to email <strong><bdi>{request.email}</bdi></strong> and check delivery.</p>
            <div className={styles.reference}>
              Match this request ID with your agent
              <code>{request.request_id}</code>
            </div>
            {request.replies_available && <EmailReplyPermission checked={allowReplies}
              disabled={task.busy} onChange={setAllowReplies} />}
            <button className="apub-btn apub-primary" type="button" disabled={task.busy} onClick={() => {
              void task.run(async () => {
                setRecovery(undefined)
                try {
                  const approval = await api<{status: 'approved'; agent_id: string}>('/v1/agent-connections/approve', {
                    body: { ...proof.current, ...(request.replies_available && allowReplies && { allow_replies: true }) },
                  })
                  setRequest({ ...request, ...approval, claim_pending: Boolean(request.poll_expires_at) })
                } catch (error) {
                  if (error instanceof ApiError) {
                    if (error.code === 'delivery_disabled') setRecovery('settings')
                    if (error.code === 'delivery_suppressed') setRecovery('support')
                  }
                  throw error
                }
              })
            }}>{task.busy ? 'Confirming…' : 'Allow emails'} <ArrowRight size={16} aria-hidden="true" /></button>
            <p className="ap-note">Request expires <time dateTime={request.expires_at}>{timeLabel(request.expires_at)}</time></p>
          </>
        ))}
      </div>
    </ConnectionShell>
  )
}
