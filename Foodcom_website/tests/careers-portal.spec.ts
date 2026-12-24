import { expect, test } from "@playwright/test";

const locales = ["ar", "en"] as const;
const jobs = [
  { id: "role-kitchen-manager", title: "Kitchen Manager", department: "Food Services", location: "Makkah", employmentType: "Full time", description: "Lead kitchen operations.\nRequirements: catering experience." },
  { id: "role-service-lead", title: "Service Team Lead", department: "Operations", location: "Jeddah", employmentType: "Full time", description: "Coordinate service teams." },
  { id: "role-operations-coordinator", title: "Operations Coordinator", department: "Operations", location: "Makkah", employmentType: null, description: null },
];

test("Arabic and English render with correct direction, SEO, portal navigation, and corporate links", async ({ page }) => {
  await page.route("**/api/careers/jobs", (route) => route.fulfill({ json: { items: jobs } }));
  for (const locale of locales) {
    await page.goto(`/${locale}/`);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
    await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", new RegExp(`/${locale}/$`));
    await expect(page.locator("link[rel=alternate][hreflang]")).toHaveCount(3);
    await expect(page.locator("header.portal-header")).toBeVisible();
    await expect(page.locator(".portal-hero h1")).toBeVisible();
    await expect(page.locator("[data-job-list] .portal-job-card")).toHaveCount(3);
    await expect(page.locator("[data-general-application]")).toBeVisible();
    await expect(page.locator(".portal-header .portal-corporate-link")).toHaveCount(0);
    const language = page.locator(".portal-header .site-language");
    await language.locator("summary").click();
    await expect(language.locator(".site-language__panel")).toBeVisible();
    await expect(language.locator("a[hreflang]")).toHaveCount(2);
    await expect(language.locator(`a[hreflang="${locale}"]`)).toHaveAttribute("aria-current", "page");
    await page.keyboard.press("Escape");
    await expect(language.locator(".site-language__panel")).toBeHidden();
  }
  await page.goto("/tr/login/");
  await expect(page).toHaveURL(/\/en\/login\/$/);
  await page.goto("/id/apply/");
  await expect(page).toHaveURL(/\/en\/apply\/$/);
});

test("job search and location filters use public data and the details dialog supports keyboard close", async ({ page }) => {
  await page.route("**/api/careers/jobs", (route) => route.fulfill({ json: { items: jobs } }));
  await page.goto("/en/");
  const search = page.getByRole("searchbox", { name: "Search job titles" });
  await search.fill("kitchen");
  await expect(page.locator("[data-job-list] .portal-job-card")).toHaveCount(1);
  await search.fill("");
  await page.getByLabel("Location").selectOption("Jeddah");
  await expect(page.locator("[data-job-list] .portal-job-card")).toHaveCount(1);
  const card = page.getByRole("button", { name: /Service Team Lead/ });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await card.click();
  const dialog = page.getByRole("dialog", { name: "Service Team Lead" });
  await expect(dialog).toBeVisible();
  const bounds = await dialog.boundingBox();
  const viewport = page.viewportSize();
  expect(bounds).not.toBeNull();
  expect(Math.abs(bounds!.x + bounds!.width / 2 - viewport!.width / 2)).toBeLessThan(2);
  expect(Math.abs(bounds!.y + bounds!.height / 2 - viewport!.height / 2)).toBeLessThan(2);
  await expect(dialog.getByText("Coordinate service teams.")).toBeVisible();
  await expect(dialog.getByText("Operations", { exact: true })).toBeVisible();
  await expect(dialog.getByText("role-service-lead")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(card).toBeFocused();
});

test("job and general application intents are preserved into localized authentication without submission", async ({ page }) => {
  await page.route("**/api/careers/jobs", (route) => route.fulfill({ json: { items: jobs } }));
  const submissions: string[] = [];
  page.on("request", (request) => { if (request.method() === "POST" && /\/api\/(careers|candidate)/.test(request.url())) submissions.push(request.url()); });
  await page.goto("/ar/");
  const selectedCard = page.getByRole("button", { name: /Kitchen Manager/ });
  await selectedCard.click();
  await page.getByRole("button", { name: "التقديم لهذه الوظيفة" }).click();
  await expect(page).toHaveURL(/\/ar\/login\/$/);
  const intent = await page.evaluate(() => JSON.parse(sessionStorage.getItem("foodcom.application-intent.v1") ?? "null"));
  expect(intent).toMatchObject({ version: 1, type: "job", jobId: "role-kitchen-manager", locale: "ar" });
  await page.goto("/ar/");
  await page.locator("[data-general-application]").click();
  await expect(page).toHaveURL(/\/ar\/login\/$/);
  const generalIntent = await page.evaluate(() => JSON.parse(sessionStorage.getItem("foodcom.application-intent.v1") ?? "null"));
  expect(generalIntent).toMatchObject({ version: 1, type: "general", locale: "ar" });
  expect(submissions).toEqual([]);
  await expect(page).toHaveURL(/\/ar\/login\/$/);
});

test("vacancy listings remain complete after a visitor starts an application", async ({ page }) => {
  await page.route("**/api/careers/jobs", (route) => route.fulfill({ json: { items: jobs } }));
  await page.route("**/api/candidate/session", (route) => route.fulfill({ status: 401, json: { schemaVersion: 1, error: { code: "UNAUTHENTICATED" } } }));
  await page.goto("/en/");
  await page.getByRole("button", { name: /Kitchen Manager/ }).click();
  await page.getByRole("button", { name: "Apply for this position" }).click();
  await expect(page).toHaveURL(/\/en\/login\//);
  await page.goto("/en/");
  await expect(page.locator("[data-job-list] .portal-job-card")).toHaveCount(3);
  await expect(page.getByRole("button", { name: /Kitchen Manager/ })).toBeVisible();
});

test("submitted candidates can browse every vacancy while application actions lead only to My Application", async ({ page }) => {
  await page.route("**/api/careers/jobs", (route) => route.fulfill({ json: { items: jobs } }));
  await page.route("**/api/candidate/session", (route) => route.fulfill({ status: 200, json: { schemaVersion: 1, data: {
    email: "verified@example.test", verifiedAt: Date.now(), expiresAt: Date.now() + 60_000, csrfToken: "synthetic-csrf-token-0000000000000000",
  } } }));
  await page.route("**/api/candidate/application", (route) => route.fulfill({ json: { schemaVersion: 1, data: {
    reference: "FC-2026-TEST", submittedAt: "2026-01-01T00:00:00Z", lastStatusUpdate: "2026-01-01T00:00:00Z",
    status: "under_review", formVersion: 1, candidate: { name: "Synthetic Candidate" }, preferredPosition: null, vacancy: null,
    sections: [], interview: null, updates: [{ status: "under_review", createdAt: "2026-01-01T00:00:00Z" }],
  } } }));
  await page.goto("/en/");
  await expect(page.locator("[data-job-list] .portal-job-card")).toHaveCount(3);
  await expect(page.locator("[data-general-application]")).toHaveCount(0);
  await expect(page.locator(".portal-general a[href='/en/my-application/']")).toBeVisible();
  await page.getByRole("button", { name: /Kitchen Manager/ }).click();
  await expect(page.getByRole("dialog", { name: "Kitchen Manager" })).toBeVisible();
  await expect(page.locator("[data-job-apply]")).toBeHidden();
  await expect(page.locator("[data-job-my-application]")).toBeVisible();
  await expect(page.locator("[data-job-list] .portal-job-card")).toHaveCount(3);
});

test("empty and API failure states are clear and retry works", async ({ page }) => {
  let attempts = 0;
  await page.route("**/api/careers/jobs", (route) => {
    attempts += 1;
    if (attempts === 1) return route.fulfill({ status: 503, json: { code: "unavailable" } });
    return route.fulfill({ json: { items: [] } });
  });
  await page.goto("/en/");
  await expect(page.getByRole("alert")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("There are no open positions right now")).toBeVisible();
  await expect(page.locator("[data-general-application]")).toBeVisible();
  expect(attempts).toBe(2);
});

test("live local ATS vacancy endpoint responds through same-origin forwarding", async ({ page }) => {
  const responsePromise = page.waitForResponse((response) => response.url().endsWith("/api/careers/jobs") && response.request().method() === "GET");
  await page.goto("/en/");
  const response = await responsePromise;
  expect(response.status()).toBe(200);
  const payload = await response.json();
  expect(Array.isArray(payload.items)).toBe(true);
  await expect(page.locator("[data-general-application]")).toBeVisible();
});

test("Arabic and English desktop and mobile job detail screenshots", async ({ page }, testInfo) => {
  await page.route("**/api/careers/jobs", (route) => route.fulfill({ json: { items: jobs } }));
  for (const locale of ["ar", "en"] as const) {
    for (const viewport of [{ name: "desktop", width: 1440, height: 960 }, { name: "mobile", width: 390, height: 844 }]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(`/${locale}/`);
      await page.getByRole("button", { name: /Kitchen Manager/ }).click();
      await expect(page.locator("[data-job-dialog]")).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`portal-${locale}-${viewport.name}-job-details.png`), fullPage: false });
      await page.keyboard.press("Escape");
    }
  }
});
