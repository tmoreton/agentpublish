'use client'
import { useEffect, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight, Mail } from 'lucide-react'
import { Outer, Field, Notice, useAction } from '../../components/ui'
import { api, localPath } from '../../lib/api'
export default function Login() {
  const [email, setEmail] = useState(''),
    [challenge, setChallenge] = useState(''),
    [dev, setDev] = useState(''),
    [code, setCode] = useState('')
  const [destination, setDestination] = useState('/dashboard/'),
    [ready, setReady] = useState(false)
  const task = useAction()
  useEffect(() => {
    setDestination(localPath(new URLSearchParams(location.search).get('next')))
    setReady(true)
  }, [])
  async function submit(e: FormEvent) {
    e.preventDefault()
    await task.run(async () => {
      if (!challenge) {
        const result = await api<{ challenge: string; dev_code?: string }>('/auth/start', {
          body: { email },
        })
        setChallenge(result.challenge)
        setDev(result.dev_code ?? '')
      } else {
        await api('/auth/verify', { body: { email, challenge, code } })
        location.assign(destination)
      }
    })
  }
  return (
    <Outer>
      <div className="ap-auth">
        <span className="ap-auth-icon">
          <Mail size={24} />
        </span>
        <h1>{challenge ? 'Check your email' : 'Sign in to AgentPublish'}</h1>
        <p className="ap-intro">
          {challenge
            ? 'Enter the verification code sent to ' + email + '.'
            : 'Enter your email to open your publishing workspace.'}
        </p>
        <form onSubmit={submit} className="ap-stack">
          {challenge ? (
            <Field label="Verification code">
              <input
                key="code"
                autoFocus
                required
                autoComplete="one-time-code"
                inputMode="numeric"
                value={code}
                onChange={(e) => setCode(e.target.value.trim())}
              />
            </Field>
          ) : (
            <Field label="Email address">
              <input
                disabled={!ready}
                required
                autoComplete="email"
                type="email"
                value={email}
                placeholder="you@company.com"
                onChange={(e) => setEmail(e.target.value.trim())}
              />
            </Field>
          )}
          {dev && (
            <p className="ap-note">
              Local mailbox code <strong data-testid="dev-code">{dev}</strong>
            </p>
          )}
          <Notice>{task.error}</Notice>
          <button className="ap-button primary" disabled={!ready || task.busy}>
            {task.busy ? 'Please wait…' : challenge ? 'Open workspace' : 'Send sign-in code'}
            <ArrowRight size={16} />
          </button>
        </form>
        {challenge && (
          <button
            className="ap-text"
            onClick={() => {
              setChallenge('')
              setCode('')
              setDev('')
            }}
          >
            <ArrowLeft size={15} /> Change email or resend code
          </button>
        )}
      </div>
    </Outer>
  )
}
