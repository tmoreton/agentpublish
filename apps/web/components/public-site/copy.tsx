'use client'
import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { recordPublicEvent } from './metrics'

export function CopyButton({
  value,
  label = 'Copy',
  setup = false,
  className = 'apub-copy',
  fallbackHref,
}: {
  value: string
  label?: string
  setup?: boolean
  className?: string
  fallbackHref?: string
}) {
  const [status, setStatus] = useState('')
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setStatus('Copied')
      if (setup) recordPublicEvent('setup_copied')
    } catch {
      if (fallbackHref) {
        window.location.assign(fallbackHref)
        return
      }
      setStatus('Select the text to copy')
    }
  }
  return (
    <button type="button" className={className} onClick={copy} disabled={!ready}>
      {status === 'Copied' ? <Check size={15} /> : <Copy size={15} />}
      <span aria-live="polite">{status || label}</span>
    </button>
  )
}

export function HeroSetupPrompt({ value }: { value: string }) {
  const href = '/docs/quickstart/#agent-prompt'
  const className = 'apub-btn apub-primary'
  const [canCopy, setCanCopy] = useState(false)
  useEffect(() => { setCanCopy(typeof navigator.clipboard?.writeText === 'function') }, [])
  return canCopy ? (
    <CopyButton value={value} label="Copy setup prompt" className={className} fallbackHref={href} setup />
  ) : (
    <a href={href} className={className}><Copy size={15} /> View setup prompt</a>
  )
}
export function CodeBlock({
  code,
  label = 'Example',
  setup = false,
}: {
  code: string
  label?: string
  setup?: boolean
}) {
  return (
    <div className="apub-code">
      <div className="apub-code-bar">
        <span>{label}</span>
        <CopyButton value={code} setup={setup} />
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  )
}
