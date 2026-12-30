import { expect, test, type Page } from '@playwright/test'

const api = '/api/admin/candidate-accounts'
const permission = 'candidate_accounts.read'
const account = {
  id: 'fixture-account', email: 'candidate@example.com', verification: 'unverified', verifiedAt: null,
  status: 'active', registeredAt: '2026-01-02T12:00:00Z', lastLoginAt: null, preferredLocale: 'ar',
}
const envelope = (data: object) => ({ schemaVersion: 1, data })
const stats = { total: 26, verified: 25, unverified: 1, active: 26, suspended: 0 }

async function session(page: Page, permissions: string[]) {
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
  await page.route('**/api/dashboard/session', route => route.fulfill({ json: envelope({
    email: 'staff@example.com', name: 'Fixture Staff', userId: 'fixture-staff', roleIds: ['fixture-role'],
    permissions, expiresAt: Date.now() + 600_000, csrfToken: 'a'.repeat(64),
  }) }))
}

test('candidate account permission gates direct access and recruitment navigation', async ({ page }) => {
  await session(page, ['ats.candidates.read', 'ats.applications.read'])
  await page.route(`**${api}**`, () => { throw new Error('An unauthorized route fetched candidate accounts') })
  await page.goto('/candidate-accounts')
  await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Candidate Accounts' })).toHaveCount(0)
})

test('candidate accounts support filters, sorting, details, pagination, and bilingual mobile layout', async ({ page }) => {
  await session(page, [permission])
  await page.route(`**${api}**`, route => {
    const url = new URL(route.request().url())
    if (url.pathname.endsWith('/fixture-account')) return route.fulfill({ json: envelope({ ...account, validSessions: 0 }) })
    const pageNumber = Number(url.searchParams.get('page'))
    const filtered = url.searchParams.has('q')
    const items = [{ ...account, email: pageNumber === 2 ? 'next@example.com' : account.email }]
    return route.fulfill({ json: envelope({ items, page: pageNumber, pageSize: 25, total: filtered ? 1 : 26, globalStats: stats }) })
  })
  await page.goto('/candidate-accounts')
  await expect(page.getByRole('link', { name: 'Candidate Accounts' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'All registered accounts' })).toBeVisible()
  await expect(page.getByText('Never logged in')).toBeVisible()
  await expect(page.getByText('Sign-in requires an active account and verified email.')).toBeVisible()
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText('next@example.com')).toBeVisible()
  await page.getByLabel('Search by email').fill('candidate@')
  await page.getByLabel('Email verification', { exact: true }).selectOption('unverified')
  await page.getByLabel('Account status', { exact: true }).selectOption('active')
  await page.getByLabel('Registered from (UTC)').fill('2026-01-02')
  await page.getByLabel('Registered through (UTC)').fill('2026-01-02')
  const [request] = await Promise.all([
    page.waitForRequest(req => new URL(req.url()).searchParams.has('q')),
    page.getByRole('button', { name: 'Apply filters' }).click(),
  ])
  const params = new URL(request.url()).searchParams
  expect(Object.fromEntries(params)).toMatchObject({
    q: 'candidate@', verification: 'unverified', status: 'active',
    registeredFrom: '2026-01-02', registeredTo: '2026-01-02', page: '1',
  })
  await expect(page.getByText('Matching accounts: 1')).toBeVisible()
  await page.getByLabel('Sort by').selectOption('lastLoginAt')
  await expect(page.getByRole('columnheader', { name: 'Last login' })).toHaveAttribute('aria-sort', 'descending')
  await page.getByRole('button', { name: /View details/ }).click()
  const details = page.getByRole('dialog', { name: 'Candidate account details' })
  await expect(details.getByText('Valid sessions')).toBeVisible()
  await expect(details.getByText('fixture-account')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(details).toBeHidden()
  await expect(page.getByRole('button', { name: /View details/ })).toBeFocused()
  await page.getByRole('button', { name: /العربية/ }).click()
  await expect(page.getByRole('heading', { name: 'إدارة حسابات المرشحين' })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole('button', { name: /عرض التفاصيل/ })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.getByRole('button', { name: /English/ }).click()
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

test('candidate account loading, server error, retry and empty states', async ({ page }) => {
  await session(page, [permission])
  let finishFirst = () => {}
  const wait = new Promise<void>(resolve => { finishFirst = resolve })
  let recover = false
  await page.route(`**${api}**`, async route => {
    if (!recover) {
      await wait
      return route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR' } } })
    }
    return route.fulfill({ json: envelope({ items: [], page: 1, pageSize: 25, total: 0, globalStats: stats }) })
  })
  await page.goto('/candidate-accounts')
  await expect(page.getByRole('status').filter({ hasText: 'Loading' })).toBeVisible()
  finishFirst()
  const retry = page.getByRole('button', { name: 'Try again' })
  await expect(retry).toBeVisible()
  recover = true
  await retry.click()
  await expect(page.getByText('Matching accounts: 0')).toBeVisible()
  await expect(page.getByRole('table')).toHaveCount(0)
})

test('authorized security actions confirm, refresh account data, and disclose recovery delivery failure', async ({ page }) => {
  await session(page, [permission, 'candidate_accounts.status.manage', 'candidate_accounts.recovery.initiate'])
  let current = { ...account, verification: 'verified', verifiedAt: '2026-01-02T12:30:00Z' }
  let rejectStatus = true
  let listRequests = 0
  let detailRequests = 0
  await page.route(`**${api}**`, route => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname.endsWith('/status')) {
      expect(route.request().headers()['x-csrf-token']).toBeDefined()
      if (rejectStatus) {
        rejectStatus = false
        return route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN' } } })
      }
      current = { ...current, status: route.request().postDataJSON().status }
      return route.fulfill({ json: envelope({ status: current.status }) })
    }
    if (pathname.endsWith('/password-recovery'))
      return route.fulfill({ status: 202, json: envelope({ accepted: true, delivery: 'failed' }) })
    if (pathname.endsWith('/fixture-account')) {
      detailRequests++
      return route.fulfill({ json: envelope({ ...current, validSessions: 0 }) })
    }
    listRequests++
    return route.fulfill({ json: envelope({ items: [current], page: 1, pageSize: 25, total: 1,
      globalStats: { total: 1, verified: 1, unverified: 0, active: Number(current.status === 'active'),
        suspended: Number(current.status === 'suspended') } }) })
  })
  await page.goto('/candidate-accounts')
  await page.getByRole('button', { name: /View details/ }).click()
  const details = page.getByRole('dialog', { name: 'Candidate account details' })
  await expect(details.getByRole('button', { name: 'Revoke All Sessions' })).toHaveCount(0)
  await details.getByRole('button', { name: 'Suspend Account' }).click()
  const confirm = page.getByRole('dialog', { name: 'Suspend Account' })
  await expect(confirm.getByText(/Block sign-in/)).toBeVisible()
  await confirm.getByRole('button', { name: 'Suspend Account' }).click()
  await expect(confirm.getByRole('alert')).toBeVisible()
  await confirm.getByRole('button', { name: 'Suspend Account' }).click()
  await expect(details.getByText('Account suspended.')).toBeVisible()
  await expect(details.getByRole('button', { name: 'Reactivate Account' })).toBeEnabled()
  await expect(details.getByRole('button', { name: 'Send Password Recovery' })).toHaveCount(0)
  expect(listRequests).toBeGreaterThan(1)
  expect(detailRequests).toBeGreaterThan(1)
  await details.getByRole('button', { name: 'Reactivate Account' }).click()
  await page.getByRole('dialog', { name: 'Reactivate Account' }).getByRole('button', { name: 'Reactivate Account' }).click()
  await details.getByRole('button', { name: 'Send Password Recovery' }).click()
  await page.getByRole('dialog', { name: 'Send Password Recovery' }).getByRole('button', { name: 'Send Password Recovery' }).click()
  await expect(details.getByRole('alert')).toHaveText('The recovery request was accepted, but the email could not be sent.')
})
