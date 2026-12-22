import { expect, test } from '@playwright/test'
import { audit } from './axe-audit'

test.skip(process.env.FOODCOM_CMS_INTEGRATION_LIVE !== '1', 'Requires the isolated recruitment_test fixture API.')

test.beforeEach(async ({ request }) => {
  test.setTimeout(240_000)
  await expect.poll(async () => {
    try { return [200, 401].includes((await request.get('/api/dashboard/session')).status()) }
    catch { return false }
  }, { timeout: 45_000 }).toBe(true)
})

test('all thirteen section editors persist four locales and shared fields without changing published content', async ({ page }) => {
  test.setTimeout(240_000)
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
  await page.goto('/login')
  const origin = new URL(page.url()).origin
  const login = await page.request.post('/api/dashboard/session', { headers: { Origin: origin }, data: {
    email: process.env.CMS_VERIFY_EMAIL, password: process.env.CMS_VERIFY_PASSWORD, remember: false,
  } })
  expect(login.status()).toBe(201)
  const snapshot = async () => {
    const response = await page.request.get('/api/admin/cms')
    expect(response.status()).toBe(200)
    return (await response.json()).data
  }
  const initial = await snapshot()
  const marker = `Phase 4F ${Date.now()}`
  const expected = structuredClone(initial.draftContent)
  const sections: Array<[string, string, Array<string | number>]> = [
    ['home.hero', 'home/hero', ['slides', 0, 'translations']],
    ['home.about', 'home/about', ['eyebrow', 'values']],
    ['home.capabilities', 'home/capabilities', ['eyebrow', 'values']],
    ['home.services', 'home/services', ['eyebrow', 'values']],
    ['home.why_choose_us', 'home/why-choose-us', ['eyebrow', 'values']],
    ['home.partners', 'home/partners', ['eyebrow', 'values']],
    ['careers.hero', 'careers/hero', ['alt', 'values']],
    ['careers.editorial', 'careers/editorial', ['seo_description', 'values']],
    ['contact.hero', 'contact/hero', ['alt', 'values']],
    ['contact.editorial', 'contact/editorial', ['title', 'values']],
    ['contact.information', 'contact/information', ['address', 'values']],
    ['site.branding', 'branding-footer/branding', ['company_name', 'values']],
    ['footer.editorial', 'branding-footer/footer', ['slogan_first', 'values']],
  ]
  expect(Object.keys(expected.sections).sort()).toEqual(sections.map(([id]) => id).sort())
  for (const [id, route, path] of sections) {
    await page.goto(`/content/${route}`)
    const input = page.locator('.cms-editor-locale input[dir], .cms-editor-locale textarea[dir]').first()
    await expect(input).toBeVisible()
    const values = path.reduce((value: any, key) => value[key], expected.sections[id])
    for (const locale of ['ar', 'en', 'tr', 'id']) {
      await page.locator('.cms-locale-select select').selectOption(locale)
      await expect(page.locator('.cms-editor-locale')).toHaveAttribute('lang', locale)
      await expect(page.locator('.cms-editor-locale')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr')
      const value = `${marker} ${id} ${locale}`
      await input.fill(value)
      const saving = page.waitForResponse(response => response.url().includes('/api/admin/cms/sections/') && ['PATCH', 'PUT'].includes(response.request().method()))
      await page.getByRole('button', { name: 'Save draft', exact: true }).click()
      const saved = await saving
      expect(saved.status(), `${id} ${locale}: ${await saved.text()}; request=${saved.request().postData()}`).toBe(200)
      await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible()
      if (id === 'home.hero') values[locale].eyebrow = value
      else values[locale] = value
      const current = await snapshot()
      expect(current.draftContent).toEqual(expected)
      expect(current.published).toEqual(initial.published)
      expect(current.publishedContent).toEqual(initial.publishedContent)
    }
    if (['home.hero', 'home.services', 'home.why_choose_us', 'home.partners'].includes(id)) {
      await page.locator('.cms-locale-select select').selectOption('en')
      const alt = page.locator('.cms-editor-field input[id^="cms-field-alt:"]').first()
      await alt.fill(`${marker} image alternative text ${id}`)
      await page.getByRole('button', { name: 'Save draft', exact: true }).click()
      await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible()
      expected.sections[id][id === 'home.hero' ? 'slides' : 'items'][0].image.alt.values.en = `${marker} image alternative text ${id}`
      expect((await snapshot()).draftContent).toEqual(expected)
    }
    await page.reload()
    await page.locator('.cms-locale-select select').selectOption('id')
    await expect(input).toHaveValue(`${marker} ${id} id`)
    if (['home.hero', 'home.services', 'home.why_choose_us', 'home.partners'].includes(id)) {
      await page.locator('.cms-locale-select select').selectOption('en')
      await expect(page.locator('.cms-editor-field input[id^="cms-field-alt:"]').first()).toHaveValue(`${marker} image alternative text ${id}`)
    }
  }

  await page.goto('/content/contact/information')
  const contactEmail = `phase4f-${Date.now()}@example.com`
  await page.locator('input[type=email]').fill(contactEmail)
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Draft saved.' })).toBeVisible()
  expected.sections['contact.information'].email = contactEmail
  expect((await snapshot()).draftContent).toEqual(expected)
  await page.reload()
  await expect(page.locator('input[type=email]')).toHaveValue(contactEmail)

  for (const language of ['en', 'ar']) {
    if (language === 'ar') await page.locator('.language-switch').click()
    for (const width of [1365, 390]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(page.locator('html')).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await audit(page, `Phase 4F editor ${language} ${width}`)
      await page.screenshot({ path: `../output/playwright/phase4f-editor-${language}-${width}.png` })
    }
  }
  const final = await snapshot()
  expect(final.draftContent).toEqual(expected)
  expect(final.published).toEqual(initial.published)
  expect(final.publishedContent).toEqual(initial.publishedContent)
})

test('media library paginates every original asset and serves authenticated legacy previews', async ({ page }) => {
  test.setTimeout(90_000)
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
  await page.goto('/login')
  const origin = new URL(page.url()).origin
  const login = await page.request.post('/api/dashboard/session', { headers: { Origin: origin }, data: {
    email: process.env.CMS_VERIFY_EMAIL, password: process.env.CMS_VERIFY_PASSWORD, remember: false,
  } })
  expect(login.status()).toBe(201)
  const ids = new Set<string>()
  let legacy = 0, total = 0
  for (let number = 1; ; number++) {
    const response = await page.request.get(`/api/admin/cms/media?page=${number}&pageSize=18`)
    expect(response.status()).toBe(200)
    const data = (await response.json()).data
    total = data.total
    for (const media of data.items) {
      expect(ids.has(media.id)).toBe(false)
      ids.add(media.id)
      if (media.assetRole === 'legacy') {
        legacy++
        const preview = await page.request.get(`/api/admin/cms/media/${media.id}/preview`)
        expect(preview.status(), media.originalFilename).toBe(200)
        expect(preview.headers()['content-type']).toMatch(/^image\//)
      }
    }
    if (number * 18 >= total) break
  }
  expect(legacy).toBe(50)
  expect(ids.size).toBe(total)
  await page.goto('/content/media')
  const pages = Math.ceil(total / 18)
  for (let number = 1; number <= pages; number++) {
    await expect(page.locator('.cms-media-pagination')).toContainText(`Page ${number} of ${pages}`)
    await expect(page.locator('.cms-media-grid > *')).toHaveCount(Math.min(18, total - (number - 1) * 18))
    if (number < pages) await page.locator('.cms-media-pagination').getByRole('button', { name: 'Next', exact: true }).click()
  }
  await page.getByLabel('Search filenames').fill('about-01-desktop')
  await expect(page.locator('.cms-media-grid > *')).toHaveCount(1)
  await expect(page.locator('.cms-media-grid')).toContainText('about-01-desktop.webp')
})
