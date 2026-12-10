import { crawlerRules } from '../lib/public-site/crawlers'
import { indexable } from '../lib/public-site/meta'

export const dynamic = 'force-static'

export default function robots() {
  return crawlerRules(indexable, process.env.AGENTPUBLISH_ALLOW_TRAINING === 'true')
}
