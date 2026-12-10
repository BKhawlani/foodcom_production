import { defineConfig } from "@playwright/test";

const existing = process.env.FOODCOM_PLAYWRIGHT_URL;
const baseURL = existing ?? "http://127.0.0.1:4338";
const executablePath = process.env.FOODCOM_PLAYWRIGHT_EXECUTABLE;

export default defineConfig({
  testDir: "./tests",
  testMatch: "careers-submission.spec.ts",
  use: { baseURL, ...(executablePath ? { launchOptions: { executablePath } } : {}) },
  ...(existing ? {} : { webServer: {
    command: "node ./node_modules/astro/bin/astro.mjs preview --host 127.0.0.1 --port 4338",
    url: baseURL,
    reuseExistingServer: false,
  } }),
});
