import type { MetadataRoute } from 'next'
import { url } from './meta'
import { guides } from './registry'

const trainingAgents = ['GPTBot', 'ClaudeBot', 'Google-Extended']
const publicAgents = ['*', 'Googlebot', 'Bingbot', 'OAI-SearchBot', 'Claude-SearchBot', 'ChatGPT-User', 'Claude-User']
const privatePaths = ['/dashboard', '/login', '/invite', '/connect/approve/', '/post/', '/channel/', '/unsubscribe', '/api/', '/oauth/']

export function crawlerRules(isPublic: boolean, allowTraining: boolean): MetadataRoute.Robots {
  if (!isPublic) return { rules: { userAgent: '*', disallow: '/' } }
  return {
    rules: [
      { userAgent: publicAgents, allow: '/', disallow: privatePaths },
      allowTraining
        ? { userAgent: trainingAgents, allow: '/', disallow: privatePaths }
        : { userAgent: trainingAgents, disallow: '/' },
    ],
    sitemap: url('/sitemap.xml'),
  }
}

export function publicSitemap(isPublic: boolean): MetadataRoute.Sitemap {
  if (!isPublic) return []
  return [
    { url: url('/'), lastModified: '2026-12-10' },
    ...guides.map(guide => ({ url: url(guide.path), lastModified: guide.updated })),
  ]
}
