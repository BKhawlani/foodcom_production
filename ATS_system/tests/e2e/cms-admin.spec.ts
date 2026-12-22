import { mkdir } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { audit } from './axe-audit'

const enabled = process.env.FOODCOM_CMS_E2E === '1'
const baseRevision = {
  source: 'initial', createdAt: '2026-12-16T08:00:00Z', createdBy: null,
}
const status = {
  contentKey: 'foodcom-site', schemaVersion: 1, lockVersion: 1,
  draft: { ...baseRevision, id: 'revision-draft', revisionNumber: 2, isDraft: true, isPublished: false },
  published: { ...baseRevision, id: 'revision-published', revisionNumber: 1, isDraft: false, isPublished: true },
}
const sectionIds = [
  'home.hero', 'home.about', 'home.capabilities', 'home.services', 'home.why_choose_us', 'home.partners',
  'careers.hero', 'careers.editorial', 'contact.hero', 'contact.editorial', 'contact.information',
  'site.branding', 'footer.editorial',
]

test.skip(!enabled, 'Run with FOODCOM_CMS_E2E=1 and the development server in connected mode.')

async function mockBackend(page: import('@playwright/test').Page, samePublishedRevision = false) {
  const currentStatus = samePublishedRevision ? { ...status, published: { ...status.draft, isDraft: false, isPublished: true } } : status
  let preview: Record<string, unknown> | null = null
  let publication: Record<string, unknown> | null = null
  let published = false
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url())
    const { pathname } = url
    if (pathname === '/api/dashboard/session') return route.fulfill({ json: {
      schemaVersion: 1, data: {
        email: 'cms.qa@example.com', name: 'CMS QA', userId: 'cms-qa', roleIds: ['super-admin'],
        permissions: ['cms.content.read', 'cms.media.read', 'cms.revisions.read', 'cms.preview.create', 'cms.content.publish'],
        expiresAt: Date.now() + 600_000, csrfToken: 'a'.repeat(64),
      },
    } })
    if (pathname === '/api/admin/content') return route.fulfill({ status: 204 })
    if (pathname === '/api/admin/cms/status') return route.fulfill({ json: { schemaVersion: 1, data: published ? {
      ...currentStatus, published: { ...currentStatus.draft, isDraft: false, isPublished: true },
    } : currentStatus } })
    if (pathname === '/api/admin/cms/previews' && route.request().method() === 'GET') return route.fulfill({ json: { schemaVersion: 1, data: { items: preview ? [preview] : [] } } })
    if (pathname === '/api/admin/cms/previews' && route.request().method() === 'POST') {
      preview = { id: 'preview-1', revisionId: status.draft.id, status: 'ready', createdAt: '2026-12-16T08:00:00Z',
        completedAt: '2026-12-16T08:01:00Z', expiresAt: '2026-12-17T08:00:00Z', errorCode: null,
        isCurrentDraft: true, url: '/api/admin/cms/previews/preview-1/site/en/' }
      return route.fulfill({ json: { schemaVersion: 1, data: preview } })
    }
    if (pathname === '/api/admin/cms/publications' && route.request().method() === 'GET') {
      return route.fulfill({ json: { schemaVersion: 1, data: {
      items: publication ? [publication] : [], lastPublishedAt: null, publishedRevisionId: status.published.id,
      } } })
    }
    if (pathname === '/api/admin/cms/publications' && route.request().method() === 'POST') {
      publication = { id: 'publication-1', revisionId: currentStatus.draft.id, releaseId: 'release-1', status: 'published',
        createdAt: '2026-12-16T08:00:00Z', completedAt: '2026-12-16T08:01:00Z', activatedAt: '2026-12-16T08:01:00Z', errorCode: null,
        isCurrentDraft: true, isPublished: false, isCurrentBuild: true }
      publication = { ...publication, isPublished: true }
      published = true
      return route.fulfill({ json: { schemaVersion: 1, data: publication } })
    }
    if (pathname === '/api/admin/cms/sections') return route.fulfill({ json: { schemaVersion: 1, data: {
      items: sectionIds.map(id => ({ id, content: {} })), lockVersion: 1, draftRevisionId: status.draft.id,
    } } })
    if (pathname === '/api/admin/cms/sections/home.about') return route.fulfill({ json: { schemaVersion: 1, data: {
      id: 'home.about', lockVersion: 1, draftRevisionId: status.draft.id,
      content: {
        heading: { values: { ar: 'عن فودكوم', en: 'About Foodcom', tr: 'Foodcom Hakkında', id: 'Tentang Foodcom' } },
        paragraphs: [{ id: 'intro', text: { values: { ar: 'محتوى عربي', en: 'English copy', tr: 'Türkçe içerik', id: 'Konten Indonesia' } } }],
      },
    } } })
    return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: 'NOT_FOUND' } } })
  })
}

test('CMS publishing requires confirmation and queues the exact saved draft', async ({ page }) => {
  await setLanguage(page, 'en')
  await mockBackend(page)
  await page.goto('/content')
  const publish = page.getByRole('button', { name: 'Publish Changes' })
  await expect(publish).toBeVisible()
  await publish.click()
  const dialog = page.getByRole('dialog', { name: 'Confirm website publication' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Publish revision 2? The current website stays available while the new release is built and checked.')).toBeVisible()
  await expect(dialog.locator('*').filter({ hasText: /revision-draft|revision-published/ })).toHaveCount(0)
  const dialogBox = await dialog.boundingBox()
  expect(dialogBox?.x).toBeGreaterThan(400)
  const styles = await dialog.evaluate(element => ({ background: getComputedStyle(element).backgroundColor, opacity: getComputedStyle(element).opacity,
    backdrop: getComputedStyle(element, '::backdrop').backgroundColor }))
  expect(styles.background).not.toBe('rgba(0, 0, 0, 0)')
  expect(styles.opacity).toBe('1')
  expect(styles.backdrop).not.toBe('rgba(0, 0, 0, 0)')
  await dialog.getByRole('button', { name: 'Confirm publication' }).click()
  await expect(page.getByText('Published successfully')).toBeVisible()
  await expect(page.getByText('Revision 2', { exact: false }).first()).toBeVisible()
  await expect(page.getByText('Draft · Revision 2', { exact: true })).toBeVisible()
  await expect(page.getByText('Published · Revision 2', { exact: true })).toBeVisible()
  await expect(publish).toBeDisabled()
  const publishedWebsite = page.getByRole('link', { name: 'Open published website' })
  await expect(publishedWebsite).toHaveAttribute('href', 'http://localhost:4340/')
  const popupPromise = page.waitForEvent('popup')
  await publishedWebsite.click()
  const popup = await popupPromise
  await expect(popup).toHaveURL('http://localhost:4340/ar/')
  await expect(popup.locator('html')).toHaveAttribute('lang', 'ar')
  await popup.close()
})

test('CMS publication status prefers the current successful release over an older failed job', async ({ page }) => {
  await setLanguage(page, 'en')
  await mockBackend(page)
  const publishedJob = { id: 'publication-current', revisionId: status.published.id, releaseId: 'release-current', status: 'published',
    createdAt: '2026-12-16T08:02:00Z', completedAt: '2026-12-16T08:03:00Z', activatedAt: '2026-12-16T08:03:00Z',
    errorCode: null, isCurrentDraft: false, isPublished: true, isCurrentBuild: true }
  const oldFailedJob = { id: 'publication-old-failed', revisionId: 'revision-deleted-or-legacy', releaseId: null, status: 'failed',
    createdAt: '2026-12-16T08:01:00Z', completedAt: '2026-12-16T08:01:30Z', activatedAt: null,
    errorCode: 'BUILD_FAILED', isCurrentDraft: false, isPublished: false, isCurrentBuild: false }
  let initialHistory = true
  await page.route('**/api/admin/cms/publications', async route => {
    if (route.request().method() === 'POST') { initialHistory = false; return route.fallback() }
    if (route.request().method() === 'GET' && initialHistory) return route.fulfill({ json: { schemaVersion: 1, data: {
      items: [oldFailedJob, publishedJob], lastPublishedAt: publishedJob.activatedAt, publishedRevisionId: status.draft.id,
    } } })
    return route.fallback()
  })
  await page.goto('/content')
  await expect(page.getByText('Published successfully')).toBeVisible()
  await expect(page.getByText('Publication failed')).toHaveCount(0)
  const publish = page.getByRole('button', { name: 'Publish Changes' })
  await expect(publish).toBeEnabled()
  await publish.click()
  const dialog = page.getByRole('dialog', { name: 'Confirm website publication' })
  await dialog.getByRole('button', { name: 'Confirm publication' }).click()
  await expect(page.getByText('Published successfully')).toBeVisible()
  await expect(publish).toBeDisabled()
})

test('CMS code refresh can rebuild the current published revision without changing its content revision', async ({ page }) => {
  await setLanguage(page, 'en')
  await mockBackend(page, true)
  let refreshed = false
  await page.route('**/api/admin/cms/publications', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { schemaVersion: 1, data: {
      items: [{ id: refreshed ? 'publication-1' : 'publication-old-source', revisionId: status.draft.id,
        releaseId: refreshed ? 'release-1' : 'release-old', status: 'published',
        createdAt: '2026-12-16T08:00:00Z', completedAt: '2026-12-16T08:01:00Z', activatedAt: '2026-12-16T08:01:00Z',
        errorCode: null, isCurrentDraft: true, isPublished: true, isCurrentBuild: refreshed }], lastPublishedAt: null,
      publishedRevisionId: status.draft.id,
    } } })
    if (route.request().method() === 'POST') refreshed = true
    return route.fallback()
  })
  await page.goto('/content')
  const publish = page.getByRole('button', { name: 'Publish Changes' })
  await expect(publish).toBeEnabled()
  await publish.click()
  const dialog = page.getByRole('dialog', { name: 'Confirm website publication' })
  await expect(dialog.getByText(/Publish revision 2\?/)).toBeVisible()
  await dialog.getByRole('button', { name: 'Confirm publication' }).click()
  await expect(page.getByText('Published successfully')).toBeVisible()
  await expect(publish).toBeDisabled()
})

test('CMS preview polling network trace', async ({ page }) => {
  await setLanguage(page, 'en')
  await mockBackend(page)
  const requests: number[] = []
  let previewStatus: 'building' | 'ready' = 'building'
  await page.route('**/api/admin/cms/previews', async route => {
    if (route.request().method() !== 'GET') return route.fallback()
    requests.push(Date.now())
    return route.fulfill({ json: { schemaVersion: 1, data: { items: [{
      id: 'preview-terminal', revisionId: status.draft.id, status: previewStatus,
      createdAt: '2026-12-16T08:00:00Z', completedAt: '2026-12-16T08:01:00Z',
      expiresAt: '2026-12-17T08:00:00Z', errorCode: null, isCurrentDraft: true,
      url: '/api/admin/cms/previews/preview-terminal/site/en/',
    }] } } })
  })
  await page.goto('/content')
  await expect.poll(() => requests.length).toBeGreaterThan(0)
  await page.waitForTimeout(2_500)
  const beforeTerminal = requests.length
  expect(beforeTerminal).toBe(1)
  previewStatus = 'ready'
  await expect.poll(() => requests.length, { timeout: 2_000 }).toBeGreaterThan(beforeTerminal)
  const terminalCount = requests.length
  await page.waitForTimeout(3_500)
  expect(requests).toHaveLength(terminalCount)
  console.log(`PREVIEW_NETWORK_TRACE ${JSON.stringify(requests.map((time, index) => index ? time - requests[index - 1]! : 0))}`)
})

test('Website Publishing RTL layout is compact on mobile and the confirmation dialog remains centered', async ({ page }) => {
  await setLanguage(page, 'ar')
  await mockBackend(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/content')
  const section = page.getByRole('region', { name: 'نشر الموقع' })
  await expect(section).toBeVisible()
  const cards = section.locator('.cms-publishing-card')
  await expect(cards).toHaveCount(2)
  const cardRects = await cards.evaluateAll(items => items.map(item => { const rect = item.getBoundingClientRect(); return { x: rect.x, y: rect.y, width: rect.width } }))
  expect(cardRects[1]!.y).toBeGreaterThan(cardRects[0]!.y)
  expect(cardRects[0]!.width).toBeGreaterThan(300)
  await section.getByRole('button', { name: 'نشر التغييرات' }).click()
  const dialog = page.getByRole('dialog', { name: 'تأكيد نشر الموقع' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toHaveAttribute('dir', 'rtl')
  const dialogRect = await dialog.boundingBox()
  expect(Math.abs((dialogRect!.x + dialogRect!.width / 2) - 195)).toBeLessThan(2)
  await expect(dialog.getByText(/الإصدار 2/)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
})

async function setLanguage(page: import('@playwright/test').Page, language: 'ar' | 'en') {
  await page.addInitScript(value => localStorage.setItem('foodcom.language', value), language)
}

async function screenshot(page: import('@playwright/test').Page, name: string) {
  const output = '../output/playwright'
  await mkdir(output, { recursive: true })
  await page.evaluate(async () => { await document.fonts.ready })
  await page.screenshot({ path: `${output}/${name}.png`, fullPage: true, animations: 'disabled' })
}

async function viewportScreenshot(page: import('@playwright/test').Page, name: string) {
  const output = '../output/playwright'
  await mkdir(output, { recursive: true })
  await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0) })
  await page.screenshot({ path: `${output}/${name}.png`, animations: 'disabled' })
}

async function expectNoHorizontalOverflow(page: import('@playwright/test').Page, width: number) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
}

test('CMS overview and section navigation render with real-shaped data at desktop and mobile sizes', async ({ page }) => {
  await setLanguage(page, 'en')
  await mockBackend(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/content')
  await expect(page.getByRole('heading', { level: 1, name: 'Website content' })).toBeVisible()
  await expect(page.getByText('Revision 2')).toBeVisible()
  await expect(page.getByText('Unpublished changes')).toBeVisible()
  await expect(page.getByRole('link', { name: /Home/ })).toHaveAttribute('href', '/content/home')
  await expect(page.getByRole('link', { name: /Media library/ })).toHaveAttribute('href', '/content/media')
  await expect(page.getByRole('link', { name: /Revision history/ })).toHaveAttribute('href', '/content/revisions')
  await expectNoHorizontalOverflow(page, 1440)
  await audit(page, 'CMS overview desktop')
  await screenshot(page, 'foodcom-cms-overview-desktop')

  await page.getByRole('link', { name: /Home/ }).click()
  await expect(page.getByRole('navigation', { name: 'Home sections' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Hero carousel/ })).toHaveAttribute('href', '/content/home/hero')
  await expect(page.getByRole('link', { name: /Partners/ })).toHaveAttribute('href', '/content/home/partners')
  await audit(page, 'CMS Home section navigation desktop')
  await screenshot(page, 'foodcom-cms-home-sections-desktop')

  await page.getByRole('link', { name: /About Foodcom/ }).click()
  await expect(page.getByText('English copy')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Section content editor' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Save draft' })).toHaveCount(0)
  await expect(page.locator('.cms-localized-values [lang="ar"][dir="rtl"]')
    .filter({ hasText: 'محتوى عربي' })).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/content')
  await expect(page.getByRole('heading', { level: 1, name: 'Website content' })).toBeVisible()
  await expectNoHorizontalOverflow(page, 390)
  await screenshot(page, 'foodcom-cms-overview-mobile')
  await page.getByRole('link', { name: /Home/ }).click()
  await expect(page.getByRole('navigation', { name: 'Home sections' })).toBeVisible()
  await expectNoHorizontalOverflow(page, 390)
  await screenshot(page, 'foodcom-cms-home-sections-mobile')
})

test('CMS preview pins the saved draft, reports readiness, and opens the protected website in a new tab', async ({ page }) => {
  await setLanguage(page, 'en')
  await mockBackend(page)
  await page.goto('/content')
  await expect(page.getByText('Latest saved draft · Revision 2 (revision-draft)')).toBeVisible()
  await page.getByRole('button', { name: 'Create website preview' }).click()
  await expect(page.getByText('Preview ready')).toBeVisible()
  await expect(page.getByText('Pinned revision: revision-draft')).toBeVisible()
  const previewLink = page.getByRole('link', { name: 'Open preview' })
  await expect(previewLink).toHaveAttribute('href', '/api/admin/cms/previews/preview-1/site/en/')
  await expect(previewLink).toHaveAttribute('target', '_blank')
  await expect(previewLink).toHaveAttribute('rel', 'noopener noreferrer')
})

test('CMS preview controls are localized and follow Arabic RTL layout', async ({ page }) => {
  await setLanguage(page, 'ar')
  await mockBackend(page)
  await page.goto('/content')
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.getByRole('heading', { name: 'معاينة محمية للموقع' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'إنشاء معاينة للموقع' })).toBeVisible()
  await expect(page.getByText(/لن تشمل تغييرات المحرر غير المحفوظة/)).toBeVisible()
})

test('CMS follows RTL layout and displays an uninitialized backend state', async ({ page }) => {
  await setLanguage(page, 'ar')
  await mockBackend(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.route('**/api/admin/cms/status', route => route.fulfill({ status: 503,
    json: { schemaVersion: 1, error: { code: 'CMS_NOT_INITIALIZED' } },
  }))
  await page.goto('/content')
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl')
  await expect(page.getByText('لم تتم تهيئة محتوى النظام')).toBeVisible()
  await expectNoHorizontalOverflow(page, 390)
  await audit(page, 'CMS uninitialized RTL mobile')
})

test('CMS routes and navigation honor content read permission', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
  await page.route('**/api/**', route => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/api/dashboard/session') return route.fulfill({ json: { schemaVersion: 1, data: {
      email: 'viewer@example.com', userId: 'viewer', roleIds: ['viewer'], permissions: ['ats.candidates.read'],
      expiresAt: Date.now() + 600_000, csrfToken: 'b'.repeat(64),
    } } })
    return route.fulfill({ status: 404 })
  })
  await page.goto('/')
  await expect(page.getByRole('link', { name: 'Content Management' })).toHaveCount(0)
  await page.goto('/content')
  await expect(page.getByText('Access denied', { exact: true })).toBeVisible()
})

const aboutProfile = { id: 'about-01', version: 1, categories: ['home.about'], slotId: 'home.about.images.01',
  minimumResolution: { width: 564, height: 564 }, preservesTransparency: true, lossless: false, automaticCropping: false,
  variants: [{ type: 'desktop', width: 564, height: 564, format: 'webp', quality: 84, crop: true, upscaling: false },
    { type: 'mobile', width: 480, height: 480, format: 'webp', quality: 84, crop: true, upscaling: false }] }
const mediaSource = { id: 'source-about-1', originalFilename: 'about replacement.png', category: 'home.about', mimeType: 'image/png',
  byteSize: 2800, width: 800, height: 800, sha256: 'a'.repeat(64), status: 'available', createdAt: '2026-12-16T08:00:00Z' }
const mediaVariants = [
  { id: 'desktop-about-1', variantId: 'variant-link-desktop', type: 'desktop', profile: 'about-01', profileVersion: 1,
    src: 'cms-media/variants/desktop-about-1.webp', mimeType: 'image/webp', targetWidth: 564, width: 564, height: 564, byteSize: 1100, sha256: 'b'.repeat(64) },
  { id: 'mobile-about-1', variantId: 'variant-link-mobile', type: 'mobile', profile: 'about-01', profileVersion: 1,
    src: 'cms-media/variants/mobile-about-1.webp', mimeType: 'image/webp', targetWidth: 480, width: 480, height: 480, byteSize: 900, sha256: 'c'.repeat(64) },
]
const mediaPayload = (data: unknown, statusCode = 200) => ({ status: statusCode, json: { schemaVersion: 1, data } })

test('media library filters, shows authenticated previews and details responsively', async ({ page }) => {
  await setLanguage(page, 'en')
  await page.route('**/api/**', async route => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/api/dashboard/session') return route.fulfill(mediaPayload({
      email: 'cms.qa@example.com', name: 'CMS QA', userId: 'media-qa', roleIds: ['super-admin'],
      permissions: ['cms.content.read', 'cms.media.read', 'cms.media.preview', 'cms.media.upload'],
      expiresAt: Date.now() + 600_000, csrfToken: 'd'.repeat(64),
    }))
    if (pathname === '/api/admin/content') return route.fulfill({ status: 204 })
    if (pathname === '/api/admin/cms/media/profiles') return route.fulfill(mediaPayload({ items: [aboutProfile], uploadLimits: { maxBytes: 15_000_000, maxPixels: 40_000_000, maxDimension: 8192 } }))
    if (pathname === '/api/admin/cms/media' && route.request().method() === 'GET') return route.fulfill(mediaPayload({ items: [mediaSource], page: 1, pageSize: 18, total: 1 }))
    if (pathname === `/api/admin/cms/media/${mediaSource.id}`) return route.fulfill(mediaPayload({ ...mediaSource, variants: mediaVariants }))
    if (pathname === `/api/admin/cms/media/${mediaSource.id}/variants`) return route.fulfill(mediaPayload({ items: mediaVariants }))
    if (pathname === `/api/admin/cms/media/${mediaSource.id}/usage` || pathname === `/api/admin/cms/media/${mediaVariants[0]?.id}/usage` || pathname === `/api/admin/cms/media/${mediaVariants[1]?.id}/usage`) {
      return route.fulfill(mediaPayload({ items: [{ revisionId: 'revision-draft', revisionNumber: 2, fieldPath: 'home.about.images.01.image.desktop', isDraft: true, isPublished: false }] }))
    }
    if (pathname.endsWith('/preview')) return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pXcAAAAASUVORK5CYII=', 'base64') })
    return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: 'NOT_FOUND' } } })
  })
  await page.setViewportSize({ width: 1365, height: 900 })
  await page.goto('/content/media')
  await expect(page.getByRole('heading', { level: 1, name: 'Media library' })).toBeVisible()
  await expect(page.getByRole('button', { name: /about replacement\.png/ })).toBeVisible()
  await page.getByLabel('Search filenames').fill('replacement')
  await page.getByLabel('Category').selectOption('home.about')
  await page.getByLabel('Processing profile').selectOption('about-01')
  await expect(page.getByRole('button', { name: /about replacement\.png/ })).toBeVisible()
  await viewportScreenshot(page, 'foodcom-cms-media-library-desktop')
  await page.setViewportSize({ width: 390, height: 844 })
  await expectNoHorizontalOverflow(page, 390)
  await viewportScreenshot(page, 'foodcom-cms-media-library-mobile')
  await page.setViewportSize({ width: 1365, height: 900 })
  await page.getByRole('button', { name: /about replacement\.png/ }).click()
  await expect(page.getByRole('dialog', { name: 'Image details' })).toBeVisible()
  await expect(page.getByText('Published revision', { exact: false })).toHaveCount(0)
  await expect(page.getByText('Draft revision 2')).toBeVisible()
  await expect(page.getByText('61% smaller than the source')).toBeVisible()
  await viewportScreenshot(page, 'foodcom-cms-media-details-desktop')
  await page.setViewportSize({ width: 390, height: 844 })
  await expectNoHorizontalOverflow(page, 390)
  await viewportScreenshot(page, 'foodcom-cms-media-details-mobile')
  for (const [index, kind] of ['Desktop', 'Mobile'].entries()) {
    await page.locator('.cms-media-variant').nth(index).getByRole('button', { name: 'Preview variant' }).click()
    const preview = page.getByRole('dialog', { name: `Preview variant · ${kind}`, exact: true })
    await expect(preview).toBeVisible()
    await expect(preview.locator('img')).toBeVisible()
    await expect(preview.getByRole('status')).toHaveCount(0)
    expect(await preview.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
    await expect(preview).toContainText('image/webp')
    await page.keyboard.press('Escape')
    await expect(preview).toHaveCount(0)
    await expect(page.getByRole('dialog', { name: 'Image details', exact: true })).toBeVisible()
  }
  let previewUnavailable = true
  await page.route('**/variants/desktop-about-1/preview', route => {
    if (previewUnavailable) return route.fulfill({ status: 404 })
    return route.fallback()
  })
  await page.locator('.cms-media-variant').first().getByRole('button', { name: 'Preview variant' }).click()
  const failedPreview = page.locator('.cms-media-variant-dialog')
  await expect(failedPreview.getByText('Preview unavailable', { exact: true })).toBeVisible()
  previewUnavailable = false
  await failedPreview.getByRole('button', { name: /Retry|Try again/i }).click()
  await expect(failedPreview.locator('img')).toBeVisible()
  await expect(failedPreview.getByRole('status')).toHaveCount(0)
  await page.keyboard.press('Escape')
})

test('media upload uses multipart backend contract and displays processing result', async ({ page }) => {
  await setLanguage(page, 'en')
  let uploadContentType = ''
  let uploadAttempts = 0
  await page.route('**/api/**', async route => {
    const request = route.request(); const pathname = new URL(request.url()).pathname
    if (pathname === '/api/dashboard/session') return route.fulfill(mediaPayload({
      email: 'cms.qa@example.com', name: 'CMS QA', userId: 'media-upload', roleIds: ['super-admin'],
      permissions: ['cms.content.read', 'cms.media.read', 'cms.media.preview', 'cms.media.upload'],
      expiresAt: Date.now() + 600_000, csrfToken: 'e'.repeat(64),
    }))
    if (pathname === '/api/admin/content') return route.fulfill({ status: 204 })
    if (pathname === '/api/admin/cms/media/profiles') return route.fulfill(mediaPayload({ items: [aboutProfile], uploadLimits: { maxBytes: 15_000_000, maxPixels: 40_000_000, maxDimension: 8192 } }))
    if (pathname === '/api/admin/cms/media' && request.method() === 'GET') return route.fulfill(mediaPayload({ items: [], page: 1, pageSize: 18, total: 0 }))
    if (pathname === '/api/admin/cms/media' && request.method() === 'POST') {
      uploadContentType = request.headers()['content-type'] ?? ''
      uploadAttempts += 1
      if (uploadAttempts === 1) return route.fulfill({ status: 413, json: { schemaVersion: 1, error: { code: 'CMS_MEDIA_UPLOAD_TOO_LARGE' } } })
      return route.fulfill(mediaPayload({ media: mediaSource, profile: aboutProfile.id, profileVersion: 1, deduplicated: false,
        warnings: ['low_resolution'], variants: mediaVariants.map(({ profile, profileVersion, ...item }) => item) }, 201))
    }
    return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: 'NOT_FOUND' } } })
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/content/media')
  await page.getByRole('button', { name: 'Upload image' }).click()
  await expect(page.getByRole('dialog', { name: 'Upload and process image' })).toBeVisible()
  await viewportScreenshot(page, 'foodcom-cms-media-upload-desktop')
  await page.setViewportSize({ width: 390, height: 844 })
  await expectNoHorizontalOverflow(page, 390)
  await viewportScreenshot(page, 'foodcom-cms-media-upload-mobile')
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.locator('input[type=file]').setInputFiles({ name: 'replacement.png', mimeType: 'image/png', buffer: Buffer.from('test image') })
  await expect(page.getByAltText('Selected image preview')).toBeVisible()
  await page.getByRole('button', { name: 'Upload and process image', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('server upload limit')
  await expect(page.getByText('replacement.png')).toBeVisible()
  await page.getByRole('button', { name: 'Upload and process image', exact: true }).click()
  await expect(page.getByText('Image processed')).toBeVisible()
  await expect(page.getByText('2 variants are available.')).toBeVisible()
  expect(uploadContentType).toMatch(/^multipart\/form-data; boundary=/)
  await audit(page, 'CMS image upload dialog')
})

test('legacy media without stored dimensions renders metadata without null text', async ({ page }) => {
  await setLanguage(page, 'en')
  const legacy = { id: 'media-fc1d73d71e383213b28b163317be25ec8a0d39e446cb64fe43c4c4e37159dc5c',
    originalFilename: 'about-03-mobile.webp', category: 'home.about', mimeType: 'image/webp', byteSize: 255986,
    width: null, height: null, sha256: '9'.repeat(64), status: 'available', createdAt: '2026-12-17T08:54:22.591767+00:00' }
  await page.route('**/api/**', async route => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/api/dashboard/session') return route.fulfill(mediaPayload({ email: 'media-reader@example.com',
      name: 'Media Reader', userId: 'legacy-media-reader', roleIds: ['super-admin'],
      permissions: ['cms.content.read', 'cms.media.read', 'cms.media.preview'], expiresAt: Date.now() + 600_000, csrfToken: 'f'.repeat(64) }))
    if (pathname === '/api/admin/content') return route.fulfill({ status: 204 })
    if (pathname === '/api/admin/cms/media/profiles') return route.fulfill(mediaPayload({ items: [aboutProfile],
      uploadLimits: { maxBytes: 15_000_000, maxPixels: 40_000_000, maxDimension: 8192 } }))
    if (pathname === '/api/admin/cms/media') return route.fulfill(mediaPayload({ items: [legacy], page: 1, pageSize: 18, total: 50 }))
    if (pathname.endsWith('/preview')) return route.fulfill({ status: 200, contentType: 'image/webp', body: Buffer.from('not-a-real-image') })
    return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: 'NOT_FOUND' } } })
  })
  await page.goto('/content/media')
  const card = page.getByRole('button', { name: /about-03-mobile\.webp/ })
  await expect(card).toBeVisible()
  await expect(card).toContainText('Dimensions unavailable')
  await expect(card).not.toContainText('null')
})

test('media browsing respects preview and upload permissions independently', async ({ page }) => {
  await setLanguage(page, 'en')
  await page.route('**/api/**', async route => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/api/dashboard/session') return route.fulfill(mediaPayload({ email: 'reader@example.com', name: 'Media Reader', userId: 'media-reader',
      roleIds: ['super-admin'], permissions: ['cms.content.read', 'cms.media.read'], expiresAt: Date.now() + 600_000, csrfToken: 'a'.repeat(64) }))
    if (pathname === '/api/admin/content') return route.fulfill({ status: 204 })
    if (pathname === '/api/admin/cms/media/profiles') return route.fulfill(mediaPayload({ items: [aboutProfile], uploadLimits: { maxBytes: 15_000_000, maxPixels: 40_000_000, maxDimension: 8192 } }))
    if (pathname === '/api/admin/cms/media' && route.request().method() === 'GET') return route.fulfill(mediaPayload({ items: [mediaSource], page: 1, pageSize: 18, total: 1 }))
    if (pathname === `/api/admin/cms/media/${mediaSource.id}/variants`) return route.fulfill(mediaPayload({ items: mediaVariants }))
    return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: 'NOT_FOUND' } } })
  })
  await page.goto('/content/media')
  await expect(page.getByRole('button', { name: 'Upload image' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /about replacement\.png/ })).toBeVisible()
  await expect(page.locator('.cms-media-card img')).toHaveCount(0)
  await expect(page.locator('.cms-media-card')).toContainText('Preview access is not granted.')
})

test('section replacement stays local until one versioned draft save with unsaved text', async ({ page }) => {
  await setLanguage(page, 'en')
  const originalAlt = { values: { ar: 'صورة الأصل', en: 'Current about image', tr: 'Mevcut görsel', id: 'Gambar lama' } }
  let content: Record<string, any> = {
    eyebrow: { values: { ar: 'عن الشركة', en: 'About', tr: 'Hakkında', id: 'Tentang' } },
    heading: { values: { ar: 'Foodcom', en: 'About Foodcom', tr: 'Foodcom Hakkında', id: 'Tentang Foodcom' } },
    paragraphs: [], images: [{ id: '01', image: { desktop: { media_id: 'old-media', src: 'legacy/about.webp', width: 564, height: 564, srcset: [] }, alt: originalAlt } }],
  }
  let currentStatus = structuredClone(status)
  let putBody: Record<string, any> | null = null
  const sectionMutations: string[] = []
  page.on('request', request => { const url = new URL(request.url()); if (url.pathname.includes('/api/admin/cms/sections/')) sectionMutations.push(`${request.method()} ${url.pathname}`) })
  await page.route('**/api/**', async route => {
    const request = route.request(); const pathname = new URL(request.url()).pathname
    if (pathname === '/api/dashboard/session') return route.fulfill(mediaPayload({
      email: 'editor@example.com', name: 'CMS Editor', userId: 'media-editor', roleIds: ['super-admin'],
      permissions: ['cms.content.read', 'cms.drafts.edit', 'cms.media.read', 'cms.media.preview', 'cms.media.upload'],
      expiresAt: Date.now() + 600_000, csrfToken: 'f'.repeat(64),
    }))
    if (pathname === '/api/admin/content') return route.fulfill({ status: 204 })
    if (pathname === '/api/admin/cms/media/profiles') return route.fulfill(mediaPayload({ items: [aboutProfile], uploadLimits: { maxBytes: 15_000_000, maxPixels: 40_000_000, maxDimension: 8192 } }))
    if (pathname === '/api/admin/cms/media' && request.method() === 'GET') return route.fulfill(mediaPayload({ items: [mediaSource], page: 1, pageSize: 24, total: 1 }))
    if (pathname === `/api/admin/cms/media/${mediaSource.id}`) return route.fulfill(mediaPayload({ ...mediaSource, variants: mediaVariants }))
    if (pathname.endsWith('/preview')) return route.fulfill({ status: 200, contentType: 'image/png', body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pXcAAAAASUVORK5CYII=', 'base64') })
    if (pathname === '/api/admin/cms/sections/home.about' && request.method() === 'GET') return route.fulfill(mediaPayload({ id: 'home.about', lockVersion: currentStatus.lockVersion, draftRevisionId: currentStatus.draft.id, content }))
    if (pathname === '/api/admin/cms/sections/home.about' && request.method() === 'PUT') {
      putBody = request.postDataJSON() as Record<string, any>
      content = putBody.content
      currentStatus = { ...currentStatus, lockVersion: currentStatus.lockVersion + 1,
        draft: { ...currentStatus.draft, id: 'draft-image-replacement', revisionNumber: 3 } }
      return route.fulfill(mediaPayload({ changed: true, status: currentStatus, section: content }))
    }
    if (pathname === '/api/admin/cms/status') return route.fulfill(mediaPayload(currentStatus))
    return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: 'NOT_FOUND' } } })
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/content/home/about')
  await page.getByLabel(/Heading/).first().fill('About Foodcom revised')
  await page.getByRole('button', { name: 'Replace image' }).click()
  await expect(page.getByRole('dialog', { name: 'Choose an image' })).toBeVisible()
  const pickerRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/admin/cms/media')
  await page.getByLabel('Search filenames').fill('about')
  const pickerUrl = new URL((await pickerRequest).url())
  expect(pickerUrl.searchParams.has('profile')).toBe(false)
  expect(pickerUrl.searchParams.has('category')).toBe(false)
  await page.getByRole('button', { name: 'Upload for this slot' }).click()
  const uploadDialog = page.getByRole('dialog', { name: 'Upload and process image' })
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 })
    const action = uploadDialog.getByRole('button', { name: 'Upload and process image', exact: true })
    await expect(action).toBeVisible()
    const bounds = await action.boundingBox()
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(844)
  }
  await uploadDialog.getByRole('button', { name: 'Cancel' }).click()
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.getByRole('button', { name: /about replacement\.png/ }).click()
  await page.getByRole('button', { name: 'Use this image' }).click()
  await expect(page.locator('.cms-editor-media-slot')).toHaveAttribute('data-media-id', 'desktop-about-1')
  await expect(page.getByText('Unsaved changes')).toBeVisible()
  await expect(page.locator('.cms-editor-field').filter({ hasText: 'Heading' }).locator('input').first()).toHaveValue('About Foodcom revised')
  await viewportScreenshot(page, 'foodcom-cms-section-image-replacement-desktop')
  expect(putBody).toBeNull()
  await page.getByRole('button', { name: 'Save draft' }).click()
  expect(sectionMutations, sectionMutations.join(', ')).toContain('PUT /api/admin/cms/sections/home.about')
  await expect(page.getByText('Draft saved.')).toBeVisible()
  expect(putBody).toMatchObject({ lockVersion: 1, content: { heading: { values: { en: 'About Foodcom revised' } }, images: [{
    id: '01', image: { desktop: { media_id: 'desktop-about-1' }, mobile: { media_id: 'mobile-about-1' }, alt: originalAlt },
  }] } })
  expect(currentStatus.published.id).toBe(status.published.id)
  await page.setViewportSize({ width: 390, height: 844 })
  await expectNoHorizontalOverflow(page, 390)
  await viewportScreenshot(page, 'foodcom-cms-section-image-replacement-mobile')
})

test('CMS draft editor switches locales without losing edits, preserves image references, and saves localized changes', async ({ page }) => {
  await setLanguage(page, 'en')
  let currentStatus = structuredClone(status)
  let content = {
    eyebrow: { values: { ar: 'تعريف', en: 'Intro', tr: 'Giriş', id: 'Pengantar' } },
    heading: { values: { ar: 'عن فودكوم', en: 'About Foodcom', tr: 'Foodcom Hakkında', id: 'Tentang Foodcom' } },
    paragraphs: [{ id: 'intro', text: { values: { ar: 'نص عربي', en: 'English paragraph', tr: 'Türkçe paragraf', id: 'Paragraf Indonesia' } } }],
    images: [{ id: 'about-1', image: { desktop: { src: '/images/about.webp', media_id: 'media-1' }, alt: { values: { ar: 'صورة', en: 'About image', tr: 'Görsel', id: 'Gambar' } } } }],
  }
  const mutations: Array<{ method: string; url: string; body: Record<string, unknown> }> = []
  await page.route('**/api/**', async route => {
    const request = route.request()
    const { pathname } = new URL(request.url())
    if (pathname === '/api/dashboard/session') return route.fulfill({ json: { schemaVersion: 1, data: {
      email: 'editor@example.com', name: 'CMS Editor', userId: 'cms-editor', roleIds: ['super-admin'],
      permissions: ['cms.content.read', 'cms.drafts.edit'], expiresAt: Date.now() + 600_000, csrfToken: 'c'.repeat(64),
    } } })
    if (pathname === '/api/admin/content') return route.fulfill({ status: 204 })
    if (pathname === '/api/admin/cms/sections/home.about' && request.method() === 'GET') return route.fulfill({ json: { schemaVersion: 1, data: {
      id: 'home.about', lockVersion: currentStatus.lockVersion, draftRevisionId: currentStatus.draft.id, content,
    } } })
    if (pathname.startsWith('/api/admin/cms/sections/home.about/locales/') && request.method() === 'PATCH') {
      const body = request.postDataJSON() as { lockVersion: number; content: Record<string, unknown> }
      mutations.push({ method: request.method(), url: pathname, body })
      const locale = pathname.split('/').at(-1)!
      const headingPatch = body.content.heading
      if (typeof headingPatch === 'string') content.heading.values[locale as 'ar' | 'en' | 'tr' | 'id'] = headingPatch
      currentStatus = { ...currentStatus, lockVersion: currentStatus.lockVersion + 1,
        draft: { ...currentStatus.draft, id: `draft-${currentStatus.lockVersion + 1}`, revisionNumber: currentStatus.draft.revisionNumber + 1 } }
      return route.fulfill({ json: { schemaVersion: 1, data: { changed: true, status: currentStatus,
        section: content, revision: { id: currentStatus.draft.id, revisionNumber: currentStatus.draft.revisionNumber } } } })
    }
    if (pathname === '/api/admin/cms/status') return route.fulfill({ json: { schemaVersion: 1, data: currentStatus } })
    if (pathname === '/api/admin/cms/sections') return route.fulfill({ json: { schemaVersion: 1, data: {
      items: sectionIds.map(id => ({ id, content: {} })), lockVersion: currentStatus.lockVersion, draftRevisionId: currentStatus.draft.id,
    } } })
    return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: 'NOT_FOUND' } } })
  })
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto('/content/home/about')
  await expect(page.getByLabel('Heading', { exact: false })).toBeVisible()
  await expect(page.locator('.cms-editor-locale')).toHaveAttribute('lang', 'en')
  await expect(page.locator('.cms-editor-locale')).toHaveAttribute('dir', 'ltr')
  await page.getByLabel('Website language').selectOption('ar')
  await expect(page.locator('.cms-editor-locale')).toHaveAttribute('lang', 'ar')
  await expect(page.locator('.cms-editor-locale')).toHaveAttribute('dir', 'rtl')
  await page.getByLabel('Website language').selectOption('en')
  const heading = page.locator('.cms-editor-field').filter({ hasText: 'Heading' }).locator('input').first()
  await heading.fill('About Foodcom edited')
  await expect(page.getByText('Unsaved changes')).toBeVisible()
  await page.getByLabel('Website language').selectOption('tr')
  const turkishHeading = page.locator('.cms-editor-field').filter({ hasText: 'Heading' }).locator('input').first()
  await expect(turkishHeading).toHaveValue('Foodcom Hakkında')
  await turkishHeading.fill('Foodcom Hakkında düzenlendi')
  await expect(page.getByText('Unsaved changes')).toBeVisible()
  await page.getByLabel('Website language').selectOption('en')
  await expect(heading).toHaveValue('About Foodcom edited')
  await expect(page.getByRole('button', { name: 'Replace image' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Save draft' }).click()
  await expect.poll(() => mutations.length).toBe(2)
  expect(mutations.map(item => item.url)).toEqual([
    '/api/admin/cms/sections/home.about/locales/en', '/api/admin/cms/sections/home.about/locales/tr',
  ])
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible()
  expect(mutations[0]?.body).toMatchObject({ lockVersion: 1, content: { heading: 'About Foodcom edited' } })
  expect(mutations[1]?.body).toMatchObject({ lockVersion: 2, content: { heading: 'Foodcom Hakkında düzenlendi' } })
  expect(mutations[0]?.body.content).not.toHaveProperty('images')
  await audit(page, 'CMS section editor desktop')
  await viewportScreenshot(page, 'foodcom-cms-section-editor-desktop')
  await page.setViewportSize({ width: 390, height: 844 })
  await expectNoHorizontalOverflow(page, 390)
  await viewportScreenshot(page, 'foodcom-cms-section-editor-mobile')
})
