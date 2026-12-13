import { expect, test, type Page } from "@playwright/test";

const locales = ["ar", "en", "tr", "id"] as const;
const original = ".site-header--original";
const floating = ".site-header--floating";
const chrome = process.env.FOODCOM_PLAYWRIGHT_EXECUTABLE;
if (chrome) test.use({ launchOptions: { executablePath: chrome } });

test.describe("transparent Hero header touch targets", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  for (const locale of locales) {
    for (const path of [`/${locale}/`, `/${locale}/careers/`, `/${locale}/contact/`]) {
      test(`${path} keeps first taps on links through ancestor focus`, async ({ page }) => {
        await page.addInitScript(() => {
          window.addEventListener("touchend", (event) => {
            const link = event.target instanceof Element && event.target.closest(".site-header--original details a[href]");
            const touch = event.changedTouches[0];
            if (!link || !touch) return;
            const hrefAt = () => document.elementFromPoint(touch.clientX, touch.clientY)?.closest("a")?.getAttribute("href");
            const before = hrefAt();
            // Reproduce the pointer-focus handoff reported for links inside a
            // focusable ancestor on WebKit using an actual Playwright tap.
            link.closest("main")?.focus({ preventScroll: true });
            const after = hrefAt();
            const stack = document.elementsFromPoint(touch.clientX, touch.clientY).slice(0, 5)
              .map(element => element.tagName.toLowerCase());
            sessionStorage.setItem("hero-link-hit", JSON.stringify({ before, after, stack }));
          }, { capture: true, passive: true });
        });

        const nextLocale = locales[(locales.indexOf(locale) + 1) % locales.length];
        const destinations = [
          { selector: `.site-mobile a[href="/${locale}/careers/"]`, url: `/${locale}/careers/` },
          { selector: `.site-mobile a[href="/${locale}/contact/"]`, url: `/${locale}/contact/` },
          { selector: ".site-mobile [data-about-link]", url: new RegExp(`/${locale}/#.+`) },
          { selector: `.site-language [hreflang="${nextLocale}"]`, url: path.replace(`/${locale}/`, `/${nextLocale}/`) },
        ];
        for (const { selector, url } of destinations) {
          await page.goto(path);
          const link = page.locator(`${original} ${selector}`);
          await page.locator(`${original} ${selector.split(" ")[0]} summary`).tap();
          await expect(link).toBeVisible();
          const href = await link.getAttribute("href");
          await expect.poll(() => link.evaluate(anchor => {
            const { x, y, width, height } = anchor.getBoundingClientRect();
            return document.elementFromPoint(x + width / 2, y + height / 2)?.closest("a") === anchor;
          })).toBe(true);
          const box = (await link.boundingBox())!;
          await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
          await expect(page).toHaveURL(typeof url === "string" ? new URL(url, page.url()).href : url);
          const hit = await page.evaluate(() => JSON.parse(sessionStorage.getItem("hero-link-hit")!));
          expect(hit).toMatchObject({ before: href, after: href });
          expect(hit.stack).toContain("a");
          await expect(page.locator(".site-header details[open]")).toHaveCount(0);
        }

        await page.goto(path);
        const logo = page.locator(`${original} .site-header__brand`);
        const navigation = page.waitForEvent("framenavigated", frame => frame === page.mainFrame());
        await logo.tap();
        await navigation;
        await expect(page).toHaveURL(new RegExp(`/${locale}/$`));
      });
    }
  }
});

async function heroBounds(page: Page) {
  return page.locator("[data-home-hero]").evaluate(hero => {
    const { top, height } = hero.getBoundingClientRect();
    return { midpoint: top + scrollY + height / 2, end: top + scrollY + height };
  });
}

async function swipeWithToolbar(page: Page, y: number, toolbarDelta: number) {
  await page.evaluate(async ({ y, toolbarDelta }) => {
    const viewport = window.visualViewport!;
    const gesture = new Event("touchmove");
    Object.defineProperty(gesture, "touches", { value: [{}] });
    window.dispatchEvent(gesture);
    // Desktop-hosted mobile contexts have no browser address bar to resize.
    Object.defineProperty(viewport, "height", { value: viewport.height + toolbarDelta, configurable: true });
    viewport.dispatchEvent(new Event("resize"));
    window.scrollTo({ top: y, behavior: "instant" });
    for (let frame = 0; frame < 4; frame++) await new Promise(requestAnimationFrame);
  }, { y, toolbarDelta });
}

async function tapMenu(page: Page, header: string, destination: "/careers/" | "/contact/" | "about", locale: string) {
  const menu = page.locator(`${header} .site-mobile`);
  await menu.locator("summary").tap();
  await expect(menu).toHaveAttribute("open", "");
  const link = menu.locator(destination === "about" ? "[data-about-link]" : `[href="/${locale}${destination}"]`);
  await link.tap();
  await expect(page).toHaveURL(destination === "about" ? new RegExp(`/${locale}/#.+`) : new RegExp(`/${locale}${destination}$`));
  await expect(page.locator(".site-mobile[open]")).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem("menu-open-during-activation"))).toBe("true");
}

for (const viewport of [{ width: 360, height: 800 }, { width: 390, height: 844 }, { width: 430, height: 932 }]) {
  test.describe(`${viewport.width} × ${viewport.height}`, () => {
    test.use({ viewport, isMobile: true, hasTouch: true });

    for (const locale of locales) {
      test(`${locale} touch navigation and Hero header state`, async ({ page }) => {
        await page.addInitScript(() => {
          // Native link activation follows click dispatch. The disclosure must
          // still be open when the click finishes bubbling on mobile.
          window.addEventListener("click", (event) => {
            const link = event.target instanceof Element && event.target.closest(".site-mobile a");
            if (link) sessionStorage.setItem("menu-open-during-activation", String(link.closest("details")?.open));
          });
        });
        await page.goto(`/${locale}/`);
        await expect(page.locator("html")).toHaveAttribute("dir", locale === "ar" ? "rtl" : "ltr");
        await tapMenu(page, original, "/careers/", locale);
        await expect(page.locator(`${original} .site-mobile [href="/${locale}/careers/"]`)).toHaveAttribute("aria-current", "page");

        for (const path of [`/${locale}/careers/`, `/${locale}/`]) {
          await page.goto(path);
          const bounds = await heroBounds(page);
          const float = page.locator(floating);
          await expect(page.locator(original)).toHaveCSS("position", "absolute");
          await swipeWithToolbar(page, bounds.end + 200, -48);
          await expect(float).toHaveAttribute("data-header-state", "floating-hidden");
          expect(await page.locator(original).evaluate(header => header.getBoundingClientRect().bottom)).toBeLessThan(0);
          await swipeWithToolbar(page, bounds.end + 115, 12);
          await expect(float).toHaveAttribute("data-header-state", "floating");
          await swipeWithToolbar(page, bounds.midpoint + 35, 20);
          await expect(float).toHaveAttribute("data-header-state", "floating");
          await swipeWithToolbar(page, bounds.midpoint - 20, 16);
          await expect(float).toHaveAttribute("data-header-state", "floating-hidden");
          await swipeWithToolbar(page, 0, 0);
          await expect(page.locator(original)).toHaveAttribute("data-header-state", "TOP_TRANSPARENT");
          await swipeWithToolbar(page, bounds.end + 200, -48);
          await swipeWithToolbar(page, bounds.end + 115, 12);
          await expect(float).toHaveAttribute("data-header-state", "floating");
          await tapMenu(page, floating, "/contact/", locale);
          await expect(page.locator(original)).toHaveAttribute("data-header-state", "TOP_TRANSPARENT");
          await expect(page.locator(`${original} .site-mobile [aria-current=page]`)).toHaveAttribute("href", `/${locale}/contact/`);
          await tapMenu(page, original, "about", locale);
        }

        await page.goto(`/${locale}/careers/`);
        const nextLocale = locales[(locales.indexOf(locale) + 1) % locales.length];
        const language = page.locator(`${original} .site-language`);
        await language.locator("summary").tap();
        await language.locator(`[hreflang="${nextLocale}"]`).tap();
        await expect(page).toHaveURL(new RegExp(`/${nextLocale}/careers/$`));
        await expect(page.locator(".site-language[open]")).toHaveCount(0);
      });
    }
  });
}

test("desktop wheel movement uses the existing Hero boundaries and navigation", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/en/");
  const bounds = await heroBounds(page);
  const float = page.locator(floating);
  await expect(page.locator(`${original} .site-mobile`)).toBeHidden();
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, bounds.end + 220);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(bounds.end);
  await expect(float).toHaveAttribute("data-header-state", "floating-hidden");
  await page.mouse.wheel(0, -90);
  await expect(float).toHaveAttribute("data-header-state", "floating");
  await page.mouse.wheel(0, -(bounds.end - bounds.midpoint + 165));
  await expect(float).toHaveAttribute("data-header-state", "floating-hidden");
  await page.keyboard.press("Home");
  await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThanOrEqual(2);
  await page.locator(`${original} .site-navigation--desktop [href="/en/careers/"]`).click();
  await expect(page).toHaveURL(/\/en\/careers\/$/);
});

test("Chromium touch scroll and pinch keep independent header states", async ({ browser, browserName, baseURL }) => {
  test.skip(browserName !== "chromium", "Touch gesture injection uses Chromium DevTools Protocol");
  const context = await browser.newContext({ baseURL: baseURL!, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    await page.goto("/ar/careers/");
    const bounds = await heroBounds(page);
    const float = page.locator(floating);
    await page.evaluate(y => window.scrollTo({ top: y, behavior: "instant" }), bounds.end + 180);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(bounds.end);
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 180, y: 300 }] });
    for (const y of [330, 360, 390, 420, 450]) {
      await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 180, y }] });
      await page.evaluate(() => new Promise(requestAnimationFrame));
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(float).toHaveAttribute("data-header-state", "floating");

    // Move to the top and collect every state mutation throughout native CDP pinches.
    await swipeWithToolbar(page, 0, 0);
    await expect(float).toHaveAttribute("data-header-state", "floating-hidden");
    await page.evaluate(() => {
      Reflect.deleteProperty(window.visualViewport!, "height");
      const root = document.documentElement;
      const headers = document.querySelectorAll(".site-header--original, .site-header--floating");
      const observer = new MutationObserver(() => { root.dataset.headerMutated = "true"; });
      for (const header of headers) observer.observe(header, { attributes: true, attributeFilter: ["data-header-state"] });
    });
    async function pinch(start: number, steps: number[]) {
      const contacts = (radius: number) => [{ x: 195 - radius, y: 340, id: 1 }, { x: 195 + radius, y: 340, id: 2 }];
      await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: contacts(start) });
      for (const radius of steps) {
        await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: contacts(radius) });
        await page.evaluate(() => new Promise(requestAnimationFrame));
      }
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
    await pinch(35, [45, 58, 70, 85, 100, 115]);
    await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBeGreaterThan(1);
    await pinch(115, [100, 85, 70, 58, 45, 35]);
    await expect.poll(() => page.evaluate(() => visualViewport!.scale)).toBeCloseTo(1, 1);
    await expect(page.locator("html")).not.toHaveAttribute("data-header-mutated", "true");
    await expect(page.locator(original)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/en/");
    const deck = page.locator(".hero-deck");
    await expect(deck.locator("[data-current]")).toHaveAttribute("data-slide", "slide-01");
    const { y, height } = (await deck.boundingBox())!;
    const swipeY = y + height / 2;
    await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 300, y: swipeY }] });
    for (const x of [270, 235, 200, 165, 130]) {
      await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: swipeY }] });
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(deck.locator("[data-current]")).toHaveAttribute("data-slide", "slide-02");
  } finally {
    await context.close();
  }
});
