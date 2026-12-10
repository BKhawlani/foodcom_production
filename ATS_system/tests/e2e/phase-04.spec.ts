import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { DEMO_SESSION_KEY, demoCredentials } from '../../src/features/login/demo-auth'
import { formatDate, formatNumber } from '../../src/shared/i18n'
import { ar, en } from '../../src/shared/i18n/messages'
import { signIn, submitDemoLogin } from './demo-login'

const reference = new Date('2026-12-09T12:00:00Z')
const desktop = { width: 1440, height: 900 }
const tablet = { width: 900, height: 768 }
const mobile = { width: 390, height: 844 }

async function capture(page: Page, name: string) {
  await page.evaluate(async () => { await document.fonts.ready })
  await page.screenshot({ path: `output/playwright/phase-04-${name}.png`, fullPage: true, animations: 'disabled' })
}

async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

function metric(page: Page, label: string) {
  return page.locator('.overview-metric').filter({ has: page.getByText(label, { exact: true }) }).locator('.metric-value')
}

for (const language of ['ar', 'en'] as const) {
  const copy = language === 'ar' ? ar : en
  const count = (value: number) => formatNumber(value, language)

  test(`${language}: login and overview render across desktop, tablet and mobile`, async ({ page }) => {
    await page.clock.setFixedTime(reference)
    await page.setViewportSize(desktop)
    await page.goto('/login')
    if (language === 'en') await page.getByRole('button', { name: /تغيير اللغة English/ }).click()
    await expect(page.getByRole('heading', { name: copy.login })).toBeVisible()
    await expect(page.locator('html')).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr')
    await capture(page, `login-${language}`)
    await page.setViewportSize(tablet)
    await expectNoOverflow(page)
    await expect(page.getByLabel(copy.password, { exact: true })).toBeVisible()
    await page.setViewportSize(mobile)
    await expectNoOverflow(page)
    await capture(page, `login-${language}-mobile`)

    await page.setViewportSize(desktop)
    await submitDemoLogin(page, language, language === 'en')
    await expect(page.getByRole('heading', { name: copy.overview })).toBeVisible()
    await expect(metric(page, copy.totalCandidates)).toHaveText(count(18))
    await expect(metric(page, copy.newApplications)).toHaveText(count(33))
    await expect(metric(page, copy.analyzedResumes)).toHaveText(count(27))
    await expect(metric(page, copy.awaitingResumes)).toHaveText(count(3))
    const activity = page.getByRole('region', { name: copy.activityHeading })
    await expect(activity).toHaveAccessibleDescription(copy.activityDaily)
    const bars = activity.locator('path.recharts-rectangle:visible')
    await expect(bars.first()).toBeVisible()
    await expectNoOverflow(page)
    await page.mouse.move(2, 2)
    await capture(page, `overview-${language}`)
    await bars.first().hover()
    await expect(activity.locator('.recharts-tooltip-wrapper')).toBeVisible()
    const xTicks = activity.locator('svg text')
    const oldestX = Number(await xTicks.filter({ hasText: formatDate('2026-11-10T00:00:00Z', language, 'axis') }).getAttribute('x'))
    const latestX = Number(await xTicks.filter({ hasText: formatDate(reference, language, 'axis') }).getAttribute('x'))
    expect(language === 'ar' ? oldestX > latestX : oldestX < latestX).toBe(true)
    await page.mouse.move(2, 2)

    const dateRange = page.getByRole('combobox', { name: copy.dateRange })
    await dateRange.selectOption('7')
    await expect(metric(page, copy.newApplications)).toHaveText(count(9))
    await expect(metric(page, copy.analyzedResumes)).toHaveText(count(4))
    await page.getByText(copy.activityTable, { exact: true }).click()
    await expect(activity.getByRole('row')).toHaveCount(8)
    await page.getByText(copy.activityTable, { exact: true }).click()
    await dateRange.selectOption('90')
    await expect(metric(page, copy.newApplications)).toHaveText(count(47))
    await expect(activity).toHaveAccessibleDescription(copy.activityWeekly)
    await dateRange.selectOption('all')
    await expect(metric(page, copy.newApplications)).toHaveText(count(53))
    await expect(metric(page, copy.analyzedResumes)).toHaveText(count(46))
    await expect(page.getByRole('region', { name: copy.professionalFields }).getByText(copy.fieldUnspecified, { exact: true })).toBeVisible()
    await dateRange.selectOption('30')

    await page.setViewportSize(tablet)
    await expectNoOverflow(page)
    expect(await page.locator('.overview-metrics').evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(2)
    await page.setViewportSize(mobile)
    await expectNoOverflow(page)
    expect(await page.locator('.overview-metrics').evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').length)).toBe(2)
    await expect(bars.first()).toBeVisible()
    await capture(page, `overview-${language}-mobile`)

    const recent = page.getByRole('table', { name: copy.recentApplications })
    await expect(recent.getByRole('row')).toHaveCount(7)
    await recent.getByRole('link', { name: 'سلمى الحارثي' }).click()
    await expect(page).toHaveURL(/\/candidates\/candidate-1$/)
    await expect(page.getByRole('heading', { name: 'سلمى الحارثي' })).toBeVisible()
    await page.goBack()
    await page.getByRole('link', { name: copy.viewCandidates }).click()
    await expect(page).toHaveURL(/\/candidates$/)
    await page.goBack()
    await page.getByRole('link', { name: copy.viewMonitor }).click()
    await expect(page).toHaveURL(/\/ai-monitor$/)

    const storage = await page.evaluate((key) => ({ tab: sessionStorage.getItem(key), remembered: localStorage.getItem(key) }), DEMO_SESSION_KEY)
    expect(language === 'ar' ? storage.remembered : storage.tab).toBeNull()
    const marker = language === 'ar' ? storage.tab : storage.remembered
    expect(JSON.parse(marker ?? 'null')).toEqual({ expiresAt: expect.any(Number) })
    await page.reload()
    await expect(page.getByRole('heading', { name: copy.monitor })).toBeVisible()
  })
}

test('validates inputs, rejects invalid credentials, and protects routes after sign-out', async ({ page }) => {
  await page.goto('/candidates/candidate-1')
  await expect(page).toHaveURL(/\/login$/)
  const submit = page.getByRole('button', { name: ar.login, exact: true })
  const email = page.getByRole('textbox', { name: ar.email })
  const password = page.getByLabel(ar.password, { exact: true })
  await submit.click()
  await expect(email).toBeFocused()
  await expect(email).toHaveAccessibleDescription(ar.invalidEmail)
  await expect(password).toHaveAccessibleDescription(ar.requiredPassword)
  await email.fill(demoCredentials.email)
  await password.fill('incorrect')
  await page.getByRole('button', { name: ar.showPassword }).click()
  await expect(password).toHaveAttribute('type', 'text')
  await page.getByRole('button', { name: ar.hidePassword }).click()
  await expect(password).toHaveAttribute('type', 'password')
  await submit.click()
  await expect(page.getByRole('button', { name: ar.signingIn })).toBeDisabled()
  await expect(page.getByRole('alert')).toHaveText(ar.demoAuthError)
  await submitDemoLogin(page, 'ar', true)
  await page.locator('#desktop-sidebar').getByRole('button', { name: ar.signOut }).click()
  await expect(page).toHaveURL(/\/login$/)
  expect(await page.evaluate((key) => [sessionStorage.getItem(key), localStorage.getItem(key)], DEMO_SESSION_KEY)).toEqual([null, null])
  await page.goto('/dashboard')
  await expect(page).toHaveURL(/\/login$/)
})

test('loads skeletons, recovers from a simulated read failure, and handles empty data', async ({ page }) => {
  await page.clock.setFixedTime(reference)
  await signIn(page, 'ar')
  await page.goto('/dashboard?demoData=error')
  await expect(page.getByText(ar.dashboardLoading, { exact: true })).toBeAttached()
  await expect(page.locator('.overview-loading .skeleton').first()).toBeVisible()
  await expect(page.getByRole('alert')).toContainText(ar.dashboardError)
  await expect(page.locator('.overview-metric')).toHaveCount(0)
  await page.getByRole('button', { name: ar.retry }).click()
  await expect(metric(page, ar.newApplications)).toHaveText(formatNumber(33, 'ar'))
  await page.goto('/dashboard?demoData=empty')
  await expect(page.getByRole('heading', { name: ar.dashboardEmpty })).toBeVisible()
  await expect(metric(page, ar.totalCandidates)).toHaveText(formatNumber(0, 'ar'))
  await expect(page.locator('.activity-chart')).toHaveCount(0)
  await expect(page.getByRole('table')).toHaveCount(0)
})
