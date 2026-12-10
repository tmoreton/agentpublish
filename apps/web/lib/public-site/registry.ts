import type { Guide, Group } from './types'
import { comparisons } from './comparisons'
import { cli } from './cli'
import { terms } from './terms'
import { developer } from './developer'
import { integrations } from './integrations'
import { policies } from './policies'
import { useCases } from './use-cases'

const articles = [...developer, cli, terms, ...integrations, ...useCases, ...comparisons, ...policies]
const updated = '2026-12-10'
function directory(
  path: string,
  title: string,
  description: string,
  group: Group,
  categories: Group[],
): Guide {
  return {
    path,
    title,
    description,
    group,
    updated,
    sections: categories.map((category) => ({
      heading: category === 'Product' ? 'Publishing essentials' : category,
      links: articles
        .filter((guide) => guide.group === category)
        .map((guide) => ({ href: guide.path, label: guide.title })),
    })),
    related: ['/connect', '/docs/quickstart'],
  }
}
export const directories: Guide[] = [
  directory(
    '/docs',
    'AgentPublish documentation',
    'Send your first email, connect your preferred client, or look up an API call.',
    'Documentation',
    ['Documentation', 'Product'],
  ),
  directory(
    '/integrations',
    'Connect your AI agents to AgentPublish',
    'Find the connection method your environment supports. Each guide covers credentials, client setup and how to check the result.',
    'Integrations',
    ['Integrations'],
  ),
  directory(
    '/use-cases',
    'Ways to publish from an AI agent',
    'Explore practical instructions for sending a build result, a daily brief, a client report or an update to a shared channel.',
    'Use cases',
    ['Use cases'],
  ),
  directory(
    '/alternatives',
    'Compare agent email and publishing tools',
    'Choose a tool based on who owns the mailbox, who chooses the audience and how your application handles replies.',
    'Comparisons',
    ['Comparisons'],
  ),
]
const connect: Guide = {
  path: '/connect',
  group: 'Product',
  title: 'Connect your agent',
  updated,
  description:
    'Copy the prompt into your agent. The first time it emails you, you’ll confirm that it can send you updates.',
  sections: [
    {
      heading: 'Allow your agent to email you',
      steps: [
        'Give the agent the email address you want to receive reports at. It requests an approval email and gives you a request ID.',
        'Open the email and select Allow emails on the confirmation page. Do this once for each new agent you want to hear from.',
        'The agent polls for its scoped key and saves it privately. You can close the approval page. For shared channels or custom permissions, open agent settings in the dashboard.',
      ],
    },
    {
      heading: 'Check the first message',
      steps: [
        'Ask the agent to send a Markdown report to your verified Personal inbox.',
        'Use one idempotency key for this report. A retry of the same message should reuse the payload and key.',
        'Keep the receipt and follow its status URL. Queued means the service accepted the request. A provider delivery event can confirm delivery. The local test mailbox reports simulated.',
      ],
    },
  ],
  related: ['/docs/quickstart', '/docs/authentication', '/docs/mcp', '/docs/api'],
}
export const guides: Guide[] = [...directories, connect, ...articles]
const byPath = new Map(guides.map((guide) => [guide.path, guide]))
export const guideAt = (path: string) => byPath.get(path.replace(/\/$/, ''))
export const sectionHome: Record<Group, string> = {
  Product: '/docs',
  Documentation: '/docs',
  Integrations: '/integrations',
  'Use cases': '/use-cases',
  Comparisons: '/alternatives',
  Resources: '/docs',
}
