import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import type { APIRequestContext, Page } from '@playwright/test'

const origin = process.env.FOODCOM_ATS_URL ?? 'http://localhost:4317'
const adminEmail = process.env.FOODCOM_E2E_EMAIL
const adminPassword = process.env.FOODCOM_E2E_PASSWORD

async function login(request: APIRequestContext, email: string, password: string) {
  const response = await request.post('/api/dashboard/session', {
    headers: { Origin: origin }, data: { email, password, remember: false },
  })
  expect(response.status()).toBe(201)
  return (await response.json()).data
}

function authorized(csrf: string) {
  return { Origin: origin, 'X-CSRF-Token': csrf }
}

async function language(page: Page, value: 'en' | 'ar') {
  await page.addInitScript(locale => localStorage.setItem('foodcom.language', locale), value)
}

test('portal home and module switcher expose only available modules', async ({ page }) => {
  await language(page, 'ar')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/api/dashboard/session', route => route.fulfill({ json: { schemaVersion: 1, data: {
    email: 'viewer@example.com', expiresAt: Date.now() + 120_000, csrfToken: 'a'.repeat(64),
    permissions: ['ats.jobs.read'], roleIds: ['viewer'],
  } } }))
  await page.route('**/api/v1/jobs', route => route.fulfill({ json: { schemaVersion: 1, data: [] } }))
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.getByRole('heading', { name: 'نظام التوظيف', exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'الإدارة', exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: 'فتح نظام التوظيف', exact: true }).click()
  await expect(page).toHaveURL(/\/jobs$/)
  await page.getByRole('button', { name: 'فتح قائمة التنقّل', exact: true }).click()
  await page.getByRole('button', { name: 'التبديل بين الوحدات', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'الإدارة', exact: true })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'الرئيسية', exact: true }).click()
  await expect(page).toHaveURL(origin + '/')
  await page.goto('/ats/users')
  await expect(page.getByText('الوصول مرفوض', { exact: true })).toBeVisible()
})

test('ATS managers can edit and revoke access, and shared account linking requires general read access', async ({ page, browser }) => {
  test.skip(!adminEmail || !adminPassword, 'A disposable local Super Admin was not supplied')
  expect(['localhost', '127.0.0.1']).toContain(new URL(origin).hostname)
  const owner = await login(page.request, adminEmail!, adminPassword!)
  const ownerHeaders = authorized(owner.csrfToken)
  const password = 'Synthetic-' + randomUUID()
  const suffix = randomUUID().slice(0, 8)
  const managerEmail = `ats-manager-${suffix}@example.com`
  const accountEmail = `ats-onboard-${suffix}@example.com`
  const created = await page.request.post('/api/v1/ats-users', { headers: ownerHeaders, data: {
    name: 'Synthetic ATS Manager ' + suffix, email: managerEmail, password, roleIds: ['hr-manager'],
  } })
  expect(created.status()).toBe(201)
  const managerId = (await created.json()).data.id
  const managerPage = await browser.newPage({ baseURL: origin })
  const account = await browser.newContext({ baseURL: origin })
  let targetId: string | undefined
  let auditRoleId: string | undefined
  let existingId: string | undefined
  try {
    await language(page, 'en')
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'FOODCOM Admin Portal' })).toBeVisible()
    await page.getByRole('link', { name: 'Open Administration', exact: true }).click()
    await expect(page).toHaveURL(/\/admin\/users$/)
    await expect(page.getByRole('link', { name: 'ATS Users', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: 'Switch module' }).click()
    await page.getByRole('menuitem', { name: 'ATS', exact: true }).click()
    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.getByRole('link', { name: 'ATS Users', exact: true })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Roles and permissions', exact: true })).toHaveCount(0)

    const session = await login(managerPage.request, managerEmail, password)
    const headers = authorized(session.csrfToken)
    await language(managerPage, 'en')
    await managerPage.goto('/')
    await expect(managerPage.getByRole('link', { name: 'Open ATS', exact: true })).toBeVisible()
    await expect(managerPage.getByRole('link', { name: 'Open Administration', exact: true })).toHaveCount(0)
    const existing = await page.request.post('/api/admin/users', { headers: ownerHeaders, data: {
      name: 'Synthetic Unassigned ' + suffix, email: `ats-existing-${suffix}@example.com`, password, roleIds: [],
    } })
    expect(existing.status()).toBe(201)
    const shared = (await existing.json()).data
    existingId = shared.id
    const lookup = await managerPage.request.get('/api/v1/ats-users?q=' + encodeURIComponent(shared.email))
    expect((await lookup.json()).data.items).toEqual([])
    const existingPath = '/api/v1/ats-users/' + existingId
    expect((await managerPage.request.patch(existingPath, { headers, data: { name: 'Unauthorized change' } })).status()).toBe(404)
    expect((await managerPage.request.post('/api/v1/ats-users/link', { headers, data: { email: shared.email, roleId: 'viewer' } })).status()).toBe(403)

    await managerPage.goto('/ats/users')
    await expect(managerPage.getByRole('button', { name: 'Link existing account' })).toHaveCount(0)
    await expect(managerPage.getByRole('button', { name: 'Create user', exact: true })).toHaveCount(0)

    await page.goto('/ats/users')
    await page.getByRole('button', { name: 'Link existing account' }).click()
    const ownerDialog = page.getByRole('dialog')
    await ownerDialog.locator('[name=email]').fill(shared.email)
    await ownerDialog.getByRole('radio', { name: 'Viewer', exact: true }).check()
    const enrolled = page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/ats-users/link')
    await ownerDialog.getByRole('button', { name: 'Save changes' }).click()
    expect((await enrolled).status()).toBe(204)
    await expect(ownerDialog).not.toBeVisible()
    await expect(page.getByText(shared.email, { exact: true })).toBeVisible()

    await page.getByRole('button', { name: 'Create user', exact: true }).click()
    await ownerDialog.locator('[name=name]').fill('Synthetic ATS User ' + suffix)
    await ownerDialog.locator('[name=email]').fill(accountEmail)
    await ownerDialog.locator('[name=password]').fill(password)
    await ownerDialog.getByRole('checkbox', { name: 'Viewer', exact: true }).check()
    await expect(ownerDialog.getByRole('checkbox', { name: 'Super Admin', exact: true })).toHaveCount(0)
    const onboarded = page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/v1/ats-users')
    await ownerDialog.getByRole('button', { name: 'Save changes' }).click()
    const result = await onboarded
    expect(result.status()).toBe(201)
    targetId = (await result.json()).data.id
    const path = '/api/v1/ats-users/' + targetId
    await expect(ownerDialog).not.toBeVisible()
    await managerPage.getByRole('searchbox', { name: 'Search users' }).fill(accountEmail)

    const dialog = managerPage.getByRole('dialog')
    const actions = managerPage.getByRole('button', { name: /Actions for Synthetic ATS User/ })
    await actions.click()
    await managerPage.getByRole('menuitem', { name: 'Edit', exact: true }).click()
    await dialog.locator('[name=name]').fill('Synthetic ATS User edited ' + suffix)
    await dialog.getByRole('button', { name: 'Save changes' }).click()
    await expect(dialog).not.toBeVisible()
    await expect(managerPage.getByText('Synthetic ATS User edited ' + suffix, { exact: true })).toBeVisible()
    await actions.click()
    await expect(managerPage.getByRole('menuitem', { name: 'Reset password', exact: true })).toHaveCount(0)
    await managerPage.getByRole('menuitem', { name: 'Manage role assignments' }).click()
    const recruiter = dialog.locator('.admin-actions').filter({ hasText: 'Recruiter' })
    await recruiter.getByRole('button', { name: 'Assign role', exact: true }).click()
    const confirmation = managerPage.getByRole('dialog', { name: 'Assign role' })
    await confirmation.getByRole('button', { name: 'Assign role', exact: true }).click()
    await expect(recruiter.getByRole('button', { name: 'Remove role', exact: true })).toBeVisible()
    await managerPage.keyboard.press('Escape')

    expect((await managerPage.request.put(path + '/roles/super-admin', { headers })).status()).toBe(403)
    expect((await managerPage.request.post('/api/admin/users/' + targetId + '/reset-password', { headers })).status()).toBe(403)
    expect((await managerPage.request.get('/api/admin/users')).status()).toBe(403)

    const extraRole = await page.request.post('/api/admin/roles', { headers: ownerHeaders, data: {
      name: 'Synthetic Portal Audit ' + suffix, permissionIds: ['admin.audit.read', 'ats.jobs.read'],
    } })
    expect(extraRole.status()).toBe(201)
    auditRoleId = (await extraRole.json()).data.id
    expect((await page.request.put(`/api/admin/users/${targetId}/roles/${auditRoleId}`, { headers: ownerHeaders })).status()).toBe(204)
    expect((await managerPage.request.put(path + '/roles/' + auditRoleId, { headers })).status()).toBe(403)
    expect((await managerPage.request.patch(path, { headers, data: { email: 'unapproved@example.com' } })).status()).toBe(403)

    await login(account.request, accountEmail, password)
    expect((await account.request.get('/api/dashboard/overview')).status()).toBe(200)
    const sharedPortal = await account.newPage()
    await language(sharedPortal, 'en')
    await sharedPortal.goto('/')
    await expect(sharedPortal.getByRole('link', { name: 'Open ATS', exact: true })).toBeVisible()
    await actions.click()
    await managerPage.getByRole('menuitem', { name: 'Revoke ATS access', exact: true }).click()
    await managerPage.getByRole('dialog').getByRole('button', { name: 'Revoke ATS access', exact: true }).click()
    await expect(managerPage.getByText('No access', { exact: true })).toBeVisible()
    expect((await account.request.get('/api/dashboard/overview')).status()).toBe(401)
    await sharedPortal.reload()
    await expect(sharedPortal).toHaveURL(/\/login$/)
    const signedInAgain = await login(account.request, accountEmail, password)
    expect(signedInAgain).toMatchObject({
      roleIds: expect.arrayContaining(['viewer', 'recruiter', auditRoleId]), permissions: ['admin.audit.read'],
    })
    expect((await account.request.get('/api/admin/audit-logs')).status()).toBe(200)
    await sharedPortal.goto('/')
    await expect(sharedPortal.getByRole('link', { name: 'Open Administration', exact: true })).toBeVisible()
    await expect(sharedPortal.getByRole('link', { name: 'Open ATS', exact: true })).toHaveCount(0)
    expect((await managerPage.request.put(path + '/access', { headers, data: { enabled: true } })).status()).toBe(200)
    expect((await account.request.get('/api/dashboard/overview')).status()).toBe(401)
    await login(account.request, accountEmail, password)
    expect((await account.request.get('/api/dashboard/overview')).status()).toBe(200)
  } finally {
    await account.close()
    await managerPage.close()
    try {
      if (targetId) expect((await page.request.delete('/api/admin/users/' + targetId, { headers: ownerHeaders })).status()).toBe(200)
      if (auditRoleId) expect((await page.request.delete('/api/admin/test-roles/' + auditRoleId, { headers: ownerHeaders })).status()).toBe(204)
    } finally {
      if (existingId) expect((await page.request.delete('/api/admin/users/' + existingId, { headers: ownerHeaders })).status()).toBe(200)
      expect((await page.request.delete('/api/admin/users/' + managerId, { headers: ownerHeaders })).status()).toBe(200)
    }
  }
})
