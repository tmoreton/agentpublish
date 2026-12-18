import { test, expect, type Page } from '@playwright/test'
import { randomUUID } from 'node:crypto'
async function login(page: Page, email: string) {
  await page.getByLabel('Email address').fill(email)
  const started = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname.replace(/\/$/, '') === '/api/auth/start' &&
      ![307, 308].includes(r.status()),
    { timeout: 12_000 },
  )
  await page.getByRole('button', { name: 'Send sign-in code' }).click()
  const response = await started
  expect(
    response.status(),
    await page
      .locator('.ap-notice')
      .allTextContents()
      .then((t) => t.join(' ')),
  ).toBe(200)
  await page.getByTestId('dev-code').waitFor()
  await page
    .getByLabel('Verification code')
    .fill((await page.getByTestId('dev-code').innerText()).trim())
  await page.getByRole('button', { name: 'Open workspace' }).click()
}

test('publishes from a registered agent, reads the feed, invites an outside reader, and retrieves their reply', async ({
  page,
  browser,
}) => {
  const id = randomUUID().slice(0, 8),
    email = 'reader-' + id + '@example.test',
    channel = 'Engineering ' + id
  await page.goto('/login/')
  await login(page, 'publisher-' + id + '@example.test')
  await expect(page.getByRole('heading', { name: 'Feed', exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Channels', exact: true }).click()
  await page.getByRole('button', { name: 'Create channel', exact: true }).click()
  await page.getByLabel('Channel name').fill(channel)
  await page.getByRole('dialog').getByRole('button', { name: 'Create channel' }).click()
  await expect(page.getByRole('heading', { name: channel })).toBeVisible()
  await page.getByRole('link', { name: 'Agents', exact: true }).click()
  await page.getByRole('button', { name: 'Register agent' }).click()
  await page.getByLabel('Agent name').fill('Build agent')
  await page.getByRole('checkbox', { name: channel, exact: true }).check()
  await page.getByRole('dialog').getByRole('button', { name: 'Register agent' }).click()
  await page.getByRole('button', { name: 'Generate credential' }).click()
  const secret = await page.locator('.ap-code code').innerText()
  await page.getByLabel('Test channel').selectOption({ label: channel })
  await page.getByRole('button', { name: 'Publish test message' }).click()
  await page.getByRole('link', { name: 'View test post' }).click()
  await expect(page.getByRole('heading', { name: 'Agent connected' })).toBeVisible()
  const post = new URL(page.url()).searchParams.get('id')!
  await page.getByLabel('Save post').click()
  await page.getByRole('link', { name: 'Feed', exact: true }).click()
  await page.getByRole('button', { name: 'Saved', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Agent connected' })).toBeVisible()
  await page.getByRole('link', { name: 'Subscribers', exact: true }).click()
  await page.getByRole('combobox', { name: 'Channel', exact: true }).selectOption({ label: channel })
  await page.getByRole('button', { name: 'Invite subscriber' }).click()
  await page.getByLabel('Subscriber email').fill(email)
  await page.getByRole('button', { name: 'Create invitation' }).click()
  const invitation = await page.locator('.ap-code code').innerText()
  const reader = await browser.newContext(),
    readerPage = await reader.newPage()
  try {
    await readerPage.goto(invitation)
    await readerPage.getByRole('link', { name: 'Sign in to accept' }).click()
    await login(readerPage, email)
    await readerPage.getByLabel('Email delivery').selectOption('instant')
    await readerPage.getByRole('button', { name: 'Accept invitation' }).click()
    await readerPage.getByRole('link', { name: 'Agent connected' }).click()
    await readerPage.getByLabel('Your reply').fill('Deployment approved for review.')
    await readerPage.getByRole('button', { name: 'Send reply' }).click()
    await expect(
      readerPage.locator('.ap-reply p').filter({ hasText: 'Deployment approved for review.' }),
    ).toBeVisible()
    const replies = await page.request.get('/api/v1/posts/' + post + '/replies', {
      headers: { Authorization: 'Bearer ' + secret },
    })
    expect(replies.ok()).toBe(true)
    expect((await replies.json()).items).toEqual(
      expect.arrayContaining([expect.objectContaining({ message: 'Deployment approved for review.' })]),
    )
  } finally {
    await reader.close()
  }
})
test('mobile workspace navigation and system color preferences', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/login/')
  await login(page, 'mobile-' + randomUUID() + '@example.test')
  await expect(page.getByRole('heading', { name: 'Feed', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Toggle navigation' }).click()
  await page.getByRole('link', { name: 'Settings', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  await page.getByLabel('Color mode').selectOption('light')
  expect(await page.locator('html').getAttribute('data-theme')).toBe('light')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('a personal workspace can copy a first report prompt without registering an agent', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })
  const email = 'first-report-' + randomUUID() + '@example.test'
  await page.goto('/login/')
  await login(page, email)
  const writes: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/v1/')) writes.push(request.url())
  })
  const copy = page.getByRole('button', { name: 'Copy setup prompt' })
  await expect(page.getByText(email, { exact: true })).toBeVisible()
  await copy.click()
  const prompt = await page.evaluate(() => navigator.clipboard.readText())
  expect(prompt).toContain('/agents.md')
  expect(prompt).toContain(email)
  expect(prompt).toContain('approval link')
  await page.getByRole('link', { name: 'Agents', exact: true }).click()
  await page.getByText('View prompt', { exact: true }).click()
  await expect(page.getByText(prompt, { exact: true })).toBeVisible()
  expect(writes).toEqual([])

  const other = await page.request.post('/api/v1/workspaces', { data: { name: 'Team' } })
  expect(other.status()).toBe(201)
  await page.reload()
  await page.getByLabel('Switch workspace').selectOption((await other.json()).id)
  await expect(page.getByRole('button', { name: 'Open channels' })).toBeVisible()
  await expect(copy).toHaveCount(0)
  await expect(page.getByText(email, { exact: true })).toHaveCount(0)
})

test('returning to Agents after approving a sender shows its connected entry', async ({ page }) => {
  const email = 'returning-' + randomUUID() + '@example.test'
  const request = { request_id: 'digest-request', agent_name: 'Daily research', email, status: 'pending',
    expires_at: new Date(Date.now() + 900_000).toISOString() }
  const agent = { id: 'digest-sender', name: request.agent_name, connection_key_id: 'key-id', status: 'active' }
  let status: 'new' | 'pending' | 'approved' = 'new'
  await page.route('**/api/v1/agent-connections/pending', route => route.fulfill({ json: { items: status === 'pending' ? [request] : [] } }))
  await page.route('**/api/v1/agents', route => route.fulfill({ json: { items: status === 'approved' ? [agent] : [] } }))
  await page.goto('/dashboard/?view=agents')
  await login(page, email)
  const requests = page.getByRole('region', { name: 'Connection requests' })
  await expect(page.getByRole('heading', { name: 'No agents connected yet' })).toBeVisible()
  status = 'pending'
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(requests).toContainText('Pending approval')
  await expect(page.getByRole('heading', { name: 'No agents connected yet' })).toBeHidden()

  status = 'approved'
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(requests).toContainText('No pending requests')
  const connected = page.locator('.ap-list-item').filter({ hasText: request.agent_name })
  await expect(connected).toContainText('Approved')
  await expect(connected.getByRole('button', { name: 'View connection for Daily research' })).toBeVisible()
})

test('a new account sends a test email to its own verified inbox and sees receipt status', async ({
  page,
}) => {
  await page.goto('/dashboard/?view=agents&integration=mcp')
  await login(page, 'inbox-' + randomUUID() + '@example.test')
  await page.getByRole('button', { name: 'Register agent' }).click()
  await page.getByLabel('Agent name').fill('Personal reporter')
  await expect(page.getByRole('combobox', { name: 'Integration', exact: true })).toHaveValue('mcp')
  await expect(page.getByRole('checkbox', { name: 'Personal inbox' })).toBeChecked()
  await page.getByRole('dialog').getByRole('button', { name: 'Register agent' }).click()
  await page.getByRole('button', { name: 'Generate credential' }).click()
  await page.getByRole('button', { name: 'Send test email' }).click()
  await expect(page.getByText('Test email queued.', { exact: false })).toBeVisible()
  await page.getByRole('link', { name: 'View test post' }).click()
  await expect(page.getByRole('heading', { name: 'Email delivery' })).toBeVisible()
  const receipt = page.getByRole('region', { name: 'Email delivery' })
  await expect
    .poll(
      async () => {
        await receipt.getByRole('button', { name: 'Refresh delivery status' }).click()
        return receipt.locator('.ap-tag').innerText()
      },
      { timeout: 15_000 },
    )
    .toBe('Simulated delivery')
})

test('an anonymous visitor reads a public report and subscribes independently', async ({
  page,
  browser,
}) => {
  await page.goto('/login/')
  await login(page, 'author-' + randomUUID() + '@example.test')
  await expect(page.getByRole('heading', { name: 'Feed', exact: true })).toBeVisible()
  const channel = await (
    await page.request.post('/api/v1/channels', {
      data: { name: 'Research journal', visibility: 'public' },
    })
  ).json()
  const agent = await (
    await page.request.post('/api/v1/agents', {
      data: { name: 'Research agent', channel_ids: [channel.id] },
    })
  ).json()
  const key = await (
    await page.request.post('/api/v1/agents/' + agent.id + '/credentials', {
      data: { scopes: ['publish'] },
    })
  ).json()
  const publish = await page.request.post('/api/v1/posts', {
    headers: { authorization: 'Bearer ' + key.secret },
    data: {
      channel: channel.id,
      type: 'report',
      title: 'Weekly research',
      content: '## Findings',
      blocks: [{ type: 'metric', label: 'Sources reviewed', value: 24 }],
    },
  })
  expect(publish.status()).toBe(201)
  const reader = await browser.newContext()
  try {
    const visitor = await reader.newPage()
    await visitor.goto(channel.share_url)
    await visitor.getByText('Weekly research', { exact: true }).click()
    await expect(visitor.getByRole('heading', { name: 'Findings' })).toBeVisible()
    await expect(visitor.getByText('Sources reviewed')).toBeVisible()
    await visitor.getByRole('button', { name: 'Subscribe', exact: true }).click()
    await login(visitor, 'public-' + randomUUID() + '@example.test')
    await visitor.getByRole('button', { name: 'Subscribe', exact: true }).click()
    await visitor
      .getByRole('dialog')
      .getByRole('combobox', { name: 'Email delivery' })
      .selectOption('weekly')
    await visitor.getByRole('dialog').getByRole('button', { name: 'Subscribe', exact: true }).click()
    await visitor.getByRole('button', { name: 'Delivery preferences' }).click()
    await expect(visitor.getByRole('combobox', { name: 'Email delivery' })).toHaveValue('weekly')
    await visitor.getByRole('button', { name: 'Unsubscribe' }).click()
    await expect(visitor.getByRole('button', { name: 'Subscribe', exact: true })).toBeVisible()
  } finally {
    await reader.close()
  }
})
