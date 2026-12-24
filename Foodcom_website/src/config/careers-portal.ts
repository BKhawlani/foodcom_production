import type { Locale } from "./locales.ts";

const careersPortalBaseUrl = (import.meta.env.PUBLIC_CAREERS_PORTAL_URL?.trim() || "http://localhost:4322").replace(/\/+$/, "");

export function careersPortalUrl(locale: Locale): string {
  const portalLocale = locale === "ar" ? "ar" : "en";
  return `${careersPortalBaseUrl}/${portalLocale}/`;
}
