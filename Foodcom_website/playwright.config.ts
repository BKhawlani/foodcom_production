import { defineConfig } from "@playwright/test";

const url = "http://localhost:4321";
const executablePath = process.env.FOODCOM_PLAYWRIGHT_EXECUTABLE;

export default defineConfig({
  testDir: "./tests",
  testIgnore: ["contact-inquiries.spec.ts", "careers-submission.spec.ts", "contact-map.spec.ts"],
  use: { baseURL: url, ...(executablePath ? { launchOptions: { executablePath } } : {}) },
  webServer: {
    command: "npm run dev -- --strictPort",
    url,
    reuseExistingServer: !process.env.CI,
  },
});
