import { expect, test } from "@playwright/test";

const email = process.env.FOODCOM_DRAFT_E2E_EMAIL;
const password = process.env.FOODCOM_DRAFT_E2E_PASSWORD;

test("persists a draft through the Careers Portal proxy and isolated FastAPI database", async ({ page }) => {
  test.skip(!email || !password, "Requires the isolated Phase 4A test API seed credentials.");
  await page.goto("/en/");
  const login = await page.evaluate(async (credentials) => {
    const response = await fetch("/api/candidate/session", {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(credentials),
    });
    const body: unknown = await response.json();
    const csrfToken = typeof body === "object" && body !== null && "data" in body &&
      typeof body.data === "object" && body.data !== null && "csrfToken" in body.data && typeof body.data.csrfToken === "string"
      ? body.data.csrfToken : "";
    const errorCode = typeof body === "object" && body !== null && "error" in body &&
      typeof body.error === "object" && body.error !== null && "code" in body.error && typeof body.error.code === "string"
      ? body.error.code : "";
    return { status: response.status, csrfToken, errorCode };
  }, { email, password });
  expect(login.status, `${login.errorCode} at ${page.url()}`).toBe(201);
  expect(login.csrfToken).not.toBe("");

  await page.evaluate(() => sessionStorage.setItem("foodcom.application-intent.v1", JSON.stringify({
    version: 1, type: "job", jobId: "phase4a-synthetic-vacancy", locale: "en", expiresAt: Date.now() + 60 * 60 * 1000,
  })));
  await page.goto("/en/apply/");
  const name = page.locator("#application-field-full_name");
  await expect(name).toBeVisible();
  await name.fill("Synthetic Connected Applicant");
  await page.locator("#application-field-nationality").selectOption("YE");
  await page.getByRole("button", { name: "Next" }).click();
  await page.locator("#application-field-phone").fill("+967 777 123 456");
  await page.locator("#application-field-country").selectOption("YE");
  await page.getByRole("button", { name: "Next" }).click();
  await page.locator("#application-field-preferred_field").selectOption("food");
  await page.getByRole("button", { name: "Next" }).click();
  await page.locator("#application-field-primary_resume").setInputFiles("tests/fixtures/phase4a-synthetic-resume.pdf");
  await expect(page.getByText("Document saved")).toBeVisible({ timeout: 15_000 });
  await page.locator("#application-field-consent").check();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Review application" })).toBeVisible();
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Review application" })).toBeVisible();
  await expect(page.locator("[data-application-step]")).toContainText("Synthetic Connected Applicant");

  const persisted = await page.evaluate(async () => {
    const response = await fetch("/api/candidate/application-drafts/current", { credentials: "same-origin", cache: "no-store" });
    const body = await response.json() as { data?: { draft?: { answers?: Record<string, unknown>; lockVersion?: number };
      form?: { version?: number }; documents?: unknown[] } };
    return { status: response.status, answers: body.data?.draft?.answers, version: body.data?.form?.version,
      lockVersion: body.data?.draft?.lockVersion, documents: body.data?.documents?.length };
  });
  expect(persisted.status).toBe(200);
  expect(persisted.answers?.full_name).toBe("Synthetic Connected Applicant");
  expect(persisted.version).toBeGreaterThan(0);
  expect(persisted.lockVersion).toBeGreaterThan(1);
  expect(persisted.documents).toBe(1);

  await page.evaluate(async (csrfToken) => {
    await fetch("/api/candidate/application-drafts/current", {
      method: "DELETE", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
      body: JSON.stringify({ confirm: true }),
    });
  }, login.csrfToken);
});
