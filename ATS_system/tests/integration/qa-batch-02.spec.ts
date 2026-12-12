import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { audit } from '../e2e/axe-audit'

const roles = [
  { id: 'viewer', name: 'Viewer' },
  { id: 'custom-z', name: 'Training Coordinator' },
  { id: 'recruiter', name: 'Recruiter' },
  { id: 'custom-a', name: 'Branch Reviewer' },
  { id: 'super-admin', name: 'Super Admin' },
  { id: 'interviewer', name: 'Interviewer' },
  { id: 'hr-manager', name: 'HR Manager' },
]
const expectedNames = ['Super Admin', 'HR Manager', 'Recruiter', 'Interviewer', 'Viewer', 'Branch Reviewer', 'Training Coordinator']
const grants = ['admin.roles.manage', 'ats.reports.read', 'ats.candidates.read', 'ats.candidates.update',
  'ats.applications.read', 'ats.applications.update']
const at = '2026-12-10T09:00:00Z'
const submitted = { name: 'QA Applicant', email: null, phone: null, nationality: null, country: null, city: null }
const application = { id: 'qa-application', candidate_id: 'qa-applicant', status: 'RECEIVED', notes: 'QA application note' }

async function fixture(page: Page, language: 'ar' | 'en', admin = true) {
  await page.addInitScript(value => {
    localStorage.setItem('foodcom.language', value)
    localStorage.setItem('foodcom.sidebar', 'expanded')
  }, language)
  let notes = application.notes
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    const path = url.pathname
    if (path === '/api/admin/content') {
      return admin ? route.fulfill({ status: 204 }) : route.fulfill({ status: 403 })
    }
    if (path === '/api/v1/applications/qa-application' && route.request().method() === 'PATCH') {
      notes = route.request().postDataJSON().notes
    }
    const data: Record<string, unknown> = {
      '/api/dashboard/session': { email: 'qa@example.com', name: 'QA Account', expiresAt: Date.now() + 120_000,
        csrfToken: 'a'.repeat(64), userId: 'qa-account', roleIds: admin ? ['super-admin', 'custom-a'] : ['viewer', 'custom-z'],
        permissions: admin ? grants : ['ats.candidates.read', 'ats.applications.read'] },
      '/api/admin/role-options': url.searchParams.get('assignedOnly') === 'true'
        ? roles.filter(role => ['viewer', 'custom-z'].includes(role.id)) : roles,
      '/api/dashboard/integration': { database: 'connected', storage: 'private-filesystem', aiProcessing: 'off' },
      '/api/dashboard/candidates/qa-applicant': {
        candidate: { id: 'qa-applicant', language, submitted }, totalApplications: 1,
        applications: [{ id: 'qa-application', candidateId: 'qa-applicant', submittedAt: at,
          preferredField: null, status: 'received', resume: null }],
        selectedApplicationId: 'qa-application', latestApplicationId: 'qa-application', extraction: null, analysis: null, navigation: null,
      },
      '/api/v1/applications/qa-application': { ...application, notes },
      '/api/v1/applications/qa-application/history': Array.from({ length: 10 }, (_, index) => ({
        id: `event-${index}`, actor_id: null, action: 'application.updated', old_status: null, new_status: null, created_at: at,
      })),
      '/api/v1/candidates/qa-applicant': { id: 'qa-applicant', ...submitted },
    }
    if (!(path in data)) return route.fulfill({ status: 404 })
    return route.fulfill({ json: { schemaVersion: 1, data: data[path] } })
  })
}

async function assertCentered(dialog: Locator, width: number, height: number) {
  const box = await dialog.boundingBox()
  expect(box).not.toBeNull()
  expect(Math.abs(box!.x + box!.width / 2 - width / 2)).toBeLessThan(2)
  expect(Math.abs(box!.y + box!.height / 2 - height / 2)).toBeLessThan(2)
  expect(box!.width).toBeLessThan(width)
  expect(box!.height).toBeLessThan(height)
}

async function assertBrand(brand: Locator, icon: boolean) {
  await expect(brand).toHaveText('')
  const visible = brand.locator(icon ? '.sidebar-brand-icon' : '.foodcom-logo')
  await expect(visible).toBeVisible()
  await expect(brand.locator(icon ? '.foodcom-logo' : '.sidebar-brand-icon')).toBeHidden()
  await expect(visible).toHaveAttribute('src', icon ? '/brand/favicon.png' : '/brand/foodcom-lockup.webp')
  await expect.poll(() => visible.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  const area = await brand.boundingBox()
  const image = await visible.boundingBox()
  expect(Math.abs(area!.x + area!.width / 2 - image!.x - image!.width / 2)).toBeLessThan(2)
  expect(image!.width).toBeLessThan(area!.width)
}

for (const language of ['en', 'ar'] as const) {
  const rtl = language === 'ar'
  test(`Settings role order, system spacing, and sidebar branding in ${language}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await fixture(page, language)
    await page.goto('/settings')
    await expect(page.locator('html')).toHaveAttribute('dir', rtl ? 'rtl' : 'ltr')
    const roleList = page.locator('.settings-role-list')
    await expect(roleList.locator('bdi')).toHaveText(expectedNames)
    await expect(roleList.locator('[data-assigned="true"]')).toHaveText([rtl ? 'معيّن' : 'Assigned', rtl ? 'معيّن' : 'Assigned'])
    await expect(roleList.locator('[data-assigned="false"]')).toHaveCount(5)
    await expect(page.getByRole('link', { name: rtl ? 'إدارة الأدوار' : 'Manage roles' })).toHaveAttribute('href', '/admin/roles')
    await expect(page.locator('main')).not.toContainText(/experimental|synthetic|تجريبية/i)
    const work = page.locator('section[aria-labelledby="settings-workspace-title"]')
    const system = page.locator('section[aria-labelledby="settings-system-title"]')
    await page.locator('.settings-permissions summary').click()
    async function checkGap() {
      const preferences = await work.boundingBox()
      const info = await system.boundingBox()
      expect(info!.y - preferences!.y - preferences!.height).toBeCloseTo(16, 0)
    }
    await checkGap()
    await audit(page, `Settings ${language}`)

    const desktop = page.locator('#desktop-sidebar .sidebar-brand')
    await assertBrand(desktop, false)
    const height = (await desktop.boundingBox())!.height
    await page.getByRole('button', { name: rtl ? 'طي الشريط الجانبي' : 'Collapse sidebar' }).click()
    await assertBrand(desktop, true)
    expect((await desktop.boundingBox())!.height).toBe(height)
    await page.getByRole('button', { name: rtl ? 'توسيع الشريط الجانبي' : 'Expand sidebar' }).click()
    await assertBrand(desktop, false)
    await page.setViewportSize({ width: 390, height: 760 })
    await checkGap()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
    await page.getByRole('button', { name: rtl ? 'فتح قائمة التنقّل' : 'Open navigation' }).click()
    await assertBrand(page.locator('#mobile-navigation .sidebar-brand'), false)
  })

  test(`applicant details and corrections open as accessible dialogs in ${language}`, async ({ page }) => {
    const [width, height] = rtl ? [390, 600] : [1280, 850]
    await page.setViewportSize({ width, height })
    await fixture(page, language)
    await page.goto('/candidates/qa-applicant')
    const details = page.getByRole('button', { name: rtl ? 'تفاصيل الطلب' : 'Application details' })
    await details.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: rtl ? 'تفاصيل الطلب' : 'Application details' })
    await expect(dialog.locator('textarea')).toHaveValue(application.notes)
    await assertCentered(dialog, width, height)
    if (rtl) expect(await dialog.locator('.modal-content').evaluate(panel => panel.scrollHeight > panel.clientHeight)).toBe(true)
    await dialog.locator('textarea').fill('QA updated note')
    await dialog.getByRole('button', { name: rtl ? 'حفظ التغييرات' : 'Save changes' }).click()
    await expect(page.getByRole('status').filter({ hasText: rtl ? 'تم حفظ التغييرات.' : 'Changes saved.' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(details).toBeFocused()
    const correct = page.getByRole('button', { name: rtl ? 'تصحيح بيانات المتقدم' : 'Correct candidate details' })
    await correct.click()
    const correction = page.getByRole('dialog', { name: rtl ? 'تصحيح بيانات المتقدم' : 'Correct candidate details' })
    await expect(correction.locator('[name="name"]')).toHaveValue(submitted.name)
    await assertCentered(correction, width, height)
    await page.keyboard.press('Escape')
    await expect(correct).toBeFocused()
  })
}

test('Content Management status is visible only inside the Super Admin module', async ({ page, context }) => {
  await fixture(page, 'ar')
  await page.goto('/')
  const card = page.locator('.portal-module').filter({ hasText: 'إدارة المحتوى' })
  await expect(card.getByText('قيد التطوير')).toBeVisible()
  await card.getByRole('link').click()
  await expect(page.locator('main').getByText('قيد التطوير')).toBeVisible()

  const viewer = await context.newPage()
  await fixture(viewer, 'en', false)
  await viewer.goto('/settings')
  await expect(viewer.locator('.settings-role-list bdi')).toHaveText([...expectedNames.slice(0, 5), 'Training Coordinator'])
  await expect(viewer.getByRole('link', { name: 'Manage roles' })).toHaveCount(0)
  await viewer.goto('/')
  await expect(viewer.getByText('Under Development')).toHaveCount(0)
  await viewer.goto('/content')
  await expect(viewer.getByText('Access denied', { exact: true })).toBeVisible()
  await viewer.close()
})
