import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";

const locales = ["ar", "en", "tr", "id"];
const pdfPath = "**/_careers/pdfjs/pdf.mjs";
const fixtureModule = process.env.FOODCOM_TEST_PDF_FIXTURE === "1";

function syntheticPdf(pageCount: number) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pageCount} /Kids [${Array.from({ length: pageCount }, (_, i) => `${3 + i} 0 R`).join(" ")}] >>`,
    ...Array.from({ length: pageCount }, () => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${3 + pageCount} 0 R >>`),
  ];
  const content = "0.12 0.34 0.28 rg\n40 720 180 22 re f\n";
  objects.push(`<< /Length ${content.length} >>\nstream\n${content}endstream`);
  let source = "%PDF-1.7\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(source.length);
    source += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = source.length;
  source += "xref\n0 " + offsets.length + "\n0000000000 65535 f \n";
  for (const offset of offsets.slice(1)) source += String(offset).padStart(10, "0") + " 00000 n \n";
  source += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return { name: "synthetic.pdf", mimeType: "application/pdf", buffer: Buffer.from(source) };
}

async function testServices(page: Page) {
  await page.route("**/api/careers/config", route => route.fulfill({ json: { siteKey: "test-public-key", mode: "synthetic" } }));
  await page.route("**/api/careers/verify", route => route.fulfill({ json: { permit: "a".repeat(64) } }));
  await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", route => route.fulfill({
    contentType: "application/javascript",
    body: `let number=0,callback;
      window.turnstile={render(el,options){callback=options.callback;return "fixture"},
        execute(){callback("token-"+(++number))},remove(){}};`,
  }));
  if (fixtureModule) {
    await page.route(pdfPath, route => route.fulfill({ contentType: "application/javascript", body: `
      export const GlobalWorkerOptions={};
      export function getDocument({data}) {
        const count=Number(/\\/Count (\\d+)/.exec(new TextDecoder().decode(data))?.[1]);
        return {destroy:async()=>{},promise:Promise.resolve({numPages:count,getPage:async()=>({
          getViewport:({scale})=>({width:612*scale,height:792*scale}),cleanup(){},
          render({canvas}){canvas.getContext('2d').fillRect(0,0,2,2);return {promise:Promise.resolve()}}
        })})}
      }` }));
  }
}

async function fill(page: Page) {
  await page.locator("#career-fullName").fill("Synthetic Applicant");
  await page.locator("#career-email").fill("qa@example.test");
  await page.locator("#career-phone").fill("+966 55 501 0001");
  await page.locator("[name=consent]").check();
}

for (const locale of locales) {
  test(`${locale} renders the controlled form on mobile and desktop`, async ({ page }) => {
    await testServices(page);
    let posts = 0;
    await page.route("**/api/careers/apply", route => {
      posts++;
      return route.fulfill({ json: { success: true, application_id: "FC-SYNTHETIC", status: "RECEIVED" } });
    });
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/${locale}/careers/`);
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
      const submit = page.locator("[type=submit]");
      const form = page.locator("[data-careers-form]");
      const fullName = page.locator("#career-fullName");
      const phone = page.locator("#career-phone");
      await expect(submit).toBeEnabled();
      await expect(page.locator("#career-resume")).toHaveAttribute("accept", ".pdf,application/pdf");
      await expect(page.locator(".careers-empty")).toHaveCSS("border-top-width", "0px");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const positions = () => form.locator("input:not([type=hidden], [type=file]):visible").evaluateAll(inputs =>
        inputs.map(input => { const box = input.getBoundingClientRect(); return [box.top + scrollY, box.height]; }));
      await page.evaluate(() => document.fonts.ready);
      const before = await positions();
      await fullName.focus();
      await fullName.press("Tab");
      await expect(form.locator('[aria-invalid="true"]')).toHaveCount(0);
      await submit.press("Enter");
      await expect(fullName).toBeFocused();
      await expect(form.locator('[aria-invalid="true"]')).toHaveCount(5);
      expect(await positions()).toEqual(before);
      await fullName.fill("Synthetic Applicant");
      await expect(fullName).not.toHaveAttribute("aria-invalid", "true");
      await page.locator("#career-email").fill("bad-email");
      await phone.fill("12345");
      await submit.click();
      await expect(page.locator("#career-email")).toBeFocused();
      await expect(phone).toHaveAttribute("aria-describedby", "career-phone-error");
      await expect(form.locator('[aria-invalid="true"]')).toHaveCount(4);
      expect(posts).toBe(width === 390 ? 0 : 1);
      await fill(page);
      await page.locator("#career-resume").setInputFiles(syntheticPdf(1));
      await expect(form.locator('[aria-invalid="true"]')).toHaveCount(0);
      await expect(submit).toBeEnabled();
      await submit.click();
      const success = page.locator("[data-application-success]");
      await expect(success.getByRole("heading")).toBeFocused();
      await expect(success.locator("[data-application-id]")).toHaveText("FC-SYNTHETIC");
      await expect(submit).toBeHidden();
    }
  });
}

test("unconfigured static preview keeps submission disabled", async ({ page }) => {
  await page.goto("/en/careers/");
  await expect(page.locator("#career-fullName")).toBeEnabled();
  await expect(page.locator("[type=submit]")).toBeDisabled();
});

test("configuration errors remain distinguishable from a deliberate closure", async ({ page }) => {
  let code = "not_configured";
  await page.route("**/api/careers/config", route => route.fulfill({ status: 503, json: { success: false, code } }));
  await page.goto("/en/careers/");
  const availability = page.locator("[data-careers-availability]");
  await expect(availability).toContainText("temporarily unavailable");
  await expect(page.locator("[type=submit]")).toBeDisabled();
  code = "closed";
  await page.reload();
  await expect(availability).toContainText("currently closed");
  await expect(page.locator("[type=submit]")).toBeDisabled();
});

test("a bad PDF signature and an unselected region each block submission", async ({ page }) => {
  await testServices(page);
  let posts = 0;
  await page.route("**/api/careers/apply", route => { posts++; return route.abort(); });
  await page.goto("/en/careers/");
  await fill(page);
  const submit = page.locator("[type=submit]");
  const file = page.locator("#career-resume");
  await file.setInputFiles({ ...syntheticPdf(1), buffer: Buffer.from("bad signature") });
  await expect(page.locator("#career-resume-error")).toContainText("could not be read");
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(file).toBeFocused();
  await file.setInputFiles(syntheticPdf(1));
  await expect(submit).toBeEnabled();
  const country = page.locator("#career-country");
  await country.fill("Unselected");
  await submit.click();
  await expect(country).toBeFocused();
  await expect(country).toHaveAttribute("aria-invalid", "true");
  await country.fill("");
  await expect(country).not.toHaveAttribute("aria-invalid", "true");
  await expect(submit).toBeEnabled();
  expect(posts).toBe(0);
});

test("a failed Turnstile initialization never sends an application", async ({ page }) => {
  await testServices(page);
  await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", route => route.abort("failed"));
  let posts = 0;
  await page.route("**/api/careers/apply", async route => { posts++; await route.abort(); });
  await page.goto("/en/careers/");
  await fill(page);
  await page.locator("#career-resume").setInputFiles(syntheticPdf(1));
  const submit = page.locator("[type=submit]");
  await submit.click();
  await expect(page.locator("[data-application-error]")).toContainText("security check could not be completed");
  await expect(submit).toBeEnabled();
  expect(posts).toBe(0);
});

test("rejects DOCX, MIME mismatch, oversized PDF, bad signature and six-page PDF", async ({ page }) => {
  await testServices(page);
  let posts = 0;
  await page.route("**/api/careers/apply", async route => { posts++; await route.abort(); });
  await page.goto("/en/careers/");
  const file = page.locator("#career-resume");
  const error = page.locator("#career-resume-error");
  await file.setInputFiles({ name: "sample.docx", mimeType: "application/octet-stream", buffer: Buffer.from("not a PDF") });
  await expect(error).toHaveText("Choose a PDF file.");
  await file.setInputFiles({ ...syntheticPdf(1), mimeType: "text/plain" });
  await expect(error).toHaveText("Choose a PDF file.");
  await file.setInputFiles({ ...syntheticPdf(1), buffer: Buffer.alloc(5_000_001) });
  await expect(error).toContainText("5 MB");
  await file.setInputFiles({ ...syntheticPdf(1), buffer: Buffer.from("not a PDF") });
  await expect(error).toContainText("could not be read");
  await fill(page);
  await file.setInputFiles(syntheticPdf(6));
  await page.locator("[type=submit]").click();
  await expect(error).toContainText("five pages");
  expect(posts).toBe(0);
});

test("renders PNG pages and retries identical application bytes with one request in flight", async ({ page }) => {
  await testServices(page);
  await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { value: false }));
  const posted: string[] = [];
  const verified: { submission_id: string; body_sha256: string; turnstile_token: string }[] = [];
  const statuses = [0, 400, 401, 403, 409, 413, 422, 429, 502, 503, 200, 200];
  const permit = (index: number) => index.toString(16).padStart(64, "0");
  await page.route("**/api/careers/verify", route => {
    verified.push(route.request().postDataJSON());
    return route.fulfill({ json: { permit: permit(verified.length) } });
  });
  await page.route("**/api/careers/apply", async route => {
    expect(route.request().method()).toBe("POST");
    expect(route.request().headers()["content-type"]).toBe("application/json");
    expect(route.request().headers()["x-careers-permit"]).toBe(permit(verified.length));
    posted.push(route.request().postData()!);
    expect(verified.at(-1)?.body_sha256).toBe(createHash("sha256").update(posted.at(-1)!).digest("hex"));
    const status = statuses[posted.length - 1]!;
    if (status === 0) return route.abort("failed");
    if (status !== 200) return route.fulfill({ status, json: { success: false } });
    return route.fulfill({ json: {
      success: true, application_id: "FC-SYNTHETIC", status: posted.length === statuses.length ? "RECEIVED" : "QUEUED",
    } });
  });
  await page.goto("/en/careers/");
  await fill(page);
  await page.locator("#career-resume").setInputFiles(syntheticPdf(2));
  const form = page.locator("[data-careers-form]");
  const submit = page.locator("[type=submit]");
  const alert = page.locator("[data-application-error]");
  await expect(submit).toBeEnabled();
  await form.evaluate(node => {
    const form = node as HTMLFormElement;
    form.requestSubmit();
    form.requestSubmit();
  });
  await expect(alert).toBeVisible();
  await expect(alert.getByRole("heading")).toBeFocused();
  await expect(alert).toContainText("Check your internet connection");
  await expect(page.locator("#career-fullName")).toHaveValue("Synthetic Applicant");
  await expect(page.locator("[data-file-name]")).toHaveText("synthetic.pdf");
  expect(posted).toHaveLength(1);
  for (let index = 1; index < statuses.length; index++) {
    if (index === 1) await alert.getByRole("button", { name: "Retry submission" }).press("Enter");
    else await submit.click();
    if (index < statuses.length - 1) {
      await expect(alert).toBeVisible();
      await expect(page.locator("[data-application-success]")).toBeHidden();
    }
  }
  await expect(page.locator("[data-application-success]")).toContainText("FC-SYNTHETIC");
  await expect(submit).toBeHidden();
  expect(posted).toHaveLength(statuses.length);
  const payloads = posted.map(value => JSON.parse(value) as {
    application: { idempotency_key: string; email: string }; resume: string; page_images: string[];
  });
  expect(new Set(posted).size).toBe(1);
  expect(new Set(verified.map(value => value.turnstile_token)).size).toBe(statuses.length);
  const first = payloads[0]!;
  expect(first.application.email).toBe("qa@example.test");
  expect(first.application.idempotency_key).toMatch(/^[\da-f-]{36}$/);
  expect(verified.every(value => value.submission_id === first.application.idempotency_key)).toBe(true);
  expect(Buffer.from(first.resume.split(",")[1]!, "base64")).toEqual(syntheticPdf(2).buffer);
  expect(first.page_images).toHaveLength(2);
  for (const url of first.page_images) {
    expect(url).toMatch(/^data:image\/png;base64,/);
    const png = Buffer.from(url.split(",")[1]!, "base64");
    expect(Math.abs(png.readUInt32BE(16) - 1275)).toBeLessThanOrEqual(1);
    expect(Math.abs(png.readUInt32BE(20) - 1650)).toBeLessThanOrEqual(1);
  }
});

for (const [locale, rateLimited, unavailable] of [
  ["ar", "أُرسلت طلبات كثيرة", "خدمة التوظيف غير متاحة مؤقتًا"],
  ["en", "Too many attempts", "Careers submissions are temporarily unavailable"],
  ["tr", "Çok fazla deneme yapıldı", "İşe alım başvuruları geçici olarak kullanılamıyor"],
  ["id", "Terlalu banyak percobaan", "Pengiriman lamaran sementara tidak tersedia"],
]) {
  test(`${locale} localizes verification limits without uploading`, async ({ page }) => {
    await testServices(page);
    let status = 429;
    let uploads = 0;
    await page.route("**/api/careers/verify", route => route.fulfill({ status, json: { success: false } }));
    await page.route("**/api/careers/apply", route => { uploads++; return route.abort(); });
    await page.goto(`/${locale}/careers/`);
    await fill(page);
    await page.locator("#career-resume").setInputFiles(syntheticPdf(1));
    const form = page.locator("[data-careers-form]");
    await form.locator("[type=submit]").click();
    await expect(page.locator("[data-application-error]")).toContainText(rateLimited!);
    status = 503;
    await form.locator("[type=submit]").click();
    await expect(page.locator("[data-application-error]")).toContainText(unavailable!);
    expect(uploads).toBe(0);
  });
}
