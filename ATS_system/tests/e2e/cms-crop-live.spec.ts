import { expect, test } from '@playwright/test'

test.skip(process.env.FOODCOM_CMS_ADVANCED_LIVE !== '1', 'Requires the isolated recruitment_test API.')

test('automatic focal and manual mouse/touch crops produce verified different pixels and reopen correctly', async ({ page }) => {
  test.setTimeout(180_000)
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
  await page.goto('/login')
  const origin = new URL(page.url()).origin
  const login = await page.request.post('/api/dashboard/session', { headers: { Origin: origin }, data: {
    email: process.env.CMS_VERIFY_EMAIL, password: process.env.CMS_VERIFY_PASSWORD, remember: false,
  } })
  expect(login.status()).toBe(201)
  const headers = { Origin: origin, 'X-CSRF-Token': (await login.json()).data.csrfToken }
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 1800; canvas.height = 600
    const ctx = canvas.getContext('2d')!
    for (const [index, color] of ['rgb(230,30,20)', 'rgb(20,220,20)', 'rgb(20,30,230)'].entries()) {
      ctx.fillStyle = color; ctx.fillRect(index * 600, 0, 600, 600)
    }
    return canvas.toDataURL('image/png').split(',')[1]!
  })
  const original = Buffer.from(png, 'base64')
  const name = `crop-pixel-source-${Date.now()}.png`
  const uploaded = await page.request.post('/api/admin/cms/media', { headers, multipart: {
    file: { name, mimeType: 'image/png', buffer: original }, category: 'home.services', profile: 'services',
  } })
  expect(uploaded.status()).toBe(201)
  const source = (await uploaded.json()).data
  const before = (await (await page.request.get('/api/admin/cms')).json()).data
  await page.goto('/content/home/services')
  await page.getByRole('button', { name: 'Replace image', exact: true }).first().click()
  await page.getByLabel('Search filenames').fill(source.media.originalFilename)
  await page.getByRole('button', { name: new RegExp(source.media.originalFilename) }).click()
  await page.getByRole('dialog', { name: 'Choose an image', exact: true }).getByRole('button', { name: 'Advanced image editing', exact: true }).click()
  const editor = page.locator('.cms-advanced-dialog')
  const stage = editor.locator('.cms-advanced-stage')
  await expect(stage.locator('img')).toBeVisible()
  async function generate() {
    const pending = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/variants/regenerate'))
    await editor.getByRole('button', { name: 'Generate new variants', exact: true }).click()
    const response = await pending
    expect(response.status()).toBe(200)
    const options = response.request().postDataJSON()
    const result = (await response.json()).data
    const output = editor.locator('.cms-advanced-output')
    await expect(output).toBeVisible()
    await expect(editor.getByRole('status')).toHaveCount(0)
    const center = await output.evaluate((img: HTMLImageElement) => {
      const canvas = document.createElement('canvas'); canvas.width = img.naturalWidth; canvas.height = img.naturalHeight
      const ctx = canvas.getContext('2d')!; ctx.drawImage(img, 0, 0)
      return Array.from(ctx.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data)
    })
    return { options, result, center, url: await output.getAttribute('src') }
  }
  await editor.getByLabel('Focal point horizontal', { exact: true }).fill('0.05')
  const left = await generate()
  expect(left.options.focalX).toBe(0.05); expect(left.options.crop).toBeNull()
  expect(left.center[0]).toBeGreaterThan(200); expect(left.center[2]).toBeLessThan(60)
  await editor.getByLabel('Focal point horizontal', { exact: true }).fill('0.95')
  const right = await generate()
  expect(right.options.focalX).toBe(0.95); expect(right.options.crop).toBeNull()
  expect(right.center[2]).toBeGreaterThan(200); expect(right.center[0]).toBeLessThan(60)
  expect(left.url).not.toBe(right.url)
  await editor.getByRole('button', { name: 'Manual crop · drag and zoom', exact: true }).click()
  await expect(editor.getByLabel('Focal point horizontal', { exact: true })).toHaveCount(0)
  await stage.scrollIntoViewIfNeeded()
  let box = (await stage.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.1, box.y + box.height / 2, { steps: 8 })
  await page.mouse.up()
  expect(Number(await editor.getByLabel('Crop horizontal', { exact: true }).inputValue())).toBeCloseTo(0.75, 1)
  const mouseCrop = await generate()
  expect(mouseCrop.options.crop).not.toBeNull()
  expect(mouseCrop.center[2]).toBeGreaterThan(200)
  await editor.getByLabel('Crop horizontal', { exact: true }).fill('0.5')
  await stage.scrollIntoViewIfNeeded()
  box = (await stage.boundingBox())!
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width * 0.15, y: box.y + box.height / 2 }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x + box.width * 0.75, y: box.y + box.height / 2 }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await cdp.detach()
  expect(Number(await editor.getByLabel('Crop horizontal', { exact: true }).inputValue())).toBeCloseTo(0.25, 1)
  const touchCrop = await generate()
  expect(touchCrop.center[0]).toBeGreaterThan(200)
  expect(touchCrop.url).not.toBe(mouseCrop.url)
  await editor.getByLabel('Crop zoom', { exact: true }).fill('2')
  await editor.getByLabel('Crop horizontal', { exact: true }).fill('0.88')
  const zoomed = await generate()
  expect(zoomed.center[2]).toBeGreaterThan(200)
  const desktop = zoomed.result.variants.find((v: any) => v.type === 'desktop')
  expect(desktop.width).toBe(450); expect(desktop.height).toBe(300)
  const actual = (await stage.locator('img').boundingBox())!, viewport = (await stage.boundingBox())!
  expect((viewport.x - actual.x) / actual.width).toBeCloseTo(zoomed.options.crop.x, 5)
  expect((viewport.y - actual.y) / actual.height).toBeCloseTo(zoomed.options.crop.y, 5)
  // Switching modes explicitly discards the manual rectangle from the request.
  await editor.getByRole('button', { name: 'Automatic crop · focal point', exact: true }).click()
  await editor.getByLabel('Focal point horizontal', { exact: true }).fill('0.05')
  expect((await generate()).center[0]).toBeGreaterThan(200)
  await editor.getByRole('button', { name: 'Manual crop · drag and zoom', exact: true }).click()
  const final = await generate()
  expect(final.center[2]).toBeGreaterThan(200)
  expect((await (await page.request.get('/api/admin/cms/status')).json()).data.lockVersion).toBe(before.lockVersion)
  await editor.getByRole('button', { name: 'Use this image', exact: true }).click()
  await page.getByRole('dialog', { name: 'Choose an image', exact: true }).getByRole('button', { name: 'Use this image', exact: true }).click()
  await page.getByRole('button', { name: 'Save draft', exact: true }).click()
  await expect(page.getByText('Draft saved.', { exact: true })).toBeVisible()
  await page.reload()
  const after = (await (await page.request.get('/api/admin/cms')).json()).data
  expect(after.publishedContent).toEqual(before.publishedContent)
  expect(after.published).toEqual(before.published)
  expect((await (await page.request.get(`/api/admin/cms/revisions/${before.draft.id}`)).json()).data.snapshot).toEqual(before.draftContent)
  await page.getByRole('button', { name: 'Advanced image editing', exact: true }).first().click()
  await expect(editor.getByRole('button', { name: 'Manual crop · drag and zoom', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(Number(await editor.getByLabel('Crop zoom', { exact: true }).inputValue())).toBeCloseTo(2, 2)
  expect(Number(await editor.getByLabel('Crop horizontal', { exact: true }).inputValue())).toBeCloseTo(0.875, 1)
  const reopened = await generate()
  expect(reopened.center[2]).toBeGreaterThan(200)
  expect(reopened.options.crop).toEqual(final.options.crop)
  console.log('Decoded pixel proof:', JSON.stringify({ focalLeft: left.center, focalRight: right.center,
    mouseCrop: mouseCrop.center, touchCrop: touchCrop.center, zoomedDimensions: [desktop.width, desktop.height] }))
  expect(await (await page.request.get(`/api/admin/cms/media/${source.media.id}/preview`)).body()).toEqual(original)
  for (const previous of [left, right, mouseCrop, touchCrop]) {
    const id = previous.result.variants.find((v: any) => v.type === 'desktop').id
    expect((await page.request.get(`/api/admin/cms/media/${source.media.id}/variants/${id}/preview`)).status()).toBe(200)
  }
})
