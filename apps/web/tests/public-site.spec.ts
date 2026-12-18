import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

for (const path of ['/docs/quickstart/', '/connect/']) {
  test('setup stays tappable before choosing analytics on ' + path, async ({ page, context, baseURL }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(path)
    const copy = page.getByRole('button', { name: 'Copy setup prompt' })
    await expect(copy).toBeInViewport()
    // Simulate a configured consent panel on builds without an analytics ID.
    await page.locator('.apub-footer').evaluate(footer => {
      if (footer.querySelector('.apub-analytics')) return
      const sheet = document.createElement('style')
      sheet.textContent = '.apub-analytics { position:fixed; bottom:16px; inset-inline:16px; height:160px; z-index:6 }'
      const panel = document.createElement('section')
      panel.className = 'apub-analytics'
      footer.append(sheet, panel)
    })
    await expect(page.locator('.apub-analytics')).toHaveCSS('position', 'static')
    await expect(copy.evaluate(button => {
      const { x, y, width, height } = button.getBoundingClientRect()
      return button.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    })).resolves.toBe(true)
    await copy.click()
    await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
  })
}

test('scheduled senders can copy setup instructions from the quickstart', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })
  await page.goto('/docs/quickstart/')
  await page.getByRole('link', { name: 'Follow the scheduled sender quickstart' }).click()
  await expect(page).toHaveURL(/\/docs\/scheduled-agents\/$/)
  await expect(page.getByRole('heading', { name: 'Ask your agent to connect' })).toBeVisible()
  await page.getByRole('button', { name: 'Copy setup prompt' }).click()
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('Send one labeled test email from that job')
  const fileExample = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Send a report using the saved file' }) })
  await expect(fileExample.locator('pre')).toContainText('--credential-file')
})

test('visitors can copy the selected report prompt and explore a sample without sending mail', async ({
  page,
  context,
  baseURL,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })
  await page.goto('/')
  const repository = page.getByRole('banner').getByRole('link', { name: 'AgentPublish on GitHub' })
  await expect(repository).toBeVisible()
  await expect(repository).toHaveAttribute('href', 'https://github.com/tmoreton/agentpublish')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Get agent reports by email.')
  const sends: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/')) sends.push(request.url())
  })
  const report = page.getByLabel('Choose a report')
  await expect(report).toHaveValue('summary')
  for (const [label, id, subject] of [
    ['Session summary', 'summary', 'The checkout fix is ready'],
    ['Test results', 'tests', 'One test blocks the release'],
    ['Research brief', 'research', 'Shoppers look for saved items in the cart'],
  ]) {
    await report.selectOption({ label })
    await expect(page.getByRole('heading', { name: subject })).toBeVisible()
    const prompt = page.locator('#prompt-' + id)
    await expect(prompt).toBeHidden()
    await page.getByText('View prompt', { exact: true }).filter({ visible: true }).click()
    await expect(prompt).toBeVisible()
    await expect(prompt).toContainText('/agents.md')
    await page.getByRole('button', { name: 'Copy report prompt' }).click()
    await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await prompt.innerText())
  }
  const sample = page.getByRole('region', { name: 'Email preview' })
  const receipt = sample.getByText(/Your mail server accepted/)
  await expect(receipt).toBeHidden()
  await sample.getByText('Delivery receipt', { exact: true }).click()
  await expect(receipt).toBeVisible()
  await sample.getByText('Optional reply', { exact: true }).click()
  await expect(sample.getByText('Where did the two people need help?')).toBeVisible()
  await report.selectOption('tests')
  await expect(sample.getByText('What else should we test near that threshold?')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copy report prompt' })).toBeVisible()
  expect(sends).toEqual([])
  await sample.getByRole('link', { name: 'Set up email replies' }).click()
  await expect(page).toHaveURL(/\/use-cases\/email-replies\/$/)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('reply')
})

test('the full prompt is available on a small phone when clipboard access fails', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }))
  await page.goto('/')
  await page.getByRole('button', { name: 'Copy report prompt' }).click()
  await expect(page.getByRole('button', { name: 'Select the text to copy' })).toBeVisible()
  await expect(page.locator('#prompt-summary')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('long integration prompts keep the copy button in reach on a small phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/connect/')
  const integration = page.getByLabel('Integration', { exact: true })
  const copy = page.getByRole('button', { name: 'Copy setup prompt' })
  for (const value of ['personal', 'codex', 'claude-code', 'mcp', 'rest', 'cli', 'chatgpt']) {
    await integration.selectOption(value)
    await expect(copy).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => scrollY === 0 && document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
})

test('visitors can choose an integration and copy consistent setup instructions', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })
  await page.goto('/docs/quickstart/')
  const setupPrompt = await page.locator('#agent-prompt blockquote').innerText()
  expect(setupPrompt).toContain('/agents.md')
  await page.goto('/')
  await page.getByRole('button', { name: 'Copy report prompt' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(setupPrompt)
  await page.getByRole('link', { name: 'Connect your agent', exact: true }).first().click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Connect your agent to email')
  await expect(page.getByRole('heading', { name: 'How approval works' })).toBeHidden()
  await expect(page.getByRole('link', { name: 'Read setup guide' })).toHaveAttribute('href', '/docs/quickstart/')
  await page.getByRole('button', { name: 'Copy setup prompt' }).click()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(setupPrompt)
  await expect(page.getByLabel('Integration', { exact: true })).toHaveValue('personal')
  await page.getByLabel('Integration', { exact: true }).selectOption('cli')
  await expect(page.getByRole('link', { name: 'Read setup guide' })).toHaveAttribute(
    'href',
    '/docs/cli/',
  )
  await page.getByRole('button', { name: 'Copy setup prompt' }).click()
  await expect(page.getByRole('button', { name: 'Copied', exact: true })).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('/docs/cli/')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/connect/#codex')
  await expect(page.getByLabel('Integration', { exact: true })).toHaveValue('codex')
  await expect(page.getByRole('link', { name: 'Read setup guide' })).toHaveAttribute('href', '/integrations/codex/')
  await page.getByText('Setup help', { exact: true }).click()
  await expect(page.getByRole('heading', { name: 'How approval works' })).toBeVisible()
  await expect(page.getByText(/Stop emails from this agent/)).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('the public connect page hands off to the personal inbox and test email', async ({ page }) => {
  await page.goto('/connect/#rest')
  await expect(page.getByLabel('Integration', { exact: true })).toHaveValue('rest')
  await expect(page.getByRole('link', { name: 'Read setup guide' })).toHaveAttribute('href', '/docs/api/')
  await page.getByRole('link', { name: 'Open agent settings' }).first().click()
  await page.getByLabel('Email address').fill('public-guide-' + randomUUID() + '@example.test')
  await page.getByRole('button', { name: 'Send sign-in code' }).click()
  const localCode = page.getByTestId('dev-code')
  await page.getByLabel('Verification code').fill((await localCode.innerText()).trim())
  await page.getByRole('button', { name: 'Open workspace' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Agents', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Register agent' }).click()
  await page.getByLabel('Agent name').fill('First report')
  await expect(page.getByRole('checkbox', { name: 'Personal inbox', exact: true })).toBeChecked()
  await page.getByRole('dialog').getByRole('button', { name: 'Register agent' }).click()
  await page.getByRole('button', { name: 'Generate credential' }).click()
  const accepted = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.replace(/\/$/, '') === '/api/v1/email/send' &&
      response.status() === 202,
  )
  await page.getByRole('button', { name: 'Send test email' }).click()
  const receipt = await (await accepted).json()
  expect(receipt.status).toBe('queued')
  expect(receipt.post_id).toBeTruthy()
  await page.getByRole('link', { name: 'View test post' }).click()
  await expect(page.getByRole('heading', { name: 'Agent connected' })).toBeVisible()
})

test('documentation, navigation and the setup guide are available without JavaScript', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    baseURL,
    viewport: { width: 390, height: 844 },
  })
  const page = await context.newPage()
  await page.goto('/connect/')
  await expect(page.locator('.apub-setup-instructions')).toContainText('/agents.md')
  await expect(page.getByRole('link', { name: 'Read setup guide' })).toHaveAttribute('href', '/docs/quickstart/')
  await page.getByText('Integration options', { exact: true }).click()
  const integrationGuides = page.getByRole('navigation', { name: 'Integration guides' })
  await integrationGuides.getByRole('link', { name: 'CLI', exact: true }).click()
  await expect(page).toHaveURL(/\/docs\/cli\/$/)
  await page.goto('/')
  await page.getByRole('link', { name: 'CLI', exact: true }).click()
  await expect(page).toHaveURL(/\/connect\/#cli$/)
  await expect(page.locator('#cli')).toBeVisible()
  await expect(page.locator('#cli')).toHaveAttribute('href', '/docs/cli/')
  await page.goto('/')
  await page.getByLabel('Choose a report').press('r')
  const preview = page.getByRole('region', { name: 'Email preview' })
  await expect(preview.getByRole('article')).toContainText('Research agent')
  await expect(preview.getByRole('article')).toBeInViewport({ ratio: 1 })
  await expect(page.locator('#prompt-research')).toBeHidden()
  await page.getByText('View prompt', { exact: true }).filter({ visible: true }).press('Enter')
  await expect(page.locator('#prompt-research')).toBeVisible()
  await expect(page.locator('#prompt-tests')).toBeHidden()
  await preview.getByText('Delivery receipt', { exact: true }).press('Enter')
  await expect(preview.getByText(/Your mail server accepted/)).toBeVisible()
  await preview.getByText('Optional reply', { exact: true }).press('Enter')
  await expect(page.getByText('Where did the two people need help?')).toBeVisible()
  await page.getByRole('link', { name: 'Setup instructions' }).click()
  await expect(page).toHaveURL(/\/docs\/quickstart\/#agent-prompt$/)
  await expect(page.locator('#agent-prompt blockquote')).toBeVisible()
  await page.goto('/integrations/codex/')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Codex')
  await expect(page.locator('main pre').first()).toContainText('codex mcp add')
  await page.getByLabel('Navigation menu').click()
  const docs = page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Docs', exact: true })
  await docs.click()
  await page.getByRole('link', { name: /Send your first email/i }).click()
  await expect(page.getByRole('heading', { name: 'Prompt for your agent' })).toBeVisible()
  await expect(page.locator('#first-email')).toContainText('eight-digit connection code')
  const firstRequest = page.locator('#section-1')
  await expect(firstRequest.locator('pre')).toBeHidden()
  await page.locator('#http-walkthrough > summary').focus()
  await page.keyboard.press('Enter')
  await expect(firstRequest.locator('pre')).toBeVisible()
  await expect(firstRequest.locator('pre')).toContainText('/v1/agent-connections')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.goto('/docs/')
  await page.goto('/docs/quickstart/#section-1')
  await expect(firstRequest.locator('pre')).toBeVisible()
  await context.close()
})
