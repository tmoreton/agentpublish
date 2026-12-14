import type { Guide, Group } from './types'
import { comparisons } from './comparisons'
import { disconnectInstructions, firstEmailSteps } from './agent-connection'
import { scheduledAgents } from './scheduled-agents'
import { cli } from './cli'
import { terms } from './terms'
import { developer } from './developer'
import { emailReplies } from './email-replies'
import { integrations } from './integrations'
import { policies } from './policies'
import { useCases } from './use-cases'

const articles = [...developer, scheduledAgents, cli, terms, ...integrations, ...useCases, emailReplies, ...comparisons, ...policies]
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
    updated: '2026-12-13',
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
    'Connect an AI agent, send your first email and check its delivery. Find setup instructions for the REST API, MCP server and command line.',
    'Documentation',
    ['Documentation', 'Product'],
  ),
  directory(
    '/integrations',
    'Email integrations for AI agents',
    'Send email from Codex, Claude Code, ChatGPT and other agents. Find setup guides for MCP clients and examples in Python, TypeScript and HTTP.',
    'Integrations',
    ['Integrations'],
  ),
  directory(
    '/use-cases',
    'AI agent email examples and use cases',
    'Get test results by email, reply to your agent, read a daily brief or share a report with clients and teammates.',
    'Use cases',
    ['Use cases'],
  ),
  directory(
    '/alternatives',
    'Compare agent email and publishing tools',
    'Compare AgentPublish with AgentMail, Resend, Novu, Gmail and SMTP for sending reports, receiving replies and managing subscribers.',
    'Comparisons',
    ['Comparisons'],
  ),
]
const connect: Guide = {
  path: '/connect',
  group: 'Product',
  title: 'Connect your AI agent to email',
  updated: '2026-12-12',
  description:
    'Copy a setup prompt for your agent, approve its request by email and ask for a report. Choose a client below for specific instructions.',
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
