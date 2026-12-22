import { defineConfig } from "@playwright/test";

const publicOrigin = process.env.FOODCOM_CONTACT_WEB_ORIGIN;
const executablePath = process.env.FOODCOM_PLAYWRIGHT_EXECUTABLE;

if (!publicOrigin || !process.env.FOODCOM_CONTACT_ADMIN_ORIGIN) {
  throw new Error("Run the connected Contact suite through Backend/tests/test_contact_browser.py.");
}

export default defineConfig({
  testDir: "./tests",
  testMatch: "contact-inquiries.spec.ts",
  outputDir: "../tmp/contact-refinements/browser-results",
  workers: 1,
  use: {
    baseURL: publicOrigin,
    trace: "retain-on-failure",
    hasTouch: true,
    launchOptions: { ...(executablePath ? { executablePath } : {}), args: ["--no-proxy-server"] },
  },
});
