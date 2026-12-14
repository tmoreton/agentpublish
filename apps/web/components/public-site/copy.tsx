'use client'
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Copy } from 'lucide-react'
import { recordPublicEvent } from './metrics'

export function CopyButton({
  value,
  label = 'Copy',
  setup = false,
  className = 'apub-copy',
  onCopyError,
}: {
  value: string
  label?: string
  setup?: boolean
  className?: string
  onCopyError?: () => void
}) {
  const [status, setStatus] = useState('')
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])
  useEffect(() => {
    if (!status) return
    // A different selected prompt should never appear to be on the clipboard.
    const reset = () => setStatus('')
    const timer = window.setTimeout(reset, 4000)
    document.addEventListener('change', reset, { once: true })
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('change', reset)
    }
  }, [status])

  async function copy() {
    try {
      await navigator.clipboard.writeText(value)
      setStatus('Copied')
      if (setup) recordPublicEvent('setup_copied')
    } catch {
      onCopyError?.()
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

export function HeroSetupPrompt({ value, id }: { value: string; id: string }) {
  const details = useRef<HTMLDetailsElement>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => { setReady(true) }, [])
  const className = 'apub-btn apub-primary'
  return (
    <div className="apub-report-prompt">
      {ready ? (
        <CopyButton
          value={value}
          label="Copy report prompt"
          className={className}
          setup
          onCopyError={() => { if (details.current) details.current.open = true }}
        />
      ) : (
        <a href="/docs/quickstart/#agent-prompt" className={className}><Copy size={15} /> Setup instructions</a>
      )}
      <details ref={details}>
        <summary>View prompt <ChevronDown size={16} aria-hidden="true" /></summary>
        <blockquote id={id}>{value}</blockquote>
      </details>
    </div>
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
