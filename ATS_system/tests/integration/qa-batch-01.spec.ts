import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { audit } from '../e2e/axe-audit'

const forbidden = { schemaVersion: 1, error: { code: 'FORBIDDEN' } }
const envelope = (data: unknown) => ({ schemaVersion: 1, data })
const grants = ['admin.users.read', 'admin.users.create', 'admin.roles.manage']

async function locale(page: Page, language: 'ar' | 'en') {
  await page.addInitScript(value => localStorage.setItem('foodcom.language', value), language)
}

async function api(page: Page, roles: string[], contentStatus = 204) {
  const changes = { creates: 0, resets: 0, contentChecks: 0 }
  await page.route('**/api/**', route => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/api/dashboard/session') {
      return roles.length ? route.fulfill({ json: envelope({
        email: 'qa@example.com', name: 'QA Account', userId: 'qa-account',
        roleIds: roles, permissions: grants, expiresAt: Date.now() + 600_000, csrfToken: 'a'.repeat(64),
      }) }) : route.fulfill({ status: 401 })
    }
    if (pathname === '/api/admin/content') {
      changes.contentChecks += 1
      return contentStatus === 204 ? route.fulfill({ status: 204 }) : route.fulfill({ status: contentStatus, json: forbidden })
    }
    if (pathname === '/api/admin/users' && route.request().method() === 'POST') {
      changes.creates += 1
      expect(route.request().postDataJSON().password).toHaveLength(8)
      return route.fulfill({ status: 201, json: envelope({
        id: 'created', name: 'QA New Account', email: 'new@example.com', active: true, roleIds: [],
        permissions: [], deletedAt: null, lastLoginAt: null,
      }) })
    }
    if (pathname === '/api/account/reset-password') {
      changes.resets += 1
      expect(route.request().postDataJSON().password).toHaveLength(8)
      return route.fulfill({ status: 204 })
    }
    if (pathname === '/api/admin/permissions') {
      const catalog = ['candidates', 'applications', 'jobs', 'resumes', 'ai', 'reports'].flatMap(group =>
        ['read', 'update', 'view', 'download'].map(action => ({ id: `ats.${group}.${action}`, description: '' })))
      return route.fulfill({ json: envelope(catalog) })
    }
    if (pathname === '/api/admin/role-options') return route.fulfill({ json: envelope([]) })
    return route.fulfill({ json: envelope({ items: [], page: 1, pageSize: 25, total: 0 }) })
  })
  return changes
}

async function centered(dialog: Locator, width: number, height: number) {
  const box = await dialog.boundingBox()
  expect(box).not.toBeNull()
  expect(Math.abs(box!.x + box!.width / 2 - width / 2)).toBeLessThan(2)
  expect(Math.abs(box!.y + box!.height / 2 - height / 2)).toBeLessThan(2)
  expect(box!.width).toBeLessThan(width)
  expect(box!.height).toBeLessThan(height)
}

for (const language of ['ar', 'en'] as const) {
  test(`login branding and password toggle at four mobile widths in ${language}`, async ({ page }) => {
    await locale(page, language)
    await api(page, [])
    await page.goto('/login')
    await expect(page.locator('html')).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr')
    const logo = page.getByRole('img', { name: 'FOODCOM' })
    await expect(logo).toBeVisible()
    await expect.poll(() => logo.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(432)
    const icon = page.locator('link[rel="icon"]')
    await expect(icon).toHaveAttribute('href', '/brand/favicon.png?v=107fb4c0')
    expect((await page.request.get('/brand/favicon.png?v=107fb4c0')).ok()).toBe(true)

    const input = page.locator('input[name="password"]')
    const toggle = page.locator('.password-toggle')
    await input.fill('QA-Long-Password-حروف-123456789000')
    for (const width of [320, 375, 390, 430]) {
      await page.setViewportSize({ width, height: 800 })
      const masked = await input.boundingBox()
      for (const type of ['password', 'text']) {
        await expect(input).toHaveAttribute('type', type)
        expect(await input.boundingBox()).toEqual(masked)
        const dimensions = await input.evaluate(field => {
          const inputBox = field.getBoundingClientRect()
          const buttonBox = field.parentElement!.querySelector('button')!.getBoundingClientRect()
          const padding = getComputedStyle(field)
          const textLeft = inputBox.left + Number.parseFloat(padding.paddingLeft)
          const textRight = inputBox.right - Number.parseFloat(padding.paddingRight)
          return {
            separation: Math.max(textLeft - buttonBox.right, buttonBox.left - textRight),
            width: buttonBox.width, height: buttonBox.height,
            pageWidth: document.documentElement.scrollWidth,
          }
        })
        expect(dimensions.separation).toBeGreaterThanOrEqual(4)
        expect(dimensions.width).toBeGreaterThanOrEqual(44)
        expect(dimensions.height).toBeGreaterThanOrEqual(44)
        expect(dimensions.pageWidth).toBeLessThanOrEqual(width)
        await toggle.click()
      }
    }
    await audit(page, `login ${language}`)
  })
}

test('CMS is shown to Super Admin and verified on navigation', async ({ page }) => {
  const changes = await api(page, ['super-admin'])
  await locale(page, 'ar')
  await page.goto('/')
  await page.getByRole('link', { name: 'فتح إدارة المحتوى' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'إدارة المحتوى' })).toBeVisible()
  await expect(page.locator('.topbar-context .foodcom-logo')).toHaveCount(0)
  await expect.poll(() => changes.contentChecks).toBeGreaterThan(0)
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', '/brand/favicon.png?v=107fb4c0')
})

test('CMS denies normal, custom, and stale Super Admin sessions', async ({ page, context }) => {
  for (const role of ['viewer', 'hr-manager', 'recruiter', 'interviewer', 'custom-admin', 'super-admin']) {
    const tab = await context.newPage()
    await locale(tab, 'en')
    const changes = await api(tab, [role], 403)
    await tab.goto('/')
    await expect(tab.getByRole('link', { name: 'Open Content Management' })).toHaveCount(role === 'super-admin' ? 1 : 0)
    await tab.goto('/content')
    await expect(tab.getByText('Access denied', { exact: true })).toBeVisible()
    if (role === 'super-admin') expect(changes.contentChecks).toBeGreaterThan(0)
    else expect(changes.contentChecks).toBe(0)
    await tab.close()
  }
  await api(page, [])
  await page.goto('/content')
  await expect(page).toHaveURL(/\/login$/)
})

test('user dialogs center, protect edits, restore focus, and validate new passwords', async ({ page }) => {
  await locale(page, 'en')
  const changes = await api(page, ['super-admin'])
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/admin/users')
  const create = page.getByRole('button', { name: 'Create user', exact: true })
  await create.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Create user' })
  await centered(dialog, 1280, 800)
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(dialog.locator('input[name="name"]')).toBeFocused()
  await expect.poll(() => page.locator('html').evaluate(root => getComputedStyle(root).overflow)).toBe('hidden')
  await audit(page, 'create user modal')
  await dialog.locator('input[name="name"]').fill('QA New Account')
  await page.keyboard.press('Escape')
  const discard = page.getByRole('dialog', { name: 'Discard changes' })
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: 'Keep editing' }).click()
  await expect(dialog.locator('input[name="name"]')).toHaveValue('QA New Account')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await discard.getByRole('button', { name: 'Discard changes' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(create).toBeFocused()

  await page.setViewportSize({ width: 390, height: 680 })
  await create.click()
  await centered(dialog, 390, 680)
  await dialog.locator('input[name="name"]').fill('QA New Account')
  await dialog.locator('input[name="email"]').fill('new@example.com')
  const password = dialog.locator('input[name="password"]')
  await password.fill('Test123')
  await expect(password).toHaveJSProperty('minLength', 8)
  await expect(password).toHaveJSProperty('maxLength', 256)
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  expect(changes.creates).toBe(0)
  await expect(password).toBeFocused()
  await password.fill('Test1234')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(dialog).toHaveCount(0)
  expect(changes.creates).toBe(1)
})

test('RTL role modal centers with a scrollable form and reachable actions', async ({ page }) => {
  await locale(page, 'ar')
  await api(page, ['super-admin'])
  await page.setViewportSize({ width: 390, height: 500 })
  await page.goto('/admin/roles')
  const create = page.getByRole('button', { name: 'إنشاء دور مخصص' })
  await create.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('fieldset').first()).toBeVisible()
  await centered(dialog, 390, 500)
  expect(await dialog.locator('.modal-content').evaluate(body => body.scrollHeight > body.clientHeight)).toBe(true)
  await expect(dialog.getByRole('button', { name: 'حفظ التغييرات' })).toBeInViewport()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(create).toBeFocused()
})

test('reset form rejects seven characters and submits eight', async ({ page }) => {
  await locale(page, 'en')
  const changes = await api(page, [])
  await page.goto('/reset-password')
  await page.locator('input[name="token"]').fill('a'.repeat(64))
  const password = page.locator('input[name="password"]')
  const save = page.getByRole('button', { name: 'Save changes' })
  await password.fill('Test123')
  await save.click()
  expect(changes.resets).toBe(0)
  await expect(password).toBeFocused()
  await password.fill('Test1234')
  await save.click()
  await expect(page.getByText('Changes saved.')).toBeVisible()
  expect(changes.resets).toBe(1)
})
