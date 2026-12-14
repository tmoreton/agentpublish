import { expect, test, type Page } from '@playwright/test'

const workspace = 'personal-workspace'
const email = 'digest-owner@example.test'
const agent = {
  id: 'digest-agent', name: 'Reddit Research Digest', connection_key_id: 'personal-key',
  integration_type: 'rest', channel_ids: ['personal-inbox'], status: 'active', description: '',
}
const created = '2026-12-10T12:00:00Z'
const pending = { request_id: 'request-id', email, agent_name: agent.name, expires_at: created }

async function dashboard(page: Page, requests: unknown[] = []) {
  await page.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '')
    const data = {
      '/me': { id: 'owner', email, display_name: 'Owner', workspace_id: workspace,
        workspaces: [{ id: workspace, role: 'owner', name: 'Personal workspace' }] },
      '/channels': { items: [{ id: 'personal-inbox', purpose: 'personal_inbox', name: 'Personal inbox' }] },
      '/agent-connections/pending': { items: requests },
      '/agents': { items: [agent] },
      ['/agents/' + agent.id]: agent,
      ['/agents/' + agent.id + '/credentials']: { items: [] },
      ['/agents/' + agent.id + '/daily-schedule']: { schedule: null },
      '/feed': { items: [] },
    }[path]
    if (data === undefined) return route.fallback()
    return route.fulfill({ json: data })
  })
}

test('shows both runtime configurations and keeps pending approval distinct from an expired request', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL })
  await dashboard(page, [
    { ...pending, status: 'pending' },
    { ...pending, request_id: 'expired-id', agent_name: 'Old report', status: 'expired' },
  ])
  await page.goto('/dashboard/')
  await page.getByRole('link', { name: 'Connect a scheduled agent' }).click()
  const setup = page.getByRole('dialog', { name: 'Connect a scheduled agent' })
  await expect(setup.getByLabel('Name to show in the approval email')).toBeFocused()
  await setup.getByLabel('Name to show in the approval email').fill("Reddit's daily digest")
  await expect(setup).toContainText(email)
  const storage = setup.getByLabel('Where will the job keep its connection?')
  await expect(storage).toBeHidden()
  await setup.getByRole('button', { name: 'Copy instructions for my agent' }).click()
  const prompt = await page.evaluate(() => navigator.clipboard.readText())
  expect(prompt).toContain("Reddit's daily digest")
  expect(prompt).toContain(email)
  expect(prompt).toContain(baseURL + '/api')
  expect(prompt).toContain('from that job')
  await setup.getByText('Set up from a terminal', { exact: true }).click()
  await expect(storage).toBeVisible()
  await expect(setup).toContainText('agentpublish connect')
  await expect(setup).toContainText('AGENTPUBLISH_API=')
  await expect(setup).toContainText('agentpublish email --test')
  const testCommand = setup.locator('pre').filter({ hasText: 'agentpublish email --test' })
  await expect(testCommand).toContainText('--credential-file')
  await storage.selectOption('secret')
  await expect(setup).toContainText('AGENTPUBLISH_API_KEY=<scoped credential from private storage>')
  await expect(testCommand).not.toContainText('--credential-file')
  await setup.getByRole('button', { name: 'Close' }).click()
  const requests = page.getByRole('region', { name: 'Connection requests' })
  await expect(requests).toContainText('Pending approval')
  await expect(requests.getByRole('link', { name: 'Review request' })).toHaveAttribute('href', '/connect/approve/?request=request-id')
  await expect(requests).toContainText('Approval expired')
  await expect(requests.getByRole('link', { name: 'Restart setup' })).toHaveAttribute('href', '/dashboard/?view=agents&connect=scheduled')
})

test('shows acceptance, simulation, failed delivery, provider confirmation and revoked access', async ({ page }) => {
  await dashboard(page)
  let hasAttempt = false
  let status = 'queued'
  let credentialStatus = 'active'
  let testSend = true
  await page.route('**/agents/digest-agent/connection-status', route => route.fulfill({ json: {
    approved_at: created, destination: email, first_send_received_at: hasAttempt ? created : null,
    delivered_at: status === 'delivered' ? created : null, credential_status: credentialStatus,
    last_attempt: hasAttempt ? { accepted_at: created, message_id: 'digest-message', status,
      test: testSend, provider_confirmation: status === 'delivered' } : null,
  } }))
  await page.goto('/dashboard/?view=agents&agent=digest-agent')
  const progress = page.getByRole('region', { name: 'Connection progress' })
  await expect(progress).toContainText(email)
  await expect(progress.getByText('Approved', { exact: true })).toBeVisible()
  await expect(progress.getByText('First send received', { exact: true })).toBeVisible()
  await expect(progress.getByText('Delivered', { exact: true })).toBeVisible()
  await expect(progress).toContainText('Waiting for the sender')
  await expect(progress.getByRole('button', { name: 'Copy test send' })).toBeVisible()
  const refresh = progress.getByRole('button', { name: 'Refresh connection progress' })
  hasAttempt = true
  await refresh.click()
  await expect(progress).toContainText('AgentPublish accepted this request')
  await expect(progress).toContainText('Test send')
  await expect(progress.getByRole('button', { name: 'Copy test send' })).toBeHidden()
  await expect(progress.getByRole('link', { name: 'View delivery detail' })).toHaveAttribute('href', '/post/?id=digest-message#delivery')
  status = 'simulated'
  await refresh.click()
  await expect(progress).toContainText('Simulated delivery')
  await expect(progress).toContainText('No provider confirmation yet')
  status = 'bounced'
  testSend = false
  await refresh.click()
  await expect(progress).toContainText('Routine send')
  await expect(progress).toContainText('Delivery failed')
  await expect(progress).toContainText('receiving mail server rejected the email')
  status = 'delivered'
  await refresh.click()
  await expect(progress).toContainText('provider confirmed delivery')
  await expect(progress).not.toContainText('No provider confirmation yet')
  credentialStatus = 'expired'
  await refresh.click()
  await expect(progress).toContainText('Credential expired')
  await expect(progress.getByRole('link', { name: 'Reconnect the scheduled agent' })).toBeVisible()
  credentialStatus = 'revoked'
  await refresh.click()
  await expect(progress).toContainText('Credential revoked')
  await expect(progress.getByRole('link', { name: 'Reconnect the scheduled agent' })).toBeVisible()
})

test('saves a daily schedule and shows a late provider failure after a missed deadline', async ({ page }) => {
  await dashboard(page)
  const path = '**/agents/digest-agent/daily-schedule'
  const schedule = { expected_time: '08:30', timezone: 'America/New_York', grace_minutes: 15 }
  let saved = false
  let late = false
  await page.route('**/agents/digest-agent/connection-status', route => route.fulfill({ json: {
    approved_at: created, destination: email, first_send_received_at: null,
    delivered_at: null, last_attempt: null, credential_status: 'active',
  } }))
  await page.route(path, async route => {
    if (route.request().method() === 'PUT') {
      expect(route.request().postDataJSON()).toEqual(schedule)
      saved = true
      await route.fulfill({ json: { schedule } })
      return
    }
    const attempt = { message_id: 'late-digest', accepted_at: '2026-11-01T14:05:00Z' }
    await route.fulfill({ json: saved ? {
      schedule, expected_at: '2026-11-01T13:30:00Z', next_expected_at: '2026-11-02T13:30:00Z',
      deadline: '2026-11-01T13:45:00Z', state: late ? 'late' : 'missed',
      last_accepted: late ? attempt : null, receipt: late ? { ...attempt, status: 'bounced' } : null,
    } : { schedule: null } })
  })
  await page.goto('/dashboard/?view=agents&agent=digest-agent')
  const panel = page.getByRole('region', { name: 'Daily schedule' })
  await panel.getByRole('button', { name: 'Set expected send time' }).click()
  await panel.getByLabel('Expected send time').fill(schedule.expected_time)
  await panel.getByLabel('Time zone', { exact: true }).fill(schedule.timezone)
  await panel.getByLabel('Grace period in minutes').fill(String(schedule.grace_minutes))
  await panel.getByRole('button', { name: 'Save schedule' }).click()
  await expect(panel).toContainText('No send request received')
  await expect(panel).toContainText('No routine send recorded')
  await expect(panel).toContainText('Next expected send')
  await expect(panel.getByRole('link', { name: 'Troubleshoot a missing send' })).toHaveAttribute('href', '/docs/scheduled-agents/#troubleshooting')
  late = true
  await page.reload()
  await expect(panel.getByRole('link', { name: 'Troubleshoot a missing send' })).toBeHidden()
  await expect(panel).toContainText('Late arrival')
  await expect(panel).not.toContainText('No send request received')
  await expect(panel).toContainText('receiving mail server rejected the email')
  await expect(panel.getByRole('link', { name: 'Delivery failed' })).toHaveAttribute('href', '/post/?id=late-digest#delivery')
})
