import { randomUUID } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { resumePreviewMediaType } from '../src/data/resume-preview'

const prefixes = /^\/api\/(?:dashboard|admin|account|v1)(?:\/|$)/
const inlineResumePath = /^\/api\/dashboard\/resumes\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/content\?disposition=inline$/
const forwarded = ['accept', 'origin', 'cookie', 'x-csrf-token', 'content-length', 'content-type', 'range', 'sec-fetch-site', 'referer'] as const

export function runtimeBackend(value: string | undefined, local: boolean) {
  const endpoint = URL.parse(value ?? (local ? 'http://localhost:8000' : ''))
  if (!endpoint || endpoint.href !== endpoint.origin + '/') throw new Error('Invalid backend origin')
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
  if (!(endpoint.protocol === 'https:' || (local && loopback && endpoint.protocol === 'http:'))) throw new Error('Invalid backend origin')
  return endpoint
}

export function localHost(request: IncomingMessage) {
  const port = request.socket.localPort
  const host = request.headers.host
  return host === `localhost:${port}` || host === `127.0.0.1:${port}`
}

export function localRequestAllowed(request: IncomingMessage) {
  return localHost(request) && (
    ['GET', 'HEAD'].includes(request.method ?? '') ||
      (request.headers.origin === `http://${request.headers.host}` && request.headers['sec-fetch-site'] !== 'cross-site')
  )
}

export function proxyError(response: ServerResponse, status: number, code: string) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' })
  response.end(JSON.stringify({ schemaVersion: 1, error: { code, requestId: randomUUID() } }))
}

export function proxyDashboard(request: IncomingMessage, response: ServerResponse, destination: URL, local: boolean) {
  const path = request.url ?? ''
  if (!prefixes.test(path)) return false
  if (local && !localRequestAllowed(request)) {
    proxyError(response, 403, 'FORBIDDEN')
    return true
  }
  const headers: Record<string, string> = {}
  for (const key of forwarded) {
    const value = request.headers[key]
    if (typeof value === 'string') headers[key] = value
  }
  if (local && headers.origin && destination.protocol === 'http:') headers.origin = destination.origin
  const preview = request.method === 'GET' && headers.accept === resumePreviewMediaType && inlineResumePath.test(path)
  const send = destination.protocol === 'https:' ? httpsRequest : httpRequest
  const upstream = send(destination, { path, method: request.method, headers }, incoming => {
    const selected = Object.fromEntries(Object.entries(incoming.headers).filter(([key]) =>
      !['connection', 'transfer-encoding', 'keep-alive', 'upgrade', 'server'].includes(key)))
    if (preview && incoming.statusCode === 200 && selected['content-type'] === 'application/pdf' &&
        typeof selected['content-disposition'] === 'string' && /^inline(?:;|$)/i.test(selected['content-disposition'])) {
      selected['content-type'] = resumePreviewMediaType
      selected['content-disposition'] = 'inline'
      selected.vary = selected.vary ? `${selected.vary}, Accept` : 'Accept'
    }
    response.writeHead(incoming.statusCode ?? 502, selected)
    incoming.on('error', () => response.destroy())
    incoming.pipe(response)
  })
  const imageProcessing = request.method === 'POST' && /^\/api\/admin\/cms\/media(?:\/[^/]+\/variants\/regenerate)?$/.test(path)
  upstream.setTimeout(imageProcessing ? 95_000 : 30_000, () => upstream.destroy())
  upstream.on('error', () => {
    if (response.headersSent) response.destroy()
    else proxyError(response, 502, 'UPSTREAM_UNAVAILABLE')
  })
  response.once('close', () => upstream.destroy())
  request.pipe(upstream)
  return true
}
