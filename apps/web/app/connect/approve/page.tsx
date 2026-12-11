'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { Field, Notice, Outer, useAction } from '../../../components/ui'
import styles from './approval.module.css'
import { api, ApiError, messageOf, personalAgentUrl, timeLabel } from '../../../lib/api'

type RequestDetails = {
  request_id: string
  agent_name: string
  agent_id?: string
  email: string
  expires_at: string
  status: 'pending' | 'approved'
}

async function reviewKey(proof: string, signal?: AbortSignal) {
  if (/^\d{8}$/.test(proof))
    throw new Error('If you have the eight-digit connection code, use it with the agent or CLI that requested access. For browser approval, copy the longer confirmation key from the same email.')
  if (!/^[A-Za-z0-9_-]{43}$/.test(proof))
    throw new Error('Copy the entire confirmation key from your AgentPublish email and paste it here.')
  try {
    return await api<RequestDetails>('/v1/agent-connections/review', { body: { verification_token: proof }, signal })
  } catch (error) {
    if (error instanceof ApiError && error.status === 410)
      throw new Error('This key could not open an active request. Check that you copied it in full. If the email is over 15 minutes old, ask your agent to start a new connection.')
    throw error
  }
}

export default function ApproveConnection() {
  const token = useRef('')
  const heading = useRef<HTMLHeadingElement>(null)
  const [keyInput, setKeyInput] = useState('')
  const [request, setRequest] = useState<RequestDetails>()
  const [error, setError] = useState('')
  const [recovery, setRecovery] = useState<'settings' | 'support'>()
  const task = useAction()

  useEffect(() => {
    const incoming = new URLSearchParams(location.hash.slice(1)).get('token')
    if (incoming) {
      token.current = incoming
      history.replaceState(null, '', location.pathname)
    }
    // Honor links from approval emails already in flight during the rollout.
    if (!token.current) return
    const controller = new AbortController()
    reviewKey(token.current, controller.signal).then(details => {
      if (!controller.signal.aborted) setRequest(details)
    }).catch(error => {
      if (!controller.signal.aborted) setError(messageOf(error))
    })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (request) heading.current?.focus()
  }, [request])

  const approved = request?.status === 'approved'
  return (
    <Outer account>
      <div className={'ap-auth ' + styles.confirmation}>
        <h1 ref={heading} tabIndex={-1}>{approved ? <>Emails <em>allowed</em></> : request ? <>Allow emails from <em>this agent?</em></> : <>Email <em>confirmation</em></>}</h1>
        {request && <Notice>{task.error}</Notice>}
        {recovery === 'settings' && <p><a href="/dashboard/?view=channels" target="_blank" rel="noopener noreferrer">Open delivery settings in a new tab</a></p>}
        {recovery === 'support' && <p><a href="/support/" target="_blank" rel="noopener noreferrer">Contact support</a></p>}
        <noscript>Enable JavaScript and reopen the confirmation link in your email.</noscript>
        {!request && (
          <form className="ap-stack" onSubmit={event => {
            event.preventDefault()
            void task.run(async () => {
              setError('')
              const proof = keyInput.trim()
              const details = await reviewKey(proof)
              token.current = proof
              setKeyInput('')
              setRequest(details)
            })
          }}>
            <p id="key-help">Copy the long confirmation key from your AgentPublish email. Paste it here to see which agent wants to email you.</p>
            <Field label="Confirmation key"><input type="password" required autoComplete="off" aria-describedby={error || task.error ? 'key-help key-error' : 'key-help'} value={keyInput} onChange={e => setKeyInput(e.target.value)} /></Field>
            {(error || task.error) && <p className="ap-notice" id="key-error" role="alert">{error || task.error}</p>}
            <button className="apub-btn apub-primary" disabled={task.busy}>Review request</button>
          </form>
        )}
        {request && (approved ? (
          <>
            <p className="ap-intro" role="status"><bdi>{request.agent_name}</bdi> can now email <strong><bdi>{request.email}</bdi></strong>.</p>
            <p>Return to your agent to send an email. For a scheduled job, run its test send from the same environment it uses for reports.</p>
            <a className="apub-btn apub-secondary" href={request.agent_id ? personalAgentUrl(request.agent_id) : '/dashboard/?view=agents'}>Manage this agent <ArrowRight size={16} aria-hidden="true" /></a>
          </>
        ) : (
          <>
            <p className="ap-intro"><strong><bdi>{request.agent_name}</bdi></strong> would like to send updates to <strong><bdi>{request.email}</bdi></strong>.</p>
            <p>Confirm once. This agent can email you and check whether its messages were delivered.</p>
            <button className="apub-btn apub-primary" type="button" disabled={task.busy} onClick={() => {
              void task.run(async () => {
                setRecovery(undefined)
                try {
                  const approval = await api<{status: 'approved'; agent_id: string}>('/v1/agent-connections/approve', { body: { verification_token: token.current } })
                  setRequest({ ...request, ...approval })
                } catch (error) {
                  if (error instanceof ApiError) {
                    if (error.code === 'delivery_disabled') setRecovery('settings')
                    if (error.code === 'delivery_suppressed') setRecovery('support')
                  }
                  throw error
                }
                token.current = ''
              })
            }}>{task.busy ? 'Confirming…' : 'Allow emails'} <ArrowRight size={16} aria-hidden="true" /></button>
            <details className={styles.details}>
              <summary>Request details</summary>
              <dl>
                <dt>Request ID</dt><dd><code>{request.request_id}</code></dd>
                <dt>Expires</dt><dd>{timeLabel(request.expires_at)}</dd>
              </dl>
            </details>
          </>
        ))}
      </div>
    </Outer>
  )
}
