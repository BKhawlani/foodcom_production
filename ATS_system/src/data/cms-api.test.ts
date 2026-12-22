import { afterEach, expect, it, vi } from 'vitest'
import { cmsApi, cmsContentSchema, cmsMediaListSchema, cmsMediaUploadResultSchema, cmsSectionSchema, cmsStatusSchema } from './cms-api'
import { apiSessionExpired, DashboardApiError } from './http-dashboard'

afterEach(() => vi.unstubAllGlobals())

it('uses revision pagination, exact revision details and CSRF-protected restoration contracts', async () => {
  const row = { id: 'revision-history', revisionNumber: 3, source: 'editor', createdAt: '2026-12-16T08:00:00Z', createdBy: 'admin',
    createdByName: 'CMS Administrator', isDraft: false, isPublished: false, change: { sectionId: 'home.about', locale: 'en' } }
  const snapshot = { schema_version: 1, locales: ['ar', 'en', 'tr', 'id'], sections: {} }
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, data: { items: [row], page: 2, pageSize: 5, total: 7 } }))
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, data: { ...row, snapshot } }))
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, error: { code: 'CMS_REVISION_CONFLICT' } }, { status: 409 }))
  vi.stubGlobal('fetch', request)
  await expect(cmsApi.revisions(2, 5, new AbortController().signal)).resolves.toMatchObject({ total: 7, items: [row] })
  await expect(cmsApi.revision(row.id, new AbortController().signal)).resolves.toMatchObject({ snapshot })
  await expect(cmsApi.restoreRevision(row.id, 7, 'csrf-token')).rejects.toMatchObject({ status: 409, code: 'CMS_REVISION_CONFLICT' })
  expect(request.mock.calls[0]![0]).toBe('/api/admin/cms/revisions?page=2&pageSize=5')
  const [url, init] = request.mock.calls[2]!
  expect(url).toBe('/api/admin/cms/revisions/revision-history/restore')
  expect(init?.method).toBe('POST')
  expect(init?.headers).toMatchObject({ 'X-CSRF-Token': 'csrf-token' })
  expect(JSON.parse(init?.body as string)).toEqual({ lockVersion: 7 })
  expect(request).toHaveBeenCalledTimes(3)
})

const revision = (id: string, revisionNumber: number, isDraft: boolean, isPublished: boolean) => ({
  id, revisionNumber, source: 'initial', createdAt: '2026-12-16T08:00:00Z', createdBy: null, isDraft, isPublished,
})

const status = {
  contentKey: 'foodcom-site', schemaVersion: 1, lockVersion: 1,
  draft: revision('revision-draft', 1, true, false),
  published: revision('revision-published', 1, false, true),
}

it('parses the actual CMS revision status response and keeps draft distinct from published', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ schemaVersion: 1, data: status }))
  vi.stubGlobal('fetch', request)

  await expect(cmsApi.status(new AbortController().signal)).resolves.toEqual(status)
  expect(request).toHaveBeenCalledExactlyOnceWith('/api/admin/cms/status', expect.objectContaining({
    credentials: 'same-origin', cache: 'no-store', redirect: 'error',
  }))
  expect(cmsStatusSchema.safeParse(status).success).toBe(true)
})

it('uses the existing section list and section detail contracts', async () => {
  const list = { items: [{ id: 'home.hero', content: { slides: [] } }], lockVersion: 2, draftRevisionId: 'draft-2' }
  const detail = { id: 'home.hero', content: { slides: [] }, lockVersion: 2, draftRevisionId: 'draft-2' }
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, data: list }))
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, data: detail }))
  vi.stubGlobal('fetch', request)

  await expect(cmsApi.sections(new AbortController().signal)).resolves.toEqual(list)
  await expect(cmsApi.section('home.hero', new AbortController().signal)).resolves.toEqual(detail)
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    '/api/admin/cms/sections', '/api/admin/cms/sections/home.hero',
  ])
  expect(cmsSectionSchema.safeParse(detail).success).toBe(true)
})

it('types the snapshot endpoint and reports backend authorization and uninitialized errors unchanged', async () => {
  const snapshot = { schema_version: 1, locales: ['ar', 'en', 'tr', 'id'], sections: { 'home.hero': { slides: [] } } }
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, data: { ...status, draftContent: snapshot, publishedContent: snapshot } }))
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, error: { code: 'FORBIDDEN' } }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, error: { code: 'CMS_NOT_INITIALIZED' } }, { status: 503 }))
  vi.stubGlobal('fetch', request)

  await expect(cmsApi.content(new AbortController().signal)).resolves.toMatchObject({
    contentKey: 'foodcom-site', draftContent: snapshot,
  })
  expect(cmsContentSchema.safeParse({ ...status, draftContent: snapshot, publishedContent: snapshot }).success).toBe(true)
  await expect(cmsApi.status(new AbortController().signal)).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' } satisfies Partial<DashboardApiError>)
  await expect(cmsApi.status(new AbortController().signal)).rejects.toMatchObject({ status: 503, code: 'CMS_NOT_INITIALIZED' })
})

it('uses the shared session-expiry event for an unauthorized CMS API response', async () => {
  const events = new EventTarget()
  const expired = vi.fn()
  events.addEventListener(apiSessionExpired, expired)
  vi.stubGlobal('window', events)
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({ schemaVersion: 1, error: { code: 'UNAUTHENTICATED' } }, { status: 401 }),
  ))

  await expect(cmsApi.status(new AbortController().signal)).rejects.toMatchObject({
    status: 401, code: 'UNAUTHENTICATED',
  })
  expect(expired).toHaveBeenCalledOnce()
})

it('sends section replacements and locale patches with the current lock version and CSRF token', async () => {
  const updated = { changed: true, status: { ...status, lockVersion: 2, draft: revision('draft-2', 2, true, false) },
    section: { heading: { values: { ar: 'عنوان', en: 'Heading' } } } }
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, data: updated }))
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, data: updated }))
  vi.stubGlobal('fetch', request)
  const content = { heading: { values: { ar: 'عنوان', en: 'Heading' } } }

  await expect(cmsApi.replaceSection('home.about', 1, content, 'csrf-token')).resolves.toMatchObject({ changed: true })
  await expect(cmsApi.patchSectionLocale('home.about', 'tr', 2, { heading: 'Başlık' }, 'csrf-token')).resolves.toMatchObject({ changed: true })
  expect(request.mock.calls.map(([url, init]) => [url, init?.method, init?.headers, init?.body])).toEqual([
    ['/api/admin/cms/sections/home.about', 'PUT', expect.objectContaining({ 'X-CSRF-Token': 'csrf-token' }), JSON.stringify({ lockVersion: 1, content })],
    ['/api/admin/cms/sections/home.about/locales/tr', 'PATCH', expect.objectContaining({ 'X-CSRF-Token': 'csrf-token' }), JSON.stringify({ lockVersion: 2, content: { heading: 'Başlık' } })],
  ])
})

it('preserves the CMS stale revision conflict contract without retrying', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ schemaVersion: 1, error: { code: 'CMS_REVISION_CONFLICT' } }, { status: 409 }))
  vi.stubGlobal('fetch', request)
  await expect(cmsApi.replaceSection('home.about', 1, {}, 'csrf-token')).rejects.toMatchObject({ status: 409, code: 'CMS_REVISION_CONFLICT' })
  expect(request).toHaveBeenCalledOnce()
})

it('preserves backend forbidden responses for draft mutations without retrying', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json(
    { schemaVersion: 1, error: { code: 'FORBIDDEN' } }, { status: 403 },
  ))
  vi.stubGlobal('fetch', request)
  await expect(cmsApi.replaceSection('home.about', 1, {}, 'csrf-token')).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' })
  expect(request).toHaveBeenCalledOnce()
})

it('reads backend media profiles and paginated media metadata', async () => {
  const profile = { id: 'home-hero-slide-01', version: 1, categories: ['home.hero'], slotId: 'home.hero.slides.slide-01',
    minimumResolution: { width: 1280, height: 854 }, preservesTransparency: true, lossless: false, automaticCropping: true,
    variants: [{ type: 'desktop', width: 1280, height: 854, format: 'webp', quality: 84, crop: true, upscaling: false }] }
  const media = { id: 'source-1', originalFilename: 'hero.jpg', category: 'home.hero', mimeType: 'image/jpeg', byteSize: 1000,
    width: 1400, height: 900, sha256: 'a'.repeat(64), status: 'available', createdAt: '2026-12-16T08:00:00Z' }
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, data: { items: [profile], uploadLimits: { maxBytes: 15_000_000, maxPixels: 40_000_000, maxDimension: 8192 } } }))
    .mockResolvedValueOnce(Response.json({ schemaVersion: 1, data: { items: [media], page: 2, pageSize: 18, total: 37 } }))
  vi.stubGlobal('fetch', request)

  await expect(cmsApi.mediaProfiles(new AbortController().signal)).resolves.toMatchObject({ items: [profile] })
  await expect(cmsApi.mediaList({ page: 2, pageSize: 18, search: 'hero image', category: 'home.hero', profile: profile.id }, new AbortController().signal))
    .resolves.toMatchObject({ items: [media], page: 2, total: 37 })
  expect(request.mock.calls[1]?.[0]).toContain('search=hero+image')
  expect(request.mock.calls[1]?.[0]).toContain('profile=home-hero-slide-01')
})

it('accepts legacy media records with unavailable dimensions while validating all other fields', async () => {
  const legacy = { id: 'media-fc1d73d71e383213b28b163317be25ec8a0d39e446cb64fe43c4c4e37159dc5c',
    originalFilename: 'about-03-mobile.webp', category: 'home.about', mimeType: 'image/webp', byteSize: 255986,
    width: null, height: null, sha256: '9'.repeat(64), status: 'available', createdAt: '2026-12-17T08:54:22.591767+00:00' }
  const result = { items: [legacy], page: 1, pageSize: 18, total: 50 }
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ schemaVersion: 1, data: result }))
  vi.stubGlobal('fetch', request)

  await expect(cmsApi.mediaList({ page: 1, pageSize: 18 }, new AbortController().signal)).resolves.toEqual(result)
  expect(cmsMediaListSchema.safeParse(result).success).toBe(true)
  expect(cmsMediaListSchema.safeParse({ ...result, items: [{ ...legacy, width: 0 }] }).success).toBe(false)
})

it('sends a multipart upload with CSRF and leaves content type boundary to the browser', async () => {
  const media = { id: 'source-1', originalFilename: 'hero.jpg', category: 'home.hero', mimeType: 'image/jpeg', byteSize: 1000,
    width: 1400, height: 900, sha256: 'a'.repeat(64), status: 'available', createdAt: '2026-12-16T08:00:00Z' }
  const variant = { id: 'variant-1', variantId: 'variant-link-1', type: 'desktop', src: 'cms-media/variants/variant.webp',
    mimeType: 'image/webp', targetWidth: 1280, width: 1280, height: 854, byteSize: 800, sha256: 'b'.repeat(64) }
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ schemaVersion: 1, data: {
    media, profile: 'home-hero-slide-01', profileVersion: 1, deduplicated: false, warnings: [], variants: [variant],
  } }, { status: 201 }))
  vi.stubGlobal('fetch', request)
  const file = new File(['image bytes'], 'hero.jpg', { type: 'image/jpeg' })

  await expect(cmsApi.uploadMedia(file, 'home.hero', 'home-hero-slide-01', 'csrf-token')).resolves.toMatchObject({
    profile: 'home-hero-slide-01', variants: [variant],
  })
  const uploadedResult = { media, profile: 'home-hero-slide-01', profileVersion: 1, deduplicated: false, warnings: [], variants: [variant] }
  expect(cmsMediaUploadResultSchema.safeParse(uploadedResult).success).toBe(true)
  expect(cmsMediaUploadResultSchema.safeParse({ ...uploadedResult, media: { ...media, width: null } }).success).toBe(false)
  const [url, init] = request.mock.calls[0]!
  expect(url).toBe('/api/admin/cms/media')
  expect(init?.method).toBe('POST')
  expect(init?.headers).toMatchObject({ 'X-CSRF-Token': 'csrf-token' })
  expect(init?.headers).not.toHaveProperty('Content-Type')
  expect(init?.body).toBeInstanceOf(FormData)
  expect((init?.body as FormData).get('file')).toBe(file)
  expect((init?.body as FormData).get('category')).toBe('home.hero')
  expect((init?.body as FormData).get('profile')).toBe('home-hero-slide-01')
})

it('sends normalized advanced settings and explicit mobile removal with CSRF', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ schemaVersion: 1, error: { code: 'FORBIDDEN' } }, { status: 403 }))
  vi.stubGlobal('fetch', request)
  const settings = { focalX: 0.7, focalY: 0.3, crop: { x: 0.1, y: 0.1, width: 0.6, height: 0.6 },
    mobileFocalX: 0.2, mobileFocalY: 0.6, mobileCrop: null, mobileSourceMediaId: null }
  await expect(cmsApi.regenerateMedia('source-1', 'services', settings, 'csrf-token')).rejects.toMatchObject({ status: 403 })
  const [url, init] = request.mock.calls[0]!
  expect(url).toBe('/api/admin/cms/media/source-1/variants/regenerate')
  expect(init?.headers).toMatchObject({ 'X-CSRF-Token': 'csrf-token' })
  expect(JSON.parse(init?.body as string)).toEqual({ profile: 'services', ...settings })
  const file = new File(['test'], 'original.png', { type: 'image/png' })
  const mobile = new File(['test mobile'], 'mobile.png', { type: 'image/png' })
  await expect(cmsApi.uploadMedia(file, 'home.services', 'services', 'csrf-token', settings, mobile)).rejects.toMatchObject({ status: 403 })
  const form = request.mock.calls[1]![1]!.body as FormData
  expect(form.get('focal_x')).toBe('0.7')
  expect(form.get('mobile_focal_x')).toBe('0.2')
  expect(JSON.parse(String(form.get('crop')))).toEqual(settings.crop)
  expect(form.get('mobile_image')).toBe(mobile)
  expect(form.get('mobile_crop')).toBe('null')
  expect(request).toHaveBeenCalledTimes(2)
})
