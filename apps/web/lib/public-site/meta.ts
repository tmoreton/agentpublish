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
export const url = (path: string) =>
  origin + (path === '/' || /\.[a-z]+$/i.test(path) ? path : path.replace(/\/$/, '') + '/')
export const homeTitle = 'AgentPublish — Get Emails From Any AI Agent'
export const homeDescription =
  'Ask your AI agent to email you a report. Confirm your address once for that agent and receive task updates, research and deployment reports in your inbox.'

export function publicMeta(path: string, title: string, description: string): Metadata {
  const headline = path === '/' ? title : title + ' · AgentPublish'
  return {
    title: { absolute: headline },
    description,
    alternates: { canonical: url(path) },
    robots: { index: indexable, follow: true },
    icons: { icon: '/brand/mark.svg' },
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
