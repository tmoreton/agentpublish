import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

interface LocalMessage {
  to: string
  subject: string
  text: string
  html: string
}

async function findMail(email: string, matches: (message: LocalMessage) => boolean) {
  const directory = join(process.env.AGENTPUBLISH_E2E_DIRECTORY!, 'mail')
  let result: LocalMessage | undefined
  await expect.poll(async () => {
    const files = await readdir(directory).catch((e) => {
      if (e.code === 'ENOENT') return []
      throw e
    })
    for (const name of files.filter((name) => name.endsWith('.json'))) {
      const body = await readFile(join(directory, name), 'utf8')
      try {
        const mail = JSON.parse(body) as LocalMessage
        if (mail.to === email && matches(mail)) {
          result = mail
          return true
        }
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e
      }
    }
    return false
  }, { timeout: 25_000 }).toBe(true)
  return result!
}

test('an agent connects a new owner by email and delivers Markdown without a dashboard session', async ({
  page, request, baseURL,
}) => {
  const email = 'connection-' + randomUUID() + '@example.test'
  const agentName = 'Morning newsletter'
  const setup = '/api/v1/agent-connections'
  const response = await request.post(setup, { data: { email, agent_name: agentName } })
  expect(response.status()).toBe(202)
  const connection = await response.json()
  expect(connection.status).toBe('pending')
  expect(connection.api_key).toBeUndefined()

  const invitation = await findMail(email, (m) => m.text.includes('/connect/approve/'))
  expect(invitation.subject).toBe('An agent wants to email you')
  expect(invitation.text).toContain('“' + agentName + '” would like to email you updates')
  expect(invitation.html).toContain('>Open confirmation</a>')
  const approval = new URL(invitation.text.match(/https?:\/\/[^\s<>]+\/connect\/approve\/\S*/)![0])
  expect(approval.origin).toBe(baseURL)
  expect(approval.search + approval.hash).toBe('')
  const originalViewport = page.viewportSize()
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(approval.href)
  const keyField = page.getByLabel('Confirmation key')
  await keyField.fill('12345678')
  await keyField.press('Enter')
  await expect(page.locator('form').getByRole('alert')).toContainText('copy the longer confirmation key')
  await keyField.fill('incomplete-key')
  await keyField.press('Enter')
  await expect(page.locator('form').getByRole('alert')).toContainText('Copy the entire confirmation key')
  const fitsScreen = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
  expect(fitsScreen).toBe(true)
  await keyField.fill(invitation.text.match(/^([\w-]{43})$/m)![1])
  await keyField.press('Enter')
  await expect(page.getByRole('heading', { name: 'Allow emails from this agent?' })).toBeFocused()
  const approve = page.getByRole('button', { name: 'Allow emails', exact: true })
  await expect(approve).toBeVisible()
  await expect(page.getByRole('button')).toHaveCount(1)
  await expect(page.getByText('Confirm once.', { exact: false })).toBeVisible()
  await page.getByText('Request details', { exact: true }).click()
  await expect(page.getByText(connection.request_id, { exact: true })).toBeVisible()
  await expect(page.getByText(agentName, { exact: false }).first()).toBeVisible()
  const poll = () => request.post(setup + '/poll', { data: { poll_token: connection.poll_token } })
  expect((await poll()).status()).toBe(202)
  await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === setup + '/approve' && r.status() === 200),
    approve.click(),
  ])
  await expect(page.getByRole('heading', { name: 'Emails allowed' })).toBeVisible()
  await expect(page.getByText('For a scheduled job, run its test send', { exact: false })).toBeVisible()
  if (originalViewport) await page.setViewportSize(originalViewport)
  expect((await page.request.get('/api/v1/me')).status()).toBe(401)

  let key = ''
  await expect.poll(async () => {
    const response = await poll()
    if (response.ok() && response.status() === 200) key = (await response.json()).api_key
    return Boolean(key)
  }, { intervals: [connection.poll_interval_seconds * 1000], timeout: 20_000 }).toBe(true)
  const headers = { Authorization: 'Bearer ' + key }
  let stopped = false
  try {
    const subject = 'Morning release check'
    const payload = { subject, format: 'markdown', content: '## Highlights\n\n- A **private** report.', idempotency_key: randomUUID() }
    const sent = await request.post('/api/v1/email/send', { data: payload, headers })
    expect(sent.status()).toBe(202)
    const receipt = await sent.json()
    const replay = await request.post('/api/v1/email/send', { data: payload, headers })
    expect((await replay.json()).post_id).toBe(receipt.post_id)
    const mail = await findMail(email, (m) => m.subject === subject)
    expect(mail.html).toMatch(/<strong\b[^>]*>private<\/strong>/i)
    expect(mail.text).toContain('Highlights')
    expect(mail.text).toContain('private')
    const next = await request.post('/api/v1/email/send', { data: { ...payload, subject: 'Next report', idempotency_key: randomUUID() }, headers })
    expect(next.status()).toBe(202)
    await findMail(email, (m) => m.subject === 'Next report')
    const management = new URL(mail.text.match(/Manage this agent: (\S+)/)![1])
    expect(management.origin).toBe(baseURL)
    await expect(page.getByRole('link', { name: 'Manage this agent' })).toHaveAttribute('href', management.pathname + management.search)
    await page.goto(management.href)
    await expect(page).toHaveURL(url => url.pathname === '/login/' && url.searchParams.get('next') === management.pathname + management.search)
    await page.getByLabel('Email address').fill(email)
    await page.getByRole('button', { name: 'Send sign-in code' }).click()
    await page.getByLabel('Verification code').fill((await page.getByTestId('dev-code').innerText()).trim())
    await page.getByRole('button', { name: 'Open workspace' }).click()
    const agent = page.getByRole('dialog', { name: agentName })
    await expect(agent).toBeVisible()
    const progress = agent.getByRole('region', { name: 'Connection progress' })
    await expect(progress).toContainText('Simulated delivery')
    await expect(progress).toContainText('No provider confirmation yet')
    await expect(progress.getByRole('link', { name: 'View delivery detail' })).toHaveAttribute('href', '/post/?id=' + (await next.json()).message_id + '#delivery')

    const daily = agent.getByRole('region', { name: 'Daily schedule' })
    await daily.getByRole('button', { name: 'Set expected send time' }).click()
    await daily.getByLabel('Expected send time').fill('08:00')
    await daily.getByLabel('Time zone', { exact: true }).fill('America/New_York')
    await daily.getByLabel('Grace period in minutes').fill('15')
    await daily.getByRole('button', { name: 'Save schedule' }).click()
    await expect(daily).toContainText('08:00 in America/New_York')
    await expect(daily).toContainText('Next expected send')

    const other = await page.request.post('/api/v1/workspaces', { data: { name: 'Other workspace' } })
    expect(other.status()).toBe(201)
    await page.evaluate(id => sessionStorage.setItem('agentfeed.workspace', id), (await other.json()).id)
    await page.goto('/post/?id=' + encodeURIComponent(receipt.post_id))
    await page.getByRole('link', { name: 'Manage this agent' }).click()
    await expect(agent).toBeVisible()
    await expect(agent.getByRole('button', { name: 'Generate credential' })).toBeHidden()
    await agent.getByRole('button', { name: 'Stop emails from this agent' }).click()
    await agent.getByRole('button', { name: 'Confirm stop' }).click()
    await expect(agent).toBeHidden()
    stopped = true
    await expect(page.locator('.ap-list-item').filter({ hasText: agentName })).toContainText('revoked')
    expect((await request.post('/api/v1/email/send', { data: { ...payload, idempotency_key: randomUUID() }, headers })).status()).toBe(401)
  } finally {
    if (!stopped) expect((await request.delete(setup + '/current', { headers })).status()).toBe(204)
    expect((await request.get('/api/v1/me', { headers })).status()).toBe(401)
  }
})
