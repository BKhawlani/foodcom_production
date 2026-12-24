import { expect, test } from "@playwright/test";

const sessionData = {
  email: "verified@example.test", verifiedAt: 1_800_000_000_000, expiresAt: 1_800_028_800_000,
  csrfToken: "synthetic-csrf-token-value-for-form-test-0001",
};
const intent = { version: 1, type: "general", locale: "ar", expiresAt: Date.now() + 60_000 };
const locales = ["ar", "en", "tr", "id"] as const;
const field = (id: string, key: string, type: string, required = false, order = 1, validation: Record<string, unknown> = {}, options: unknown[] = []) => ({
  id, key, type, required, order, validation, options,
  label: { ar: `حقل ${id}`, en: `Field ${id}`, tr: `${id} alanı`, id: `Kolom ${id}` },
  placeholder: { ar: "", en: "", tr: "", id: "" }, helpText: { ar: "", en: "", tr: "", id: "" },
});
const option = (value: string) => ({ value, label: { ar: value, en: value, tr: value, id: value } });

const published = {
  schemaVersion: 1,
  data: {
    version: 7,
    title: { ar: "طلب التوظيف", en: "Employment application", tr: "İş başvurusu", id: "Lamaran kerja" },
    sections: [
      {
        id: "personal", order: 2,
        title: { ar: "المعلومات الشخصية", en: "Personal information", tr: "Kişisel bilgiler", id: "Informasi pribadi" },
        description: { ar: "", en: "", tr: "", id: "" },
        fields: [field("full_name", "full_name", "short_text", true, 2, { minLength: 3, maxLength: 150 }),
          field("verified_email", "verified_email", "email", true, 1)],
      },
      {
        id: "details", order: 5,
        title: { ar: "التفاصيل", en: "Details", tr: "Ayrıntılar", id: "Rincian" },
        description: { ar: "", en: "", tr: "", id: "" },
        fields: [
          field("long", "summary", "long_text", false, 1, { maxLength: 200 }),
          field("mail", "alternate_email", "email"), field("phone", "phone", "phone"),
          field("number", "years", "number", false, 1, { min: 0, max: 80 }),
          field("date", "start_date", "date", false, 1, { minDate: "2020-01-01", maxDate: "2035-12-31" }),
          field("select", "preferred_field", "select", false, 1, {}, [option("ops"), option("sales")]),
          field("radio", "work_mode", "radio", false, 1, {}, [option("office"), option("remote")]),
          field("multi", "languages", "multi_select", false, 1, {}, [option("ar"), option("en")]),
          field("country", "country", "country"), field("nationality", "nationality", "nationality"),
          field("consent", "consent", "checkbox", true),
          field("resume", "primary_resume", "file", false, 1, { allowedTypes: ["application/pdf"], maxBytes: 5_000_000, maxFiles: 1 }),
        ],
      },
    ],
  },
};

async function mockCandidate(page: import("@playwright/test").Page, response = published, locale: typeof locales[number] = "ar") {
  await page.addInitScript((intentValue) => sessionStorage.setItem("foodcom.application-intent.v1", JSON.stringify(intentValue)), { ...intent, locale });
  await page.route("**/api/candidate/session", (route) => route.fulfill({ status: 200, json: { schemaVersion: 1, data: sessionData } }));
  await page.route("**/api/candidate/application", (route) => route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: "APPLICATION_NOT_FOUND" } } }));
  let saved: Record<string, unknown> | null = null;
  let lockVersion = 1;
  const payload = () => ({ draft: { id: "synthetic-draft-id", intent: saved?.intent ?? { type: "general", jobId: null },
    answers: saved?.answers ?? {}, currentStep: saved?.currentStep ?? 0, lockVersion,
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
    form: response.data, documents: [], vacancyAvailable: true, vacancy: null });
  await page.route("**/api/candidate/application-drafts**", async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    if (url.pathname.endsWith("/current") && method === "GET") {
      if (!saved) return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: "DRAFT_NOT_FOUND" } } });
      return route.fulfill({ json: { schemaVersion: 1, data: payload() } });
    }
    if (url.pathname.endsWith("/application-drafts") && method === "POST") {
      const requestBody = request.postDataJSON() as { type: string; jobId: string | null };
      saved = { intent: requestBody, answers: {}, currentStep: 0 };
      return route.fulfill({ status: 201, json: { schemaVersion: 1, data: payload() } });
    }
    if (url.pathname.endsWith("/current") && method === "PUT") {
      const requestBody = request.postDataJSON() as { lockVersion: number; answers: Record<string, unknown>; currentStep: number };
      if (!saved || requestBody.lockVersion !== lockVersion) return route.fulfill({ status: 409, json: { schemaVersion: 1, error: { code: "DRAFT_CONCURRENT_MODIFICATION" } } });
      saved = { ...saved, answers: requestBody.answers, currentStep: requestBody.currentStep };
      lockVersion += 1;
      return route.fulfill({ json: { schemaVersion: 1, data: { ...saved, lockVersion, updatedAt: "2026-01-01T00:00:01Z" } } });
    }
    if (url.pathname.endsWith("/current") && method === "DELETE") { saved = null; return route.fulfill({ json: { schemaVersion: 1, data: { discarded: true } } }); }
    if (url.pathname.endsWith("/current/documents") && method === "POST") return route.fulfill({ status: 201, json: { schemaVersion: 1, data: {
      id: "synthetic-document-id", fieldId: "resume", filename: "candidate-cv.pdf", mediaType: "application/pdf", size: 1024,
      uploadedAt: "2026-01-01T00:00:00Z", validationStatus: "validated",
    } } });
    if (url.pathname.endsWith("/current/documents") && method === "DELETE") return route.fulfill({ status: 204 });
    if (url.pathname.endsWith("/current/submit") && method === "POST") return route.fulfill({ json: { schemaVersion: 1, data: {
      submitted: true, alreadySubmitted: false, application: { reference: "FC-2026-TEST", submittedAt: "2026-01-01T00:00:00Z", candidate: { name: "Bashar Candidate" } },
    } } });
    return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: "NOT_FOUND" } } });
  });
}

test("renders configured fields, searchable dropdowns, and document upload controls without technical version details", async ({ page }) => {
  await mockCandidate(page);
  await page.goto("/ar/apply/");
  await expect(page.getByRole("heading", { name: "طلب التوظيف" })).toBeVisible();
  await expect(page.locator("[data-application-version]")).toHaveCount(0);
  await expect(page.locator("[data-application-step] .portal-application-field").nth(0)).toContainText("حقل verified_email");
  await expect(page.locator("#application-field-verified_email")).toHaveValue("verified@example.test");
  await expect(page.locator("#application-field-verified_email")).toHaveAttribute("readonly", "");
  await expect(page.locator("[data-application-step] .portal-application-field").nth(1)).toContainText("حقل full_name");

  await page.locator("#application-field-full_name").fill("Bashar Candidate");
  await page.getByRole("button", { name: "التالي" }).click();
  await expect(page.locator("textarea#application-field-long")).toBeVisible();
  await expect(page.locator("input#application-field-mail")).toHaveAttribute("type", "email");
  await expect(page.locator("input#application-field-phone")).toHaveAttribute("type", "tel");
  await expect(page.locator("input#application-field-number")).toHaveAttribute("type", "number");
  await expect(page.locator("input#application-field-date")).toHaveAttribute("type", "date");
  await expect(page.getByRole("combobox", { name: "حقل select" })).toBeVisible();
  await expect(page.locator('input[name="application-field-radio"]')).toHaveCount(2);
  await page.locator("#application-field-multi").click();
  await expect(page.locator("#application-options-multi [role=option]")).toHaveCount(2);
  await page.locator("#application-field-country").click();
  expect(await page.locator("#application-options-country [role=option]").count()).toBeGreaterThan(200);
  await expect(page.locator("#application-field-nationality")).toBeVisible();
  await expect(page.locator("input#application-field-consent[type=checkbox]")).toBeVisible();
  await expect(page.getByText(/PDF/)).toBeVisible();
  await expect(page.locator("input[type=file]")).toHaveCount(1);
  await expect(page.locator("[data-application-version]")).toHaveCount(0);
});

test("validates required values, preserves answers between steps, and allows review corrections", async ({ page }) => {
  await mockCandidate(page);
  await page.goto("/ar/apply/");
  await page.getByRole("button", { name: "التالي" }).click();
  await expect(page.getByText("هذا الحقل مطلوب.")).toBeVisible();
  await page.locator("#application-field-full_name").fill("Bashar Candidate");
  await page.getByRole("button", { name: "التالي" }).click();
  await page.locator("#application-field-phone").fill("+966 555 123 4567");
  await page.locator("#application-field-number").fill("5");
  await page.locator("#application-field-select").click();
  await page.getByRole("option", { name: "ops" }).click();
  await page.locator("#application-field-consent").check();
  await page.getByRole("button", { name: "التالي" }).click();
  await expect(page.getByRole("heading", { name: "مراجعة الطلب" })).toBeVisible();
  await expect(page.locator("[data-application-step]")).toContainText("Bashar Candidate");
  await expect(page.locator("[data-application-step]")).toContainText("verified@example.test");
  await expect(page.locator("[data-application-step]")).toContainText("5");
  await expect(page.locator("[data-application-step]")).toContainText("لم يتم رفع أي مستند بعد.");
  await expect(page.getByText(/الإرسال النهائي غير متاح بعد/)).toBeVisible();
  await page.getByRole("button", { name: /تعديل القسم/ }).last().click();
  await expect(page.locator("#application-field-phone")).toHaveValue("+966 555 123 4567");
  await expect(page.locator("#application-field-number")).toHaveValue("5");
  await expect(page.locator("#application-field-select")).toHaveValue("ops");
});

test("pins the saved form version and restores answers after reload without browser storage", async ({ page }) => {
  await mockCandidate(page, published, "en");
  await page.goto("/en/apply/");
  await page.locator("#application-field-full_name").fill("Bashar Candidate");
  await expect(page.getByText("All changes saved")).toHaveCount(0);
  await page.reload();
  await expect(page.locator("[data-application-version]")).toHaveCount(0);
  await expect(page.locator("#application-field-full_name")).toHaveValue("Bashar Candidate");
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(stored).not.toContain("Bashar Candidate");
  expect(stored).not.toContain("verified@example.test");
});

test("privacy notice, searchable answers, upload controls, and custom submission confirmation preserve form state", async ({ page }) => {
  await mockCandidate(page);
  await page.goto("/ar/apply/");
  await page.locator("#application-field-full_name").fill("Bashar Candidate");
  await page.getByRole("button", { name: "التالي" }).click();
  await page.locator("#application-field-select").click();
  await page.getByRole("option", { name: "ops" }).click();
  await page.locator("#application-field-consent").check();
  await page.getByRole("button", { name: "إشعار الخصوصية" }).click();
  const privacy = page.getByRole("dialog", { name: "إشعار الخصوصية وحماية البيانات الشخصية" });
  await expect(privacy).toBeVisible();
  await privacy.getByRole("button", { name: "إغلاق" }).click();
  await expect(page.locator("#application-field-consent")).toBeChecked();
  await expect(page.locator("#application-field-select")).toHaveValue("ops");

  await page.locator("input[type=file]").setInputFiles({ name: "candidate-cv.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 synthetic") });
  await expect(page.getByText("تم حفظ المستند")).toBeVisible();
  await expect(page.getByText("candidate-cv.pdf")).toBeVisible();
  await page.getByRole("button", { name: "التالي" }).click();
  await expect(page.getByRole("heading", { name: "مراجعة الطلب" })).toBeVisible();
  await page.getByRole("button", { name: "إرسال طلب التوظيف" }).click();
  const confirmation = page.getByRole("dialog", { name: "تأكيد إرسال طلب التوظيف" });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText("بعد الإرسال، لن تتمكن من تقديم طلب جديد");
  await confirmation.getByRole("button", { name: "العودة للمراجعة" }).click();
  await expect(confirmation).toBeHidden();
  await page.getByRole("button", { name: "إرسال طلب التوظيف" }).click();
  await page.getByRole("dialog", { name: "تأكيد إرسال طلب التوظيف" }).getByRole("button", { name: "إرسال الطلب" }).click();
  await expect(page.getByText("FC-2026-TEST")).toBeVisible();
});

test("redirects unauthenticated candidates to localized login", async ({ page }) => {
  await page.addInitScript((intentValue) => sessionStorage.setItem("foodcom.application-intent.v1", JSON.stringify(intentValue)), intent);
  await page.route("**/api/candidate/session", (route) => route.fulfill({ status: 401, json: { schemaVersion: 1, error: { code: "UNAUTHENTICATED" } } }));
  await page.goto("/ar/apply/");
  await expect(page).toHaveURL(/\/ar\/login\/$/);
});

test("reports a missing published form", async ({ page }) => {
  await page.addInitScript((intentValue) => sessionStorage.setItem("foodcom.application-intent.v1", JSON.stringify(intentValue)), { ...intent, locale: "id" });
  await page.route("**/api/candidate/session", (route) => route.fulfill({ status: 200, json: { schemaVersion: 1, data: sessionData } }));
  await page.route("**/api/candidate/application-drafts**", async (route) => {
    if (route.request().method() === "GET") return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: "DRAFT_NOT_FOUND" } } });
    return route.fulfill({ status: 404, json: { schemaVersion: 1, error: { code: "APPLICATION_FORM_UNAVAILABLE" } } });
  });
  await page.goto("/id/apply/");
  await expect(page.getByRole("alert")).toBeVisible();
});

test("shows the localized published form in all four directions and locales", async ({ page }) => {
  for (const locale of locales) {
    await mockCandidate(page, published, locale);
    await page.goto(`/${locale}/apply/`);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(published.data.title[locale]);
  }
});
