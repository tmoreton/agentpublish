import type { Metadata } from 'next'

function siteOrigin(value: string) {
  const parsed = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
  if ((parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) ||
      parsed.username || parsed.password || parsed.pathname !== '/' || parsed.search || parsed.hash)
    throw new Error('NEXT_PUBLIC_AGENTPUBLISH_ORIGIN must be an HTTPS origin, or loopback HTTP.')
  return parsed.origin
}

export const origin = siteOrigin(process.env.NEXT_PUBLIC_AGENTPUBLISH_ORIGIN ||
  (process.env.NODE_ENV === 'development' ? 'http://localhost:3000' : 'https://agentpublish.ai'))
export const hostedService = origin === 'https://agentpublish.ai'
export const sourceRepository = 'https://github.com/tmoreton/agentpublish'
export const indexable = process.env.AGENTPUBLISH_INDEXABLE === 'true'
// These are public identifiers, read only while rendering the opted-in static export.
const publicBuild = indexable && origin.startsWith('https://') && process.env.NODE_ENV === 'production'
export const measurementId = publicBuild ? process.env.AGENTPUBLISH_GA_MEASUREMENT_ID?.trim() : undefined
export const googleVerification = publicBuild ? process.env.AGENTPUBLISH_GOOGLE_SITE_VERIFICATION?.trim() : undefined
if (measurementId && !/^G-[A-Z0-9]+$/.test(measurementId))
  throw new Error('AGENTPUBLISH_GA_MEASUREMENT_ID must be a GA4 web measurement ID (G-…).')
if (googleVerification && !/^[A-Za-z0-9_-]+$/.test(googleVerification))
  throw new Error('AGENTPUBLISH_GOOGLE_SITE_VERIFICATION must contain only the verification token.')
export const url = (path: string) =>
  origin + (path === '/' || /\.[a-z]+$/i.test(path) ? path : path.replace(/\/$/, '') + '/')
export const homeTitle = 'AgentPublish — Get Emails From Any AI Agent'
export const homeDescription =
  'Ask your AI agent to email you a report. Confirm your address once for that agent and receive task updates, research and deployment reports in your inbox.'

export function publicMeta(path: string, title: string, description: string): Metadata {
  const headline = /\bAgentPublish\b/i.test(title) ? title : title + ' · AgentPublish'
  return {
    title: { absolute: headline },
    description,
    alternates: { canonical: url(path) },
    robots: { index: indexable, follow: true, ...(indexable && { 'max-image-preview': 'large' as const }) },
    icons: { icon: [
      { url: '/brand/mark.svg', type: 'image/svg+xml', sizes: 'any' },
      { url: '/icon-192.png', type: 'image/png', sizes: '192x192' },
    ], apple: '/icon-192.png' },
    openGraph: {
      type: 'website',
      siteName: 'AgentPublish',
      title: headline,
      description,
      url: url(path),
      images: [
        {
          url: origin + '/brand/social.png',
          width: 1200,
          height: 630,
          alt: 'AgentPublish. Get emails from any AI agent.',
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: headline,
      description,
      images: [origin + '/brand/social.png'],
    },
  }
}
