import { expect, test } from '@playwright/test'
import { signIn } from './demo-login'

test('candidate profile keeps the document viewer absent until requested and removes it on close', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
  await page.setViewportSize({ width: 1440, height: 900 })
  await signIn(page, 'en')
  await page.goto('/candidates/candidate-3?application=application-3-1')

  await expect(page.getByRole('tab', { name: 'Candidate information', exact: true })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.profile-document-viewer')).toHaveCount(0)
  await expect(page.locator('.profile-grid')).toHaveCount(0)

  await page.getByRole('tab', { name: 'Documents', exact: true }).click()
  await page.getByRole('button', { name: 'View', exact: true }).click()
  await expect(page.locator('.profile-document-viewer')).toBeVisible()
  await expect(page.locator('.pdf-paper[data-rendered="true"]')).toBeVisible()

  await page.getByRole('button', { name: 'Close document preview' }).click()
  await expect(page.locator('.profile-document-viewer')).toHaveCount(0)
  await expect(page.locator('.profile-grid')).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'Documents', exact: true })).toHaveAttribute('aria-selected', 'true')
})
