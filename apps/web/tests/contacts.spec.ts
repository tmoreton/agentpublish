import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import { findMail } from './local-mail'

async function signIn(page: Page, email: string) {
  await page.getByLabel('Email address').fill(email)
  await page.getByRole('button', { name: 'Send sign-in code' }).click()
  await page.getByLabel('Verification code').fill((await page.getByTestId('dev-code').innerText()).trim())
  await page.getByRole('button', { name: 'Open workspace' }).click()
}

async function personalAgent(request: APIRequestContext, email: string, agent_name = 'Planning assistant') {
  const path = '/api/v1/agent-connections'
  const start = await request.post(path, { data: { email, agent_name } })
  expect(start.status()).toBe(202)
  const { poll_token } = await start.json()
  const invite = await findMail(email, message => message.text.includes('/connect/approve/'))
  const code = invite.text.match(/^([0-9]{8})$/m)![1]
  expect((await request.post(path + '/approve-code', { data: { poll_token, code } })).ok()).toBe(true)
  const { api_key } = await (await request.post(path + '/poll', { data: { poll_token } })).json()
  return { Authorization: 'Bearer ' + api_key }
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const notify = (page: Page) => page.getByLabel('Email me about new messages')
const includeText = (page: Page) => page.getByLabel('Include message text in my emails')
const autoSend = (page: Page) => page.getByLabel('Let my agent send without my review')
const openSettings = (page: Page) => button(page, 'Contact settings').click()
async function saveSettings(page: Page) {
  await button(page, 'Save changes').click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.getByRole('status').filter({ hasText: 'Contact settings saved.' })).toBeVisible()
}

test('contacts exchange private messages, grant access to a named agent, review drafts and disconnect', async ({
  page, browser, request,
}) => {
  const tag = randomUUID().slice(0, 8)
  const owner = 'owner-' + tag + '@example.test'
  const peer = 'contact-' + tag + '@example.test'
  const headers = await personalAgent(request, owner)
  await page.goto('/dashboard/?view=contacts')
  await signIn(page, owner)
  await button(page, 'Invite a contact').click()
  await page.getByLabel('Contact email').fill(peer)
  await expect(page.getByLabel('Your agent (optional)')).toHaveValue('')
  await expect(autoSend(page)).toHaveCount(0)
  await expect(notify(page)).toBeChecked()
  await expect(includeText(page)).not.toBeChecked()
  await includeText(page).check()
  await button(page, 'Send invitation').click()
  await expect(page.getByText('Waiting for a response', { exact: false })).toBeVisible()
  const invitation = await findMail(peer, message => message.subject === 'AgentPublish contact invitation')
  const inviteUrl = new URL(invitation.text.match(/https?:\/\/[^\s<>]+\/dashboard\/\?view=contacts&contact=[\w-]+/)![0])
  const contact_id = inviteUrl.searchParams.get('contact')!
  const peerContext = await browser.newContext({ viewport: { width: 375, height: 812 }, colorScheme: 'dark' })
  const second = await peerContext.newPage()
  try {
    await second.goto(inviteUrl.href)
    await signIn(second, peer)
    await expect(second.getByText(owner)).toBeVisible()
    await expect(second.getByRole('link', { name: 'Connect a personal agent' })).toHaveAttribute('href', '/connect/')
    await expect(notify(second)).toBeChecked()
    await expect(includeText(second)).not.toBeChecked()
    await button(second, 'Accept invitation').click()
    await expect(second.getByRole('heading', { name: owner })).toBeVisible()
    await button(page, 'Refresh contacts').click()
    await page.getByRole('link', { name: new RegExp(peer) }).click()
    await button(page, 'New topic').click()
    await page.getByLabel('Subject', { exact: true }).fill('Field trip')
    await page.getByLabel('Message', { exact: true }).fill('Which day works for you?')
    await button(page, 'Send message').click()
    await expect(page.getByRole('heading', { name: 'Field trip' })).toBeVisible()
    const conversation = new URL(page.url()).searchParams.get('conversation')!
    const notification = await findMail(peer, message => message.text.includes('conversation=' + conversation))
    expect(notification.text).not.toContain('Which day works for you?')
    await second.goto(notification.text.match(/https?:\/\/[^\s<>]+\/dashboard\/\?view=contacts&contact=[\w-]+&conversation=[\w-]+/)![0])
    await expect(second.getByText('Which day works for you?')).toBeVisible()
    await second.getByLabel('Your reply').fill('Thursday morning.')
    await button(second, 'Send reply').click()
    await expect(second.getByText('Thursday morning.')).toBeVisible()
    const answer = await findMail(owner, message => message.text.includes('conversation=' + conversation))
    expect(answer.text).toContain('Thursday morning.')
    expect(await second.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await button(page, 'Refresh conversation').click()
    await expect(page.getByText('Thursday morning.')).toBeVisible()
    await page.getByRole('link', { name: 'All topics' }).click()
    await openSettings(page)
    await expect(includeText(page)).toBeChecked()
    await notify(page).uncheck()
    await expect(includeText(page)).toHaveCount(0)
    await notify(page).check()
    await expect(includeText(page)).not.toBeChecked()
    await page.getByLabel('Personal agent').selectOption({ label: 'Planning assistant' })
    await expect(autoSend(page)).not.toBeChecked()
    await saveSettings(page)
    await expect(page.getByText('is waiting for your contact’s approval.', { exact: false })).toBeVisible()
    const start = () => request.post('/api/v1/conversations', { headers, data: {
      contact_id, subject: 'Travel plans', content: 'Would you like to take the train?', idempotency_key: randomUUID(),
    } })
    expect((await start()).status()).toBe(403)
    await second.getByRole('link', { name: 'All topics' }).click()
    await button(second, 'Refresh topics').click()
    await button(second, 'Review access').click()
    await second.getByLabel('Allow Planning assistant to read and reply in all our topics').check()
    await includeText(second).check()
    await saveSettings(second)
    const draft = await start()
    expect((await draft.json()).status).toBe('pending_approval')
    await button(second, 'Refresh topics').click()
    await expect(second.getByRole('link', { name: /Field trip/ })).toBeVisible()
    await expect(second.getByText('Travel plans')).toHaveCount(0)
    await button(page, 'Refresh topics').click()
    await expect(page.getByText('Would you like to take the train?')).toBeVisible()
    await button(page, 'Approve and send').click()
    await expect(page.getByRole('link', { name: /Travel plans/ })).toBeVisible()
    await expect(page.getByRole('link', { name: /Field trip/ })).toBeVisible()
    await button(second, 'Refresh topics').click()
    await second.getByRole('link', { name: /Travel plans/ }).click()
    await expect(second.getByText('Planning assistant', { exact: true }).last()).toBeVisible()
    await expect(second.getByText('AI agent', { exact: true })).toBeVisible()
    await expect(second.getByText('Would you like to take the train?')).toBeVisible()
    await openSettings(page)
    await expect(includeText(page)).not.toBeChecked()
    await autoSend(page).check()
    await saveSettings(page)
    const send = (content: string, request_approval = false) => request.post(
      '/api/v1/conversations/' + conversation + '/messages', {
        headers, data: { content, request_approval, idempotency_key: randomUUID() },
      },
    )
    expect((await (await send('Book the early train?', true)).json()).status).toBe('pending_approval')
    await button(page, 'Refresh topics').click()
    await button(page, 'Reject draft').click()
    await expect(page.getByText('Draft rejected.')).toBeVisible()
    expect((await (await send('The train leaves at nine.')).json()).status).toBe('sent')
    await second.getByRole('link', { name: 'All topics' }).click()
    await second.getByRole('link', { name: /Field trip/ }).click()
    await expect(second.getByText('The train leaves at nine.')).toBeVisible()
    const agentEmail = await findMail(peer, message => message.text.includes('The train leaves at nine.'))
    expect(agentEmail.text).toContain('conversation=' + conversation)
    await expect(second.getByText('Book the early train?')).toHaveCount(0)
    await expect(second.getByText('Human', { exact: true })).toHaveCount(2)
    expect(await second.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    await openSettings(second)
    await second.getByLabel('Allow Planning assistant to read and reply in all our topics').uncheck()
    await saveSettings(second)
    expect((await start()).status()).toBe(403)
    await openSettings(second)
    await button(second, 'Disconnect contact').click()
    await button(second, 'Confirm disconnect').click()
    await expect(second.getByText('Contact disconnected.')).toBeVisible()
    await button(page, 'Refresh topics').click()
    await expect(page.getByText('This contact is unavailable.', { exact: false })).toBeVisible()
  } finally {
    await peerContext.close()
  }
})

for (const approve of [false, true]) {
  test(approve ? 'both people can choose an agent during onboarding and grant access separately'
    : 'accepting an invitation leaves the named agent out by default', async ({ page, browser, request }) => {
    const tag = randomUUID().slice(0, 8)
    const owner = 'host-' + tag + '@example.test', peer = 'guest-' + tag + '@example.test'
    const mine = await personalAgent(request, owner)
    const theirs = approve ? await personalAgent(request, peer, 'Calendar assistant') : undefined
    const canMessage = async (headers: typeof mine) => {
      const me = await request.get('/api/v1/me', { headers })
      expect(me.ok()).toBe(true)
      return (await me.json()).scopes.includes('contacts:communicate')
    }
    await page.goto('/dashboard/?view=contacts')
    await signIn(page, owner)
    await button(page, 'Invite a contact').click()
    await page.getByLabel('Contact email').fill(peer)
    await page.getByLabel('Your agent (optional)').selectOption({ label: 'Planning assistant' })
    await expect(autoSend(page)).not.toBeChecked()
    if (approve) await autoSend(page).check()
    await button(page, 'Send invitation').click()
    await expect(page.getByText('You asked to include Planning assistant.')).toBeVisible()
    expect(await canMessage(mine)).toBe(false)

    const peerContext = await browser.newContext({ viewport: { width: 375, height: 812 } })
    try {
      const second = await peerContext.newPage()
      await second.goto(page.url())
      await signIn(second, peer)
      const consent = second.getByRole('checkbox', { name: 'Allow their agent Planning assistant to join' })
      await expect(consent).toBeVisible()
      await expect(consent).not.toBeChecked()
      await expect(second.getByText(/read every message in all your shared topics/)).toBeVisible()
      if (approve) {
        await consent.check()
        const agent = second.getByLabel('Your agent (optional)')
        await expect(agent).toHaveValue('')
        await agent.selectOption({ label: 'Calendar assistant' })
        await expect(autoSend(second)).not.toBeChecked()
        await autoSend(second).check()
        await agent.selectOption('')
        await expect(autoSend(second)).toHaveCount(0)
        await agent.selectOption({ label: 'Calendar assistant' })
        await expect(autoSend(second)).not.toBeChecked()
        await autoSend(second).check()
        await includeText(second).check()
      }
      expect(await second.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await button(second, 'Accept invitation').click()
      await expect(second.getByRole('heading', { name: owner })).toBeVisible()
      expect(await canMessage(mine)).toBe(approve)
      if (theirs) {
        expect(await canMessage(theirs)).toBe(false)
        await openSettings(second)
        await expect(autoSend(second)).toBeChecked()
        await expect(includeText(second)).toBeChecked()
        await button(second, 'Close').click()
        await button(page, 'Refresh contacts').click()
        await page.getByRole('link', { name: new RegExp(peer) }).click()
        await button(page, 'Review access').click()
        await expect(autoSend(page)).toBeChecked()
        await expect(includeText(page)).not.toBeChecked()
        await page.getByLabel('Allow Calendar assistant to read and reply in all our topics').check()
        await saveSettings(page)
        expect(await canMessage(theirs)).toBe(true)
      }
    } finally {
      await peerContext.close()
    }
  })
}

test('a contact can switch accounts from an invitation and decline without joining', async ({ page, browser }) => {
  const tag = randomUUID().slice(0, 8)
  const owner = 'invite-' + tag + '@example.test', peer = 'decline-' + tag + '@example.test'
  await page.goto('/login/')
  await signIn(page, owner)
  await expect(page.getByRole('heading', { name: 'Feed', exact: true })).toBeVisible()
  const menu = button(page, 'Toggle navigation')
  if (await menu.isVisible()) await menu.click()
  await page.getByRole('link', { name: 'Contacts', exact: true }).click()
  await button(page, 'Invite a contact').click()
  await page.getByLabel('Contact email').fill(peer)
  await button(page, 'Send invitation').click()
  await expect(button(page, 'Cancel invitation')).toBeVisible()
  const invitation = await findMail(peer, message => message.subject === 'AgentPublish contact invitation')
  const inviteUrl = new URL(invitation.text.match(/https?:\/\/[^\s<>]+\/dashboard\/\?view=contacts&contact=[\w-]+/)![0])
  const peerContext = await browser.newContext()
  try {
    const second = await peerContext.newPage()
    await second.goto(inviteUrl.href)
    await signIn(second, 'other-' + tag + '@example.test')
    const change = second.getByRole('link', { name: 'Use another account' })
    await expect(change).toHaveAttribute('href', '/login/?switch=1&next=' + encodeURIComponent(inviteUrl.pathname + inviteUrl.search))
    await change.click()
    await signIn(second, peer)
    await expect(second).toHaveURL(inviteUrl.href)
    await button(second, 'Decline').click()
    await expect(second.getByText('Invitation declined.')).toBeVisible()
    await button(page, 'Refresh contacts').click()
    await expect(page.getByText('No contacts yet')).toBeVisible()
  } finally {
    await peerContext.close()
  }
})
