'use client'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, Check, Copy, Rss, X } from 'lucide-react'
import { api, messageOf } from '../lib/api'
import type { Page } from '../lib/types'
import './workspace.css'

export function Brand() {
  return (
    <a className="ap-brand" href="/" aria-label="AgentPublish home">
      <img src="/brand/mark.svg" alt="" height="30" width="30" />
      AgentPublish
    </a>
  )
}
export function Outer({ children }: { children: ReactNode }) {
  return (
    <div className="ap">
      <header className="ap-top">
        <Brand />
        <a href="/dashboard/">
          Workspace <ArrowRight size={15} />
        </a>
      </header>
      <main className="ap-public" id="main">
        {children}
      </main>
    </div>
  )
}
export function Notice({ children, ok = false }: { children: ReactNode; ok?: boolean }) {
  return children ? (
    <p className={'ap-notice' + (ok ? ' ok' : '')} role={ok ? 'status' : 'alert'}>
      {children}
    </p>
  ) : null
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="ap-empty">
      <span className="ap-empty-icon">
        <Rss size={22} />
      </span>
      <h3>{title}</h3>
      {children && <div>{children}</div>}
    </div>
  )
}
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="ap-field">
      <span>{label}</span>
      {children}
    </label>
  )
}
export function Modal({
  title,
  children,
  onClose,
}: {
  title: string
  children: ReactNode
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null),
    heading = useId()
  useEffect(() => {
    const d = ref.current
    d?.showModal()
    return () => {
      d?.close()
    }
  }, [])
  return (
    <dialog className="ap-modal" ref={ref} aria-labelledby={heading} onCancel={onClose}>
      <div className="ap-row split">
        <h2 id={heading}>{title}</h2>
        <button type="button" className="ap-icon" aria-label="Close" onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>
  )
}
export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  const [ok, setOk] = useState(false),
    [error, setError] = useState('')
  useEffect(() => {
    if (!ok) return
    const t = setTimeout(() => setOk(false), 1800)
    return () => clearTimeout(t)
  }, [ok])
  return (
    <>
      <button
        className="ap-button small"
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value)
            setOk(true)
            setError('')
          } catch {
            setError('Select and copy the text manually.')
          }
        }}
      >
        {ok ? <Check size={14} /> : <Copy size={14} />} {ok ? 'Copied' : label}
      </button>
      <Notice>{error}</Notice>
    </>
  )
}
export function useAction() {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    running = useRef(false)
  async function run(fn: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      setError(messageOf(e))
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  return { busy, error, run }
}
export function usePages<T>(path: string | undefined, workspace?: string) {
  const [data, setData] = useState<T[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(''),
    [version, setVersion] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const load = useCallback(
    async (after?: string) => {
      controller.current?.abort()
      if (!path) {
        setData([])
        setLoading(false)
        return
      }
      const request = new AbortController()
      controller.current = request
      setLoading(true)
      setError('')
      try {
        const page = await api<Page<T>>(
          path + (after ? (path.includes('?') ? '&' : '?') + 'cursor=' + encodeURIComponent(after) : ''),
          { workspace, signal: request.signal },
        )
        if (request.signal.aborted) return
        setData((old) => (after ? [...old, ...page.items] : page.items))
        setCursor(page.next_cursor ?? null)
      } catch (e) {
        if (!request.signal.aborted) setError(messageOf(e))
      } finally {
        if (!request.signal.aborted) setLoading(false)
      }
    },
    [path, workspace],
  )
  useEffect(() => {
    setData([])
    setCursor(null)
    void load()
    return () => controller.current?.abort()
  }, [load, version])
  return {
    data,
    cursor,
    error,
    loading,
    more: () => cursor && void load(cursor),
    refresh: () => setVersion((v) => v + 1),
  }
}
export function PageEnd({
  list,
}: {
  list: { cursor: string | null; error: string; loading: boolean; more: () => unknown }
}) {
  return (
    <>
      <Notice>{list.error}</Notice>
      {list.loading && (
        <p role="status" className="ap-note">
          Loading…
        </p>
      )}
      {list.cursor && (
        <button className="ap-button" disabled={list.loading} onClick={() => list.more()}>
          Load more
        </button>
      )}
    </>
  )
}
