import { expect, test } from '@playwright/test'
import { audit } from './axe-audit'

test.skip(process.env.FOODCOM_CMS_ADVANCED_LIVE !== '1', 'Requires the isolated recruitment_test verification API.')

test('advanced image workflow uses immutable sets and preserves published content', async ({ page }) => {
  test.setTimeout(180_000)
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
  await page.goto('/login')
  const origin = new URL(page.url()).origin
  const login = await page.request.post('/api/dashboard/session', { headers: { Origin: origin }, data: {
    email: process.env.CMS_VERIFY_EMAIL, password: process.env.CMS_VERIFY_PASSWORD, remember: false,
  } })
  expect(login.status()).toBe(201)
  const session = (await login.json()).data
  const headers = { Origin: origin, 'X-CSRF-Token': session.csrfToken }
  async function png(width: number, height: number, color: string) {
    const data = await page.evaluate(({ width, height, color }) => {
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height
      const context = canvas.getContext('2d')!; context.fillStyle = color; context.fillRect(0, 0, width, height)
      context.fillStyle = 'navy'; context.fillRect(width * 0.6, 0, width * 0.4, height)
      return canvas.toDataURL('image/png').split(',')[1]!
    }, { width, height, color })
    return Buffer.from(data, 'base64')
  }
  const original = await png(1800, 1200, 'orange')
  const mobileOriginal = await png(1000, 1600, 'green')
  async function upload(name: string, buffer: Buffer) {
    const response = await page.request.post('/api/admin/cms/media', { headers, multipart: {
      file: { name, mimeType: 'image/png', buffer }, category: 'home.services', profile: 'services',
    } })
    expect(response.status()).toBe(201)
    return (await response.json()).data
  }
  const source = await upload('phase4d-original.png', original)
  await upload('phase4d-mobile.png', mobileOriginal)
  const before = (await (await page.request.get('/api/admin/cms')).json()).data
  await page.goto('/content/home/services')
  const originalSlot = await page.locator('.cms-editor-media-slot').first().getAttribute('data-media-id')
  await page.getByRole('button', { name: 'Replace image', exact: true }).first().click()
  await page.getByLabel('Search filenames').fill('phase4d-original.png')
  await page.getByRole('button', { name: /phase4d-original.png/ }).click()
  await page.getByRole('dialog', { name: 'Choose an image', exact: true }).getByRole('button', { name: 'Advanced image editing', exact: true }).click()
  const editor = page.locator('.cms-advanced-dialog')
  await expect(editor.locator('.cms-advanced-stage img')).toBeVisible()
  const stage = editor.locator('.cms-advanced-stage')
  const box = (await stage.boundingBox())!
  await stage.click({ position: { x: box.width * 0.7, y: box.height * 0.3 } })
  expect(Number(await editor.getByLabel('Focal point horizontal', { exact: true }).inputValue())).toBeCloseTo(0.7, 1)
  await editor.getByLabel('Focal point horizontal', { exact: true }).fill('0.7')
  await editor.getByLabel('Focal point vertical', { exact: true }).fill('0.3')
  await editor.getByRole('button', { name: 'Manual crop · drag and zoom', exact: true }).click()
  await editor.getByLabel('Crop zoom', { exact: true }).fill('1.5')
  await editor.getByLabel('Crop horizontal', { exact: true }).fill('0.6')
  const generate = editor.getByRole('button', { name: 'Generate new variants', exact: true })
  async function generateVariants() {
    const response = page.waitForResponse(r => r.url().includes('/api/admin/cms/media') && r.request().method() === 'POST')
    await generate.click()
    const result = await response
    expect([200, 201]).toContain(result.status())
    await expect(editor.getByRole('button', { name: 'Use this image', exact: true })).toBeEnabled()
    return (await result.json()).data
  }
  const first = await generateVariants()
  const firstDetail = (await (await page.request.get(`/api/admin/cms/media/${source.media.id}`)).json()).data
  const firstDesktop = firstDetail.variants.find((v: any) => v.id === first.variants.find((v: any) => v.type === 'desktop').id)
  expect(firstDesktop.focalPoint).toEqual({ x: 0.7, y: 0.3 })
  expect(firstDesktop.crop.width).toBeLessThan(1)
  await editor.getByRole('button', { name: 'Choose mobile image from library', exact: true }).click()
  await editor.getByLabel('Search filenames').fill('phase4d-mobile.png')
  await editor.getByRole('button', { name: 'phase4d-mobile.png', exact: true }).click()
  await expect(editor.getByText('phase4d-mobile.png', { exact: true })).toBeVisible()
  await editor.getByRole('button', { name: 'Mobile', exact: true }).click()
  await editor.getByLabel('Focal point horizontal', { exact: true }).fill('0.25')
  await generateVariants()
  await editor.getByRole('button', { name: 'Remove mobile override', exact: true }).click()
  const automatic = await generateVariants()
  const automaticDetails = (await (await page.request.get(`/api/admin/cms/media/${source.media.id}`)).json()).data
  expect(automaticDetails.variants.find((v: any) => v.id === automatic.variants[0].id).mobileSourceMediaId).toBeNull()
  await editor.getByLabel('Upload mobile original').setInputFiles({ name: 'phase4d-mobile-upload.png', mimeType: 'image/png', buffer: mobileOriginal })
  await editor.getByLabel('Focal point horizontal', { exact: true }).fill('0.35')
  const final = await generateVariants()
  for (const kind of ['Desktop', 'Tablet', 'Mobile']) {
    await editor.getByRole('button', { name: kind, exact: true }).click()
    await expect(editor.locator('.cms-advanced-output')).toBeVisible()
    await expect(editor.getByRole('status')).toHaveCount(0)
    expect(await editor.locator('.cms-advanced-output').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0)
    await editor.getByLabel('Compare with original').check()
    await expect(editor.getByAltText('Original image', { exact: true }).last()).toBeVisible()
    await editor.getByLabel('Compare with original').uncheck()
  }
  await editor.getByRole('button', { name: 'Desktop', exact: true }).click()
  await editor.getByRole('button', { name: 'Automatic crop · focal point', exact: true }).click()
  await expect(editor.getByLabel('Focal point horizontal', { exact: true })).toHaveValue('0.7')
  await editor.getByRole('button', { name: 'Manual crop · drag and zoom', exact: true }).click()
  await generateVariants()
  for (const locale of ['en', 'ar']) {
    if (locale === 'ar') await page.locator('.language-switch').evaluate((el: HTMLElement) => el.click())
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      const footer = (await editor.locator('footer').boundingBox())!
      expect(footer.y + footer.height).toBeLessThanOrEqual(844)
      await page.screenshot({ path: `../output/playwright/cms-advanced-${locale}-${width}.png` })
    }
  }
  await page.locator('.language-switch').evaluate((el: HTMLElement) => el.click())
  await audit(page, 'Advanced image editor')
  expect((await (await page.request.get('/api/admin/cms/status')).json()).data.lockVersion).toBe(before.lockVersion)
  await editor.getByRole('button', { name: 'Use this image', exact: true }).click()
  await page.getByRole('dialog', { name: 'Choose an image', exact: true }).getByRole('button', { name: 'Use this image', exact: true }).click()
  const selectedId = final.variants.find((v: any) => v.type === 'desktop').id
  await expect(page.locator('.cms-editor-media-slot').first()).toHaveAttribute('data-media-id', selectedId)
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await expect(page.getByText('Draft saved.', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.locator('.cms-editor-media-slot').first()).toHaveAttribute('data-media-id', selectedId)
  const after = (await (await page.request.get('/api/admin/cms')).json()).data
  expect(after.published).toEqual(before.published)
  expect(after.publishedContent).toEqual(before.publishedContent)
  const historical = (await (await page.request.get(`/api/admin/cms/revisions/${before.draft.id}`)).json()).data
  expect(historical.snapshot).toEqual(before.draftContent)
  function unchanged(value: any): any {
    if (Array.isArray(value)) return value.map(unchanged)
    if (value && typeof value === 'object') {
      if ([originalSlot, selectedId].includes(value.desktop?.media_id)) { const { desktop, mobile, ...rest } = value; return rest }
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, unchanged(child)]))
    }
    return value
  }
  expect(unchanged(after.draftContent)).toEqual(unchanged(before.draftContent))
  expect(await (await page.request.get(`/api/admin/cms/media/${source.media.id}/preview`)).body()).toEqual(original)
  for (const variant of [...source.variants, ...first.variants]) expect((await page.request.get(`/api/admin/cms/media/${source.media.id}/variants/${variant.id}/preview`)).status()).toBe(200)
  await page.getByRole('button', { name: 'Advanced image editing', exact: true }).first().click()
  await expect(editor.getByRole('button', { name: 'Manual crop · drag and zoom', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(Number(await editor.getByLabel('Crop zoom', { exact: true }).inputValue())).toBeCloseTo(1.5, 2)
  await expect(editor.getByRole('button', { name: 'Remove mobile override', exact: true })).toBeVisible()
})

