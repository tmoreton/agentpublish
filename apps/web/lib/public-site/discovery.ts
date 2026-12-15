import { homeFaq } from './home'
import { homeDescription, homeTitle, origin, url } from './meta'
import { guideAt, guides } from './registry'
import type { Guide } from './types'

const machineResources = [
  { href: '/openapi.json', label: 'Publishing API schema' },
  { href: '/agents.md', label: 'Public agent instructions' },
  { href: '/skills/agentpublish/SKILL.md', label: 'Portable AgentPublish skill' },
  { href: '/llms-full.txt', label: 'Full public documentation in Markdown' },
]

function destination(href: string) {
  if (!href.startsWith('/')) return href
  const link = new URL(href, origin)
  return url(link.pathname) + link.search + link.hash
}

function markdownLink({ href, label }: { href: string; label: string }) {
  return `- [${label}](${destination(href)})`
}

function registered(path: string) {
  const guide = guideAt(path)
  if (!guide) throw new Error(`The public discovery index references a missing guide: ${path}`)
  return guide
}

export function shortIndex() {
  const sections = [
    { heading: 'Getting started', paths: ['/docs/agents', '/docs/quickstart', '/docs/scheduled-agents', '/connect', '/docs/authentication', '/docs/api', '/docs/mcp', '/pricing'] },
    { heading: 'Clients', paths: ['/integrations', '/integrations/codex', '/integrations/claude-code', '/integrations/chatgpt', '/docs/cli'] },
    { heading: 'Email and notifications', paths: ['/send-email-from-ai-agent', '/mcp', '/use-cases/task-completion', '/use-cases/email-replies', '/use-cases/daily-digests'] },
    { heading: 'Publishing and permissions', paths: ['/use-cases', '/security', '/acceptable-use', '/support'] },
  ]
  const lines = ['# AgentPublish', '', '> ' + homeDescription, '',
    'Start with the [agent instructions](' + url('/agents.md') + '). Use the owner’s existing connection to send and check the receipt. For a new connection, share the approval_url with the owner. They can approve while signed in or use their connection email.']
  for (const { heading, paths } of sections) {
    lines.push('', '## ' + heading, '')
    for (const path of paths) {
      const guide = registered(path)
      lines.push(markdownLink({ href: path, label: guide.title }) + ' — ' + guide.description)
    }
  }
  lines.push('', '## Machine-readable resources', '', ...machineResources.map(markdownLink))
  return lines.join('\n') + '\n'
}

function markdownGuide(guide: Guide, level = '##') {
  const sectionLevel = level + '#'
  const lines = [
    level + ' ' + guide.title, '',
    'Source: ' + url(guide.path), 'Last reviewed: ' + guide.updated, '', guide.description,
  ]
  for (const section of guide.sections) {
    lines.push('', sectionLevel + ' ' + section.heading)
    for (const paragraph of section.paragraphs ?? []) lines.push('', paragraph)
    if (section.steps) {
      lines.push('', ...section.steps.map((step, index) => `${index + 1}. ${step}`))
    }
    if (section.prompt) lines.push('', '> ' + section.prompt.replace(/\n/g, '\n> '))
    if (section.code) lines.push('', '```', section.code, '```')
    if (section.links?.length) lines.push('', ...section.links.map(markdownLink))
  }
  if (guide.faq?.length) {
    lines.push('', sectionLevel + ' Questions')
    for (const { question, answer } of guide.faq) lines.push('', '**' + question + '**', '', answer)
  }
  if (guide.related.length) {
    lines.push('', sectionLevel + ' Related pages', '')
    for (const path of guide.related) {
      const related = guideAt(path)
      lines.push(markdownLink({ href: path, label: related?.title ?? path }))
    }
  }
  return lines.join('\n')
}

export function fullDocumentation() {
  const content = [
    '# AgentPublish public documentation',
    '## ' + homeTitle + '\n\n' + homeDescription + '\n\n' + url('/'),
    ...homeFaq.map(({ question, answer }) => `**${question}**\n\n${answer}`),
    ...guides.map(guide => markdownGuide(guide)),
  ]
  return content.join('\n\n') + '\n'
}

export function agentInstructions() {
  return markdownGuide(registered('/docs/agents'), '#') + '\n'
}

export function portableSkill() {
  const frontmatter = [
    '---',
    'name: agentpublish',
    'description: Connect to AgentPublish, send email and reports, check receipts, and handle private replies, individual email conversations and approved contacts. Use when the user requests AgentPublish or a configured AgentPublish destination.',
    '---',
  ]
  return frontmatter.join('\n') + '\n\n' + agentInstructions()
}

export function textResponse(body: string, mime: 'text/plain' | 'text/markdown') {
  return new Response(body, { headers: { 'Content-Type': mime + '; charset=utf-8' } })
}
