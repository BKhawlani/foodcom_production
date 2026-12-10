import { defineConfig, devices } from '@playwright/test'

const baseURL = process.env.FOODCOM_TEST_BASE_URL ?? 'http://127.0.0.1:4326'
const executablePath = process.env.FOODCOM_CHROMIUM_PATH

export default defineConfig({
  testDir: 'tests/e2e',
  globalSetup: './tests/e2e/setup-server.ts',
  use: { baseURL, trace: 'retain-on-failure', launchOptions: executablePath ? { executablePath } : undefined },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
})
