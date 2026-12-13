import { defineConfig } from "@playwright/test";

const existing = process.env.FOODCOM_MAP_URL;
const baseURL = existing ?? "http://127.0.0.1:4342";
const executablePath = process.env.FOODCOM_PLAYWRIGHT_EXECUTABLE;

export default defineConfig({
  testDir: "./tests",
  testMatch: "contact-map.spec.ts",
  outputDir: "../tmp/contact-map-review/playwright-results",
  workers: 1,
  use: {
    baseURL,
    launchOptions: {
      ...(executablePath ? { executablePath } : {}),
      args: ["--enable-unsafe-swiftshader"],
    },
  },
  ...(existing ? {} : {
    webServer: {
      command: "node server/index.mjs",
      env: { PORT: "4342", NODE_ENV: "test" },
      url: `${baseURL}/en/contact/`,
    },
  }),
});
