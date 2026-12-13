'use client'
import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { recordPublicEvent } from './metrics'

export function CopyButton({
  value,
  label = 'Copy',
  setup = false,
  className = 'apub-copy',
}: {
  value: string
  label?: string
  setup?: boolean
  className?: string
}) {
  const [status, setStatus] = useState('')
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
      setStatus('Select the text to copy')
    }
  }
  return (
    <button type="button" className={className} onClick={copy}>
      {status === 'Copied' ? <Check size={15} /> : <Copy size={15} />}
      <span aria-live="polite">{status || label}</span>
    </button>
  )
}

export function HeroSetupPrompt({ value }: { value: string }) {
  const href = '/docs/quickstart/#agent-prompt'
  const className = 'apub-btn apub-primary'
  const [ready, setReady] = useState(false)
  useEffect(() => { setReady(true) }, [])
  return ready ? (
    <CopyButton value={value} label="Copy report prompt" className={className} setup />
  ) : (
    <a href={href} className={className}><Copy size={15} /> Setup instructions</a>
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
