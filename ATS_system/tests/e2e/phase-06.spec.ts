import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { formatNumber } from '../../src/shared/i18n'
import { ar, en } from '../../src/shared/i18n/messages'
import { signIn } from './demo-login'

const reference = new Date('2026-12-09T12:00:00Z')

async function capture(page: Page, state: string) {
  await page.evaluate(async () => { await document.fonts.ready })
  await page.mouse.move(2, 2)
  await page.screenshot({ path: `output/playwright/phase-06-${state}.png`, animations: 'disabled' })
}

const rendered = (page: Page) => page.locator('.pdf-paper[data-rendered="true"]')

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

async function expectDesktopWorkspaceFits(page: Page) {
  const layout = await page.locator('.profile-grid').evaluate((grid) => {
    const bounds = grid.getBoundingClientRect()
    const main = grid.closest('main')
    const sidebar = document.querySelector('.sidebar')?.getBoundingClientRect()
    const gutter = main ? Number.parseFloat(getComputedStyle(main).paddingBlockEnd) : 0
    return {
      unusedHeight: Math.round(innerHeight - bounds.bottom - gutter),
      pageOverflow: document.documentElement.scrollHeight - innerHeight,
      panesAligned: [...grid.querySelectorAll('.profile-pane:not([hidden])')].every((pane) => pane.getBoundingClientRect().top === bounds.top),
      sidebarTop: sidebar?.top,
      sidebarBottom: sidebar?.bottom,
    }
  })
  expect(layout).toEqual({
    unusedHeight: 0,
    pageOverflow: 0,
    panesAligned: true,
    sidebarTop: 0,
    sidebarBottom: page.viewportSize()?.height,
  })
}

for (const language of ['ar', 'en'] as const) {
  const copy = language === 'ar' ? ar : en
  const candidate = language === 'ar' ? { id: 1, name: 'سلمى الحارثي' } : { id: 2, name: 'Nadia Karim' }
  test(`${language}: profile renders local PDF pages and adapts across viewports`, async ({ page }) => {
    await page.clock.setFixedTime(reference)
    await page.addInitScript((value) => localStorage.setItem('foodcom.language', value), language)
    await page.setViewportSize({ width: 1440, height: 900 })
    await signIn(page, language)
    await page.goto(`/candidates/candidate-${candidate.id}`)
    await expect(page.getByRole('heading', { name: candidate.name, exact: true })).toBeVisible()
    await expect(rendered(page)).toBeVisible()
    await expect(page.locator('.textLayer span').first()).toBeAttached()
    const coloredPixels = await rendered(page).locator('canvas').evaluate((element) => {
      if (!(element instanceof HTMLCanvasElement)) return 0
      const bytes = element.getContext('2d')?.getImageData(0, 0, element.width, element.height).data
      if (!bytes) return 0
      let colored = 0
      for (let index = 0; index < bytes.length; index += 32) if ((bytes[index] ?? 255) < 120) colored += 1
      return colored
    })
    expect(coloredPixels).toBeGreaterThan(25)
    await noOverflow(page)
    await expectDesktopWorkspaceFits(page)
    await capture(page, `desktop-${language}`)
    const infoScroll = page.locator('.profile-info-scroll')
    const pdfScroll = page.locator('.pdf-scroll')
    await infoScroll.press('PageDown')
    await expect.poll(() => infoScroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    expect(await pdfScroll.evaluate((element) => element.scrollTop)).toBe(0)
    await pdfScroll.press('PageDown')
    await expect.poll(() => pdfScroll.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
    expect(await page.evaluate(() => window.scrollY)).toBe(0)
    await page.evaluate(() => {
      document.querySelector('.profile-info-scroll')?.scrollTo({ top: 0, behavior: 'instant' })
      document.querySelector('.pdf-scroll')?.scrollTo({ top: 0, behavior: 'instant' })
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    })

    const pageCount = (number: number) => copy.pageCount.replace('{{current}}', formatNumber(number, language)).replace('{{total}}', formatNumber(2, language))
    await expect(page.getByText(pageCount(1), { exact: true })).toBeVisible()
    await page.getByRole('button', { name: copy.nextPage, exact: true }).press('Enter')
    await expect(page.getByText(pageCount(2), { exact: true })).toBeVisible()
    await expect(rendered(page)).toBeVisible()
    await expect(page.getByRole('button', { name: copy.nextPage, exact: true })).toBeDisabled()
    await page.getByRole('button', { name: copy.previousPage, exact: true }).click()
    await expect(rendered(page)).toBeVisible()
    const initialZoom = await page.locator('.pdf-zoom').innerText()
    await page.getByRole('button', { name: copy.pdfZoomIn }).click()
    await expect(page.locator('.pdf-zoom')).not.toHaveText(initialZoom)
    await expect(page.getByRole('button', { name: copy.pdfFitWidth, exact: true })).toHaveAttribute('aria-pressed', 'false')
    await page.getByRole('button', { name: copy.pdfZoomOut }).click()
    await page.getByRole('button', { name: copy.pdfFitPage }).click()
    await expect(page.getByRole('button', { name: copy.pdfFitPage })).toHaveAttribute('aria-pressed', 'true')

    const separator = page.getByRole('separator', { name: copy.paneResize })
    await separator.press(language === 'ar' ? 'ArrowLeft' : 'ArrowRight')
    await expect(separator).toHaveAttribute('aria-valuenow', '56')
    await page.getByRole('button', { name: copy.paneNarrow }).click()
    await expect(separator).toHaveAttribute('aria-valuenow', '51')
    const handle = await separator.boundingBox()
    if (!handle) throw new Error('Profile separator is outside the viewport')
    const x = handle.x + handle.width / 2
    const y = handle.y + handle.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + (language === 'ar' ? -40 : 40), y, { steps: 4 })
    await page.mouse.up()
    await expect(separator).not.toHaveAttribute('aria-valuenow', '51')
    await page.getByRole('button', { name: copy.pdfExpand }).click()
    await expect(separator).toBeHidden()
    await expect(rendered(page)).toBeVisible()
    await expectDesktopWorkspaceFits(page)
    if (language === 'en') await capture(page, 'expanded')
    const downloadable = page.waitForEvent('download')
    await page.getByRole('link', { name: copy.pdfDownload }).click()
    const download = await downloadable
    expect(download.suggestedFilename()).toBe(`resume-${candidate.id}-1.pdf`)
    expect(await download.failure()).toBeNull()
    await page.getByRole('button', { name: copy.pdfRestore }).click()
    await expect(separator).toBeVisible()

    await page.setViewportSize({ width: 1440, height: 1200 })
    await expectDesktopWorkspaceFits(page)
    await page.setViewportSize({ width: 1120, height: 600 })
    await expectDesktopWorkspaceFits(page)
    await noOverflow(page)
    await page.setViewportSize({ width: 1120, height: 500 })
    const shortTab = page.getByRole('tab', { name: copy.candidateInformation, exact: true })
    await expect(shortTab).toBeVisible()
    await noOverflow(page)

    await page.setViewportSize({ width: 900, height: 768 })
    const infoTab = page.getByRole('tab', { name: copy.candidateInformation, exact: true })
    await expect(infoTab).toHaveAttribute('aria-selected', 'true')
    await expect(page.locator('.profile-mobile-layout .profile-pdf')).toHaveCount(0)
    await noOverflow(page)
    if (language === 'en') {
      await capture(page, 'tablet')
      const history = page.getByRole('table', { name: copy.applicationHistory })
      await history.scrollIntoViewIfNeeded()
      await expect(history.getByRole('row')).toHaveCount(4)
      await capture(page, 'history')
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.evaluate(() => window.scrollTo(0, 0))
    await noOverflow(page)
    await capture(page, `mobile-${language}`)
    await infoTab.press(language === 'ar' ? 'ArrowLeft' : 'ArrowRight')
    await expect(page.getByRole('tab', { name: copy.originalResume, exact: true })).toHaveAttribute('aria-selected', 'true')
    await expect(rendered(page)).toBeVisible()
    await noOverflow(page)
    await capture(page, `mobile-${language}-pdf`)
    const downloadLink = page.getByRole('link', { name: copy.pdfDownload })
    const mobileUrl = await downloadLink.getAttribute('href')
    await infoTab.click()
    await expect(page.locator('.profile-mobile-layout .profile-pdf')).toHaveCount(0)
    await expect.poll(() => page.workers().filter((worker) => worker.url().includes('pdf.worker')).length).toBe(0)
    await page.getByRole('tab', { name: copy.originalResume, exact: true }).click()
    await expect(rendered(page)).toBeVisible()
    await expect(downloadLink).not.toHaveAttribute('href', mobileUrl ?? '')
    await page.setViewportSize({ width: 320, height: 720 })
    await noOverflow(page)
  })
}

test('switches historical applications and preserves filtered previous/next navigation', async ({ page }) => {
  await page.clock.setFixedTime(reference)
  await signIn(page, 'ar')
  await page.getByRole('navigation', { name: ar.navigation }).getByRole('link', { name: ar.candidates }).click()
  await page.getByRole('searchbox', { name: ar.search }).fill('HACCP')
  await expect(page.getByRole('table', { name: ar.candidates }).getByRole('row')).toHaveCount(5)
  await page.getByRole('link', { name: 'Maya Hassan', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Maya Hassan' })).toBeVisible()
  await expect(page.getByRole('link', { name: ar.previousCandidate })).toHaveAttribute('href', '/candidates/candidate-1')
  await expect(page.getByRole('link', { name: ar.nextCandidate })).toHaveAttribute('href', '/candidates/candidate-11')
  await page.getByRole('link', { name: ar.previousCandidate }).click()
  const history = page.getByRole('table', { name: ar.applicationHistory })
  await expect(history.getByRole('row')).toHaveCount(5)
  await history.getByRole('button', { name: ar.viewApplication.replace('{{id}}', 'application-1-2') }).click()
  await expect(page).toHaveURL(/application=application-1-2/)
  await expect(page.locator('.profile-identity')).toContainText('مراقبة جودة')
  await expect(page.locator('.profile-pdf .profile-pane-head')).toContainText('resume-1-2.pdf')
  await page.goBack()
  await expect(page.locator('.profile-identity')).toContainText('أخصائية ضمان الجودة')
  await page.getByRole('link', { name: ar.backToCandidates }).click()
  await expect(page.getByRole('searchbox', { name: ar.search })).toHaveValue('HACCP')
})

test('keeps PDFs available during analysis and surfaces missing and read-error states', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.clock.setFixedTime(reference)
  await signIn(page, 'ar')
  await page.goto('/candidates/candidate-3')
  await expect(page.locator('.profile-heading')).toContainText(ar.statusPending)
  await expect(page.getByText(ar.analysisPendingBody)).toBeVisible()
  await expect(rendered(page)).toBeVisible()
  await capture(page, 'pending')
  await page.goto('/candidates/candidate-7')
  await expect(page.locator('.profile-heading')).toContainText(ar.statusFailed)
  await expect(rendered(page)).toBeVisible()
  await capture(page, 'failed')
  for (const [id, status] of [[5, ar.statusProcessing], [6, ar.statusRetrying]] as const) {
    await page.goto(`/candidates/candidate-${id}`)
    await expect(page.locator('.profile-heading')).toContainText(status)
    await expect(rendered(page)).toBeVisible()
  }
  await page.goto('/candidates/candidate-14')
  await expect(page.locator('.profile-identity')).toContainText(ar.unavailable)
  await expect(rendered(page)).toBeVisible()
  await capture(page, 'missing-information')

  await page.goto('/candidates/candidate-18')
  await expect(page.getByRole('heading', { name: ar.pdfMissing })).toBeVisible()
  await page.goto('/candidates/candidate-unavailable')
  await expect(page.getByRole('heading', { name: ar.candidateNotFound })).toBeVisible()
  await page.goto('/candidates/candidate-1?demoData=error')
  await expect(page.getByRole('alert')).toContainText(ar.profileError)
  await page.getByRole('button', { name: ar.retry, exact: true }).click()
  await expect(page.getByRole('heading', { name: 'سلمى الحارثي' })).toBeVisible()
})

test('captures PDF progress and recovers from invalid PDF data', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await signIn(page, 'ar')
  await page.addInitScript(() => {
    const original = Blob.prototype.arrayBuffer
    let first = true
    Blob.prototype.arrayBuffer = function () {
      if (!first || this.type !== 'application/pdf') return original.call(this)
      first = false
      document.documentElement.dataset.phase06Pdf = 'waiting'
      return new Promise<ArrayBuffer>((resolve) => {
        window.addEventListener('phase06-pdf-error', () => resolve(new TextEncoder().encode('invalid PDF').buffer), { once: true })
      })
    }
  })
  await page.goto('/candidates/candidate-1')
  await expect(page.getByRole('progressbar', { name: ar.pdfLoading })).toBeVisible()
  await expect(page.locator('html')).toHaveAttribute('data-phase06-pdf', 'waiting')
  await capture(page, 'pdf-loading')
  await page.evaluate(() => window.dispatchEvent(new Event('phase06-pdf-error')))
  await expect(page.getByRole('heading', { name: ar.pdfError })).toBeVisible()
  await expect.poll(() => page.workers().filter((worker) => worker.url().includes('pdf.worker')).length).toBe(0)
  await capture(page, 'pdf-error')
  await page.getByRole('button', { name: ar.pdfRetry, exact: true }).click()
  await expect(rendered(page)).toBeVisible()
})
