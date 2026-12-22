import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

const baseURL = process.env.FOODCOM_PLAYWRIGHT_URL ?? "http://127.0.0.1:4338";
const variant = process.env.FOODCOM_SCREENSHOT_VARIANT ?? "cms";
const executablePath = process.env.FOODCOM_PLAYWRIGHT_EXECUTABLE ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);

export default defineConfig({
  testDir: "./tests",
  testMatch: "cms-build.spec.ts",
  outputDir: `./output/playwright/${variant}-build-results`,
  metadata: { variant },
  reporter: "list",
  use: { baseURL, viewport: { width: 1440, height: 1000 }, ...(executablePath ? { launchOptions: { executablePath } } : {}) },
});
