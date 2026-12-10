import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { resumePreviewMediaType } from '../src/data/resume-preview'
import { proxyDashboard } from './runtime-proxy'

const original = Buffer.from('%PDF-1.7\n\x00\xff\r\nsynthetic\n%%EOF', 'latin1')
const path = '/api/dashboard/resumes/synthetic/content'
const session = 'recruitment_session=synthetic-fixture'

function listen(server: Server) {
  return new Promise<URL>(resolve => server.listen(0, '127.0.0.1', () => {
    resolve(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
  }))
}

const upstream = createServer((request, response) => {
  if (request.headers.cookie !== session) {
    response.writeHead(401, { 'content-type': 'application/json' })
    return response.end('{"schemaVersion":1,"error":{"code":"UNAUTHENTICATED"}}')
  }
  const attachment = request.url === path + '?disposition=attachment'
  const partial = request.headers.range === 'bytes=0-4'
  const bytes = partial ? original.subarray(0, 5) : original
  response.writeHead(partial ? 206 : 200, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `${attachment ? 'attachment' : 'inline'}; filename="synthetic.pdf"`,
    'Content-Length': bytes.length,
    'Cache-Control': 'private, no-store',
    'Accept-Ranges': 'bytes',
    ...(partial ? { 'Content-Range': `bytes 0-4/${original.length}` } : {}),
  })
  response.end(bytes)
})
const gateway = createServer((request, response) => {
  if (!proxyDashboard(request, response, destination, true)) response.writeHead(404).end()
})
let destination: URL
let origin: URL

beforeAll(async () => {
  destination = await listen(upstream)
  origin = await listen(gateway)
})

afterAll(async () => {
  await Promise.all([gateway, upstream].map(server => new Promise<void>(resolve => server.close(() => resolve()))))
})

it('forwards authenticated preview bytes unchanged and describes them as an inline view', async () => {
  const response = await fetch(new URL(path + '?disposition=inline', origin), {
    headers: { Cookie: session, Accept: resumePreviewMediaType },
  })
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toBe(resumePreviewMediaType)
  expect(response.headers.get('content-disposition')).toBe('inline')
  expect(response.headers.get('content-length')).toBe(String(original.length))
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(Buffer.from(await response.arrayBuffer())).toEqual(original)
})

it('preserves attachment, range, and unauthorized responses', async () => {
  const request = (suffix: string, extra: Record<string, string>) => fetch(new URL(path + suffix, origin), {
    headers: { Accept: resumePreviewMediaType, ...extra },
  })
  const attachment = await request('?disposition=attachment', { Cookie: session })
  expect(attachment.status).toBe(200)
  expect(attachment.headers.get('content-type')).toBe('application/pdf')
  expect(attachment.headers.get('content-disposition')).toBe('attachment; filename="synthetic.pdf"')
  expect(Buffer.from(await attachment.arrayBuffer())).toEqual(original)

  const range = await request('?disposition=inline', { Cookie: session, Range: 'bytes=0-4' })
  expect(range.status).toBe(206)
  expect(range.headers.get('content-type')).toBe('application/pdf')
  expect(range.headers.get('content-range')).toBe(`bytes 0-4/${original.length}`)
  expect(await range.text()).toBe('%PDF-')

  const unauthorized = await request('?disposition=inline', {})
  expect(unauthorized.status).toBe(401)
  expect(unauthorized.headers.get('content-type')).toBe('application/json')
  expect((await unauthorized.json()).error.code).toBe('UNAUTHENTICATED')
})
