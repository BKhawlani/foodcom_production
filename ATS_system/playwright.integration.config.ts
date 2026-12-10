import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'

const credentials = resolve('../Backend/.env.e2e')
if (existsSync(credentials)) process.loadEnvFile(credentials)

export default defineConfig({
  testDir: 'tests/integration',
  outputDir: 'output/playwright/integration-results',
  timeout: 180_000,
  workers: 1,
  use: {
    baseURL: process.env.FOODCOM_ATS_URL ?? 'http://localhost:4317',
    launchOptions: process.env.FOODCOM_CHROMIUM_PATH ? { executablePath: process.env.FOODCOM_CHROMIUM_PATH } : undefined,
    trace: 'off', screenshot: 'off', video: 'off',
  },
})
