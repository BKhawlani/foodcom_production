import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import type { Plugin } from 'vite'
import { proxyDashboard, proxyError, runtimeBackend } from './server/runtime-proxy'

export default defineConfig(({ mode, command }) => {
  const connected = command === 'build' || (mode !== 'fixture' && mode !== 'test')
  const plugin: Plugin = {
    name: 'foodcom-backend',
    transformIndexHtml(html) {
      return connected ? html.replace('name="foodcom-dashboard-mode" content="local"',
        'name="foodcom-dashboard-mode" content="backend"') : html
    },
    configureServer(server) {
      if (!connected || command !== 'serve') return
      const target = runtimeBackend(process.env.BACKEND_ORIGIN, true)
      server.middlewares.use((request, response, next) => {
        if (proxyDashboard(request, response, target, true)) return
        if (request.url?.startsWith('/api/')) proxyError(response, 404, 'NOT_FOUND')
        else next()
      })
    },
  }
  return {
    plugins: [react(), tailwindcss(), plugin],
    test: { include: ['src/**/*.test.{ts,tsx}', 'server/**/*.test.ts'] },
  }
})
