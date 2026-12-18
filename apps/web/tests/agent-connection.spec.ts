import { expect, test } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { findMail } from './local-mail'

test('a public approval link opens only for the owner and requires a deliberate click', async ({ page, request, baseURL }) => {
  const email = 'review-' + randomUUID() + '@example.test'
  const setup = '/api/v1/agent-connections'
  const started = await request.post(setup, { data: { email, agent_name: 'Daily briefing' } })
  const { request_id, approval_url, poll_token } = await started.json()
  const poll = () => request.post(setup + '/poll', { data: { poll_token } })
  expect(approval_url).toBe(baseURL + '/connect/approve/?request=' + request_id)
  await page.goto(approval_url)
  const signIn = page.getByRole('link', { name: 'Sign in to review' })
  await expect(signIn).toBeVisible()
  await expect(page.getByText(/continue without signing in/)).toBeVisible()
  await expect(page.getByText(email)).toHaveCount(0)
  await expect(page.getByText('Daily briefing')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Allow emails' })).toHaveCount(0)
  await signIn.click()
  await page.getByLabel('Email address').fill(email)
  await page.getByRole('button', { name: 'Send sign-in code' }).click()
  await page.getByLabel('Verification code').fill((await page.getByTestId('dev-code').innerText()).trim())
  await page.getByRole('button', { name: 'Open workspace' }).click()
  await expect(page).toHaveURL(approval_url)
  await expect(page.getByText('Daily briefing', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText(request_id, { exact: true })).toBeVisible()
  await expect(page.getByText(email, { exact: true })).toBeVisible()
  await expect(page.getByLabel('Confirmation key')).toHaveCount(0)
  expect((await poll()).status()).toBe(202)
  const approve = page.getByRole('button', { name: 'Allow emails', exact: true })
  await Promise.all([
    page.waitForResponse(r => new URL(r.url()).pathname === setup + '/approve' && r.status() === 200),
    approve.click(),
  ])
  const connected = await (await poll()).json()
  expect(connected.status).toBe('connected')
  expect(connected.scopes).not.toContain('email:replies:own')
  await expect(page.getByRole('heading', { name: 'Emails allowed' })).toBeVisible({ timeout: 10000 })
  expect((await request.delete(setup + '/current', { headers: { Authorization: 'Bearer ' + connected.api_key } })).status()).toBe(204)
})

test('a different signed-in account can switch to the owner without learning request details', async ({ page, request }) => {
  const email = 'owner-' + randomUUID() + '@example.test'
  const other = 'other-' + randomUUID() + '@example.test'
  const challenge = await (await page.request.post('/api/auth/start', { data: { email: other } })).json()
  const session = await page.request.post('/api/auth/verify', {
    data: { email: other, challenge: challenge.challenge, code: challenge.dev_code },
  })
  expect(session.ok()).toBe(true)
  const started = await request.post('/api/v1/agent-connections', { data: { email, agent_name: 'Weekly agenda' } })
  const { approval_url } = await started.json()
  await page.goto(approval_url)
  const switchAccount = page.getByRole('link', { name: 'Switch account' })
  await expect(switchAccount).toBeVisible()
  await expect(page.getByText(email)).toHaveCount(0)
  await expect(page.getByText('Weekly agenda')).toHaveCount(0)
  await switchAccount.click()
  await expect(page).toHaveURL(url => url.pathname === '/login/' && url.searchParams.get('switch') === '1')
  await page.getByLabel('Email address').fill(email)
  await page.getByRole('button', { name: 'Send sign-in code' }).click()
  await page.getByLabel('Verification code').fill((await page.getByTestId('dev-code').innerText()).trim())
  await page.getByRole('button', { name: 'Open workspace' }).click()
  await expect(page).toHaveURL(approval_url)
  await expect(page.getByText('Weekly agenda', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Allow emails', exact: true })).toBeVisible()
})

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
  expect(invitation.html).toContain('>Review request</a>')
  const approval = new URL(invitation.text.match(/https?:\/\/[^\s<>]+\/connect\/approve\/#token=[\w-]+/)![0])
  expect(approval.origin).toBe(baseURL)
  const originalViewport = page.viewportSize()
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(approval.pathname)
  const keyField = page.getByLabel('Confirmation key')
  await keyField.fill('12345678')
  await keyField.press('Enter')
  await expect(page.locator('form').getByRole('alert')).toContainText('copy the longer confirmation key')
  await keyField.fill('incomplete-key')
  await keyField.press('Enter')
  await expect(page.locator('form').getByRole('alert')).toContainText('Copy the entire confirmation key')
  const fitsScreen = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
  expect(fitsScreen).toBe(true)
  await keyField.fill(approval.hash.slice('#token='.length))
  await keyField.press('Enter')
  await expect(page.getByRole('heading', { name: 'Allow emails from this agent?' })).toBeFocused()
  // Reopen the current email link as a new navigation after checking the older key form.
  await page.goto('about:blank')
  await page.goto(approval.href)
  await expect(page).toHaveURL(baseURL + approval.pathname)
  const approve = page.getByRole('button', { name: 'Allow emails', exact: true })
  await expect(approve).toBeVisible()
  await expect(page.getByRole('button')).toHaveCount(1)
  await expect(page.getByText(/and check delivery/)).toBeVisible()
  await expect(approve).toBeInViewport({ ratio: 1 })
  const replyPermission = page.getByRole('checkbox', { name: 'Let this agent read and answer my email replies' })
  await expect(replyPermission).not.toBeChecked()
  await replyPermission.check()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await expect(page.getByText(/Request expires/)).toBeVisible()
  await expect(page.getByText(connection.request_id, { exact: true })).toBeVisible()
  await expect(page.getByText(agentName, { exact: false }).first()).toBeVisible()
  const poll = () => request.post(setup + '/poll', { data: { poll_token: connection.poll_token } })
  expect((await poll()).status()).toBe(202)
  await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === setup + '/approve' && r.status() === 200),
    approve.click(),
  ])
  await expect(page.getByRole('heading', { name: 'Email access approved' })).toBeVisible()
  await expect(page.getByText('Waiting for Morning newsletter to finish connecting.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Cancel connection' })).toBeVisible()
  expect((await page.request.get('/api/v1/me')).status()).toBe(401)

  let key = ''
  await expect.poll(async () => {
    const response = await poll()
    if (response.ok() && response.status() === 200) key = (await response.json()).api_key
    return Boolean(key)
  }, { intervals: [connection.poll_interval_seconds * 1000], timeout: 20_000 }).toBe(true)
  await expect(page.getByRole('heading', { name: 'Emails allowed' })).toBeVisible({ timeout: 10000 })
  await expect(page.getByRole('link', { name: 'run a test from the job' })).toHaveAttribute('href', '/docs/scheduled-agents/')
  if (originalViewport) await page.setViewportSize(originalViewport)
  const headers = { Authorization: 'Bearer ' + key }
  const scopes = async () => (await (await request.get('/api/v1/me', { headers })).json()).scopes
  expect(await scopes()).toContain('email:replies:own')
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

    await expect(replyPermission).toBeChecked()
    await replyPermission.click()
    await expect(replyPermission).not.toBeChecked()
    expect(await scopes()).not.toContain('email:replies:own')
    await replyPermission.click()
    await expect(replyPermission).toBeChecked()
    expect(await scopes()).toContain('email:replies:own')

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

test('owner and invited reader can set up a separate recipient key from the dashboard', async ({ page, browser, request }) => {
  const tag = randomUUID().slice(0, 8)
  const email = 'verified-' + tag + '@example.test'
  const name = 'Private updates ' + tag
  async function signIn(tab: typeof page, address: string) {
    await tab.getByLabel('Email address').fill(address)
    await tab.getByRole('button', { name: 'Send sign-in code' }).click()
    await tab.getByLabel('Verification code').fill((await tab.getByTestId('dev-code').innerText()).trim())
    await tab.getByRole('button', { name: 'Open workspace' }).click()
  }
  await page.goto('/login/')
  await signIn(page, 'team-' + tag + '@example.test')
  await page.getByRole('link', { name: 'Channels', exact: true }).click()
  await page.getByRole('button', { name: 'Create channel', exact: true }).click()
  await page.getByLabel('Channel name').fill(name)
  await page.getByRole('checkbox', { name: 'Invite one verified recipient' }).check()
  await page.getByLabel('Recipient email').fill(email)
  await page.getByRole('button', { name: 'Create and send invitation' }).click()
  await expect(page.getByRole('heading', { name })).toBeVisible()
  const invitation = await findMail(email, m => m.text.includes('/invite/'))
  const url = invitation.text.match(/https?:\/\/[^\s<>]+\/invite\/#token=[\w-]+/)![0]
  const reader = await browser.newContext()
  try {
    const other = await reader.newPage()
    await other.goto(url)
    await other.getByRole('link', { name: 'Sign in to accept' }).click()
    await signIn(other, email)
    await other.getByLabel('Email delivery').selectOption('instant')
    const accepted = other.waitForResponse(r => new URL(r.url()).pathname.endsWith('/invitations/accept'))
    await other.getByRole('button', { name: 'Accept invitation' }).click()
    expect((await accepted).status()).toBe(201)
    await page.getByRole('link', { name: 'Agents', exact: true }).click()
    await page.getByRole('button', { name: 'Register agent' }).click()
    await page.getByLabel('Agent name').fill('Selected readers')
    await expect(page.getByRole('checkbox', { name })).toHaveCount(0)
    await page.getByRole('checkbox', { name: 'Personal inbox' }).uncheck()
    await page.getByRole('dialog').getByRole('button', { name: 'Register agent' }).click()
    await page.getByText('Approved recipients', { exact: true }).click()
    await page.getByRole('checkbox', { name: new RegExp(email) }).check()
    await page.getByRole('button', { name: 'Generate recipient key' }).click()
    const headers = { Authorization: 'Bearer ' + await page.locator('.ap-code code').innerText() }
    const recipients = await request.get('/api/v1/email/recipients', { headers })
    const { items } = await recipients.json()
    expect(items).toEqual([{ id: expect.any(String), email, frequency: 'instant' }])
    const subject = 'Recipient check ' + tag
    const send = await request.post('/api/v1/email/send', { headers, data: {
      recipient_id: items[0].id, subject, content: 'Approved email.', idempotency_key: randomUUID(),
    } })
    expect(send.status()).toBe(202)
    expect((await findMail(email, m => m.subject === subject)).text).toContain('Approved email.')
    expect((await request.delete('/api/v1/email/recipients/current', { headers })).status()).toBe(204)
    expect((await request.get('/api/v1/email/recipients', { headers })).status()).toBe(401)
  } finally {
    await reader.close()
  }
})
