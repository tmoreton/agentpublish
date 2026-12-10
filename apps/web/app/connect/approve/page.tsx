'use client'

import { useEffect, useRef, useState } from 'react'
import { useAction } from '../../../components/ui'
import styles from './approval.module.css'
import { api, ApiError, messageOf, timeLabel } from '../../../lib/api'

type RequestDetails = {
  request_id: string
  agent_name: string
  email: string
  expires_at: string
  status: 'pending' | 'approved'
}

export default function ApproveConnection() {
  const token = useRef('')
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
    if (!token.current) {
      setError('Open the confirmation link in your AgentPublish email.')
      return
    }
    const controller = new AbortController()
    api<RequestDetails>('/v1/agent-connections/review', {
      body: { verification_token: token.current }, signal: controller.signal,
    }).then(details => {
      if (!controller.signal.aborted) setRequest(details)
    }).catch(error => {
      if (!controller.signal.aborted) setError(messageOf(error))
    })
    return () => controller.abort()
  }, [])

  const approved = request?.status === 'approved'
  return (
    <main id="main" className={styles.page}>
      <a className={styles.brand} href="/">AgentPublish</a>
      <h1>{approved ? 'Emails allowed' : 'Allow emails from this agent?'}</h1>
      {(error || task.error) && <p role="alert">{error || task.error}</p>}
      {recovery === 'settings' && <p><a href="/dashboard/?view=channels" target="_blank" rel="noopener noreferrer">Open delivery settings in a new tab</a></p>}
      {recovery === 'support' && <p><a href="/support/" target="_blank" rel="noopener noreferrer">Contact support</a></p>}
      <noscript>Enable JavaScript and reopen the confirmation link in your email.</noscript>
      {!request && !error && <p role="status">Loading your request…</p>}
      {request && (approved ? (
        <>
          <p role="status"><bdi>{request.agent_name}</bdi> can now email <strong><bdi>{request.email}</bdi></strong>. You can close this page.</p>
          <a href="/dashboard/?view=agents">Manage email access</a>
        </>
      ) : (
        <>
          <p><strong><bdi>{request.agent_name}</bdi></strong> would like to send updates to <strong><bdi>{request.email}</bdi></strong>.</p>
          <p>Confirm once. This agent can email you and check whether its messages were delivered.</p>
          <button type="button" disabled={task.busy} onClick={() => {
            void task.run(async () => {
              setRecovery(undefined)
              try {
                await api('/v1/agent-connections/approve', { body: { verification_token: token.current } })
              } catch (error) {
                if (error instanceof ApiError) {
                  if (error.code === 'delivery_disabled') setRecovery('settings')
                  if (error.code === 'delivery_suppressed') setRecovery('support')
                }
                throw error
              }
              token.current = ''
              setRequest({ ...request, status: 'approved' })
            })
          }}>{task.busy ? 'Confirming…' : 'Allow emails'}</button>
          <details className={styles.details}>
            <summary>Request details</summary>
            <p>Request ID <code>{request.request_id}</code>Expires {timeLabel(request.expires_at)}.</p>
          </details>
        </>
      ))}
    </main>
  )
}
