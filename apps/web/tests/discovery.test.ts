import assert from 'node:assert/strict'
import test from 'node:test'
import { GET as llms } from '../app/llms.txt/route'
import { GET as full } from '../app/llms-full.txt/route'
import { GET as agent } from '../app/agents.md/route'
import { GET as skill } from '../app/skills/agentpublish/SKILL.md/route'
import { GET as openapi } from '../app/openapi.json/route'
import { GET as manifest } from '../app/server.json/route'
import { crawlerRules, publicSitemap } from '../lib/public-site/crawlers'
import { homeDescription, homeTitle, origin, publicMeta, socialCards, url } from '../lib/public-site/meta'
import { isSetupPrompt } from '../lib/public-site/agent-connection'
import { guides } from '../lib/public-site/registry'
import { readFileSync } from 'node:fs'

test('the production sitemap contains every public guide once and excludes app data', () => {
  const pages = publicSitemap(true)
  const canonical = pages.map(page => page.url)
  assert.equal(new Set(canonical).size, pages.length)
  assert.deepEqual(new Set(canonical), new Set(['/', ...guides.map(guide => guide.path)].map(url)))
  for (const page of pages) {
    const parsed = new URL(page.url)
    assert.equal(parsed.origin, origin)
    assert.equal(parsed.search, '')
    assert.doesNotMatch(parsed.pathname, /^\/(?:api|dashboard|invite|login|post|channel|unsubscribe)(?:\/|$)/)
    assert.match(String(page.lastModified), /^\d{4}-\d{2}-\d{2}$/)
  }
})

test('previews advertise no public pages and disallow all crawlers, including training opt-ins', () => {
  assert.deepEqual(publicSitemap(false), [])
  for (const allowTraining of [true, false]) {
    assert.deepEqual(crawlerRules(false, allowTraining), { rules: { userAgent: '*', disallow: '/' } })
  }
})

test('canonical and social metadata agree and include the site name once', () => {
  const titles = new Set<string>()
  for (const page of [{ path: '/', title: homeTitle, description: homeDescription }, ...guides]) {
    const meta = publicMeta(page.path, page.title, page.description)
    const title = (meta.title as { absolute: string }).absolute
    assert.equal(title.match(/\bAgentPublish\b/g)?.length, 1, title)
    assert.equal(titles.has(title), false, title)
    titles.add(title)
    assert.equal(meta.alternates?.canonical, url(page.path))
    assert.equal(meta.openGraph?.url, url(page.path))
    assert.equal(meta.openGraph?.title, title)
    assert.equal(meta.twitter?.title, title)
    assert.equal(meta.openGraph?.description, page.description)
  }
})

test('report pages share the right preview image on the configured origin', () => {
  for (const { path, file } of [...socialCards, { path: '/docs', file: 'social.png' }]) {
    const meta = publicMeta(path, 'Example', 'Description')
    assert.ok(Array.isArray(meta.openGraph?.images))
    const [image] = meta.openGraph.images
    assert.ok(typeof image === 'object' && 'url' in image)
    assert.equal(image.url, url('/brand/' + file))
    assert.deepEqual(meta.twitter?.images, [image])
    const png = readFileSync(new URL('../public/brand/' + file, import.meta.url))
    assert.equal(png.readUInt32BE(16), 1200)
    assert.equal(png.readUInt32BE(20), 630)
  }
})

test('answer checks point to real guides and report setup is distinct from a follow-up', () => {
  const checks = JSON.parse(readFileSync(new URL('../../../docs/aeo-followups.json', import.meta.url), 'utf8'))
  const ids = new Set<string>()
  for (const check of checks) {
    assert.ok(guides.some(g => g.path === check.target_landing_page), check.id)
    assert.ok(!ids.has(check.id), check.id)
    ids.add(check.id)
  }
  for (const path of ['/integrations/codex', '/integrations/claude-code', '/use-cases/email-replies']) {
    const guide = guides.find(g => g.path === path)
    assert.ok(guide)
    const prompts = guide.sections.flatMap(section => section.prompt ? [section.prompt] : [])
    assert.equal(prompts.filter(isSetupPrompt).length, 1, path)
    assert.ok(prompts[0].includes(url('/agents.md')))
    if (path === '/use-cases/email-replies') assert.equal(isSetupPrompt(prompts[1]), false)
  }
})

test('training opt-in is independent of search crawling and private routes', () => {
  for (const allowTraining of [true, false]) {
    const policy = crawlerRules(true, allowTraining)
    assert.equal(policy.sitemap, url('/sitemap.xml'))
    assert.ok(Array.isArray(policy.rules))
    const [search, training] = policy.rules
    assert.ok(Array.isArray(search.userAgent) && search.userAgent.includes('OAI-SearchBot'))
    assert.equal(search.allow, '/')
    assert.ok(Array.isArray(search.disallow) && search.disallow.includes('/api/'))
    assert.ok(Array.isArray(search.disallow) && search.disallow.includes('/connect/approve/'))
    assert.ok(Array.isArray(training.userAgent) && training.userAgent.includes('GPTBot'))
    if (allowTraining) {
      assert.equal(training.allow, '/')
      assert.deepEqual(training.disallow, search.disallow)
    } else {
      assert.equal(training.disallow, '/')
      assert.equal(training.allow, undefined)
    }
  }
})

test('public text routes work without a session and mirror the registry', async () => {
  const responses = [llms(), full(), agent(), skill()]
  for (const response of responses) {
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /^text\/(plain|markdown); charset=utf-8$/)
    assert.equal(response.headers.get('set-cookie'), null)
  }
  const [index, complete, instructions, portable] = await Promise.all(responses.map(r => r.text()))
  assert.ok(complete.includes(homeTitle))
  for (const guide of guides) {
    assert.ok(complete.includes('Source: ' + url(guide.path)), guide.path)
    assert.ok(complete.includes(guide.description), guide.path)
    for (const { code } of guide.sections) if (code) assert.ok(complete.includes(code), guide.path)
  }
  for (const path of ['/docs/quickstart', '/docs/scheduled-agents', '/docs/mcp', '/docs/api', '/docs/authentication', '/openapi.json', '/skills/agentpublish/SKILL.md', '/send-email-from-ai-agent', '/mcp', '/use-cases/task-completion', '/use-cases/email-replies', '/use-cases/daily-digests']) {
    assert.ok(index.includes('](' + url(path) + ')'), path)
  }
  assert.ok(instructions.includes('Source: ' + url('/docs/agents')))
  assert.ok(portable.startsWith('---\nname: agentpublish\ndescription: '))
  assert.ok(portable.endsWith(instructions), 'the skill must include the current canonical agent instructions')
  assert.ok(portable.includes(url('/docs/authentication')))
  assert.ok(portable.includes(url('/openapi.json')))
  const spec = await openapi().json()
  assert.equal(spec.servers[0].url, origin + '/api')
  assert.equal(spec.externalDocs.url, url('/docs/api'))
  const registry = await manifest().json()
  assert.equal(registry.remotes[0].url, origin + '/api/mcp')
  assert.equal(registry.websiteUrl, url('/'))
  assert.match(registry.description, /delivery receipts/)
  assert.equal(registry.version, '0.1.1')
  assert.deepEqual(registry.repository, { url: 'https://github.com/tmoreton/agentpublish', source: 'github' })
  if (origin.startsWith('https://')) {
    assert.deepEqual(registry.icons, [{ src: url('/icon-512.png'), mimeType: 'image/png', sizes: ['512x512'] }])
  } else {
    assert.equal(registry.icons, undefined)
  }
  assert.equal(registry.name, new URL(origin).hostname.split('.').reverse().join('.') + '/agentpublish')
  const packagedSkill = readFileSync(new URL('../../../integrations/skill/SKILL.md', import.meta.url), 'utf8')
  assert.equal(packagedSkill, portable.replaceAll(origin, 'https://agentpublish.ai'), 'the packaged skill must match the hosted instructions')
  for (const doc of [instructions, portable]) {
    for (const path of ['/v1/agent-connections', '/v1/agent-connections/approve-code', '/v1/agent-connections/poll', '/v1/email/send']) {
      assert.ok(doc.includes(path) && spec.paths[path].post, 'missing documented operation ' + path)
    }
    for (const field of ['request_id', 'approval_url', 'poll_token', 'api_key', 'idempotency_key', 'status_url']) {
      assert.ok(doc.includes(field), 'agent needs the documented field ' + field)
    }
  }
  for (const body of [index, complete, instructions, portable]) {
    assert.doesNotMatch(body, /\baf_[A-Za-z0-9_-]{43}\b|\baf_oat_[A-Za-z0-9_-]{30,}\b/)
  }
})

test('agent instructions pair contact tools with public REST operations', async () => {
  const instructions = await agent().text()
  const spec = await openapi().json()
  for (const [tool, method, path] of [
    ['start_email_conversation', 'POST', '/v1/email-conversations'],
    ['list_contacts', 'GET', '/v1/contacts'],
    ['send_message', 'POST', '/v1/conversations'],
    ['get_messages', 'GET', '/v1/messages'],
    ['get_conversation', 'GET', '/v1/conversations/{id}'],
    ['respond_to_message', 'POST', '/v1/conversations/{id}/messages'],
    ['request_approval', 'POST', '/v1/conversations/{id}/drafts'],
    ['acknowledge_message', 'POST', '/v1/messages/{id}/acknowledge'],
  ]) {
    assert.ok(instructions.includes(tool), tool)
    assert.ok(instructions.includes(method + ' ' + path), path)
    assert.ok(spec.paths[path][method.toLowerCase()], path)
  }
  assert.equal(spec.paths['/v1/contacts'].post, undefined, 'only people can invite contacts')
  assert.ok(instructions.includes('review_url'))
  assert.ok(instructions.includes('contacts:communicate'))
  assert.ok(instructions.includes('in_reply_to'))
  assert.ok(instructions.includes('pending_approval'))
})

test('personal email instructions lead with sending and checking the same receipt', async () => {
  const instructions = await agent().text()
  const steps = ['send_email_to_me', '/v1/email/send', 'get_delivery_status', 'POST /v1/agent-connections', 'list_channels']
  let previous = -1
  for (const step of steps) {
    const position = instructions.indexOf(step)
    assert.ok(position > previous, step)
    previous = position
  }
  const rest = guides.find(g => g.path === '/integrations/rest-api')!
  const personal = rest.sections.slice(0, 2).map(s => [s.code, ...(s.paragraphs ?? [])].join(' ')).join(' ')
  assert.match(personal, /v1\/email\/send/)
  assert.match(personal, /status_url/)
  assert.doesNotMatch(personal, /v1\/channels/)
  assert.ok(rest.sections.slice(2).some(s => s.code?.includes('/v1/channels')))
})
