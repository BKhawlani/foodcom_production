import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

const baseURL = "http://127.0.0.1:4339";
const executablePath = process.env.FOODCOM_PLAYWRIGHT_EXECUTABLE ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);

export default defineConfig({
  testDir: "./tests",
  testMatch: "cms-build.spec.ts",
  outputDir: "./output/playwright/baseline-build-results",
  reporter: "list",
  metadata: { variant: "baseline" },
  use: { baseURL, viewport: { width: 1440, height: 1000 }, ...(executablePath ? { launchOptions: { executablePath } } : {}) },
});
