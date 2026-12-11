import type { Guide, Group } from './types'
import { comparisons } from './comparisons'
import { disconnectInstructions, firstEmailSteps } from './agent-connection'
import { scheduledAgents } from './scheduled-agents'
import { cli } from './cli'
import { terms } from './terms'
import { developer } from './developer'
import { integrations } from './integrations'
import { policies } from './policies'
import { useCases } from './use-cases'

const articles = [...developer, scheduledAgents, cli, terms, ...integrations, ...useCases, ...comparisons, ...policies]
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
    'Set up email in the chat you already use. You’ll confirm your address once for this agent.',
  sections: [
    {
      heading: 'Your first email',
      steps: firstEmailSteps,
    },
    {
      heading: 'Manage email access',
      paragraphs: [disconnectInstructions],
      links: [{href: '/dashboard/?view=agents', label: 'Manage connected agents'}],
    },
  ],
  related: ['/integrations', '/docs/api'],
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
