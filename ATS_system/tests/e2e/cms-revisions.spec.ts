import { expect, test, type Page } from '@playwright/test'

test.skip(process.env.FOODCOM_CMS_E2E !== '1', 'Requires connected development mode.')
const timestamp = '2026-12-19T08:00:00+00:00'
const snapshot = (heading: string, image = 'old-image') => ({ schema_version: 1, locales: ['ar', 'en', 'tr', 'id'], sections: {
  'home.hero': { heading: { values: { ar: 'عنوان', en: 'Hero heading' } } },
  'home.services': { heading: { values: { ar: 'خدمات', en: heading } }, items: [{ id: 'catering', image: {
    desktop: { media_id: image, src: `/images/${image}.webp`, width: 720, height: 480, srcset: [] }, alt: { values: { ar: 'صورة', en: 'Service image' } },
  } }] },
} })
const row = (id: string, revisionNumber: number, isDraft = false, isPublished = false) => ({ id, revisionNumber, isDraft, isPublished,
  source: revisionNumber === 1 ? 'initial-import' : 'editor', createdAt: timestamp, createdBy: revisionNumber === 1 ? null : 'administrator', createdByName: revisionNumber === 1 ? null : 'CMS Administrator', change: { sectionId: 'home.services', locale: 'en' },
})
const rows = [row('r3', 3, true), { ...row('r2', 2), hasAvailableRelease: true }, row('r1', 1, false, true)]
const metadata = (id: string) => ({ id, originalFilename: `${id}.png`, category: 'home.services', mimeType: 'image/png', byteSize: 2000,
  width: 720, height: 480, sha256: 'a'.repeat(64), status: 'available', createdAt: timestamp })
async function setup(page: Page, permissions = ['cms.content.read', 'cms.revisions.read', 'cms.revisions.restore', 'cms.media.read', 'cms.media.preview'], conflict = false) {
  let version = 3, attempts = 0
  let revisions = rows.map(item => ({ ...item, deletable: item.id === 'r2' }))
  let deletion: Record<string, unknown> | null = null
  let rollback: Record<string, unknown> | null = null
  const requests: { lockVersion: number }[] = []
  const status = () => ({ contentKey: 'foodcom-site', schemaVersion: 1, lockVersion: version, draft: revisions[0], published: rows[2] })
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname
    const send = (data: unknown, code = 200) => route.fulfill({ status: code, json: { schemaVersion: 1, data } })
    if (path === '/api/dashboard/session') return send({ email: 'revision@example.com', userId: 'revision-admin', roleIds: ['super-admin'], permissions, csrfToken: 'f'.repeat(64), expiresAt: Date.now() + 600_000 })
    if (path === '/api/admin/content') return route.fulfill({ status: 204 })
    if (path === '/api/admin/cms/status') return send(status())
    if (path === '/api/admin/cms/release-storage') return send({ releaseCount: 3, storageBytes: 10_000_000,
      availableBytes: 2_000_000_000, retentionLimit: 3, activeRevisionNumber: 1, activeReleaseAvailable: true })
    if (path === '/api/admin/cms/publications/rollbacks' && request.method() === 'POST') {
      rollback = { id: 'rollback-r2', revisionId: 'r2', status: 'queued', createdAt: timestamp, completedAt: null, errorCode: null }
      return send(rollback, 202)
    }
    if (path.startsWith('/api/admin/cms/publications/rollbacks/')) {
      rollback = { ...rollback!, status: 'completed', completedAt: timestamp }
      return send(rollback)
    }
    if (path === '/api/admin/cms/revisions') {
      const pageNumber = Number(url.searchParams.get('page')), pageSize = Number(url.searchParams.get('pageSize'))
      return send({ items: revisions.slice((pageNumber - 1) * pageSize, pageNumber * pageSize), page: pageNumber, pageSize, total: revisions.length })
    }
    if (path.endsWith('/restore')) {
      requests.push(request.postDataJSON()); attempts++
      if (conflict && attempts === 1) { version = 4; return route.fulfill({ status: 409, json: { schemaVersion: 1, error: { code: 'CMS_REVISION_CONFLICT' } } }) }
      version++
      const revision = { ...row(`r${version}`, version, true), source: 'restore', deletable: false }
      revisions = [revision, ...revisions.map(item => ({ ...item, isDraft: false }))]
      return send({ status: status(), revision })
    }
    if (path.endsWith('/deletion') && request.method() === 'POST') {
      deletion = { id: 'delete-r2', revisionId: 'r2', revisionNumber: 2, status: 'queued', createdAt: timestamp,
        completedAt: null, errorCode: null, deletedPreviews: 0, deletedReleases: 0 }
      return send(deletion, 202)
    }
    if (path.startsWith('/api/admin/cms/revision-deletions/')) {
      deletion = { ...deletion!, status: 'completed', completedAt: timestamp, deletedPreviews: 2, deletedReleases: 1 }
      revisions = revisions.filter(item => item.id !== 'r2')
      return send(deletion)
    }
    if (path.startsWith('/api/admin/cms/revisions/')) {
      const id = path.split('/').at(-1), revision = revisions.find(item => item.id === id)
      return revision ? send({ ...revision, snapshot: snapshot(id === 'r3' ? 'Current service heading' : 'Historical service heading', id === 'r3' ? 'new-image' : 'old-image') })
        : route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: 'NOT_FOUND' } } })
    }
    if (path.endsWith('/preview')) return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pXcAAAAASUVORK5CYII=', 'base64') })
    if (path === '/api/admin/cms/media/source') return send({ ...metadata('source'), sourceMediaId: null, variants: ['old-image', 'new-image'].map((id, index) => ({ id, variantId: id, type: 'desktop', profile: 'services', profileVersion: 1,
      src: `/images/${id}.webp`, mimeType: 'image/webp', targetWidth: 720, width: 720, height: 480, byteSize: 1000, sha256: 'b'.repeat(64), focalPoint: { x: index ? 0.8 : 0.2, y: 0.5 }, crop: { x: index ? 0.3 : 0.1, y: 0.1, width: 0.6, height: 0.6 }, mobileSourceMediaId: index ? null : 'mobile-original' })) })
    if (path.startsWith('/api/admin/cms/media/')) { const id = path.split('/').at(-1)!; return send({ ...metadata(id), sourceMediaId: id.includes('image') ? 'source' : null, variants: [] }) }
    return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: 'NOT_FOUND' } } })
  })
  return requests
}
test('revision inspection and comparison show historical media settings with accessible previews', async ({ page }) => {
  await setup(page)
  await page.goto('/content/revisions?revision=r2&compare=r3&view=compare')
  await expect(page.getByRole('heading', { name: 'Revision history', level: 1 })).toBeVisible()
  await expect(page.getByText('CMS Administrator').first()).toBeVisible()
  await expect(page.getByText('Historical service heading', { exact: true })).toBeVisible()
  await expect(page.getByText('Current service heading', { exact: true })).toBeVisible()
  await page.locator('.cms-history-image').first().scrollIntoViewIfNeeded()
  await expect(page.getByText('0.2, 0.5', { exact: true })).toBeVisible()
  await expect(page.getByText('0.8, 0.5', { exact: true })).toBeVisible()
  await expect(page.getByText('mobile-original.png', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Preview historical image' }).first().click()
  const preview = page.locator('.cms-media-variant-dialog')
  await expect(preview.locator('img')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(preview).toHaveCount(0)
  for (const width of [1365, 390]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  }
  await page.locator('.language-switch').click()
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
test('restoration confirms the version, refreshes status, and never retries a conflict automatically', async ({ page }) => {
  const attempts = await setup(page, undefined, true)
  await page.goto('/content/revisions?revision=r2')
  await page.getByRole('button', { name: 'Restore as new draft' }).click()
  const dialog = page.getByRole('dialog', { name: 'Restore revision 2?', exact: true })
  await expect(dialog).toContainText('revision 3')
  await dialog.getByRole('button', { name: 'Confirm restoration' }).click()
  await expect(dialog.getByRole('alert')).toContainText('draft changed elsewhere')
  expect(attempts).toEqual([{ lockVersion: 3 }])
  await dialog.getByRole('button', { name: 'Reload latest draft status' }).click()
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: 'Restore as new draft' }).click()
  await page.getByRole('button', { name: 'Confirm restoration' }).click()
  await expect(page.getByText('Restored as draft revision 5.', { exact: true })).toBeVisible()
  expect(attempts).toEqual([{ lockVersion: 3 }, { lockVersion: 4 }])
  await expect(page.getByRole('heading', { name: 'Revision 5', exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Revision 5', exact: true })).toBeVisible()
})
test('history read permission is required and read-only users receive no restore controls', async ({ page }) => {
  await setup(page, ['cms.revisions.read'])
  await page.goto('/content/revisions?revision=r2')
  await expect(page.getByRole('heading', { name: 'Revision 2', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Restore as new draft' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Delete revision' })).toHaveCount(0)
  await page.unrouteAll({ behavior: 'wait' })
  await setup(page, ['cms.content.read'])
  await page.reload()
  await expect(page.getByText('Access denied', { exact: true })).toBeVisible()
})

test('revision deletion confirms irreversible removal, refreshes history, and reports generated storage cleanup', async ({ page }) => {
  await setup(page, ['cms.content.read', 'cms.revisions.read', 'cms.revisions.delete'])
  await page.goto('/content/revisions')
  const row = page.locator('.cms-history-row').filter({ hasText: 'Revision 2' })
  await row.getByRole('button', { name: 'Delete revision' }).click()
  const dialog = page.getByRole('dialog', { name: 'Permanently delete revision 2?' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('After deletion, the revision cannot be restored')
  await expect(dialog).toContainText('Shared media and original images will be kept')
  const surface = await dialog.evaluate(element => getComputedStyle(element).backgroundColor)
  expect(surface).not.toBe('rgba(0, 0, 0, 0)')
  await dialog.getByRole('button', { name: 'Permanently delete' }).click()
  await expect(page.locator('.cms-history-notice')).toContainText('Revision 2 was permanently deleted')
  await expect(page.locator('.cms-history-notice')).toContainText('Removed 2 previews and 1 website releases')
  await expect(page.locator('.cms-history-row').filter({ hasText: 'Revision 2' })).toHaveCount(0)
})

test('revision deletion confirmation supports Arabic RTL and Escape cancellation', async ({ page }) => {
  await setup(page, ['cms.content.read', 'cms.revisions.read', 'cms.revisions.delete'])
  await page.goto('/content/revisions')
  await page.locator('.language-switch').click()
  const row = page.locator('.cms-history-row').nth(1)
  await row.getByRole('button', { name: 'حذف الإصدار' }).click()
  const dialog = page.getByRole('dialog', { name: 'حذف الإصدار 2 نهائياً؟' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveCSS('direction', 'rtl')
  await expect(dialog).toContainText('لا يمكن استعادة الإصدار بعد حذفه')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})
test('release rollback confirms a human revision number and reports completion', async ({ page }) => {
  await setup(page, ['cms.content.read', 'cms.revisions.read', 'cms.releases.rollback'])
  await page.goto('/content/revisions')
  await expect(page.getByText('3 releases stored (limit 3)', { exact: false })).toBeVisible()
  const row = page.locator('.cms-history-row').filter({ hasText: 'Revision 2' })
  await row.getByRole('button', { name: 'Roll back website' }).click()
  const dialog = page.getByRole('dialog', { name: 'Activate revision 2?' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('existing website stays available')
  await dialog.getByRole('button', { name: 'Roll back website' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'selected website release is now active' })).toBeVisible()
})
test('release rollback confirmation is localized and RTL in Arabic', async ({ page }) => {
  await setup(page, ['cms.content.read', 'cms.revisions.read', 'cms.releases.rollback'])
  await page.goto('/content/revisions')
  await page.locator('.language-switch').click()
  const row = page.locator('.cms-history-row').filter({ hasText: 'النسخة 2' })
  await row.getByRole('button', { name: 'استعادة إصدار الموقع' }).click()
  const dialog = page.getByRole('dialog', { name: 'تفعيل النسخة 2؟' })
  await expect(dialog).toHaveCSS('direction', 'rtl')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})
test('history handles loading, retry errors, and an uninitialized CMS', async ({ page }) => {
  await setup(page)
  let resolve!: () => void
  const pending = new Promise<void>(done => { resolve = done })
  await page.route('**/api/admin/cms/revisions?*', async route => { await pending; return route.fulfill({ status: 503, json: { schemaVersion: 1, error: { code: 'CMS_NOT_INITIALIZED' } } }) })
  await page.goto('/content/revisions')
  await expect(page.getByRole('status').filter({ hasText: 'Loading' }).first()).toBeVisible()
  resolve()
  await expect(page.getByText('CMS content is not initialized', { exact: false })).toBeVisible()
  await page.unroute('**/api/admin/cms/revisions?*')
  let failed = true
  await page.route('**/api/admin/cms/revisions?*', route => failed ? route.fulfill({ status: 500, json: { schemaVersion: 1, error: { code: 'INTERNAL_ERROR' } } }) : route.fallback())
  await page.reload()
  await expect(page.getByText('Could not load revision history', { exact: true })).toBeVisible()
  failed = false
  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  await expect(page.locator('.cms-history-row')).toHaveCount(3)
})
