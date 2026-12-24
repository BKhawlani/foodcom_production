import { expect, test } from "@playwright/test";

const sessionPath = "**/api/candidate/session";
const sessionData = {
  email: "candidate@example.test",
  verifiedAt: 1_800_000_000_000,
  expiresAt: 1_800_028_800_000,
  csrfToken: "synthetic-csrf-token-value-for-browser-test-0001",
};
const unauthenticated = { schemaVersion: 1, error: { code: "UNAUTHENTICATED", requestId: "synthetic" } };

async function unauthenticatedSession(page: import("@playwright/test").Page) {
  await page.route(sessionPath, (route) => route.fulfill({ status: 401, json: unauthenticated }));
}

test("registration, resend, and email verification use the backend contracts without persisting secrets", async ({ page }) => {
  let registration: Record<string, unknown> | undefined;
  let verification: Record<string, unknown> | undefined;
  let resendEmail = "";
  await unauthenticatedSession(page);
  await page.route("**/api/candidate/accounts", async (route) => {
    registration = route.request().postDataJSON();
    await route.fulfill({ status: 202, json: { schemaVersion: 1, data: { accepted: true } } });
  });
  await page.route("**/api/candidate/email-verification/request", async (route) => {
    resendEmail = (route.request().postDataJSON() as { email: string }).email;
    await route.fulfill({ status: 202, json: { schemaVersion: 1, data: { accepted: true } } });
  });
  await page.route("**/api/candidate/email-verification/confirm", async (route) => {
    verification = route.request().postDataJSON();
    await route.fulfill({ status: 204 });
  });

  await page.goto("/tr/register/");
  await page.getByLabel("E-posta adresi").fill("candidate@example.test");
  await page.locator('input[name="password"]').fill("StrongCandidate2026!");
  await page.getByLabel("Şifreyi onaylayın").fill("StrongCandidate2026!");
  await page.getByRole("button", { name: "Hesap oluştur" }).click();
  await expect(page).toHaveURL(/\/tr\/verify-email\/\?sent=1$/);
  expect(registration).toMatchObject({ email: "candidate@example.test", locale: "tr" });
  expect(registration?.password).toBe("StrongCandidate2026!");
  await expect(page.getByLabel("E-posta adresi")).toHaveValue("candidate@example.test");

  await page.evaluate(() => sessionStorage.setItem("foodcom.candidate.verification-resend-until.v1", "0"));
  await page.getByRole("button", { name: "Kodu yeniden gönder" }).click();
  await expect(page.getByRole("status").filter({ hasText: /Hesap doğrulama gerektiriyorsa/ })).toBeVisible();
  expect(resendEmail).toBe("candidate@example.test");
  await page.getByLabel("Doğrulama kodu").fill("123456");
  await page.getByRole("button", { name: "E-postayı doğrula" }).click();
  await expect(page).toHaveURL(/\/tr\/login\/\?verified=1$/);
  expect(verification).toEqual({ email: "candidate@example.test", code: "123456" });
  const stored = await page.evaluate(() => JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain("StrongCandidate2026!");
  expect(stored).not.toContain("123456");
});

test("login restores the HttpOnly session and continues a revalidated selected vacancy", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("foodcom.application-intent.v1", JSON.stringify({
    version: 1, type: "job", jobId: "role-kitchen-manager", locale: "ar", expiresAt: Date.now() + 60_000,
  })));
  let authenticated = false;
  let loginBody: Record<string, unknown> | undefined;
  await page.route(sessionPath, async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      loginBody = request.postDataJSON();
      authenticated = true;
      return route.fulfill({ status: 201, headers: { "Set-Cookie": "candidate_session=local-test-cookie; Path=/; HttpOnly; SameSite=Strict" },
        json: { schemaVersion: 1, data: sessionData } });
    }
    if (!authenticated) return route.fulfill({ status: 401, json: unauthenticated });
    expect(request.headers().cookie).toContain("candidate_session=local-test-cookie");
    return route.fulfill({ status: 200, json: { schemaVersion: 1, data: sessionData } });
  });
  await page.route("**/api/careers/jobs", (route) => route.fulfill({ json: { items: [
    { id: "role-kitchen-manager", title: "Kitchen Manager", department: "Food Services", location: "Makkah", employmentType: "Full time", description: "Public vacancy." },
  ] } }));
  await page.route("**/api/candidate/application-form", (route) => route.fulfill({ json: { schemaVersion: 1, data: {
    version: 2,
    title: { ar: "طلب التوظيف", en: "Application", tr: "Başvuru", id: "Lamaran" },
    sections: [{ id: "personal", order: 1, title: { ar: "المعلومات الشخصية", en: "Personal information", tr: "Kişisel bilgiler", id: "Informasi pribadi" },
      description: {}, fields: [{ id: "full-name", key: "full_name", type: "short_text", order: 1, required: true,
        label: { ar: "الاسم الكامل", en: "Full name", tr: "Ad Soyad", id: "Nama lengkap" }, placeholder: {}, helpText: {}, validation: {}, options: [] }] }],
  } } }));

  await page.goto("/en/login/");
  await page.getByLabel("Email address").fill("candidate@example.test");
  await page.locator('input[name="password"]').fill("StrongCandidate2026!");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page).toHaveURL(/\/ar\/apply\/$/);
  await expect(page.getByText(/Kitchen Manager/)).toBeVisible();
  await expect(page.getByLabel("الاسم الكامل")).toBeVisible();
  await expect(page.getByText("candidate@example.test")).toBeVisible();
  expect(loginBody).toEqual({ email: "candidate@example.test", password: "StrongCandidate2026!" });
  expect(page.url()).not.toContain("candidate_session");
});

test("forgot password stays generic and recovery token is consumed from the fragment only", async ({ page }) => {
  await unauthenticatedSession(page);
  let recoveryEmail = "";
  let resetBody: Record<string, unknown> | undefined;
  await page.route("**/api/candidate/password-recovery", async (route) => {
    recoveryEmail = (route.request().postDataJSON() as { email: string }).email;
    await route.fulfill({ status: 202, json: { schemaVersion: 1, data: { accepted: true } } });
  });
  await page.route("**/api/candidate/password-recovery/confirm", async (route) => {
    resetBody = route.request().postDataJSON();
    await route.fulfill({ status: 204 });
  });

  await page.goto("/id/forgot-password/");
  await page.getByLabel("Alamat email").fill("candidate@example.test");
  await page.getByRole("button", { name: "Kirim petunjuk pemulihan" }).click();
  await expect(page.getByText(/Jika email ini terkait/)).toBeVisible();
  expect(recoveryEmail).toBe("candidate@example.test");

  const token = "a".repeat(64);
  await page.goto(`/id/reset-password/#token=${token}`);
  await expect(page).toHaveURL(/\/id\/reset-password\/$/);
  await page.locator('input[name="password"]').fill("NewCandidatePassword2026!");
  await page.getByLabel("Konfirmasi kata sandi").fill("NewCandidatePassword2026!");
  await page.getByRole("button", { name: "Simpan kata sandi baru" }).click();
  await expect(page).toHaveURL(/\/id\/login\/\?reset=1$/);
  expect(resetBody).toEqual({ token, password: "NewCandidatePassword2026!" });
  const stored = await page.evaluate(() => JSON.stringify({ ...sessionStorage }));
  expect(stored).not.toContain(token);
  expect(stored).not.toContain("NewCandidatePassword2026!");
});

test("authenticated header logout sends the CSRF token and returns to the public portal", async ({ page }) => {
  let revoked = false;
  await page.route(sessionPath, async (route) => {
    const request = route.request();
    if (request.method() === "DELETE") {
      expect(request.headers().cookie).toContain("candidate_session=local-test-cookie");
      expect(request.headers()["x-csrf-token"]).toBe(sessionData.csrfToken);
      revoked = true;
      return route.fulfill({ status: 204, headers: { "Set-Cookie": "candidate_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict" } });
    }
    if (revoked) return route.fulfill({ status: 401, json: unauthenticated });
    return route.fulfill({ status: 200, headers: { "Set-Cookie": "candidate_session=local-test-cookie; Path=/; HttpOnly; SameSite=Strict" },
      json: { schemaVersion: 1, data: sessionData } });
  });
  await page.goto("/en/");
  await expect(page.locator("[data-candidate-user]")).toHaveText("candidate@example.test");
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/en\/$/);
  expect(revoked).toBe(true);
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
});
