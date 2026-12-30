import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

const executablePath = process.env.FOODCOM_PLAYWRIGHT_EXECUTABLE ?? [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);

export default defineConfig({
  testDir: "./tests",
  testMatch: ["careers-portal.spec.ts", "candidate-auth.spec.ts", "candidate-my-account.spec.ts", "application-form.spec.ts", "application-draft-connected.spec.ts"],
  outputDir: "./output/playwright/careers-portal-results",
  reporter: "list",
  use: { baseURL: process.env.FOODCOM_PORTAL_PLAYWRIGHT_URL ?? "http://127.0.0.1:4322", viewport: { width: 1440, height: 1000 },
    ...(executablePath ? { launchOptions: { executablePath } } : {}) },
});
