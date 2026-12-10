import { existsSync } from 'node:fs'
import { resolve, extname } from 'node:path'
import express from 'express'
import { proxyDashboard, proxyError, runtimeBackend } from './runtime-proxy'

const dist = resolve('dist')
if (!existsSync(resolve(dist, 'index.html'))) throw new Error('Build the ATS frontend first')
const local = process.env.NODE_ENV !== 'production'
const destination = runtimeBackend(process.env.BACKEND_ORIGIN, local)
const app = express()
app.disable('x-powered-by')
app.use((request, response, next) => {
  response.setHeader('X-Content-Type-Options', 'nosniff')
  response.setHeader('Referrer-Policy', 'no-referrer')
  if (!proxyDashboard(request, response, destination, local)) next()
})
app.get('/health', (_request, response) => response.json({ status: 'ok' }))
app.use('/api', (_request, response) => proxyError(response, 404, 'NOT_FOUND'))
app.use(express.static(dist, { index: false, redirect: false }))
app.get(/.*/, (request, response) => {
  if (extname(request.path) || !request.accepts('html')) response.sendStatus(404)
  else response.set('Cache-Control', 'no-store').sendFile(resolve(dist, 'index.html'))
})
const index = process.argv.indexOf('--port')
const port = Number(index >= 0 ? process.argv[index + 1] : process.env.PORT ?? 4317)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port')
app.listen(port, local ? '127.0.0.1' : '0.0.0.0')
