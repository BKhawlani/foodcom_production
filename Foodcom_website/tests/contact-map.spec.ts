import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { contactMapStyle } from "../src/config/contact-map-style.ts";

const directions = "https://maps.app.goo.gl/TK91DM7DcokAR8Dq9";
const tiles = "https://tiles.openfreemap.org/";
const screenshots = fileURLToPath(new URL("../../tmp/contact-map-review/", import.meta.url));
const axePath = createRequire(new URL("../../ATS_system/package.json", import.meta.url)).resolve("axe-core/axe.min.js");

async function openMap(page: Page) {
  const map = page.locator("[data-company-map]");
  await map.scrollIntoViewIfNeeded();
  await expect(map).toHaveAttribute("data-state", "ready", { timeout: 20000 });
  return map;
}

const locales = [
  { code: "ar", title: "موقع الشركة", map: "خريطة موقع شركة فودكوم", width: 390, height: 350, shot: "map-mobile-ar.png" },
  { code: "en", title: "Company location", map: "Map of the Foodcom location", width: 1440, height: 480, shot: "map-desktop-en.png" },
  { code: "tr", title: "Şirket konumu", map: "Foodcom konum haritası", width: 834, height: 350 },
  { code: "id", title: "Lokasi perusahaan", map: "Peta lokasi Foodcom", width: 360, height: 350 },
];

for (const locale of locales) {
  test(`live OpenFreeMap renders at the verified site in ${locale.code}`, async ({ page }) => {
    const mapRequests: string[] = [];
    page.on("request", (request) => {
      const url = request.url();
      if (url.startsWith(tiles) || /contact-map\.|maplibre-gl/.test(url)) mapRequests.push(url);
    });
    await page.setViewportSize({ width: locale.width, height: 860 });
    await page.goto(`/${locale.code}/contact/`, { waitUntil: "load" });
    expect(mapRequests).toEqual([]);
    const section = page.locator(".contact-location");
    await expect(section.getByRole("heading", { name: locale.title })).toBeVisible();
    const map = await openMap(page);
    await expect(map.locator("canvas")).toHaveAttribute("aria-label", locale.map);
    await expect(map.locator("iframe")).toHaveCount(0);
    await expect(map.locator("template[data-map-location]")).toHaveAttribute("data-latitude", "21.3992598");
    await expect(map.locator("template[data-map-location]")).toHaveAttribute("data-longitude", "39.7402828");
    const marker = map.locator("[data-map-marker]");
    await expect(marker.locator("img")).toHaveAttribute("src", "/images/brand/foodcom-symbol.png");
    await expect(marker).toHaveCSS("width", "48px");
    await expect(map).toHaveCSS("height", `${locale.height}px`);
    await expect(map).toHaveCSS("border-radius", "8px");
    await expect(map.getByRole("link", { name: "© OpenStreetMap" })).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
    await expect(map.getByRole("link", { name: "© OpenMapTiles" })).toBeVisible();
    await expect(map.getByRole("link", { name: "OpenFreeMap" })).toBeVisible();
    await expect(map.getByRole("dialog")).toHaveCount(0);
    expect(mapRequests.some((url) => url.startsWith(`${tiles}planet/`) && url.endsWith(".pbf"))).toBe(true);
    if (locale.code === "ar") {
      expect(mapRequests.some((url) => url.includes("/fonts/") && /\/(1536-1791|65024-65279|65280-65535)\.pbf$/.test(url))).toBe(true);
    }
    const bounds = (await map.boundingBox())!;
    const canvas = (await map.locator("canvas").boundingBox())!;
    const dot = (await marker.boundingBox())!;
    expect(canvas.height).toBeCloseTo(bounds.height, 0);
    expect(Math.abs(bounds.x + bounds.width / 2 - dot.x - dot.width / 2)).toBeLessThan(2);
    expect(Math.abs(bounds.y + bounds.height / 2 - dot.y - dot.height / 2)).toBeLessThan(2);
    expect(bounds.width).toBeLessThan(locale.width);
    if (locale.shot) await section.screenshot({ path: screenshots + locale.shot, animations: "disabled" });
  });
}

test("map style uses roads, neighborhood labels and buildings without a commercial POI layer", () => {
  const style = contactMapStyle("ar");
  expect(style.sources.openmaptiles).toMatchObject({ type: "vector", url: `${tiles}planet` });
  expect(style.layers.map((layer) => layer.id)).toEqual(expect.arrayContaining(["major-roads", "buildings", "district-labels", "city-labels"]));
  expect(style.layers.some((layer) => "source-layer" in layer && layer["source-layer"] === "poi")).toBe(false);
  expect(style.layers.find((layer) => layer.id === "city-labels")).toMatchObject({
    layout: { "text-field": expect.arrayContaining([["get", "name:ar"], ["get", "name_ar"]]) },
  });
});

test("keyboard marker popup, accessible controls, desktop panning and page scroll", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/en/contact/");
  const map = await openMap(page);
  const marker = map.getByRole("button", { name: "Show location details for Foodcom Catering" });
  const popup = map.getByRole("dialog", { name: "Foodcom Catering" });
  await marker.focus();
  await marker.press("Enter");
  await expect(popup.getByRole("button", { name: "Close location details" })).toBeFocused();
  await expect(popup.getByRole("link", { name: "+966557093691" })).toHaveAttribute("href", "tel:+966557093691");
  await expect(popup.getByRole("link", { name: "Get directions" })).toHaveAttribute("href", directions);
  await expect(popup).toContainText("Prince Nayef bin Abdulaziz Road, King Fahd, Makkah 24343");
  await page.addScriptTag({ path: axePath });
  const violations = await page.evaluate(async () => {
    const { axe } = window as unknown as { axe: { run: (selector: string) => Promise<{ violations: unknown[] }> } };
    return (await axe.run(".contact-location")).violations;
  });
  expect(violations).toEqual([]);
  await page.locator(".contact-location").screenshot({ path: screenshots + "map-popup-desktop.png", animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(popup).toHaveCount(0);
  await expect(marker).toBeFocused();
  await expect(marker).toHaveAttribute("aria-expanded", "false");

  const canvas = map.locator("canvas");
  const relativeX = async () => (await marker.boundingBox())!.x - (await map.boundingBox())!.x;
  const before = await relativeX();
  await canvas.focus();
  await canvas.press("ArrowRight");
  await expect.poll(relativeX).toBeCloseTo(before - 100, 0);

  const rect = (await canvas.boundingBox())!;
  const beforeScroll = await page.evaluate(() => scrollY);
  const beforeWheel = await relativeX();
  await page.mouse.move(rect.x + 60, rect.y + 80);
  await page.mouse.wheel(0, 190);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(beforeScroll);
  expect(await relativeX()).toBeCloseTo(beforeWheel, 0);
  const zoomIn = map.getByRole("button", { name: "Zoom in" });
  const zoomOut = map.getByRole("button", { name: "Zoom out" });
  await zoomIn.press("Space");
  await expect.poll(relativeX).toBeLessThan(beforeWheel - 75);
  await zoomOut.press("Space");
  await expect.poll(relativeX).toBeCloseTo(beforeWheel, 0);
});

test("one-finger touch scrolls the page and two fingers pan the map", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL!, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await page.goto("/ar/contact/");
    const map = await openMap(page);
    const marker = map.locator("[data-map-marker]");
    const mapRect = (await map.boundingBox())!;
    const relativeX = async () => (await marker.boundingBox())!.x - (await map.boundingBox())!.x;
    const finger = { x: Math.round(mapRect.x + 74), y: Math.round(mapRect.y + 235), id: 1 };
    const initialScroll = await page.evaluate(() => scrollY);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [finger] });
    for (const distance of [15, 45, 75, 105]) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ ...finger, y: finger.y - distance }] });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(initialScroll + 20);

    await map.scrollIntoViewIfNeeded();
    const rect = (await map.boundingBox())!;
    const contacts = (delta: number) => [65, 146].map((x, id) => ({
      id, x: Math.round(rect.x + x + delta), y: Math.round(rect.y + 130),
    }));
    const initialX = await relativeX();
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: contacts(0) });
    for (const delta of [12, 28, 44, 60]) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: contacts(delta) });
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect.poll(async () => Math.abs((await relativeX()) - initialX)).toBeGreaterThan(20);
    await marker.tap();
    const popup = map.getByRole("dialog");
    await expect(popup).toBeVisible();
    const popupRect = (await popup.boundingBox())!;
    const mapBox = (await map.boundingBox())!;
    expect(popupRect.x).toBeGreaterThanOrEqual(mapBox.x);
    expect(popupRect.x + popupRect.width).toBeLessThanOrEqual(mapBox.x + mapBox.width);
    expect(popupRect.y).toBeGreaterThanOrEqual(mapBox.y);
  } finally {
    await context.close();
  }
});

for (const reason of ["unreachable provider", "unsupported WebGL"]) {
  test(`keeps address and directions visible with ${reason}`, async ({ page }) => {
    let requestedTiles = false;
    if (reason === "unreachable provider") await page.route(`${tiles}**`, (route) => {
      requestedTiles = true;
      return route.abort();
    });
    else {
      await page.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = new Proxy(original, {
          apply(target, element, args) {
            if (["webgl", "webgl2", "experimental-webgl"].includes(args[0])) {
              document.documentElement.dataset.testWebglBlocked = "true";
              return null;
            }
            return Reflect.apply(target, element, args);
          },
        });
      });
    }
    await page.goto("/en/contact/");
    const map = page.locator("[data-company-map]");
    await map.scrollIntoViewIfNeeded();
    if (reason === "unreachable provider") await expect.poll(() => requestedTiles, { timeout: 20000 }).toBe(true);
    else await expect(page.locator("html")).toHaveAttribute("data-test-webgl-blocked", "true", { timeout: 20000 });
    await expect(map.getByRole("status")).toHaveText("The interactive map is currently unavailable.", { timeout: 20000 });
    await expect(map.getByRole("link", { name: "Get directions" })).toHaveAttribute("href", directions);
    await expect(map).toContainText("King Fahd, Makkah 24343");
    await expect(map.getByRole("button", { name: "Zoom in" })).toBeHidden();
  });
}

test("the homepage never requests MapLibre or OpenFreeMap", async ({ page }) => {
  const requested: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (url.startsWith(tiles) || /contact-map|maplibre-gl-worker/.test(url)) requested.push(url);
  });
  await page.goto("/en/", { waitUntil: "load" });
  await page.locator("footer").scrollIntoViewIfNeeded();
  expect(requested).toEqual([]);
});

test("form validation and confirmed submission work when the map provider fails", async ({ page }) => {
  await page.route(`${tiles}**`, (route) => route.abort());
  await page.route("**/api/contact/config", (route) => route.fulfill({ json: { siteKey: "browser-fixture" } }));
  await page.route("https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", (route) => route.fulfill({
    contentType: "text/javascript",
    body: `let complete; window.turnstile = {
      render: (_, options) => { complete = options.callback; return "contact-test"; },
      execute: () => complete("synthetic-test-token"), remove: () => {}
    };`,
  }));
  const requests: string[] = [];
  await page.route("**/api/contact/submit", (route) => {
    const submission = route.request().postDataJSON();
    expect(submission).toMatchObject({
      full_name: "Synthetic Map Tester", email: "map-check@example.com", phone: "+966500000000",
      category: "general", language: "en", turnstile_token: "synthetic-test-token",
    });
    expect(submission).not.toHaveProperty("consent");
    requests.push(submission.idempotency_key);
    return requests.length === 1
      ? route.fulfill({ status: 503, json: { code: "unavailable" } })
      : route.fulfill({ status: 201, json: { success: true, reference: "FC-20261213-1234567890ABCDEF" } });
  });
  await page.goto("/en/contact/");
  const form = page.locator("[data-contact-form]");
  const submit = form.getByRole("button", { name: "Send inquiry" });
  await submit.click();
  await expect(form.getByLabel("Full name")).toHaveAttribute("aria-invalid", "true");
  await form.getByLabel("Full name").fill("Synthetic Map Tester");
  await form.getByLabel("Email address").fill("map-check@example.com");
  await form.getByLabel("Phone number").fill("+966500000000");
  await form.getByLabel("Inquiry type").selectOption("general");
  await form.getByLabel("Message", { exact: true }).fill("Synthetic form regression check for the Contact map.");
  await submit.click();
  await expect(form.locator("[data-contact-error]")).toBeVisible();
  await expect(form.getByLabel("Full name")).toHaveValue("Synthetic Map Tester");
  await submit.click();
  await expect(form.locator("[data-contact-reference]")).toHaveText("FC-20261213-1234567890ABCDEF");
  await expect(form.getByLabel("Full name")).toHaveValue("");
  expect(requests).toHaveLength(2);
  expect(requests[0]).toBe(requests[1]);
});
