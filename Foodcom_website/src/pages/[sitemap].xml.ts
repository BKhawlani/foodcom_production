import type { APIRoute } from "astro";
import { company } from "../config/company.ts";
import { locales } from "../config/locales.ts";
import { indexingEnabled, publicPagePaths } from "../config/publication.ts";
import { localePath } from "../i18n/routes.ts";

export function getStaticPaths() {
  return indexingEnabled ? [{ params: { sitemap: "sitemap" } }] : [];
}

export const GET: APIRoute = () => {
  const entries = publicPagePaths.flatMap((pagePath) => locales.map((locale) => {
    const url = new URL(localePath(locale, pagePath), company.siteUrl);
    return `  <url><loc>${url.href}</loc></url>`;
  }));

  return new Response([
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries,
    "</urlset>",
    "",
  ].join("\n"), { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
