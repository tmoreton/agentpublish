import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

// Test a production-style export locally. All requests, including the Google
// script, stay inside Playwright or go to the loopback fixture server.
const origin = 'https://reports.example.org'
const id = 'G-TEST123456'
const tag = 'https://www.googletagmanager.com/gtag/js?id=' + id
const html = process.env.AGENTPUBLISH_TEST_EXPORT === '1' ? readFileSync('out/index.html', 'utf8') : ''
const configured = html.includes(id) && html.includes('href="' + origin + '/"')
test.skip(!configured, 'Build the analytics test export described in docs/public-site-verification.md')

async function intercept(context: BrowserContext, baseURL: string) {
  const external: string[] = []
  const events: string[] = []
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.origin === origin || url.origin === 'https://preview.example.org') {
      if (url.pathname === '/events/public.txt') events.push(url.search)
      if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 401, json: {} })
      const response = await route.fetch({ url: baseURL + url.pathname + url.search, maxRedirects: 0 })
      return route.fulfill({ response })
    }
    external.push(url.href)
    if (url.href === tag) return route.fulfill({ contentType: 'text/javascript', body: '' })
    return route.abort()
  })
  return { external, events }
}

function commands(page: Page) {
  return page.evaluate(() => window.dataLayer?.map((call) => Array.from(call)) ?? [])
}

test.use({ serviceWorkers: 'block' })

test.afterEach(async ({ context }) => {
  // Let in-flight requests finish before Playwright disposes the fixture responses.
  await context.unrouteAll({ behavior: 'wait' })
})

test('public measurement requires opt-in, strips private URL data and counts each action once', async ({
  page, context, baseURL,
}) => {
  const { external, events } = await intercept(context, baseURL!)
  await context.grantPermissions(['clipboard-write'], { origin })
  await page.goto(origin + '/?email=private%40example.test#secret', {
    referer: 'https://www.google.com/search?q=confidential',
  })
  const panel = page.getByRole('region', { name: 'Google Analytics' })
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('link')).toHaveAttribute('href', '/privacy/#measurement')
  expect(external).toEqual([])
  expect(await commands(page)).toEqual([])
  await panel.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect.poll(() => external).toEqual([tag])
  await expect(panel).toBeHidden()
  await page.getByRole('button', { name: 'Copy report prompt' }).click()
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
  // Observe the click events without leaving the page.
  await page.evaluate(() => document.addEventListener('click', (e) => e.preventDefault()))
  await page.getByRole('link', { name: 'Connect your agent', exact: true }).first().click()
  await page.getByRole('link', { name: 'Sign in', exact: true }).first().click()
  const data = await commands(page)
  expect(data[0]).toEqual(['consent', 'default', {
    analytics_storage: 'granted', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied',
  }])
  // A newly provisioned Google tag can collect a view as soon as it handles
  // 'js', before it sees a destination-specific 'config' command.
  expect(data[1]).toEqual(['set', expect.objectContaining({
    send_page_view: false, page_location: origin + '/', page_referrer: 'https://google.com/',
    allow_google_signals: false, allow_ad_personalization_signals: false, cookie_prefix: 'ap', cookie_domain: 'none',
  })])
  expect(data[2][0]).toBe('js')
  expect(data[3]).toEqual(['config', id, data[1][1]])
  expect(data.filter(([name]) => name === 'event').map(([, event]) => event)).toEqual([
    'page_view', 'setup_copied', 'connect_selected', 'signin_selected',
  ])
  expect(JSON.stringify(data)).not.toMatch(/private|confidential|secret|agents\.md/)
  expect(events).toContain('?event=landing_view&source=external')

  await page.goto(origin + '/integrations/codex/?key=secret', { referer: 'https://team.chatgpt.com/c/private' })
  await expect.poll(() => external).toEqual([tag, tag])
  expect((await commands(page)).filter(([name]) => name === 'event')).toEqual([
    ['event', 'page_view', { send_to: id, referral_type: 'assistant' }],
  ])
  expect(JSON.stringify(await commands(page))).not.toMatch(/private|secret|team\.chatgpt/)
  await page.goto(origin + '/pricing/', { referer: 'https://private.example.test/account' })
  await expect.poll(() => external).toEqual([tag, tag, tag])
  expect((await commands(page)).find(([name]) => name === 'set')?.[1]).toMatchObject({
    page_location: origin + '/pricing/', page_referrer: '',
  })
})

test('only setup prompts count toward setup and the sample adds no events', async ({ page, context, baseURL }) => {
  await intercept(context, baseURL!)
  await context.grantPermissions(['clipboard-write'], { origin })
  await page.addInitScript(() => localStorage.setItem('agentpublish.googleAnalytics', 'allow'))
  const events = async () => (await commands(page)).filter(([name]) => name === 'event').map(([, event]) => event)
  await page.goto(origin + '/')
  await page.getByRole('radio', { name: 'Research brief' }).check()
  await page.getByRole('radio', { name: 'Optional reply' }).check()
  await expect.poll(events).toEqual(['page_view'])
  for (const path of ['/integrations/codex/', '/use-cases/email-replies/']) {
    await page.goto(origin + path)
    await expect.poll(events).toEqual(['page_view'])
    if (path === '/use-cases/email-replies/') {
      await page.getByRole('button', { name: 'Copy prompt', exact: true }).click()
      await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
      expect(await events()).toEqual(['page_view'])
    }
    await page.getByRole('button', { name: 'Copy setup prompt' }).click()
    await expect.poll(events).toEqual(['page_view', 'setup_copied'])
    expect(JSON.stringify(await commands(page))).not.toMatch(/agents\.md|Checkout test|test results/)
  }
})

test('visitors can decline, reconsider and withdraw across tabs without affecting sign-in cookies', async ({
  page, context, baseURL,
}) => {
  const { external } = await intercept(context, baseURL!)
  await page.setViewportSize({ width: 360, height: 780 })
  await page.goto(origin + '/')
  await page.getByRole('button', { name: 'Decline' }).click()
  await page.reload()
  const settings = page.getByRole('button', { name: 'Analytics settings' })
  await expect(settings).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0)
  expect(external).toEqual([])
  await settings.click()
  await page.getByRole('button', { name: 'Allow', exact: true }).click()
  const other = await context.newPage()
  await other.goto(origin + '/docs/quickstart/')
  await expect.poll(() => external).toEqual([tag, tag])
  await context.addCookies(['ap_ga', 'ap_ga_TEST123456', 'existing'].map((name) => ({ name, value: 'test', url: origin })))
  await settings.click()
  await page.getByRole('button', { name: 'Decline' }).click()
  await expect.poll(() => other.evaluate(() => window['ga-disable-G-TEST123456'])).toBe(true)
  for (const tab of [page, other]) {
    expect((await commands(tab)).at(-1)).toEqual(['consent', 'update', expect.objectContaining({
      analytics_storage: 'denied', ad_storage: 'denied',
    })])
  }
  expect((await context.cookies(origin)).map((cookie) => cookie.name)).toEqual(['existing'])
  await other.reload()
  await expect(other.getByRole('button', { name: 'Analytics settings' })).toBeVisible()
  expect(await commands(other)).toEqual([])
  expect(external).toEqual([tag, tag])
})

test('turning analytics off and on suppresses new events without double-counting the page', async ({
  page, context, baseURL,
}) => {
  const { external } = await intercept(context, baseURL!)
  await context.grantPermissions(['clipboard-write'], { origin })
  await page.goto(origin + '/')
  const settings = page.getByRole('button', { name: 'Analytics settings' })
  const allow = page.getByRole('button', { name: 'Allow', exact: true })
  await allow.click()
  await expect.poll(() => external).toEqual([tag])
  await settings.click()
  await page.getByRole('button', { name: 'Decline' }).click()
  await page.getByRole('button', { name: 'Copy report prompt' }).click()
  const copied = page.getByRole('button', { name: 'Copied', exact: true })
  await expect(copied).toBeVisible()
  const events = async () => (await commands(page)).filter(([name]) => name === 'event').map(([, event]) => event)
  expect(await events()).toEqual(['page_view'])
  await settings.click()
  await allow.click()
  expect((await commands(page)).at(-1)).toEqual(['consent', 'update', expect.objectContaining({
    analytics_storage: 'granted', ad_storage: 'denied',
  })])
  await copied.click()
  await expect.poll(events).toEqual(['page_view', 'setup_copied'])
  expect(external).toEqual([tag])
})

test('limited storage and a blocked tag leave public setup usable', async ({ page, context, baseURL }) => {
  const { external } = await intercept(context, baseURL!)
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await context.grantPermissions(['clipboard-write'], { origin })
  await page.addInitScript(() => {
    const denied = () => { throw new DOMException('Storage disabled', 'SecurityError') }
    Object.defineProperty(window, 'localStorage', { get: denied })
    Object.defineProperty(document, 'cookie', { get: denied, set: denied })
  })
  await page.route(tag, (route) => route.abort('blockedbyclient'))
  await page.goto(origin + '/')
  const allow = page.getByRole('button', { name: 'Allow', exact: true })
  await allow.click()
  await page.getByRole('button', { name: 'Copy report prompt' }).click()
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
  await page.reload()
  await expect(allow).toBeVisible()
  expect(await commands(page)).toEqual([])
  expect(external).toEqual([])
  expect(errors).toEqual([])
})

test('the consent panel leaves the setup buttons usable on a small phone', async ({ page, context, baseURL }) => {
  await intercept(context, baseURL!)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto(origin + '/')
  await expect(page.getByRole('region', { name: 'Google Analytics' })).toBeAttached()
  await page.getByRole('link', { name: 'Connect your agent', exact: true }).first().click()
  await expect(page).toHaveURL(origin + '/connect/')
  await page.getByRole('link', { name: 'Privacy details' }).click()
  await expect(page.locator('#measurement')).toContainText('Google Analytics')
})

for (const signal of ['doNotTrack', 'globalPrivacyControl'] as const) {
  test(signal + ' takes precedence over a previous opt-in', async ({ page, context, baseURL }) => {
    const { external, events } = await intercept(context, baseURL!)
    await page.addInitScript((name) => {
      localStorage.setItem('agentpublish.googleAnalytics', 'allow')
      Object.defineProperty(navigator, name, { value: name === 'doNotTrack' ? '1' : true })
    }, signal)
    await page.goto(origin + '/')
    await expect(page.getByRole('button', { name: 'Copy report prompt' })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Analytics settings' })).toHaveCount(0)
    expect(external).toEqual([])
    expect(events).toEqual([])
    expect(await commands(page)).toEqual([])
  })
}

test('an existing opt-in does not enable previews, private pages or error pages', async ({
  page, context, baseURL,
}) => {
  const { external } = await intercept(context, baseURL!)
  await page.addInitScript(() => localStorage.setItem('agentpublish.googleAnalytics', 'allow'))
  for (const path of ['/login/', '/connect/approve/', '/dashboard/', '/invite/', '/post/', '/channel/', '/404.html', '/']) {
    await page.goto((path === '/' ? 'https://preview.example.org' : origin) + path)
    if (path === '/dashboard/') await page.waitForURL(origin + '/login/?next=**')
    if (path === '/') await expect(page.getByRole('button', { name: 'Copy report prompt' })).toBeEnabled()
    await expect(page.getByRole('button', { name: 'Analytics settings' })).toHaveCount(0)
    expect(await commands(page)).toEqual([])
  }
  expect(external).toEqual([])
})
