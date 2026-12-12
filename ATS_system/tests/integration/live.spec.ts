import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { resumePreviewMediaType } from '../../src/data/resume-preview'

const site = process.env.FOODCOM_WEBSITE_URL ?? 'http://localhost:4321'
const ats = process.env.FOODCOM_ATS_URL ?? 'http://localhost:4317'
const adminEmail = process.env.FOODCOM_E2E_EMAIL
const adminPassword = process.env.FOODCOM_E2E_PASSWORD
const password = `Synthetic-${randomUUID()}`

async function english(page: Page) {
  await page.addInitScript(() => localStorage.setItem('foodcom.language', 'en'))
}

async function signIn(page: Page, email: string, secret: string) {
  await page.goto('/login')
  await page.locator('[name=email]').fill(email)
  await page.locator('[name=password]').fill(secret)
  const response = page.waitForResponse(result =>
    new URL(result.url()).pathname === '/api/dashboard/session' && result.request().method() === 'POST')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  expect((await response).status(), 'ATS sign-in HTTP status').toBe(201)
  await expect(page).toHaveURL(new URL('/', ats).href, { timeout: 15_000 })
}

async function data(page: Page, path: string, method = 'GET', body?: object) {
  return page.evaluate(async ({ path, method, body }) => {
    const options: RequestInit = { method }
    if (method !== 'GET') {
      const response = await fetch('/api/dashboard/session')
      const session = await response.json()
      options.headers = { 'X-CSRF-Token': session.data.csrfToken }
      if (body) {
        (options.headers as Record<string,string>)['Content-Type'] = 'application/json'
        options.body = JSON.stringify(body)
      }
    }
    const response = await fetch(path, options)
    return { status: response.status, payload: response.status === 204 ? null : await response.json() }
  }, { path, method, body })
}

test('four localized pages use FastAPI readiness and anonymous ATS API requests are rejected', async ({ page, request }) => {
  for (const locale of ['ar', 'en', 'tr', 'id']) {
    const configured = page.waitForResponse(response => response.url() === site + '/api/careers/config')
    await page.goto(`${site}/${locale}/careers/`)
    const response = await configured
    expect(response.status()).toBe(200)
    expect((await response.json()).mode).toBe('synthetic')
    await expect(page.locator('html')).toHaveAttribute('lang', locale)
    const button = page.locator('#career-application button[type=submit]')
    await expect(button).toBeEnabled()
    await button.click()
    await expect(page.locator('#career-application input[aria-invalid=true]').first()).toBeVisible()
  }
  expect((await request.get(ats + '/api/dashboard/session')).status()).toBe(401)
  expect((await request.get(ats + '/api/admin/users')).status()).toBe(401)
  const foreign = await request.post(site + '/api/careers/apply', { headers: { Origin: 'https://unrelated.example' }, data: {} })
  expect(foreign.status()).toBe(403)
})

test('synthetic Careers receipt, candidate record, and private PDF', async ({ page, browser }) => {
  const suffix = randomUUID().slice(0, 8)
  const name = `Synthetic Applicant ${suffix}`
  if (process.env.FOODCOM_E2E_FIXTURE_WIDGET === '1') {
    test.info().annotations.push({ type: 'Turnstile', description: 'Browser transport fixture only; backend calls real Siteverify.' })
    await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', route => route.fulfill({
      contentType: 'application/javascript',
      body: 'let callback; window.turnstile={render(_root,options){callback=options.callback;return "fixture"},execute(){queueMicrotask(()=>callback("XXXX.DUMMY.TOKEN.XXXX"))},remove(){}};',
    }))
  }
  await page.goto(site + '/en/careers/')
  await page.locator('[name=fullName]').fill(name)
  await page.locator('[name=email]').fill(`candidate-${suffix}@example.test`)
  await page.locator('[name=phone]').fill('+966500000000')
  await page.locator('[name=resume]').setInputFiles(resolve('src/data/resumes/resume-1-1.pdf'))
  await page.locator('[name=consent]').check()
  const responsePromise = page.waitForResponse(response => response.url() === site + '/api/careers/apply', { timeout: 95_000 })
  await page.locator('#career-application button[type=submit]').click()
  const response = await responsePromise
  expect(response.status(), 'Turnstile and application intake HTTP status').toBe(200)
  const receipt = await response.json()
  expect(receipt).toMatchObject({ success: true, status: 'RECEIVED' })
  await expect(page.getByText(receipt.application_id, { exact: true })).toBeVisible()
  if (process.env.FOODCOM_E2E_FIXTURE_WIDGET === '1') {
    const permit = await response.request().headerValue('x-careers-permit')
    expect(permit).toMatch(/^[a-f0-9]{64}$/)
    const repeated = await page.evaluate(async ({ body, permit }) => {
      const response = await fetch('/api/careers/apply', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Careers-Permit': permit! }, body,
      })
      return { status: response.status, result: await response.json() }
    }, { body: response.request().postData()!, permit })
    expect(repeated).toEqual({ status: 403, result: { success: false, code: 'verification' } })
  }

  if (!adminEmail || !adminPassword) return
  const dashboard = await browser.newPage({ baseURL: ats })
  await english(dashboard)
  try {
    await signIn(dashboard, adminEmail, adminPassword)
    const listResponse = dashboard.waitForResponse(result => new URL(result.url()).pathname === '/api/dashboard/candidates')
    await dashboard.goto('/candidates')
    expect((await listResponse).status(), 'candidate list HTTP status').toBe(200)
    await dashboard.getByRole('searchbox', { name: 'Search' }).fill(name, { timeout: 12_000 })
    await expect(dashboard.getByText(name, { exact: true })).toBeVisible()
    const found = await data(dashboard, `/api/dashboard/candidates?q=${encodeURIComponent(name)}`)
    expect(found.status).toBe(200)
    const candidate = found.payload.data.items[0]
    expect(candidate).toMatchObject({ latestApplicationId: receipt.application_id, phone: '+966500000000', analysisStatus: 'pending' })
    const previewRequest = dashboard.waitForResponse(result => {
      const address = new URL(result.url())
      return address.pathname === `/api/dashboard/resumes/${candidate.resumeId}/content` && address.search === '?disposition=inline'
    })
    await dashboard.goto(`/candidates/${candidate.id}`)
    await expect(dashboard.getByRole('heading', { name, exact: true })).toBeVisible()
    const preview = await previewRequest
    expect(preview.status()).toBe(200)
    expect(preview.headers()['content-type']).toBe(resumePreviewMediaType)
    expect(preview.headers()['content-disposition']).toBe('inline')
    expect(preview.request().headers().range).toBeUndefined()
    await expect(dashboard.getByRole('heading', { name: 'Original resume', exact: true })).toBeVisible()
    const content = await dashboard.request.get(`/api/dashboard/resumes/${candidate.resumeId}/content`, { headers: { Range: 'bytes=0-4' } })
    expect(content.status()).toBe(206)
    expect((await content.body()).toString()).toBe('%PDF-')
    expect((await page.request.get(ats + `/api/dashboard/resumes/${candidate.resumeId}/content`)).status()).toBe(401)
    await expect(dashboard.locator('.profile-pdf .pdf-paper[data-rendered="true"]').first()).toBeVisible({ timeout: 15_000 })
    const download = await dashboard.request.get(`/api/dashboard/resumes/${candidate.resumeId}/content?disposition=attachment`)
    expect(download.status()).toBe(200)
    expect(download.headers()['content-disposition']).toMatch(/^attachment/)
    expect((await download.body()).subarray(0, 5).toString()).toBe('%PDF-')
    await dashboard.getByRole('button', { name: 'Application details', exact: true }).click()
    const application = dashboard.getByRole('dialog')
    await application.locator('[name=status]').selectOption('UNDER_REVIEW')
    await application.locator('[name=notes]').fill('Synthetic integration note')
    await application.getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(application.getByText('Notes updated', { exact: true })).toBeVisible()
    const updated = await data(dashboard, `/api/v1/applications/${receipt.application_id}`)
    expect(updated.payload.data).toMatchObject({ status: 'UNDER_REVIEW', notes: 'Synthetic integration note' })
    const history = await data(dashboard, `/api/v1/applications/${receipt.application_id}/history`)
    expect(history.payload.data.some((event: { new_status: string }) => event.new_status === 'UNDER_REVIEW')).toBeTruthy()
    const task = await data(dashboard, `/api/dashboard/ai-tasks?status=pending&q=${encodeURIComponent(name)}`)
    expect(task.payload.data.items[0]).toMatchObject({ candidateId: candidate.id, status: 'pending' })
    const overview = await data(dashboard, '/api/dashboard/overview?range=7')
    expect(overview.payload.data.newApplications).toBeGreaterThan(0)
  } finally { await dashboard.close() }
})

test('live administrative workflows enforce Viewer permissions and revoke sessions', async ({ page, browser }) => {
  test.skip(!adminEmail || !adminPassword, 'A disposable local Super Admin was not supplied')
  expect(['localhost', '127.0.0.1']).toContain(new URL(ats).hostname)
  const suffix = randomUUID().slice(0, 8)
  const name = `Synthetic Viewer ${suffix}`
  const email = `viewer-${suffix}@example.com`
  await english(page)
  await signIn(page, adminEmail!, adminPassword!)
  await page.goto('/admin/users')
  await page.getByRole('button', { name: 'Create user', exact: true }).click({ timeout: 12_000 })
  const dialog = page.getByRole('dialog')
  await dialog.locator('[name=name]').fill(name)
  await dialog.locator('[name=email]').fill(email)
  await dialog.locator('[name=password]').fill(password)
  await dialog.getByRole('checkbox', { name: 'Viewer', exact: true }).check()
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.getByRole('searchbox', { name: 'Search users' }).fill(name)
  await expect(page.getByText(name, { exact: true })).toBeVisible()
  const found = await data(page, `/api/admin/users?q=${encodeURIComponent(name)}`)
  const user = found.payload.data.items[0]
  expect(user.roleIds).toContain('viewer')

  const viewer = await browser.newPage({ baseURL: ats })
  await english(viewer)
  let roleId: string | undefined
  try {
    await signIn(viewer, email, password)
    expect((await data(viewer, '/api/dashboard/overview')).status).toBe(200)
    expect((await data(viewer, '/api/admin/users')).status).toBe(403)
    await viewer.goto('/admin/users')
    await expect(viewer.getByText('Access denied', { exact: true })).toBeVisible()
    expect((await data(viewer, `/api/admin/users/${user.id}/roles/super-admin`, 'PUT')).status).toBe(403)

    await page.goto('/admin/roles')
    await page.getByRole('button', { name: 'Create custom role', exact: true }).click()
    const roleDialog = page.getByRole('dialog')
    const roleName = `Synthetic Role ${suffix}`
    await roleDialog.locator('[name=name]').fill(roleName)
    await roleDialog.getByRole('checkbox', { name: 'ats.jobs.read', exact: true }).check()
    const created = page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/admin/roles')
    await roleDialog.getByRole('button', { name: 'Save changes', exact: true }).click()
    const result = await created
    expect(result.status()).toBe(201)
    roleId = (await result.json()).data.id
    await expect(roleDialog).not.toBeVisible()
    const entries = await data(page, `/api/admin/roles?q=${encodeURIComponent(roleName)}`)
    const role = entries.payload.data.items[0]
    expect(role.permissionIds).toEqual(['ats.jobs.read'])
    expect((await data(page, `/api/admin/users/${user.id}/roles/${role.id}`, 'PUT')).status).toBe(204)
    expect((await data(page, `/api/admin/roles/${role.id}`, 'PATCH', { name: roleName, permissionIds: [] })).status).toBe(200)
    expect((await data(page, `/api/admin/users/${user.id}/revoke-sessions`, 'POST')).status).toBe(204)
    expect((await data(viewer, '/api/dashboard/session')).status).toBe(401)
    expect((await data(page, `/api/admin/users/${user.id}/deactivate`, 'POST')).status).toBe(200)
    const logs = await data(page, '/api/admin/audit-logs')
    expect(logs.payload.data.items.some((event: { action: string; entity_id: string }) =>
      event.action === 'admin.user_deactivated' && event.entity_id === user.id)).toBeTruthy()
    await page.goto('/admin/audit')
    await expect(page.getByRole('cell', { name: 'admin.user_deactivated', exact: true }).first()).toBeVisible()

    await page.goto('/jobs')
    await page.getByRole('button', { name: 'Create vacancy', exact: true }).click()
    const jobDialog = page.getByRole('dialog')
    const title = `Synthetic Vacancy ${suffix}`
    await jobDialog.locator('[name=title]').fill(title)
    await jobDialog.locator('[name=description]').fill('Synthetic vacancy description')
    await jobDialog.locator('[name=requirements]').fill('Synthetic internal requirements')
    await jobDialog.getByRole('button', { name: 'Save changes', exact: true }).click()
    await expect(jobDialog).not.toBeVisible()
    const jobs = await data(page, '/api/v1/jobs')
    const job = jobs.payload.data.find((item: { title: string }) => item.title === title)
    expect(job).toBeDefined()
    const findPublicJob = async () => {
      const response = await page.request.get(site + '/api/careers/jobs')
      expect(response.status()).toBe(200)
      return (await response.json()).items.find((item: { id: string }) => item.id === job.id)
    }
    const changeVacancy = async (action: string) => {
      await page.getByRole('button', { name: `Actions for ${title}`, exact: true }).click()
      await page.getByRole('menuitem', { name: action, exact: true }).click()
      await page.getByRole('dialog', { name: action, exact: true }).getByRole('button', { name: action, exact: true }).click()
      await expect(page.getByRole('dialog', { name: action, exact: true })).not.toBeVisible()
    }
    try {
      expect(await findPublicJob()).toBeUndefined()
      await changeVacancy('Open vacancy')
      const open = await findPublicJob()
      expect(open).toMatchObject({ title, description: 'Synthetic vacancy description' })
      expect(open).not.toHaveProperty('requirements')
      await changeVacancy('Close vacancy')
      expect(await findPublicJob()).toBeUndefined()
    } finally {
      await data(page, `/api/v1/jobs/${job.id}`, 'DELETE')
    }
  } finally {
    try {
      expect((await data(page, `/api/admin/users/${user.id}`, 'DELETE')).status).toBe(200)
      if (roleId) expect((await data(page, `/api/admin/test-roles/${roleId}`, 'DELETE')).status).toBe(204)
    } finally { await viewer.close() }
  }
})

test('native resume preview preserves bytes, permissions, and viewer cleanup', async ({ page, browser }) => {
  test.skip(!adminEmail || !adminPassword, 'A disposable local Super Admin was not supplied')
  expect(['localhost', '127.0.0.1']).toContain(new URL(ats).hostname)
  await english(page)
  await signIn(page, adminEmail!, adminPassword!)
  const found = await data(page, '/api/dashboard/candidates?q=Synthetic%20Applicant')
  expect(found.status).toBe(200)
  const candidate = found.payload.data.items.find((item: { name: string; email: string | null; resumeId: string | null }) =>
    /^Synthetic Applicant [a-f0-9]{8}$/.test(item.name) && /^candidate-[a-f0-9]{8}@example\.test$/.test(item.email ?? '') && item.resumeId)
  expect(candidate, 'Run the synthetic Careers test at least once to seed a PDF').toBeDefined()
  const profile = `/candidates/${candidate.id}`
  const content = `/api/dashboard/resumes/${candidate.resumeId}/content`
  const rendered = '.profile-pdf .pdf-paper[data-rendered="true"]'
  const previewResponse = page.waitForResponse(response => new URL(response.url()).pathname === content)
  await page.goto(profile)
  const preview = await previewResponse
  expect(preview.status()).toBe(200)
  expect(preview.request().resourceType()).toBe('fetch')
  expect(preview.request().headers().accept).toBe(resumePreviewMediaType)
  expect(new URL(preview.url()).search).toBe('?disposition=inline')
  expect(preview.headers()['content-disposition']).toBe('inline')
  expect(preview.headers()['cache-control']).toBe('private, no-store')
  expect(preview.headers()['content-type']).toBe(resumePreviewMediaType)
  await expect(page.locator(rendered)).toBeVisible({ timeout: 15_000 })
  const zoom = await page.locator('.pdf-zoom').textContent()
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
  await expect(page.locator('.pdf-zoom')).not.toHaveText(zoom ?? '')
  await page.getByRole('button', { name: 'Next page', exact: true }).click()
  await expect(page.locator('.profile-pdf .pdf-paper[aria-label="Page 2 of 2"][data-rendered="true"]')).toBeVisible()

  const downloadPath = content + '?disposition=attachment'
  await expect(page.getByRole('link', { name: 'Download original PDF', exact: true })).toHaveAttribute('href', downloadPath)
  const attachment = await page.request.get(downloadPath)
  expect(attachment.status()).toBe(200)
  expect(attachment.headers()['content-disposition']).toMatch(/^attachment;.*\.pdf/i)
  expect(await attachment.body()).toEqual(await preview.body())

  const viewerEmail = `pdf-viewer-${randomUUID().slice(0, 8)}@example.com`
  const created = await data(page, '/api/admin/users', 'POST', {
    name: 'Synthetic PDF Viewer', email: viewerEmail, password, roleIds: ['viewer'],
  })
  expect(created.status).toBe(201)
  const viewerId = created.payload.data.id
  const viewer = await browser.newPage({ baseURL: ats, viewport: { width: 390, height: 844 } })
  try {
    const viewerSession = await viewer.request.post('/api/dashboard/session', {
      headers: { Origin: ats }, data: { email: viewerEmail, password, remember: false },
    })
    expect(viewerSession.status()).toBe(201)
    await viewer.addInitScript(() => localStorage.setItem('foodcom.language', 'ar'))
    await viewer.goto(profile)
    await expect(viewer.locator('html')).toHaveAttribute('dir', 'rtl')
    await expect(viewer.locator('.profile-pdf')).toHaveCount(0)
    await viewer.getByRole('tab', { name: 'السيرة الذاتية الأصلية', exact: true }).click()
    await expect(viewer.locator(rendered)).toBeVisible({ timeout: 15_000 })
    await expect(viewer.locator('.profile-pdf a[href$="disposition=attachment"]')).toHaveCount(0)
    const deniedDownload = await viewer.request.get(content + '?disposition=attachment')
    expect(deniedDownload.status()).toBe(404)
    expect((await deniedDownload.json()).error.code).toBe('NOT_FOUND')
    await viewer.getByRole('tab', { name: 'بيانات المتقدم', exact: true }).click()
    await expect(viewer.locator('.profile-pdf')).toHaveCount(0)
    await expect.poll(() => viewer.workers().filter(worker => worker.url().includes('pdf.worker')).length).toBe(0)
    const anonymous = await browser.newContext({ baseURL: ats })
    try {
      expect((await anonymous.request.get(content + '?disposition=inline', { headers: { Accept: resumePreviewMediaType } })).status()).toBe(401)
    } finally { await anonymous.close() }
  } finally {
    await viewer.close()
    expect((await data(page, `/api/admin/users/${viewerId}`, 'DELETE')).status).toBe(200)
  }
})
