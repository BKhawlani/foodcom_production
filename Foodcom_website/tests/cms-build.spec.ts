import { expect, test } from "@playwright/test";

const locales = ["ar", "en", "tr", "id"] as const;

test("CMS build renders all locales and all managed sections without runtime CMS calls", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  for (const locale of locales) {
    const response = await page.goto(`/${locale}/`);
    expect(response?.status()).toBe(200);
    await expect(page.locator("html")).toHaveAttribute("lang", locale);
    await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
    await expect(page.locator("main.home-main")).toBeVisible();
    await expect(page.locator("[data-home-hero]")).toBeVisible();
    await expect(page.locator("[data-about]")).toBeVisible();
    await expect(page.locator("[data-operational-capabilities]")).toBeVisible();
    await expect(page.locator("[data-services]")).toBeVisible();
    await expect(page.locator(".why-choose-us")).toBeVisible();
    await expect(page.locator("[data-partners]")).toBeVisible();
    await expect(page.locator("footer.site-footer")).toBeVisible();
    await expect(page.locator("link[rel=alternate][hreflang]")).toHaveCount(5);
    await expect(page.locator("img:not([alt])")).toHaveCount(0);
    await expect(page.locator("picture source[srcset]").first()).toBeAttached();
    const editorRequests = await page.evaluate(() => performance.getEntriesByType("resource").map((entry) => entry.name)
      .filter((url) => /\/api\/admin\/cms|\/api\/.*content/i.test(url)));
    expect(editorRequests).toEqual([]);
  }
  expect(errors).toEqual([]);
});

test("localized Careers portal gateway and Contact page keep SEO and CMS media", async ({ page }) => {
  const errors: string[] = [];
  const recruitmentRequests: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => { if (/\/api\/(careers|jobs)(\/|\?|$)/i.test(request.url())) recruitmentRequests.push(request.url()); });
  for (const locale of locales) {
    await page.goto(`/${locale}/careers/`);
    await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", new RegExp(`/${locale}/careers/$`));
    await expect(page.locator(".careers-hero h1")).toBeVisible();
    await expect(page.locator("#life-title")).toBeVisible();
    await expect(page.locator(".careers-portal-link")).toHaveCount(2);
    await expect(page.locator(".careers-portal-link").first()).toHaveAttribute("href", new RegExp(`/${locale}/$`));
    await expect(page.locator(".careers-portal-link").last()).toHaveAttribute("href", new RegExp(`/${locale}/$`));
    await expect(page.locator("[data-job-openings], [data-careers-form], #career-application, .careers-job-dialog")).toHaveCount(0);
    await expect(page.locator(".careers-hero img")).toHaveJSProperty("complete", true);
    await page.goto(`/${locale}/contact/`);
    await expect(page.locator("link[rel=canonical]")).toHaveAttribute("href", new RegExp(`/${locale}/contact/$`));
    await expect(page.locator("form[data-contact-form]")).toBeVisible();
    await expect(page.locator("[data-contact-challenge]")).toBeAttached();
    await expect(page.locator(".contact .careers-hero img")).toHaveJSProperty("complete", true);
  }
  expect(recruitmentRequests).toEqual([]);
  expect(errors).toEqual([]);
});

test("Careers hero and final portal invitation fit Arabic and English desktop and mobile", async ({ page }, testInfo) => {
  for (const locale of ["ar", "en"] as const) {
    for (const viewport of [{ name: "desktop", width: 1440, height: 1000 }, { name: "mobile", width: 390, height: 844 }]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.goto(`/${locale}/careers/`);
      await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
      await expect(page.locator(".careers-hero .careers-portal-link")).toBeVisible();
      await expect(page.locator(".careers-portal-cta .careers-portal-link")).toBeVisible();
      await expect(page.locator(".careers-portal-cta h2")).toBeVisible();
      await expect(page.locator(".careers-hero img")).toHaveJSProperty("complete", true);
      const shotName = `careers-${locale}-${viewport.name}.png`;
      await page.screenshot({ path: testInfo.outputPath(shotName), fullPage: true });
    }
  }
});

test("hero carousel and responsive navigation remain interactive", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/en/");
  await expect(page.locator("[data-home-hero]")).toHaveAttribute("data-ready", "");
  const activeSlide = page.locator(".hero-slide[data-current]");
  const previous = await activeSlide.getAttribute("data-slide");
  await page.locator(".hero-controls button[data-step='1']").click();
  await expect.poll(() => activeSlide.getAttribute("data-slide")).not.toBe(previous);
  await expect(page.locator(".site-navigation--desktop a[href='/en/careers/']").first()).toHaveCount(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const menu = page.locator(".site-mobile").last();
  await menu.locator("summary").click();
  await expect(menu).toHaveAttribute("open", "");
  await expect(menu.locator("a[href='/en/contact/']")).toBeVisible();
});

test("desktop, tablet, and mobile layouts load their local image assets", async ({ page }, testInfo) => {
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 820, height: 1180 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto("/en/");
    const failedImages = await page.locator("img").evaluateAll(async (nodes) => {
      const images = nodes as HTMLImageElement[];
      const results = await Promise.all(images.map(async (image) => {
        image.loading = "eager";
        try { await image.decode(); return ""; } catch { return image.currentSrc || image.src; }
      }));
      return results.filter(Boolean);
    });
    expect(failedImages).toEqual([]);
    const variant = String(testInfo.config.metadata.variant ?? "cms");
    await page.screenshot({ path: `output/playwright/${variant}-${viewport.width}.png`, fullPage: true });
  }
});
