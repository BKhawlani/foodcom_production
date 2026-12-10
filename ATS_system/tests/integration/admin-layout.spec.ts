import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { audit as checkAccessibility } from '../e2e/axe-audit'

const date = '2026-12-10T12:00:00Z'
const grants = ['ats.reports.read', 'ats.jobs.read', 'admin.users.read', 'admin.users.create', 'admin.users.update',
  'admin.users.disable', 'admin.roles.manage', 'admin.audit.read', 'admin.sessions.manage']
const roles = [
  ['super-admin', 'Super Admin'], ['hr-manager', 'HR Manager'], ['recruiter', 'Recruiter'], ['interviewer', 'Interviewer'], ['viewer', 'Viewer'],
].map(([id, name]) => ({ id, name, system: true, permissionIds: id === 'super-admin' ? grants : ['ats.jobs.read'],
  created_at: date, updated_at: date }))
const users = [
  { id: 'fixture-admin', name: 'Synthetic Admin', email: 'fixture-admin@example.com', roleIds: ['super-admin'], permissions: grants, active: true },
  { id: 'fixture-viewer', name: 'متقدم تجريبي', email: 'fixture-viewer@example.com', roleIds: ['viewer'], permissions: ['ats.jobs.read'], active: true },
].map(item => ({ ...item, deletedAt: null, lastLoginAt: date }))
const audit = [{ id: 'fixture-event', actor_id: 'fixture-admin', action: 'admin.role_assigned', entity_type: 'user',
  entity_id: 'fixture-viewer', request_id: 'fixture-request', details: { roleId: 'viewer' }, created_at: date }]

async function mockAdmin(page: Page, language: 'en' | 'ar', permissions = grants) {
  await page.addInitScript(locale => localStorage.setItem('foodcom.language', locale), language)
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname
    const list = (items: unknown[]) => ({ items, page: 1, pageSize: 25, total: items.length })
    const data: Record<string, unknown> = {
      '/api/dashboard/session': { email: 'fixture-admin@example.com', expiresAt: Date.now() + 300_000,
        csrfToken: 'a'.repeat(64), permissions, userId: 'fixture-admin', name: 'Synthetic Admin', roleIds: ['super-admin'] },
      '/api/admin/users': list(users), '/api/admin/role-options': roles.map(({ id, name }) => ({ id, name })),
      '/api/admin/roles': list(roles), '/api/admin/permissions': grants.map(id => ({ id, description: id })),
      '/api/admin/audit-logs': list(audit),
    }
    if (path.startsWith('/api/admin/users/')) data[path] = users.find(user => path.endsWith('/' + user.id))
    if (!(path in data)) return route.fulfill({ status: 403, json: { schemaVersion: 1, error: { code: 'FORBIDDEN' } } })
    return route.fulfill({ json: { schemaVersion: 1, data: data[path] } })
  })
}

for (const language of ['en', 'ar'] as const) {
  test(`administration layout and keyboard at desktop, tablet and mobile in ${language}`, async ({ page }) => {
    await mockAdmin(page, language)
    const screens = [
      { path: 'users', label: language === 'en' ? 'Users' : 'المستخدمون' },
      { path: 'roles', label: language === 'en' ? 'Roles and permissions' : 'الأدوار والصلاحيات' },
      { path: 'audit', label: language === 'en' ? 'Audit logs' : 'سجلات التدقيق' },
    ]
    for (const [width, height] of [[1440, 900], [900, 900], [390, 844]] as const) {
      await page.setViewportSize({ width, height })
      for (const screen of screens) {
        await page.goto(`/admin/${screen.path}`)
        await expect(page.getByRole('heading', { name: screen.label, level: 1 })).toBeVisible()
        await expect(page.locator('html')).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr')
        await expect(page.getByRole('table')).toBeVisible()
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
        if (width !== 900) await checkAccessibility(page, `${screen.path} ${language} ${width}`)
        await page.screenshot({ path: `output/playwright/v2-${screen.path}-${language}-${width}.png`, fullPage: true })
      }
    }
    await page.goto('/admin/users')
    const create = page.getByRole('button', { name: language === 'en' ? 'Create user' : 'إنشاء مستخدم', exact: true })
    await create.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).not.toBeVisible()
    await expect(create).toBeFocused()
  })
}
test('authenticated account without admin grants has no admin navigation and sees Access Denied', async ({ page }) => {
  await mockAdmin(page, 'en', ['ats.jobs.read'])
  await page.goto('/admin/users')
  await expect(page.getByText('Access denied', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Users', exact: true })).toHaveCount(0)
})
