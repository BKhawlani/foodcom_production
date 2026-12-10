import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { signIn, submitDemoLogin } from './demo-login'

const screenshotDirectory = 'output/playwright'

async function capture(page: Page, name: string) {
  await page.evaluate(async () => { await document.fonts.ready })
  await page.screenshot({ path: `${screenshotDirectory}/${name}.png`, fullPage: true, animations: 'disabled' })
}

async function expectNoOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  expect(overflow).toBe(false)
}

const viewports = { desktop: { width: 1440, height: 900 }, tablet: { width: 900, height: 768 }, mobile: { width: 390, height: 844 } }

for (const language of ['ar', 'en'] as const) {
  const arabic = language === 'ar'
  const nav = arabic ? 'التنقّل الرئيسي' : 'Main navigation'
  const overview = arabic ? 'نظرة عامة' : 'Overview'
  const collapse = arabic ? 'طي الشريط الجانبي' : 'Collapse sidebar'
  const expand = arabic ? 'توسيع الشريط الجانبي' : 'Expand sidebar'
  const openNavigation = arabic ? 'فتح قائمة التنقّل' : 'Open navigation'
  const candidates = arabic ? 'المتقدمون' : 'Candidates'

  test(`${language}: desktop direction, persistent rail, and screenshots`, async ({ page }) => {
    await page.setViewportSize(viewports.desktop)
    await signIn(page, 'ar')
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar')
    if (!arabic) await page.getByRole('button', { name: /تغيير اللغة English/ }).click()
    await expect(page.locator('html')).toHaveAttribute('lang', language)
    await expect(page.locator('html')).toHaveAttribute('dir', arabic ? 'rtl' : 'ltr')
    await expect(page.getByRole('heading', { name: overview })).toBeVisible()
    const sidebar = page.locator('#desktop-sidebar')
    await expect(sidebar).toHaveCSS('width', '232px')
    expect((await sidebar.boundingBox())?.x).toBe(arabic ? 1208 : 0)
    await expect(page.getByRole('navigation', { name: nav }).getByRole('link', { name: overview })).toHaveAttribute('aria-current', 'page')
    await expectNoOverflow(page)
    await capture(page, `desktop-${language}-expanded`)
    await page.getByRole('button', { name: collapse }).click()
    await expect(sidebar).toHaveCSS('width', '64px')
    await capture(page, `desktop-${language}-collapsed`)
    const candidateLink = page.getByRole('navigation', { name: nav }).getByRole('link', { name: candidates })
    await candidateLink.focus()
    await expect(candidateLink.locator('..').locator('.tooltip-content')).toHaveCSS('opacity', '1')
    await page.keyboard.press('Escape')
    await expect(candidateLink.locator('..').locator('.tooltip-content')).toHaveCSS('opacity', '0')
    await page.reload()
    await expect(page.getByRole('button', { name: expand })).toHaveAttribute('aria-expanded', 'false')
    await expect(page.locator('html')).toHaveAttribute('lang', language)
  })

  test(`${language}: tablet collapse and mobile drawer focus`, async ({ page }) => {
    await page.addInitScript((value) => { localStorage.setItem('foodcom.language', value) }, language)
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.setViewportSize(viewports.tablet)
    await signIn(page, language)
    await page.goto('/candidates')
    await expect(page.getByRole('heading', { name: candidates })).toBeVisible()
    await expect(page.locator('#desktop-sidebar')).toHaveCSS('width', '64px')
    await capture(page, `tablet-${language}`)
    await page.getByRole('button', { name: expand }).click()
    await expect(page.locator('#desktop-sidebar')).toHaveCSS('width', '232px')
    await expectNoOverflow(page)
    await page.setViewportSize(viewports.mobile)
    await expect(page.locator('#desktop-sidebar')).toHaveCount(0)
    const trigger = page.getByRole('button', { name: openNavigation })
    await trigger.focus()
    await page.keyboard.press('Enter')
    const drawer = page.getByRole('dialog', { name: nav })
    await expect(drawer).toBeVisible()
    await expect(drawer.getByRole('button', { name: arabic ? 'إغلاق قائمة التنقّل' : 'Close navigation' })).toBeFocused()
    const bounds = await drawer.boundingBox()
    expect(bounds?.x).toBe(arabic ? viewports.mobile.width - (bounds?.width ?? 0) : 0)
    await expectNoOverflow(page)
    await capture(page, `mobile-${language}-drawer`)
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await expect(trigger).toBeFocused()
    await page.keyboard.press('Enter')
    await drawer.getByRole('link', { name: arabic ? 'مراقبة التحليل' : 'AI Monitor' }).click()
    await expect(page).toHaveURL(/\/ai-monitor$/)
    await expect(drawer).toBeHidden()
    await expect(page.getByRole('main')).toBeFocused()
  })

  test(`${language}: component showcase and keyboard behavior`, async ({ page }) => {
    await page.addInitScript((value) => { localStorage.setItem('foodcom.language', value) }, language)
    await page.setViewportSize(viewports.desktop)
    await signIn(page, language)
    await page.goto('/__showcase')
    await expect(page.getByRole('heading', { name: arabic ? 'معرض المكوّنات' : 'Component showcase' })).toBeVisible()
    await expectNoOverflow(page)
    await capture(page, `showcase-${language}`)
    const dialogTrigger = page.getByRole('button', { name: arabic ? 'فتح نافذة حوار' : 'Open dialog' })
    await dialogTrigger.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    for (let index = 0; index < 3; index += 1) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => document.activeElement === document.body || !!document.activeElement?.closest('dialog'))).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(dialogTrigger).toBeFocused()
    const menuTrigger = page.getByRole('button', { name: arabic ? 'الإجراءات' : 'Actions', exact: true })
    await menuTrigger.focus()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem').first()).toBeFocused()
    await page.keyboard.press('End')
    await expect(page.getByRole('menuitem').last()).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(menuTrigger).toBeFocused()
    const activity = page.getByRole('tab', { name: arabic ? 'النشاط' : 'Activity' })
    await activity.focus()
    await page.keyboard.press(arabic ? 'ArrowLeft' : 'ArrowRight')
    await expect(page.getByRole('tab', { name: arabic ? 'التفاصيل' : 'Details' })).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Home')
    await expect(activity).toBeFocused()
    await page.getByRole('button', { name: arabic ? 'الصفحة التالية' : 'Next page' }).click()
    await expect(page.getByRole('table').getByText('Maya Hassan')).toBeVisible()
    await page.getByRole('searchbox').fill('Nadia')
    await expect(page.getByRole('table').getByText('Nadia Karim')).toBeVisible()
    await page.getByRole('button', { name: arabic ? 'مسح البحث' : 'Clear search' }).click()
    await expect(page.getByRole('searchbox')).toBeFocused()
    await expect(page.getByRole('searchbox')).toHaveValue('')
    await page.setViewportSize(viewports.mobile)
    await expectNoOverflow(page)
  })
}

test('deep link, breadcrumb, history, skip link and mock sign-out', async ({ page }) => {
  await signIn(page, 'ar')
  await page.goto('/candidates/candidate-1')
  await expect(page.getByRole('heading', { name: 'سلمى الحارثي' })).toBeVisible()
  await page.keyboard.press('Tab')
  const skipLink = page.getByRole('link', { name: 'الانتقال إلى المحتوى الرئيسي' })
  await expect(skipLink).toBeFocused()
  await expect(skipLink).toHaveCSS('outline-style', 'solid')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('main')).toBeFocused()
  await expect(page.getByRole('navigation', { name: 'التنقّل الرئيسي' }).getByRole('link', { name: 'المتقدمون' })).toHaveAttribute('aria-current', 'page')
  await page.getByRole('navigation', { name: 'مسار التنقّل' }).getByRole('link', { name: 'المتقدمون' }).click()
  await expect(page).toHaveURL(/\/candidates$/)
  await page.goBack()
  await expect(page.getByRole('heading', { name: 'سلمى الحارثي' })).toBeVisible()
  await page.goForward()
  await expect(page.getByRole('heading', { name: 'المتقدمون' })).toBeVisible()
  await page.getByRole('button', { name: 'قائمة الحساب' }).click()
  await page.getByRole('menuitem', { name: 'تسجيل الخروج' }).click()
  await expect(page).toHaveURL(/\/login$/)
  await expect(page.getByRole('heading', { name: 'تسجيل الدخول' })).toBeVisible()
  await expect(page.locator('#desktop-sidebar')).toHaveCount(0)
  await submitDemoLogin(page, 'ar')
  await expect(page).toHaveURL(/\/dashboard$/)
})
