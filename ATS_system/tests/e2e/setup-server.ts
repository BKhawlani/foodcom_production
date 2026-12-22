import type { FullConfig } from '@playwright/test'
import { createServer } from 'vite'

export default async function setupServer(config: FullConfig) {
  if (process.env.FOODCOM_TEST_BASE_URL) return

  const baseURL = config.projects[0]?.use.baseURL
  if (!baseURL) throw new Error('Missing Playwright base URL')
  const url = new URL(baseURL)
  const server = await createServer({
    mode: process.env.FOODCOM_CMS_E2E === '1' ? 'development' : 'fixture',
    cacheDir: 'node_modules/.vite-e2e',
    optimizeDeps: { include: ['pdfjs-dist'] },
    server: { host: url.hostname, port: Number(url.port), strictPort: true },
  })

  try {
    await server.listen()
    return () => server.close()
  } catch (error) {
    await server.close()
    throw error
  }
}
