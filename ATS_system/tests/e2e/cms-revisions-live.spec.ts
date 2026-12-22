import { expect, test } from '@playwright/test'
import { audit } from './axe-audit'

test.skip(process.env.FOODCOM_CMS_REVISIONS_LIVE !== '1', 'Requires the isolated recruitment_test fixture API.')

test('live revision history compares exact image settings and restores safely with conflicts and unsaved edits', async ({ page, context }) => {
  test.setTimeout(180_000)
  page.setDefaultTimeout(15_000)
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
  await page.goto('/login')
  const origin = new URL(page.url()).origin
  const login = await page.request.post('/api/dashboard/session', { headers: { Origin: origin }, data: { email: process.env.CMS_VERIFY_EMAIL, password: process.env.CMS_VERIFY_PASSWORD, remember: false } })
  expect(login.status()).toBe(201)
  const headers = { Origin: origin, 'X-CSRF-Token': (await login.json()).data.csrfToken }
  const content = async () => (await (await page.request.get('/api/admin/cms')).json()).data
  const initial = await content()
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 1600; canvas.height = 1200
    const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#eeb230'; ctx.fillRect(0, 0, 900, 1200); ctx.fillStyle = '#153f69'; ctx.fillRect(900, 0, 700, 1200)
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  const bytes = Buffer.from(png, 'base64')
  const uploadResponse = await page.request.post('/api/admin/cms/media', { headers, multipart: {
    file: { name: 'revision-original.png', mimeType: 'image/png', buffer: bytes }, mobile_image: { name: 'revision-mobile.png', mimeType: 'image/png', buffer: bytes },
    category: 'home.services', profile: 'services', focal_x: '0.2', focal_y: '0.4', mobile_focal_x: '0.7', mobile_focal_y: '0.6', crop: JSON.stringify({ x: 0.1, y: 0.1, width: 0.6, height: 0.6 }),
  } })
  expect(uploadResponse.status()).toBe(201)
  const first = (await uploadResponse.json()).data
  const sourceId = first.media.id
  function imageReference(variants: any[], kind: string) {
    const chosen = variants.filter(item => item.type === kind).sort((a, b) => b.width - a.width)[0]
    return { media_id: chosen.id, src: chosen.src, width: chosen.width, height: chosen.height, srcset: [] }
  }
  const historicalSection = structuredClone(initial.draftContent.sections['home.services'])
  historicalSection.heading.values.en = 'Historical service heading'
  historicalSection.heading.values.tr = 'Geçmiş hizmetler'
  delete historicalSection.intro.values.tr
  historicalSection.items[0].image.desktop = imageReference(first.variants, 'desktop')
  historicalSection.items[0].image.mobile = imageReference(first.variants, 'mobile')
  const historicalSave = await page.request.put('/api/admin/cms/sections/home.services', { headers, data: { lockVersion: initial.lockVersion, content: historicalSection } })
  expect(historicalSave.status()).toBe(200)
  const historicalResult = (await historicalSave.json()).data
  const target = historicalResult.revision ?? historicalResult.status.draft
  const targetDetail = (await (await page.request.get(`/api/admin/cms/revisions/${target.id}`)).json()).data
  const secondResponse = await page.request.post(`/api/admin/cms/media/${sourceId}/variants/regenerate`, { headers, data: { profile: 'services', focalX: 0.8, focalY: 0.5,
    crop: { x: 0.3, y: 0.1, width: 0.6, height: 0.6 }, mobileSourceMediaId: null, mobileCrop: null } })
  expect(secondResponse.status()).toBe(200)
  const second = (await secondResponse.json()).data
  const currentSection = structuredClone(historicalSection)
  currentSection.heading.values.en = 'Current service heading'; currentSection.intro.values.tr = 'Yeni açıklama'
  currentSection.items[0].image.desktop = imageReference(second.variants, 'desktop')
  currentSection.items[0].image.mobile = imageReference(second.variants, 'mobile')
  let current = await content()
  expect((await page.request.put('/api/admin/cms/sections/home.services', { headers, data: { lockVersion: current.lockVersion, content: currentSection } })).status()).toBe(200)
  for (let index = 0; index < 9; index++) {
    current = await content()
    expect((await page.request.patch('/api/admin/cms/sections/home.about/locales/en', { headers, data: { lockVersion: current.lockVersion, content: { heading: `History pagination edit ${index}` } } })).status()).toBe(200)
  }
  const before = await content()
  const historyTotal = (await (await page.request.get('/api/admin/cms/revisions?page=1&pageSize=5')).json()).data.total
  await page.goto('/content/revisions')
  await page.getByLabel('Revisions per page').selectOption('5')
  await expect(page.locator('.cms-history-row')).toHaveCount(5)
  await expect(page.locator('.cms-history-row').first()).toContainText('Isolated Phase 4D verification')
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(page.locator('.cms-history-row')).toHaveCount(5)
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(page.locator('.cms-history-row')).toHaveCount(Math.min(5, historyTotal - 10))
  const targetRow = page.locator('.cms-history-row').filter({ has: page.getByText(`Revision ${target.revisionNumber}`, { exact: true }) })
  await targetRow.getByRole('button', { name: 'Inspect', exact: true }).click()
  await page.getByRole('combobox', { name: 'Section', exact: true }).selectOption('home.services')
  await page.getByRole('combobox', { name: 'Content language', exact: true }).selectOption('tr')
  await expect(page.getByText('Geçmiş hizmetler', { exact: true })).toBeVisible()
  await expect(page.getByText('Inherited from Arabic', { exact: true }).first()).toBeVisible()
  await page.getByRole('combobox', { name: 'Content language', exact: true }).selectOption('all')
  await page.getByRole('button', { name: 'Compare', exact: true }).click()
  await page.getByRole('combobox', { name: 'Comparison revision', exact: true }).selectOption(before.draft.id)
  await page.getByRole('combobox', { name: 'Section', exact: true }).selectOption('home.services')
  await expect(page.getByText('Historical service heading', { exact: true })).toBeVisible()
  await expect(page.getByText('Current service heading', { exact: true })).toBeVisible()
  await page.locator('.cms-history-image').first().scrollIntoViewIfNeeded()
  await expect(page.getByText('0.2, 0.4', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('0.8, 0.5', { exact: true }).first()).toBeVisible()
  const sourceDetail = (await (await page.request.get(`/api/admin/cms/media/${sourceId}`)).json()).data
  const mobileId = sourceDetail.variants.find((variant: any) => variant.id === first.variants[0].id).mobileSourceMediaId
  const mobileFilename = (await (await page.request.get(`/api/admin/cms/media/${mobileId}`)).json()).data.originalFilename
  await expect(page.locator('.cms-history-image-settings').filter({ hasText: mobileFilename }).first()).toBeVisible()
  const previewResponse = page.waitForResponse(response => response.url().includes('/variants/') && response.url().endsWith('/preview'))
  await page.getByRole('button', { name: 'Preview historical image', exact: true }).first().click()
  expect((await previewResponse).status()).toBe(200)
  const preview = page.locator('.cms-media-variant-dialog')
  await expect(preview.locator('img')).toBeVisible()
  expect(await preview.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
  await page.keyboard.press('Escape')
  for (const language of ['en', 'ar']) {
    if (language === 'ar') await page.locator('.language-switch').click()
    for (const width of [1365, 390]) {
      await page.setViewportSize({ width, height: 900 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.screenshot({ path: `../output/playwright/cms-revisions-${language}-${width}.png`, fullPage: true })
      await page.locator('.cms-history-detail-heading').scrollIntoViewIfNeeded()
      await page.screenshot({ path: `../output/playwright/cms-revisions-comparison-${language}-${width}.png` })
    }
  }
  await page.locator('.language-switch').click()
  await audit(page, 'Revision comparison mobile')
  await page.getByRole('button', { name: 'Restore as new draft', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: `Restore revision ${target.revisionNumber}?`, exact: true })
  await expect(dialog).toContainText('Published content stays unchanged')
  const concurrent = await page.request.patch('/api/admin/cms/sections/home.about/locales/en', { headers, data: { lockVersion: before.lockVersion, content: { heading: 'Concurrent edit while confirming restoration' } } })
  expect(concurrent.status()).toBe(200)
  await dialog.getByRole('button', { name: 'Confirm restoration', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('draft changed elsewhere')
  expect((await content()).draft.id).toBe((await concurrent.json()).data.status.draft.id)
  await dialog.getByRole('button', { name: 'Reload latest draft status', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await page.getByRole('button', { name: 'Restore as new draft', exact: true }).click()
  const restoredResponse = page.waitForResponse(response => response.url().endsWith('/restore') && response.request().method() === 'POST')
  await page.getByRole('button', { name: 'Confirm restoration', exact: true }).click()
  const restored = (await (await restoredResponse).json()).data
  await expect(page.getByText(`Restored as draft revision ${restored.revision.revisionNumber}.`, { exact: true })).toBeVisible()
  await expect(page).toHaveURL(new RegExp(`revision=${restored.revision.id}`))
  await page.reload()
  await expect(page.getByRole('heading', { name: `Revision ${restored.revision.revisionNumber}`, exact: true })).toBeVisible()
  const after = await content()
  expect(after.draftContent).toEqual(targetDetail.snapshot)
  expect(after.published).toEqual(before.published)
  expect(after.publishedContent).toEqual(before.publishedContent)
  expect(after.draft.id).not.toBe(target.id)
  expect((await (await page.request.get(`/api/admin/cms/revisions/${target.id}`)).json()).data.snapshot).toEqual(targetDetail.snapshot)
  for (const variant of [...first.variants, ...second.variants]) expect((await page.request.get(`/api/admin/cms/media/${sourceId}/variants/${variant.id}/preview`)).status()).toBe(200)
  expect(await (await page.request.get(`/api/admin/cms/media/${sourceId}/preview`)).body()).toEqual(bytes)
  // Another tab restores while a section has unsaved input: refresh metadata without discarding it.
  const editor = await context.newPage()
  await editor.goto('/content/home/services')
  const heading = editor.getByLabel(/Heading/).first()
  await expect(heading).toHaveValue('Historical service heading')
  await heading.fill('Unsaved editor input')
  const navigation = editor.getByRole('link', { name: 'Content Management', exact: true }).first()
  await navigation.click()
  await expect(editor.getByRole('alertdialog')).toBeVisible()
  await editor.getByRole('button', { name: 'Keep editing', exact: true }).click()
  await expect(heading).toHaveValue('Unsaved editor input')
  await page.goto(`/content/revisions?revision=${target.id}`)
  await page.getByRole('button', { name: 'Restore as new draft', exact: true }).click()
  await page.getByRole('button', { name: 'Confirm restoration', exact: true }).click()
  await expect(page.getByText('Restored as draft revision', { exact: false })).toBeVisible()
  await expect(editor.getByText('The draft was restored in another tab.', { exact: false })).toBeVisible()
  await expect(heading).toHaveValue('Unsaved editor input')
  await editor.getByRole('button', { name: 'Save draft', exact: true }).click()
  await expect(editor.getByRole('alert')).toContainText('draft')
  await expect(heading).toHaveValue('Unsaved editor input')
  await editor.close()
})

test('live backend read-only revision permissions and the existing portal access gate are enforced', async ({ page, browser }) => {
  await page.goto('/login')
  const origin = new URL(page.url()).origin
  const login = await page.request.post('/api/dashboard/session', { headers: { Origin: origin }, data: { email: process.env.CMS_VERIFY_EMAIL, password: process.env.CMS_VERIFY_PASSWORD, remember: false } })
  expect(login.status()).toBe(201)
  const headers = { Origin: origin, 'X-CSRF-Token': (await login.json()).data.csrfToken }
  const stamp = Date.now()
  const role = await page.request.post('/api/admin/roles', { headers, data: { name: `Revision reader ${stamp}`, permissionIds: ['cms.revisions.read'] } })
  expect(role.status()).toBe(201)
  const email = `revision-reader-${stamp}@example.com`, password = 'Isolated-revision-reader-2026!'
  const user = await page.request.post('/api/admin/users', { headers, data: { name: 'Revision reader', email, password, roleIds: [(await role.json()).data.id] } })
  expect(user.status()).toBe(201)
  const readerContext = await browser.newContext()
  const reader = await readerContext.newPage()
  const auth = await reader.request.post(`${origin}/api/dashboard/session`, { headers: { Origin: origin }, data: { email, password, remember: false } })
  expect(auth.status()).toBe(201)
  const revisions = await reader.request.get(`${origin}/api/admin/cms/revisions`)
  expect(revisions.status()).toBe(200)
  const id = (await revisions.json()).data.items[0].id
  expect((await reader.request.get(`${origin}/api/admin/cms/revisions/${id}`)).status()).toBe(200)
  const denied = await reader.request.post(`${origin}/api/admin/cms/revisions/${id}/restore`, { headers: { Origin: origin, 'X-CSRF-Token': (await auth.json()).data.csrfToken }, data: { lockVersion: 1 } })
  expect(denied.status()).toBe(403)
  await reader.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
  await reader.goto(`${origin}/content/revisions`)
  await expect(reader.getByText('Access denied', { exact: true })).toBeVisible()
  await readerContext.close()
})

