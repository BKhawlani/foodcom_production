import { expect, test } from '@playwright/test'
import { ar, en } from '../../src/shared/i18n/messages'
import { signIn } from './demo-login'
import { audit } from './axe-audit'

for (const language of ['ar', 'en'] as const) {
  test(`${language}: axe scans profile, resizable divider, and mobile PDF tab`, async ({ page }) => {
    test.setTimeout(45_000)
    const copy = language === 'ar' ? ar : en
    await page.addInitScript((value) => localStorage.setItem('foodcom.language', value), language)
    await page.setViewportSize({ width: 1440, height: 900 })
    await signIn(page, language)
    await page.goto(`/candidates/candidate-${language === 'ar' ? 1 : 2}`)
    await expect(page.locator('.pdf-paper[data-rendered="true"]')).toBeVisible({ timeout: 15_000 })
    await audit(page, 'profile and PDF split view')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('tab', { name: copy.originalResume, exact: true }).click()
    await expect(page.locator('.pdf-paper[data-rendered="true"]')).toBeVisible({ timeout: 15_000 })
    await audit(page, 'profile mobile PDF tab')
  })

  test(`${language}: axe scans candidate table, column controls, mobile filters and empty results`, async ({ page }) => {
    const copy = language === 'ar' ? ar : en
    await page.addInitScript((value) => { localStorage.setItem('foodcom.language', value) }, language)
    await page.setViewportSize({ width: 1440, height: 900 })
    await signIn(page, language)
    await page.getByRole('navigation', { name: copy.navigation }).getByRole('link', { name: copy.candidates }).click()
    await expect(page.getByRole('table', { name: copy.candidates })).toBeVisible()
    await audit(page, 'candidate table')
    await page.getByRole('button', { name: copy.columns, exact: true }).click()
    await expect(page.getByRole('dialog', { name: copy.columns })).toBeVisible()
    await audit(page, 'candidate column preferences')
    await page.keyboard.press('Escape')
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('button', { name: copy.filters, exact: true }).click()
    await expect(page.getByRole('dialog', { name: copy.filters })).toBeVisible()
    await audit(page, 'mobile candidate filters')
    await page.keyboard.press('Escape')
    await page.getByRole('searchbox', { name: copy.search }).fill('nonexistent synthetic applicant')
    await expect(page.getByRole('heading', { name: copy.noResults })).toBeVisible()
    await audit(page, 'candidate no matches')
  })

  test(`${language}: axe scans desktop, tablet, mobile drawer, showcase, and login`, async ({ page }) => {
    const copy = language === 'ar' ? ar : en
    await page.addInitScript((value) => { localStorage.setItem('foodcom.language', value) }, language)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/login')
    await expect(page.getByRole('heading', { name: copy.login })).toBeVisible()
    await audit(page, 'standalone mobile login')
    await page.setViewportSize({ width: 1440, height: 900 })
    await signIn(page, language)
    await expect(page.locator('h1')).toBeVisible()
    await expect(page.getByRole('table', { name: copy.recentApplications })).toBeVisible()
    await audit(page, 'desktop overview with expanded sidebar')
    await page.locator('.sidebar-toggle').click()
    await expect(page.locator('#desktop-sidebar')).toHaveCSS('width', '64px')
    await audit(page, 'desktop collapsed sidebar')

    await page.setViewportSize({ width: 900, height: 768 })
    await page.goto('/candidates/candidate-1')
    await expect(page.getByRole('heading', { name: 'سلمى الحارثي' })).toBeVisible()
    await audit(page, 'tablet profile information')

    await page.setViewportSize({ width: 390, height: 844 })
    await page.locator('.sidebar-toggle').click()
    await expect(page.getByRole('dialog')).toBeVisible()
    await audit(page, 'mobile navigation drawer')
    await page.keyboard.press('Escape')

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/__showcase')
    await expect(page.locator('h1')).toBeVisible()
    await audit(page, 'development showcase')

    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/dashboard')
    await expect(page.getByRole('table', { name: copy.recentApplications })).toBeVisible()
    await audit(page, 'mobile overview')
  })
}
