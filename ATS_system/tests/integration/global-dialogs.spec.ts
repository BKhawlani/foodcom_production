import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'
import { ar, en } from '../../src/shared/i18n/messages'
import { audit } from '../e2e/axe-audit'

const at = '2026-12-10T09:00:00Z'
const job = {
  id: 'qa-job', title: 'QA Kitchen Assistant', department: 'Catering', location: 'QA Office', employment_type: null,
  description: 'Help organize the kitchen.', requirements: 'Experience handling food.', status: 'DRAFT',
}
const task = {
  id: 'qa-task', candidateId: null, candidateName: null, candidateLanguage: null, applicationId: null,
  resumeId: 'qa-resume', status: 'failed', provider: 'gemini', attempts: 1, queuedAt: at, startedAt: at,
  finishedAt: at, retryAt: null, model: 'fixture-model', lastErrorCode: 'PROVIDER_TIMEOUT',
}

async function fixture(page: Page, language: 'en' | 'ar') {
  await page.addInitScript(value => localStorage.setItem('foodcom.language', value), language)
  const jobs = [job]
  const saves: string[] = []
  await page.route('**/api/**', route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname
    const method = request.method()
    const resource = path === '/api/v1/jobs' && method === 'POST' || path === '/api/v1/jobs/qa-job' && method === 'PATCH'
    if (resource) {
      const body = request.postDataJSON()
      const saved = { ...job, ...body, id: method === 'POST' ? 'qa-created-job' : job.id }
      saves.push(method)
      if (method === 'POST') jobs.push(saved)
      else jobs[0] = saved
      return route.fulfill({ json: { schemaVersion: 1, data: saved } })
    }
    const data: Record<string, unknown> = {
      '/api/dashboard/session': {
        email: 'qa@example.com', expiresAt: Date.now() + 120_000, csrfToken: 'a'.repeat(64),
        userId: 'qa-account', name: 'QA User', roleIds: ['super-admin'], permissions: [
          'ats.jobs.read', 'ats.jobs.create', 'ats.jobs.update', 'ats.ai.read', 'ats.ai.retry',
        ],
      },
      '/api/v1/jobs': jobs,
      '/api/dashboard/ai-tasks': {
        items: [task], page: 1, pageSize: Number(url.searchParams.get('pageSize')), total: 1, totalPages: 1,
        asOf: at, statusCounts: null, providerCounts: null,
      },
      '/api/dashboard/ai-tasks/qa-task': task,
    }
    return path in data ? route.fulfill({ json: { schemaVersion: 1, data: data[path] } }) : route.fulfill({ status: 404 })
  })
  return saves
}

async function expectCentered(page: Page, dialog: Locator) {
  await expect(dialog).toBeVisible()
  expect(await dialog.evaluate(element => element.matches(':modal') && !element.classList.contains('drawer'))).toBe(true)
  const viewport = page.viewportSize()!
  const box = (await dialog.boundingBox())!
  expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThan(2)
  expect(Math.abs(box.y + box.height / 2 - viewport.height / 2)).toBeLessThan(2)
  expect(box.width).toBeLessThan(viewport.width)
  expect(box.height).toBeLessThan(viewport.height)
  await expect(page.locator('html')).toHaveCSS('overflow', 'hidden')
}

for (const language of ['en', 'ar'] as const) {
  const copy = language === 'ar' ? ar : en
  test(`jobs and AI task details use centered dialogs in ${language}`, async ({ page }) => {
    await page.setViewportSize(language === 'ar' ? { width: 390, height: 540 } : { width: 1280, height: 800 })
    const saves = await fixture(page, language)
    await page.goto('/jobs')
    await expect(page.locator('html')).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr')
    const create = page.getByRole('button', { name: copy.jobCreate, exact: true })
    await create.focus()
    await page.keyboard.press('Enter')
    const creating = page.getByRole('dialog', { name: copy.jobCreate })
    await expectCentered(page, creating)
    await expect(creating.getByRole('button', { name: copy.close, exact: true })).toBeFocused()
    const save = creating.locator('.modal-footer').getByRole('button', { name: copy.adminSave })
    if (language === 'ar') {
      const inner = creating.locator('.modal-content')
      expect(await inner.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true)
      await inner.evaluate(node => { node.scrollTop = node.scrollHeight })
      await expect(save).toBeInViewport()
    }
    await audit(page, `create job dialog ${language}`)
    await save.click()
    expect(saves).toHaveLength(0)
    await creating.locator('input[name="title"]').fill('QA New Job')
    await page.keyboard.press('Escape')
    const discard = page.getByRole('dialog', { name: copy.adminDiscardChanges })
    await expectCentered(page, discard)
    await discard.getByRole('button', { name: copy.adminKeepEditing }).click()
    await expect(creating.locator('input[name="title"]')).toHaveValue('QA New Job')
    await save.click()
    await expect(creating).toHaveCount(0)
    await expect(create).toBeFocused()
    expect(saves).toEqual(['POST'])

    const actions = page.getByRole('button', { name: copy.adminActionsFor.replace('{{name}}', job.title) })
    await actions.click()
    await page.getByRole('menuitem', { name: copy.adminView }).click()
    const details = page.getByRole('dialog', { name: copy.jobDetails })
    await expectCentered(page, details)
    await expect(details.getByText(job.description)).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(actions).toBeFocused()
    await actions.click()
    await page.getByRole('menuitem', { name: copy.adminEdit, exact: true }).click()
    const editing = page.getByRole('dialog', { name: copy.jobEdit })
    await expectCentered(page, editing)
    await expect(editing.locator('textarea[name="requirements"]')).toHaveValue(job.requirements)
    await editing.locator('textarea[name="requirements"]').fill('Updated requirements')
    await editing.locator('.modal-footer').getByRole('button', { name: copy.adminSave }).click()
    await expect(editing).toHaveCount(0)
    expect(saves).toEqual(['POST', 'PATCH'])

    await page.goto('/ai-monitor')
    const taskButton = page.getByRole('button', { name: copy.queueDetails.replace('{{id}}', task.id) })
    await taskButton.click()
    const taskDetails = page.getByRole('dialog', { name: copy.analysisDetails })
    await expectCentered(page, taskDetails)
    await expect(taskDetails.getByText('fixture-model')).toBeVisible()
    await expect(taskDetails.locator('.modal-footer button')).toBeInViewport()
    await page.keyboard.press('Escape')
    await expect(taskButton).toBeFocused()
  })
}

test('the original PNG tab icon is served and decodes on deep routes', async ({ page }) => {
  await fixture(page, 'en')
  for (const path of ['/login', '/jobs', '/ai-monitor', '/admin/roles']) {
    await page.goto(path)
    const icon = page.locator('link[rel~="icon"]')
    await expect(icon).toHaveCount(1)
    await expect(icon).toHaveAttribute('type', 'image/png')
    const href = (await icon.getAttribute('href'))!
    expect(href).toBe('/brand/favicon.png?v=107fb4c0')
    const response = await page.request.get(href)
    expect(response.status()).toBe(200)
    expect(response.headers()['content-type']).toContain('image/png')
    expect(await page.evaluate(async source => {
      const image = new Image()
      image.src = source
      await image.decode()
      return [image.naturalWidth, image.naturalHeight]
    }, href)).toEqual([48, 48])
  }
})
