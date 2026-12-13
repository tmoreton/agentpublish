'use client'
import { useEffect, useState } from 'react'

type PublicEvent =
  | 'landing_view'
  | 'integration_view'
  | 'connect_selected'
  | 'signin_selected'
  | 'setup_copied'

const choiceKey = 'agentpublish.googleAnalytics'
const assistants = ['chatgpt.com', 'claude.ai', 'perplexity.ai', 'gemini.google.com']
const referrers = ['google.com', 'bing.com', 'duckduckgo.com', 'search.yahoo.com', 'github.com']

function privacySignal() {
  const privacy = navigator as Navigator & { globalPrivacyControl?: boolean }
  return privacy.globalPrivacyControl || privacy.doNotTrack === '1'
}

function referral() {
  if (!document.referrer) return { source: 'direct', referrer: '' }
  try {
    const host = new URL(document.referrer).hostname
    if (host === location.hostname) return { source: 'internal', referrer: '' }
    // Use a fixed origin for attribution, never a raw referring URL or an arbitrary subdomain.
    const assistant = assistants.find((site) => host === site || host.endsWith('.' + site))
    if (assistant) return { source: 'assistant', referrer: 'https://' + assistant + '/' }
    const site = referrers.find((site) => host === site || host === 'www.' + site)
    if (site) return { source: 'external', referrer: 'https://' + site + '/' }
  } catch {
    // Treat an unparseable referrer like any other unknown site.
  }
  return { source: 'external', referrer: '' }
}

declare global {
  interface Window {
    dataLayer?: IArguments[]
    gtag?: (...args: unknown[]) => void
    [key: `ga-disable-${string}`]: boolean | undefined
  }
}
let sendAction: ((event: PublicEvent) => void) | undefined

export function recordPublicEvent(event: PublicEvent) {
  if (privacySignal()) return
  const { source } = referral()
  // GA4 receives one page_view for every public page. Keep the two older view
  // names exclusive to the site's credential-free event endpoint.
  if (event !== 'landing_view' && event !== 'integration_view') sendAction?.(event)
  void fetch('/events/public.txt?event=' + event + '&source=' + source, {
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    keepalive: true,
  }).catch(() => {})
}

function setGoogleAnalytics(id: string, canonical: string, enabled: boolean) {
  const disableKey = `ga-disable-${id}` as const
  const wasEnabled = window[disableKey] === false
  window[disableKey] = !enabled
  sendAction = undefined
  const consent = {
    analytics_storage: enabled ? 'granted' : 'denied',
    ad_storage: 'denied',
    ad_user_data: 'denied',
    ad_personalization: 'denied',
  }
  // Keep an already loaded tag in sync with this tab and other open tabs.
  if (window.gtag && wasEnabled !== enabled) window.gtag('consent', 'update', consent)
  if (!enabled) {
    try {
      for (const name of ['ap_ga', 'ap_ga_' + id.slice(2)]) {
        if (document.cookie.split('; ').some((cookie) => cookie.startsWith(name + '=')))
          document.cookie = name + '=; Max-Age=0; Path=/; SameSite=Lax; Secure'
      }
    } catch {
      // The browser can block cookie access independently of local storage.
    }
    return
  }
  const { source, referrer } = referral()
  if (!window.gtag) {
    const layer = (window.dataLayer ??= [])
    // gtag.js consumes the arguments object for each command, including
    // events queued while the asynchronous script is downloading.
    window.gtag = function () { layer.push(arguments) }
    const settings = {
      send_page_view: false,
      page_location: canonical,
      page_referrer: referrer,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      cookie_domain: 'none',
      cookie_prefix: 'ap',
      cookie_expires: 90 * 24 * 60 * 60,
      cookie_flags: 'SameSite=Lax;Secure',
    }
    // New Google tags initialize on load. Apply privacy and page-view
    // settings before the js command, including for automatic events.
    window.gtag('consent', 'default', consent)
    window.gtag('set', settings)
    window.gtag('js', new Date())
    // Older streams still wait for a destination-specific config command.
    window.gtag('config', id, settings)
    window.gtag('event', 'page_view', { send_to: id, referral_type: source })
    const script = document.createElement('script')
    script.async = true
    script.referrerPolicy = 'no-referrer'
    script.src = 'https://www.googletagmanager.com/gtag/js?id=' + id
    document.head.appendChild(script)
  }
  sendAction = (event) => window.gtag?.('event', event, { send_to: id, referral_type: source })
}

export function PublicMetrics({ canonical, measurementId }: { canonical: string; measurementId?: string }) {
  const [visible, setVisible] = useState(false)
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    // The build may also be served from a preview, an alternate hostname or
    // a 404 fallback. Only measure the public route that produced this HTML.
    if (location.origin + location.pathname !== canonical) return
    if (privacySignal()) {
      if (measurementId) setGoogleAnalytics(measurementId, canonical, false)
      return
    }
    if (location.pathname === '/') recordPublicEvent('landing_view')
    if (location.pathname.startsWith('/integrations/')) recordPublicEvent('integration_view')
    function click(event: MouseEvent) {
      const link = event.target instanceof Element && event.target.closest('a')
      if (!link || link.origin !== location.origin) return
      if (link.pathname === '/connect/') recordPublicEvent('connect_selected')
      if (link.pathname === '/login/' || link.pathname === '/dashboard/') recordPublicEvent('signin_selected')
    }
    function syncChoice() {
      if (!measurementId) return
      let choice: string | null = null
      try {
        choice = localStorage.getItem(choiceKey)
      } catch {
        // Storage may be disabled. Require a new decision on each visit.
      }
      setVisible(!privacySignal())
      setEditing(choice !== 'allow' && choice !== 'decline')
      setGoogleAnalytics(measurementId, canonical, !privacySignal() && choice === 'allow')
    }
    function storage(event: StorageEvent) {
      if (event.key === choiceKey || event.key === null) syncChoice()
    }
    function restore(event: PageTransitionEvent) {
      // The visitor may have withdrawn consent while this document was frozen.
      if (event.persisted) syncChoice()
    }
    syncChoice()
    window.addEventListener('storage', storage)
    window.addEventListener('pageshow', restore)
    document.addEventListener('click', click)
    return () => {
      sendAction = undefined
      window.removeEventListener('pageshow', restore)
      document.removeEventListener('click', click)
      window.removeEventListener('storage', storage)
    }
  }, [canonical, measurementId])

  function choose(choice: 'allow' | 'decline') {
    if (!measurementId || location.origin + location.pathname !== canonical) return
    try {
      localStorage.setItem(choiceKey, choice)
    } catch {
      // Apply this choice to the current page even without persistent storage.
    }
    setGoogleAnalytics(measurementId, canonical, !privacySignal() && choice === 'allow')
    setEditing(false)
  }

  if (!visible) return null
  return (
    <>
      <button type="button" className="apub-analytics-settings" aria-expanded={editing} onClick={() => setEditing(!editing)}>
        Analytics settings
      </button>
      {editing && (
        <section className="apub-analytics" aria-label="Google Analytics">
          <p>
            Allow Google Analytics cookies to measure visits and setup actions?{' '}
            <a href="/privacy/#measurement">Privacy details</a>
          </p>
          <div>
            <button type="button" className="apub-btn apub-secondary apub-small" onClick={() => choose('decline')}>Decline</button>
            <button type="button" className="apub-btn apub-secondary apub-small" onClick={() => choose('allow')}>Allow</button>
          </div>
        </section>
      )}
    </>
  )
}
