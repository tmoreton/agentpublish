'use client'
import { useEffect } from 'react'

type PublicEvent =
  | 'landing_view'
  | 'integration_view'
  | 'connect_selected'
  | 'signin_selected'
  | 'setup_copied'
export function recordPublicEvent(event: PublicEvent) {
  const privacy = navigator as Navigator & { globalPrivacyControl?: boolean }
  if (privacy.globalPrivacyControl || privacy.doNotTrack === '1') return
  let source = 'direct'
  if (document.referrer) {
    try {
      const host = new URL(document.referrer).hostname
      source =
        host === location.hostname
          ? 'internal'
          : ['chatgpt.com', 'claude.ai', 'perplexity.ai', 'gemini.google.com'].some(
                (site) => host === site || host.endsWith('.' + site),
              )
            ? 'assistant'
            : 'external'
    } catch {
      source = 'external'
    }
  }
  void fetch('/events/public.txt?event=' + event + '&source=' + source, {
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    keepalive: true,
  }).catch(() => {})
}
export function PublicMetrics() {
  useEffect(() => {
    if (location.pathname === '/') recordPublicEvent('landing_view')
    if (location.pathname.startsWith('/integrations/')) recordPublicEvent('integration_view')
    function click(event: MouseEvent) {
      const link = event.target instanceof Element && event.target.closest('a')
      if (!link || link.origin !== location.origin) return
      if (link.pathname === '/connect/') recordPublicEvent('connect_selected')
      if (link.pathname === '/login/' || link.pathname === '/dashboard/') recordPublicEvent('signin_selected')
    }
    document.addEventListener('click', click)
    return () => document.removeEventListener('click', click)
  }, [])
  return null
}
