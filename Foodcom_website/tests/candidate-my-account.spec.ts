import { expect, test, type Page } from "@playwright/test";

const candidate = "account-fixture@example.com";
const envelope = (data: object) => ({ schemaVersion: 1, data });
const unauthenticated = { schemaVersion: 1, error: { code: "UNAUTHENTICATED" } };

async function accountRoutes(page: Page, { signedIn = true, expire = false } = {}) {
  let hasApplication = false;
  await page.route("**/api/candidate/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/candidate/session") {
      if (!signedIn && route.request().method() !== "POST")
        return route.fulfill({ status: 401, json: unauthenticated });
      signedIn = true;
      return route.fulfill({ json: envelope({
        email: candidate, verifiedAt: Date.now(), expiresAt: Date.now() + 360000, csrfToken: "x".repeat(64),
      }) });
    }
    if (path === "/api/candidate/account") {
      if (expire) {
        signedIn = false;
        return route.fulfill({ status: 401, json: unauthenticated });
      }
      return route.fulfill({ json: envelope({
        email: candidate, verification: "verified", verifiedAt: "2026-01-01T08:00:00Z",
        registeredAt: "2026-01-01T07:00:00Z", lastLoginAt: "2026-01-02T09:00:00Z", preferredLocale: "en",
      }) });
    }
    if (path === "/api/candidate/account/revoke-sessions") {
      expect(route.request().headers()["x-csrf-token"]).toBe("x".repeat(64));
      signedIn = false;
      return route.fulfill({ status: 204 });
    }
    if (path === "/api/candidate/applications/current") {
      return hasApplication
        ? route.fulfill({ json: envelope({ id: "synthetic-application" }) })
        : route.fulfill({ status: 404, json: { error: { code: "APPLICATION_NOT_FOUND" } } });
    }
    return route.fulfill({ status: 404, json: { error: { code: "APPLICATION_NOT_FOUND" } } });
  });
  return { setHasApplication(value: boolean) { hasApplication = value; } };
}

test("an unsigned candidate returns to My Account after login", async ({ page }) => {
  await accountRoutes(page, { signedIn: false });
  await page.goto("/en/my-account/");
  await expect(page).toHaveURL(/\/en\/login\/\?continue=my-account$/);
  await page.locator('input[name="email"]').fill(candidate);
  await page.locator('input[name="password"]').fill("Synthetic candidate password!");
  await page.locator("[data-auth-submit]").click();
  await expect(page).toHaveURL(/\/en\/my-account\/$/);
  await expect(page.getByRole("main").getByText(candidate)).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", "noindex,follow");
  await expect(page.getByRole("link", { name: "My Application" })).toHaveCount(0);
  await page.locator("[data-account-menu] summary").click();
  await expect(page.getByRole("menuitem", { name: "My Account" })).toBeVisible();
});

test("a candidate whose session expires during account loading returns to localized login", async ({ page }) => {
  await accountRoutes(page, { expire: true });
  await page.goto("/ar/my-account/");
  await expect(page).toHaveURL(/\/ar\/login\/\?continue=my-account$/);
  await expect(page.getByText(candidate)).toHaveCount(0);
});

test("Arabic mobile account navigation and logout from all devices work without an application", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await accountRoutes(page);
  await page.goto("/ar/my-account/");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(page.getByRole("heading", { name: "حسابي" })).toBeVisible();
  await page.locator("[data-account-menu] summary").click();
  await expect(page.getByRole("menuitem", { name: "حسابي" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "طلب التوظيف الخاص بي" })).toHaveCount(0);
  await page.locator("[data-account-menu] summary").press("Escape");
  await expect(page.locator("[data-account-menu]")).not.toHaveAttribute("open", "");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const button = page.locator("[data-account-revoke]");
  await button.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator("[data-account-cancel]")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  await button.click();
  await page.locator("[data-account-confirm]").click();
  await expect(page).toHaveURL(/\/ar\/login\/\?signed-out=all$/);
  await expect(page.getByText("تم تسجيل خروجك من جميع الأجهزة.")).toBeVisible();
});

for (const locale of ["ar", "en"] as const) {
  for (const width of [1440, 390]) {
    test(`${locale} account trigger is available after login and refresh at ${width}px without application`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await accountRoutes(page, { signedIn: false });
      await page.goto(`/${locale}/login/`);
      await page.locator('input[name="email"]').fill(candidate);
      await page.locator('input[name="password"]').fill("Synthetic candidate password!");
      await page.locator("[data-auth-submit]").click();
      await expect(page).toHaveURL(new RegExp(`/${locale}/(?:$|index\\.html)`));
      const trigger = page.locator("[data-account-menu] summary");
      await expect(trigger).toBeVisible();
      const layout = await trigger.evaluate((element) => {
        const style = getComputedStyle(element);
        const icon = element.querySelector(".portal-account-trigger__user")!.getBoundingClientRect();
        const label = element.querySelector("span")!.getBoundingClientRect();
        const chevron = element.querySelector(".portal-account-trigger__chevron")!.getBoundingClientRect();
        const header = element.closest("header")!.getBoundingClientRect();
        const language = element.closest("header")!.querySelector(".site-language > summary")!.getBoundingClientRect();
        return { display: style.display, direction: style.flexDirection, width: style.width, whiteSpace: style.whiteSpace,
          iconTop: icon.top, labelTop: label.top, chevronTop: chevron.top, bottom: element.getBoundingClientRect().bottom,
          triggerTop: element.getBoundingClientRect().top, triggerHeight: element.getBoundingClientRect().height,
          labelDisplay: getComputedStyle(element.querySelector("span")!).display,
          chevronDisplay: getComputedStyle(element.querySelector(".portal-account-trigger__chevron")!).display,
          headerBottom: header.bottom, languageTop: language.top, languageHeight: language.height,
          scrollWidth: document.documentElement.scrollWidth };
      });
      expect(layout.display).toBe("inline-flex");
      expect(layout.direction).toBe("row");
      if (width > 768) expect(layout.width).not.toBe("44px");
      expect(layout.whiteSpace).toBe("nowrap");
      if (width > 768) {
        expect(Math.abs(layout.iconTop - layout.labelTop)).toBeLessThanOrEqual(2);
        expect(Math.abs(layout.labelTop - layout.chevronTop)).toBeLessThanOrEqual(2);
      }
      expect(layout.bottom).toBeLessThanOrEqual(layout.headerBottom + 1);
      expect(layout.scrollWidth).toBeLessThanOrEqual(width);
      expect(Math.abs(layout.triggerTop + layout.triggerHeight / 2 - (layout.languageTop + layout.languageHeight / 2))).toBeLessThanOrEqual(2);
      if (width <= 768) {
        expect(layout.triggerHeight).toBeGreaterThanOrEqual(44);
        expect(layout.labelDisplay).toBe("none");
        expect(layout.chevronDisplay).toBe("none");
      } else {
        expect(layout.labelDisplay).not.toBe("none");
        expect(layout.chevronDisplay).not.toBe("none");
      }
      await trigger.click();
      await expect(page.getByRole("menuitem", { name: locale === "ar" ? "حسابي" : "My Account" })).toBeVisible();
      await expect(page.locator("[data-candidate-my-application]")).toBeHidden();
      await page.reload();
      await expect(page.locator("[data-account-menu] summary")).toBeVisible();
      await expect(page.locator("[data-candidate-login]")).toBeHidden();
      await expect(page.locator("[data-candidate-my-application]")).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
}
