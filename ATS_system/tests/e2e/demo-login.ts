import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { demoCredentials } from '../../src/features/login/demo-auth'
import { ar, en } from '../../src/shared/i18n/messages'

export async function submitDemoLogin(page: Page, language: 'ar' | 'en', remember = false) {
  const copy = language === 'ar' ? ar : en
  await page.getByRole('textbox', { name: copy.email, exact: true }).fill(demoCredentials.email)
  await page.getByLabel(copy.password, { exact: true }).fill(demoCredentials.password)
  if (remember) await page.getByRole('checkbox', { name: copy.rememberMe }).check()
  await page.getByRole('button', { name: copy.login, exact: true }).click()
  await expect(page).toHaveURL(/\/dashboard$/)
}

export async function signIn(page: Page, language: 'ar' | 'en') {
  await page.goto('/login')
  await submitDemoLogin(page, language)
}
