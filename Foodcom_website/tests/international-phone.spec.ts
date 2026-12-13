import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { callingCode, phoneRegions, readPhone, type PhoneRegion } from "../src/services/international-phone.ts";

const screenshots = fileURLToPath(new URL("../../output/playwright/international-phone/", import.meta.url));
const axePath = createRequire(new URL("../../ATS_system/package.json", import.meta.url)).resolve("axe-core/axe.min.js");

test("country numbering plans normalize valid numbers and reject malformed values", () => {
  const cases: [string, PhoneRegion, string | undefined][] = [
    ["0557093691", "SA", "+966557093691"],
    ["٠٥٥ ٧٠٩-٣٦٩١", "SA", "+966557093691"],
    ["۰۵۵ ۷۰۹-۳۶۹۱", "SA", "+966557093691"],
    ["020 7946 0018", "GB", "+442079460018"],
    ["02 1234 5678", "IT", "+390212345678"],
    ["00 44 (20) 7946–0018", "SA", "+442079460018"],
    ["+1 506 234 5678", "US", "+15062345678"],
    ["506 234 5678", "US", undefined],
    ["506 234 5678", "CA", "+15062345678"],
    ["12345678", "+800", "+80012345678"],
    ["05570", "SA", undefined],
    ["0000000000", "SA", undefined],
    ["call +966 55 709 3691", "SA", undefined],
    ["+966 55 709 3691 ext. 2", "SA", undefined],
  ];
  for (const [value, country, expected] of cases) {
    expect(readPhone(value, country, 8)?.number.number, value).toBe(expected);
  }
  expect(new Set(phoneRegions).size).toBe(phoneRegions.length);
  expect(phoneRegions.length).toBeGreaterThan(240);
  expect(callingCode("US")).toBe(callingCode("CA"));
});

for (const route of ["careers", "contact"]) {
  for (const { locale, width, label, filename } of [
    { locale: "en", width: 1440, label: "Phone number", filename: "desktop-en" },
    { locale: "ar", width: 390, label: "رقم الهاتف", filename: "mobile-ar" },
    { locale: "tr", width: 800, label: "Telefon numarası" },
    { locale: "id", width: 360, label: "Nomor telepon" },
  ]) {
    test(`${route} renders and searches the localized phone input in ${locale}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 860 });
      await page.goto(`/${locale}/${route}/`, { waitUntil: "domcontentloaded" });
      const field = page.locator("[data-phone-input]");
      const number = page.getByLabel(label, { exact: true });
      const button = field.getByRole("button");
      const sibling = page.locator('[name="email"]');
      await expect(number).toHaveAttribute("type", "tel");
      await expect(number).toHaveAttribute("dir", "ltr");
      await expect(number).toHaveAttribute("placeholder", locale === "ar" ? "\u200e٠٥١\u200e \u200e٢٣٤\u200e \u200e٥٦٧٨\u200e" : "051 234 5678");
      await expect(button).toContainText("+966");
      await expect(button.locator("img")).toBeVisible();
      await expect.poll(() => button.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
      await expect(number).toHaveCSS("box-sizing", "border-box");
      expect((await field.boundingBox())!.height).toBe((await sibling.boundingBox())!.height);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

      if (filename === "desktop-en") await field.locator("..").screenshot({ path: `${screenshots}${route}-${filename}.png` });
      await button.scrollIntoViewIfNeeded();
      const height = (await field.boundingBox())!.height;
      await button.click();
      const search = field.getByRole("combobox");
      const list = field.getByRole("listbox");
      await expect(search).toBeVisible();
      await expect(button).toHaveAttribute("aria-expanded", "true");
      await search.fill(locale === "ar" ? "٩٦٦" : "+966");
      const saudiArabia = list.getByRole("option");
      await expect(saudiArabia).toHaveCount(1);
      await expect(saudiArabia).toContainText("+966");
      await expect(saudiArabia).toHaveAttribute("aria-selected", "true");
      expect((await field.boundingBox())!.height).toBe(height);
      const panel = (await field.getByRole("dialog").boundingBox())!;
      expect(panel.x).toBeGreaterThanOrEqual(0);
      expect(panel.x + panel.width).toBeLessThanOrEqual(width);
      if (filename === "mobile-ar") {
        await number.fill("٠٥٥ ٧٠٩-٣٦٩١");
        await expect(number).toHaveValue("055 709-3691");
        await number.clear();
        await button.click();
        await search.fill("المم");
        await expect(list.getByRole("option").first()).toBeVisible();
        await page.screenshot({ path: `${screenshots}${route}-${filename}.png` });
      }
      await search.press("Escape");
      await expect(button).toBeFocused();
      await expect(list).toBeHidden();
    });
  }
}

test("keyboard selection, shared calling codes, paste and form reset", async ({ page }) => {
  await page.goto("/en/contact/");
  const field = page.locator("[data-phone-input]");
  const trigger = field.getByRole("button");
  const search = field.getByRole("combobox");
  const number = page.getByLabel("Phone number", { exact: true });
  await trigger.press("ArrowDown");
  await expect(search).toBeFocused();
  await search.fill("+1");
  const canada = field.getByRole("option", { name: "Canada +1", exact: true });
  const us = field.getByRole("option", { name: "United States +1", exact: true });
  await expect(canada).toBeAttached();
  await expect(us).toBeAttached();
  expect(await canada.getAttribute("id")).not.toBe(await us.getAttribute("id"));
  await search.fill("Canada");
  await search.press("ArrowDown");
  await expect(search).toHaveAttribute("aria-activedescendant", (await canada.getAttribute("id"))!);
  await search.press("Enter");
  await expect(trigger).toHaveAccessibleName("Country calling code: Canada +1");
  await expect(number).toBeFocused();

  await number.evaluate((input) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text", "+٤٤ (٢٠) ٧٩٤٦-٠٠١٨");
    input.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  });
  await expect(trigger).toHaveAccessibleName("Country calling code: United Kingdom +44");
  await expect(number).toHaveValue("020 7946 0018");
  await page.addScriptTag({ path: axePath });
  await trigger.press("Enter");
  const issues = await page.evaluate(async () => {
    const { axe } = window as unknown as { axe: { run: (selector: string) => Promise<{ violations: unknown[] }> } };
    return (await axe.run("[data-phone-input]")).violations;
  });
  expect(issues).toEqual([]);
  await number.evaluate((input: HTMLInputElement) => input.form!.reset());
  await expect(trigger).toHaveAccessibleName("Country calling code: Saudi Arabia +966");
  await expect(number).toHaveValue("");
  await expect(search).toBeHidden();
});

test("touch opens the selector without focusing the mobile keyboard", async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL: baseURL!, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  try {
    const page = await context.newPage();
    await page.goto("/ar/contact/");
    const field = page.locator("[data-phone-input]");
    const trigger = field.getByRole("button");
    await trigger.tap();
    const search = field.getByRole("combobox");
    await expect(search).toBeVisible();
    await expect(search).not.toBeFocused();
    await search.tap();
    await search.fill("كندا");
    await field.getByRole("option", { name: "كندا +1", exact: true }).tap();
    await expect(trigger).toContainText("+1");
    await expect(page.getByLabel("رقم الهاتف", { exact: true })).toBeFocused();
    await expect(search).toBeHidden();
  } finally {
    await context.close();
  }
});
