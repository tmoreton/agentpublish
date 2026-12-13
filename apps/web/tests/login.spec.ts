import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'

const storageKey = 'agentpublish.login.pending'
const address = () => 'login-' + randomUUID() + '@example.test'
const submit = (page: Page) => page.getByRole('button', { name: 'Open workspace' })
const codeField = (page: Page) => page.getByLabel('Verification code')
const pending = (page: Page) => page.evaluate(key => sessionStorage.getItem(key), storageKey)
async function start(page: Page, email: string) {
  await page.getByLabel('Email address').fill(email)
  await page.getByRole('button', { name: 'Send sign-in code' }).click()
  await expect(codeField(page)).toBeVisible()
}

test('resume a code after reload and back, reuse a valid session and allow switching accounts', async ({ page }) => {
  const email = address()
  const next = '/dashboard/?view=agents'
  const login = '/login/?next=' + encodeURIComponent(next)
  await page.goto(login)
  await start(page, email)
  const code = await page.getByTestId('dev-code').innerText()
  await codeField(page).fill(code.slice(0, 3))
  await expect(submit(page)).toBeDisabled()
  const saved = JSON.parse((await pending(page))!)
  expect(saved.email).toBe(email)
  expect(saved.challenge).toHaveLength(43)
  expect(saved).not.toHaveProperty('code')
  expect(saved).not.toHaveProperty('dev_code')
  await page.reload()
  await expect(codeField(page)).toHaveValue('')
  await expect(page.getByTestId('dev-code')).toHaveCount(0)
  await page.goto('/')
  await page.goBack()
  await expect(codeField(page)).toHaveAttribute('autocomplete', 'one-time-code')
  await codeField(page).fill(code.slice(0, 2) + ' ' + code.slice(2, 4) + '-' + code.slice(4))
  await expect(codeField(page)).toHaveValue(code)
  const verification = page.waitForRequest(/\/api\/auth\/verify\/?$/)
  await submit(page).click()
  expect((await verification).postDataJSON()).not.toHaveProperty('trusted_device')
  await expect(page).toHaveURL(next)
  expect(await pending(page)).toBeNull()

  await page.goto('/login/?next=' + encodeURIComponent('//other.example/dashboard/'))
  await expect(page).toHaveURL('/dashboard/')
  await page.goto(login)
  await expect(page).toHaveURL(next)
  await page.goto(login + '&switch=1')
  await expect(page.getByLabel('Email address')).toHaveValue('')
})

test('resend after cooldown, enter eight digits and opt in to longer sign-in explicitly', async ({ page }) => {
  const email = address()
  const verifications: unknown[] = []
  let count = 0
  await page.clock.install()
  await page.route(/\/api\/auth\/start\/?$/, route => route.fulfill({ json: {
    challenge: (++count === 1 ? 'a' : 'b').repeat(43), code_length: 8, trusted_device_days: 90,
  } }))
  await page.route(/\/api\/auth\/verify\/?$/, route => {
    verifications.push(route.request().postDataJSON())
    return route.fulfill({ status: 401, json: { error: { message: 'Check your code.' } } })
  })
  await page.goto('/login/')
  await start(page, email)
  const resend = page.getByRole('button', { name: /Resend code/ })
  await expect(resend).toBeDisabled()
  await page.clock.fastForward(31_000)
  await resend.click()
  await expect(page.getByRole('status').filter({ hasText: 'New code sent' })).toBeVisible()
  const trust = page.getByRole('checkbox', { name: 'Keep me signed in for 90 days on this device' })
  await expect(trust).not.toBeChecked()
  await trust.check()
  await codeField(page).fill('012345')
  await expect(submit(page)).toBeDisabled()
  expect(verifications).toHaveLength(0)
  await codeField(page).fill('0123-4567')
  await submit(page).click()
  await expect(page.locator('form').getByRole('alert')).toHaveText('Check your code.')
  expect(verifications).toEqual([{ email, challenge: 'b'.repeat(43), code: '01234567', trusted_device: true }])
  await page.getByRole('button', { name: 'Change email' }).click()
  await expect(page.getByLabel('Email address')).toHaveValue(email)
  await expect(page.locator('form').getByRole('alert')).toHaveCount(0)
  expect(await pending(page)).toBeNull()
})

test('respect the original expiry on reload and hide unavailable device options', async ({ page }) => {
  await page.clock.install()
  await page.route(/\/api\/auth\/start\/?$/, async route => {
    const expires = await page.evaluate(() => new Date(Date.now() + 60_000).toISOString())
    await route.fulfill({ json: { challenge: 'c'.repeat(43), expires_at: expires } })
  })
  await page.goto('/login/')
  await start(page, address())
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  await codeField(page).fill('123456')
  await expect(submit(page)).toBeEnabled()
  await codeField(page).fill('12345678')
  await expect(submit(page)).toBeEnabled()
  await page.clock.fastForward(35_000)
  await page.reload()
  await expect(codeField(page)).toHaveValue('')
  await page.clock.fastForward(30_000)
  await expect(page.getByRole('status').filter({ hasText: 'Your code expired' })).toBeVisible()
  await expect(page.getByLabel('Email address')).toBeVisible()
  expect(await pending(page)).toBeNull()
})
