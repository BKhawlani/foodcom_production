import { afterEach, expect, it, vi } from 'vitest'
import { apiSessionExpired, DashboardApiError, httpDashboard } from './http-dashboard'
import { atsManagement, management } from './management-api'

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
  const read = httpDashboard.candidate('candidate-2', null, 'en', new AbortController().signal)
  await expect(read).rejects.toBeInstanceOf(DashboardApiError)
  await expect(read).rejects.toMatchObject({ status: 502, code: 'INVALID_RESPONSE' })
})

it('notifies the session guard when an authenticated mutation is rejected after revocation', async () => {
  const windowEvents = new EventTarget()
  const expire = vi.fn()
  windowEvents.addEventListener(apiSessionExpired, expire)
  vi.stubGlobal('window', windowEvents)
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(Response.json({ error: { code: 'UNAUTHENTICATED' } }, { status: 401 })))

  await expect(management.updateApplication('application-2', { notes: 'Synthetic' }, 'fixture-csrf'))
    .rejects.toMatchObject({ status: 401, code: 'UNAUTHENTICATED' })
  expect(expire).toHaveBeenCalledTimes(1)
})

it('accepts minimal and read-authorized mutation responses in the existing envelope', async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, data: { id: 'application-2' } }))
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, data: {
      id: 'application-2', candidate_id: 'candidate-2', status: 'RECEIVED', notes: 'Synthetic',
    } }))
  vi.stubGlobal('fetch', request)
  const update = () => management.updateApplication('application-2', { notes: 'Synthetic' }, 'fixture-csrf')
  await expect(update()).resolves.toEqual({ id: 'application-2' })
  await expect(update()).resolves.toMatchObject({ id: 'application-2', notes: 'Synthetic' })
})

it('links a shared account with CSRF and accepts a bodyless success', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal('fetch', request)
  const link = { email: 'fixture@example.com', roleId: 'viewer' }
  await expect(atsManagement.link(link, 'fixture-csrf')).resolves.toBeUndefined()
  expect(request).toHaveBeenCalledExactlyOnceWith('/api/v1/ats-users/link', expect.objectContaining({
    method: 'POST', credentials: 'same-origin', body: JSON.stringify(link),
    headers: expect.objectContaining({ 'X-CSRF-Token': 'fixture-csrf' }),
  }))
})
