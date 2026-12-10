import { publicSitemap } from '../lib/public-site/crawlers'
import { indexable } from '../lib/public-site/meta'

export const dynamic = 'force-static'

export default function sitemap() {
  return publicSitemap(indexable)
}
