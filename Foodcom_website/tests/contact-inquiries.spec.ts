import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const adminOrigin = process.env.FOODCOM_CONTACT_ADMIN_ORIGIN;
const screenshots = fileURLToPath(new URL("../../tmp/contact-refinements/screenshots/", import.meta.url));
const axePath = createRequire(new URL("../../ATS_system/package.json", import.meta.url)).resolve("axe-core/axe.min.js");

function syntheticPdf() {
  const content = "0.12 0.34 0.28 rg\n40 720 180 22 re f\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>`,
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
  ];
  let source = "%PDF-1.7\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(source.length);
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = source.length;
  source += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) source += `${String(offset).padStart(10, "0")} 00000 n \n`;
  source += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { name: "synthetic-browser-resume.pdf", mimeType: "application/pdf", buffer: Buffer.from(source) };
}

async function audit(page: Page, scope: string) {
  await page.addScriptTag({ path: axePath });
  const issues = await page.evaluate(async selector => {
    const { axe } = window as unknown as {
      axe: { run: (context: string) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> };
    };
    const { violations } = await axe.run(selector);
    return violations.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) }));
  }, scope);
  expect(issues).toEqual([]);
}

async function captureContact(page: Page, filename: string) {
  await expect(page.locator("[data-company-map]")).toBeVisible();
  await page.screenshot({ path: screenshots + filename, fullPage: true, animations: "disabled" });
}

async function signIn(page: Page, account: "admin" | "employee") {
  await page.addInitScript(() => localStorage.setItem("foodcom.language", "en"));
  await page.goto(`${adminOrigin}/login`, { waitUntil: "domcontentloaded" });
  await page.getByLabel("Email address", { exact: true }).fill(`browser-${account}@example.com`);
  await page.getByLabel("Password", { exact: true }).fill(
    account === "admin" ? "synthetic browser administrator" : "synthetic browser employee");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  // The portal lands on its module picker; the inquiry module is an explicit card action.
  await expect(page.getByRole("link", { name: "Open Inquiries", exact: true })).toBeVisible({ timeout: 20_000 });
}

const phoneLabels = { ar: "رقم الهاتف", en: "Phone number", tr: "Telefon numarası", id: "Nomor telepon" };
for (const [locale, phoneLabel] of Object.entries(phoneLabels)) {
  test(`Contact renders the ${locale} route, SEO, and navigation`, async ({ page }) => {
    test.setTimeout(50000);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/${locale}/contact/`, { waitUntil: "domcontentloaded" });
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
    await expect(page.locator("h1")).toBeVisible();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", `https://foodcom.sa/${locale}/contact/`);
    await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(5);
    await expect(page.locator("select[name=category] option")).toHaveCount(6);
    await expect(page.locator('a[href="tel:+966557093691"] bdi')).toHaveAttribute("dir", "ltr");
    await expect(page.locator('a[href="tel:+966557093691"]')).toHaveText("+966557093691");
    await expect(page.getByLabel(phoneLabel, { exact: true })).toBeVisible();
    await expect(page.locator("[data-contact-form] input[name=consent]")).toHaveCount(0);
    await expect(page.locator('.contact-location__heading a[href="https://maps.app.goo.gl/TK91DM7DcokAR8Dq9"]')).toBeVisible();
    await expect(page.locator("[data-company-map]")).toHaveAttribute("data-locale", locale);
    await expect.poll(() => page.locator(".careers-hero img").evaluate(img => (img as HTMLImageElement).currentSrc))
      .toMatch(/(?:contact\/hero-mobile-|\/images\/contact\/cms\/contact-hero\/v\d+\/)[^/]+$/);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (locale === "ar") {
      await audit(page, "[data-contact-form]");
      await captureContact(page, "contact-mobile-ar.png");
    }
    const original = page.locator(".site-header--original");
    const navTrigger = original.locator(".site-mobile summary");
    await navTrigger.tap();
    await expect(original.locator(".site-mobile nav a")).toHaveCount(3);
    await expect(original.locator('.site-mobile nav a[aria-current="page"]')).toHaveAttribute("href", `/${locale}/contact/`);
    await original.locator(`a[href="/${locale}/careers/"]`).filter({ visible: true }).tap();
    await expect(page).toHaveURL(new RegExp(`/${locale}/careers/?$`));
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
    await expect(page.locator("[data-careers-form]")).toBeVisible();
    await expect(page.locator("[data-careers-availability]")).toBeVisible();
    await expect(page.locator("[data-careers-form] [type=submit]")).toBeEnabled();
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${locale}/contact/`, { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.locator(".careers-hero img").evaluate(img => (img as HTMLImageElement).currentSrc))
      .toMatch(/(?:contact\/hero-desktop-|\/images\/contact\/cms\/contact-hero\/v\d+\/)[^/]+$/);
    if (locale === "en") {
      await captureContact(page, "contact-desktop-en.png");
      await page.setViewportSize({ width: 768, height: 1024 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.setViewportSize({ width: 1280, height: 900 });
    }
    const about = original.locator(".site-navigation--desktop a[data-about-link]");
    const aboutHref = await about.getAttribute("href");
    await about.click();
    await expect(page).toHaveURL(new URL(aboutHref!, page.url()).href);
    await expect(page.locator(`[id="${decodeURIComponent(new URL(page.url()).hash.slice(1))}"]`)).toBeAttached();
    await page.goto(`/${locale}/contact/`, { waitUntil: "domcontentloaded" });
    await original.locator(`a[href="/${locale}/careers/"]`).filter({ visible: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/careers/?$`));
  });
}

test("official Turnstile submission survives a lost response and can be managed in Admin", async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const admin = await context.newPage();
  await admin.clock.install();
  await signIn(admin, "admin");
  const baseline = admin.waitForResponse(response => response.url().endsWith("/api/admin/inquiries/unread-count"));
  await admin.getByRole("link", { name: "Open Inquiries" }).click();
  expect((await (await baseline).json()).data.count).toBe(0);
  const keys: string[] = [];
  let persistedReference = "";
  await page.route("**/api/contact/submit", async route => {
    const data = route.request().postDataJSON();
    expect(data.turnstile_token).toBe("XXXX.DUMMY.TOKEN.XXXX");
    expect(data.phone).toBe("+966501234567");
    expect(data).not.toHaveProperty("consent");
    expect(data).not.toHaveProperty("notice_version");
    keys.push(data.idempotency_key);
    if (keys.length === 1) {
      const saved = await route.fetch();
      expect(saved.status()).toBe(201);
      persistedReference = (await saved.json()).reference;
      await route.fulfill({ status: 503, json: { success: false, code: "unavailable" } });
    } else await route.continue();
  });

  await page.goto("/en/contact/", { waitUntil: "domcontentloaded" });
  const form = page.locator("[data-contact-form]");
  await expect(form).toHaveAttribute("data-enhanced", "true");
  const submit = form.getByRole("button", { name: "Send inquiry" });
  const fullName = form.getByLabel("Full name");
  await expect(submit).toBeEnabled();
  await page.evaluate(() => document.fonts.ready);
  const buttonTop = await submit.evaluate(button => button.getBoundingClientRect().top + window.scrollY);
  await submit.click();
  await expect(fullName).toBeFocused();
  await expect(fullName).toHaveAttribute("aria-invalid", "true");
  await expect(fullName).toHaveAttribute("aria-describedby", "contact-full_name-error");
  await expect(form.locator("[data-contact-validation]")).toContainText("Check the highlighted fields");
  const validatedButtonTop = await submit.evaluate(button => button.getBoundingClientRect().top + window.scrollY);
  expect(Math.abs(buttonTop - validatedButtonTop)).toBeLessThan(2);
  expect(keys).toHaveLength(0);
  await fullName.fill("Browser Fixture Sender");
  await form.getByLabel("Company or organization").fill("Browser Fixture Company");
  await form.getByLabel("Email address").fill("browser@example.com");
  await form.getByLabel("Phone number", { exact: true }).fill("٠٥٠ ١٢٣-٤٥٦٧");
  await form.getByLabel("Inquiry type").selectOption("quotation");
  await form.getByLabel("Message", { exact: true }).fill("Please send information on event catering.");
  await page.route("**/api/contact/config", route => route.fulfill({ status: 429, json: { code: "rate_limit" } }), { times: 1 });
  await submit.click();
  await expect(form.locator("[data-contact-error]")).toContainText("Too many attempts");
  await expect(fullName).toHaveValue("Browser Fixture Sender");
  await submit.click();
  await expect(form.locator("[data-contact-error]")).toContainText("Please try again in a moment", { timeout: 30000 });
  await expect(fullName).toHaveValue("Browser Fixture Sender");
  await expect(form.getByText("Your inquiry has been received")).toBeHidden();
  await submit.click();
  await expect(form.getByText("Your inquiry has been received")).toBeVisible({ timeout: 30000 });
  await expect(form.locator("[data-contact-reference]")).toHaveText(persistedReference);
  await expect(fullName).toHaveValue("");
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);

  await admin.bringToFront();
  await admin.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await admin.clock.fastForward(30000);
  await expect(admin.getByText("New inquiry received", { exact: true })).toBeVisible({ timeout: 12000 });
  await expect(admin.getByRole("heading", { name: "Inquiries", exact: true })).toBeVisible();
  await audit(admin, ".inquiries");
  await expect(admin.getByRole("row", { name: /Browser Fixture Sender/ })).toHaveCount(1);
  await expect(admin.getByRole("link", { name: "Unread inquiries (1)" })).toBeVisible();
  const adminInquiry = admin.getByRole("button", { name: persistedReference, exact: true });
  await adminInquiry.click();
  const adminInquiryDetails = admin.getByRole("dialog", { name: "Inquiry details" });
  const adminAssignee = adminInquiryDetails.getByRole("combobox", { name: "Assigned employee" });
  const employeeOption = adminAssignee.getByRole("option", { name: "Browser Employee" });
  const employeeValue = await employeeOption.getAttribute("value");
  if (await adminAssignee.inputValue() !== employeeValue) {
    await adminAssignee.selectOption(employeeValue!);
    const save = adminInquiryDetails.getByRole("button", { name: "Save assignment" });
    await expect(save).toBeEnabled();
    await save.evaluate((button: HTMLButtonElement) => button.click());
    await expect(admin.getByRole("row", { name: /Browser Fixture Sender.*Browser Employee/ })).toHaveCount(1);
  }
  await adminInquiryDetails.getByRole("button", { name: "Dismiss inquiry details" }).click();
  await admin.screenshot({ path: screenshots + "inquiries-desktop-en.png", fullPage: true, animations: "disabled" });

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, storageState: await context.storageState() });
  const mobilePage = await mobile.newPage();
  await mobilePage.addInitScript(() => localStorage.setItem("foodcom.language", "ar"));
  await mobilePage.goto(`${adminOrigin}/inquiries`);
  await expect(mobilePage.getByRole("heading", { name: "المراسلات والاستفسارات" })).toBeVisible();
  await expect(mobilePage.getByRole("button", { name: persistedReference })).toBeAttached();
  await mobilePage.screenshot({ path: screenshots + "inquiries-mobile-ar.png", fullPage: true, animations: "disabled" });
  await mobile.close();

  await admin.getByLabel("Search inquiries").fill(persistedReference);
  await expect(admin.getByRole("row", { name: /Browser Fixture Sender/ })).toHaveCount(1);
  const employeeContext = await browser.newContext();
  const employee = await employeeContext.newPage();
  await signIn(employee, "employee");
  await employee.getByRole("link", { name: "Open Inquiries", exact: true }).click();
  await expect(employee.getByRole("option", { name: "Trash", exact: true })).toHaveCount(0);
  await employee.getByRole("button", { name: persistedReference, exact: true }).click();
  const details = employee.getByRole("dialog", { name: "Inquiry details" });
  await expect(details.getByText("Please send information on event catering.")).toBeVisible();
  await expect(details.getByRole("link", { name: "+966501234567" })).toHaveAttribute("href", "tel:+966501234567");
  await expect(details.getByRole("button", { name: "Mark as unread" })).toBeVisible();
  await details.getByRole("combobox", { name: "Status" }).selectOption("in_progress");
  await details.getByRole("button", { name: "Save status" }).click();
  await expect(details.getByRole("button", { name: "Save status" })).toBeDisabled();
  const assignee = details.getByRole("combobox", { name: "Assigned employee" });
  await expect(assignee.locator("option:checked")).toHaveText("Browser Employee");
  await details.getByLabel("Note", { exact: true }).fill("Synthetic internal follow-up.");
  await details.getByRole("button", { name: "Add note" }).click();
  await expect(details.getByText("Synthetic internal follow-up.")).toBeVisible();
  await details.getByRole("tab", { name: "Audit history" }).click();
  await expect(details.getByText("Internal note added", { exact: true })).toBeVisible();
  await expect(details.getByRole("button", { name: "Move to trash" })).toHaveCount(0);
  await employeeContext.close();

  await admin.getByRole("button", { name: persistedReference, exact: true }).click();
  const adminDetails = admin.getByRole("dialog", { name: "Inquiry details" });
  await adminDetails.getByRole("button", { name: "Archive inquiry" }).click();
  await expect(adminDetails).toBeHidden();

  await admin.getByRole("combobox", { name: "Folder" }).selectOption("archive");
  await admin.getByRole("checkbox", { name: `Select inquiry ${persistedReference}` }).check();
  await admin.getByRole("button", { name: "Move selected to trash (1)" }).click();
  const trashPrompt = admin.getByRole("dialog", { name: "Move to trash" });
  await trashPrompt.getByRole("button", { name: "Move to trash" }).click();
  await expect(trashPrompt).toBeHidden();
  await admin.getByRole("combobox", { name: "Folder" }).selectOption("trash");
  await admin.getByRole("button", { name: persistedReference, exact: true }).click();
  await adminDetails.getByRole("button", { name: "Restore inquiry" }).click();
  await expect(adminDetails).toBeHidden();
  await admin.getByRole("combobox", { name: "Folder" }).selectOption("archive");
  await admin.getByRole("button", { name: persistedReference, exact: true }).click();
  await adminDetails.getByRole("button", { name: "Move to inbox" }).click();
  await expect(adminDetails).toBeHidden();
  await admin.getByRole("combobox", { name: "Folder" }).selectOption("inbox");
  await expect(admin.getByRole("row", { name: /Browser Fixture Sender.*In progress.*Browser Employee/ })).toHaveCount(1);
});

test("Careers persists a normalized UK number through Turnstile and shows it in Admin", async ({ page, context }) => {
  test.setTimeout(100_000);
  await page.goto("/en/careers/", { waitUntil: "domcontentloaded" });
  const form = page.locator("[data-careers-form]");
  await expect(form).toHaveAttribute("data-enhanced", "true");
  const submit = form.locator("[type=submit]");
  await expect(submit).toBeEnabled();
  await form.locator("#career-fullName").fill("International Phone Fixture");
  await form.locator("#career-email").fill("phone-browser@example.test");
  const phone = form.locator("[data-phone-input]");
  await phone.getByRole("button").click();
  await phone.getByRole("combobox").fill("United Kingdom");
  await phone.getByRole("option", { name: "United Kingdom +44", exact: true }).click();
  await form.locator("#career-phone").fill("020 7946-0018");
  await form.locator("[name=consent]").check();
  await form.locator("#career-resume").setInputFiles(syntheticPdf());
  const verification = page.waitForRequest((request) => request.url().endsWith("/api/careers/verify") && request.method() === "POST");
  const application = page.waitForResponse((response) => response.url().endsWith("/api/careers/apply") && response.request().method() === "POST");
  await submit.click();
  expect((await verification).postDataJSON().turnstile_token).toBe("XXXX.DUMMY.TOKEN.XXXX");
  const saved = await application;
  expect(saved.status()).toBe(200);
  expect(saved.request().postDataJSON().application.phone).toBe("+442079460018");
  const { application_id: reference } = await saved.json();
  await expect(page.locator("[data-application-id]")).toHaveText(reference);

  const admin = await context.newPage();
  await signIn(admin, "admin");
  await admin.getByRole("link", { name: "Open ATS", exact: true }).click({ timeout: 10000 });
  await admin.getByRole("link", { name: "Candidates", exact: true }).click({ timeout: 10000 });
  await admin.getByRole("link", { name: "International Phone Fixture", exact: true }).click({ timeout: 10000 });
  await expect(admin.getByText("+442079460018", { exact: true }).first()).toBeVisible();
});
