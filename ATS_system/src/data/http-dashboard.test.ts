import { afterEach, expect, it, vi } from 'vitest'
import { DashboardApiError, httpDashboard } from './http-dashboard'

afterEach(() => vi.unstubAllGlobals())

it('cancels endpoint requests and does not issue a replacement read', async () => {
  const request = vi.fn<typeof fetch>(async (_path, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
  }))
  vi.stubGlobal('fetch', request)
  const controller = new AbortController()
  const pending = httpDashboard.candidates({ page: 2, pageSize: 25, q: 'سلمى' }, controller.signal)
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect(request).toHaveBeenCalledExactlyOnceWith('/api/dashboard/candidates?page=2&pageSize=25&q=%D8%B3%D9%84%D9%85%D9%89', expect.objectContaining({
    credentials: 'same-origin', redirect: 'error',
  }))
})

it('rejects a successful HTTP response containing the wrong scoped candidate', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ schemaVersion: 1, data: {
    candidate: { id: 'candidate-other', language: null, submitted: { name: 'Fixture', email: null, phone: null, city: null, country: null, nationality: null } },
    applications: [], totalApplications: 0, selectedApplicationId: null, latestApplicationId: null,
    extraction: null, analysis: null, navigation: null,
  } }))
  vi.stubGlobal('fetch', request)
  const read = httpDashboard.candidate('candidate-2', null, new AbortController().signal)
  await expect(read).rejects.toBeInstanceOf(DashboardApiError)
  await expect(read).rejects.toMatchObject({ status: 502, code: 'INVALID_RESPONSE' })
})
