'use client'
import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api, messageOf } from '../lib/api'
import { deliveryState } from '../lib/delivery-state'
import { Notice } from './ui'

type ReceiptPage = {
  status: string
  counts: Record<string, number>
  counts_scope: string
  next_cursor?: string
  provider_confirmation: boolean
}
export function DeliveryStatus({ id }: { id: string }) {
  const [result, setResult] = useState<ReceiptPage>(),
    [error, setError] = useState(''),
    [cursor, setCursor] = useState(''),
    [version, setVersion] = useState(0),
    [busy, setBusy] = useState(true)
  useEffect(() => {
    const ctl = new AbortController()
    setBusy(true)
    setError('')
    api<ReceiptPage>(
      '/v1/posts/' +
        encodeURIComponent(id) +
        '/delivery-status' +
        (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),
      { signal: ctl.signal },
    )
      .then((value) => {
        if (!ctl.signal.aborted) setResult(value)
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(messageOf(e))
      })
      .finally(() => {
        if (!ctl.signal.aborted) setBusy(false)
      })
    return () => ctl.abort()
  }, [id, cursor, version])
  return (
    <section id="delivery" className="ap-receipts" aria-label="Email delivery">
      <div className="ap-row split">
        <h3>Email delivery</h3>
        <button
          className="ap-icon"
          type="button"
          aria-label="Refresh delivery status"
          disabled={busy}
          onClick={() => {
            setCursor('')
            setVersion((v) => v + 1)
          }}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      <Notice>{error}</Notice>
      {result ? (
        <>
          <span className="ap-tag">{deliveryState(result.status).label}</span>
          <p className="ap-note">{deliveryState(result.status).description}</p>
          {Object.keys(result.counts).length > 0 && (
            <p className="ap-note">
              {Object.entries(result.counts)
                .map(([key, n]) => n + ' ' + key.replaceAll('_', ' '))
                .join(' · ')}
              {result.counts_scope === 'page' ? ' on this page' : ''}
            </p>
          )}
          {result.provider_confirmation && result.status !== 'delivered' && (
            <p className="ap-note">The provider confirmed at least one delivery on this receipt page.</p>
          )}
          {result.next_cursor && (
            <button className="ap-text" onClick={() => setCursor(result.next_cursor!)}>
              Next receipt page
            </button>
          )}
        </>
      ) : (
        !error && <span className="ap-note">Checking delivery…</span>
      )}
    </section>
  )
}
