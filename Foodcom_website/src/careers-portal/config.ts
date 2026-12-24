import type { Locale } from "../config/locales.ts";

function publicOrigin(value: string | undefined, fallback: string): string {
  try {
    const url = new URL(value || fallback);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("unsupported scheme");
    return url.origin;
  } catch { return new URL(fallback).origin; }
}

export const careersPortalOrigin = publicOrigin(import.meta.env.PUBLIC_CAREERS_PORTAL_URL, "http://localhost:4322");
export const corporateOrigin = publicOrigin(import.meta.env.PUBLIC_WEBSITE_URL, "http://localhost:4321");

export function localizedCorporateUrl(locale: Locale): string {
  return `${corporateOrigin}/${locale}/`;
}
