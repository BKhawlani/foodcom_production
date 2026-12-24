import { expect, test } from '@playwright/test'

const translated = { ar: 'نموذج التقديم', en: 'Application form', tr: 'Başvuru formu', id: 'Formulir lamaran' }
const field = {
  id: 'full_name', key: 'full_name', type: 'short_text', label: { ar: 'الاسم الكامل', en: 'Full name', tr: 'Ad soyad', id: 'Nama lengkap' },
  placeholder: { ar: '', en: '', tr: '', id: '' }, helpText: { ar: '', en: '', tr: '', id: '' }, required: true, enabled: true,
  order: 1, validation: { minLength: 3, maxLength: 150 }, options: [], mapping: 'candidate.name', protected: true,
}
const draft = {
  id: 'candidate_application', title: translated,
  sections: [{ id: 'personal', title: translated, description: { ar: '', en: '', tr: '', id: '' }, enabled: true, order: 1, fields: [field] }],
}

test('application form editor preserves language edits, previews, saves, and publishes with confirmation', async ({ page }) => {
  let currentDraft = structuredClone(draft)
  let lockVersion = 1
  let published: { id: string; version: number; publishedAt: string; publishedBy: string; publishedByName: string } | null = null
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'ar'))
  await page.route('**/api/**', async route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === '/api/dashboard/session') return route.fulfill({ json: { schemaVersion: 1, data: {
      email: 'form-admin@example.com', name: 'Form Admin', userId: 'form-admin', roleIds: ['super-admin'],
      permissions: ['application_form.read', 'application_form.edit', 'application_form.publish'], expiresAt: Date.now() + 600_000,
      csrfToken: 'a'.repeat(64),
    } } })
    if (pathname === '/api/admin/application-form' && route.request().method() === 'GET') return route.fulfill({ json: { schemaVersion: 1, data: {
      id: 'form-1', formKey: 'candidate_application', draft: currentDraft, lockVersion, updatedAt: '2026-12-23T10:00:00Z',
      updatedBy: null, published,
    } } })
    if (pathname === '/api/admin/application-form/versions') return route.fulfill({ json: { schemaVersion: 1, data: { items: published ? [published] : [] } } })
    if (pathname === '/api/admin/application-form/draft' && route.request().method() === 'PUT') {
      const request = route.request().postDataJSON() as { lockVersion: number; configuration: typeof currentDraft }
      expect(request.lockVersion).toBe(lockVersion)
      currentDraft = request.configuration; lockVersion += 1
      return route.fulfill({ json: { schemaVersion: 1, data: { saved: true, lockVersion } } })
    }
    if (pathname === '/api/admin/application-form/validate') return route.fulfill({ json: { schemaVersion: 1, data: { valid: true, errors: [] } } })
    if (pathname === '/api/admin/application-form/publish') {
      published = { id: 'form-version-1', version: 1, publishedAt: new Date().toISOString(), publishedBy: 'form-admin', publishedByName: 'Form Admin' }
      return route.fulfill({ json: { schemaVersion: 1, data: { ...published } } })
    }
    return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: 'NOT_FOUND', requestId: 'test' } } })
  })

  await page.goto('/application-form')
  await expect(page.getByRole('heading', { name: 'إدارة نموذج التقديم' })).toBeVisible()
  await expect(page.getByText('الاسم الكامل')).toBeVisible()
  await page.getByRole('button', { name: 'معاينة' }).click()
  await expect(page.getByRole('heading', { name: 'نموذج التقديم' }).last()).toBeVisible()
  await page.getByLabel('لغة المحتوى').selectOption('en')
  await expect(page.getByRole('heading', { name: 'Application form' }).last()).toBeVisible()
  await expect(page.getByText('Full name').first()).toBeVisible()
  await page.locator('.application-form-editor > .field input').fill('Foodcom employment form')
  await page.getByRole('button', { name: 'حفظ المسودة' }).click()
  await expect(page.getByText('تم حفظ المسودة.')).toBeVisible()
  await page.getByRole('button', { name: /Full name/ }).click()
  await page.getByRole('button', { name: 'تغيير اللغة English' }).click()
  await expect(page.getByRole('heading', { name: 'Application form management' })).toBeVisible()
  await expect(page.getByText('This field is required by ATS intake and cannot be disabled or removed.')).toBeVisible()
  await page.getByRole('button', { name: 'Publish form' }).click()
  const dialog = page.getByRole('dialog', { name: 'Publish form' })
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('button', { name: 'Publish form' })).toBeFocused()
  await page.getByRole('button', { name: 'Publish form' }).click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Confirm publication' }).click()
  await expect(page.getByText('Form version 1 published.')).toBeVisible()
  await expect(page.getByText('Published version 1').first()).toBeVisible()
  await expect(page.getByText('Published by Form Admin')).toBeVisible()
})
