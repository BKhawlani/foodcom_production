import { defaultLocale, localeInfo, type Locale } from "../config/locales.ts";
import ar from "../content/ar/hero.json" with { type: "json" };
import en from "../content/en/hero.json" with { type: "json" };
import id from "../content/id/hero.json" with { type: "json" };
import tr from "../content/tr/hero.json" with { type: "json" };

interface SlideCopy {
  eyebrow: string;
  heading: string;
  description: string;
}

const dictionaries: Record<Locale, { labels: typeof ar.labels; slides: Partial<Record<string, SlideCopy>> }> = {
  ar, en, id, tr,
};

export function heroLabels(locale: Locale) {
  return dictionaries[locale].labels;
}

export function heroCopy(locale: Locale, id: string) {
  const localized = dictionaries[locale].slides[id];
  const copy = localized ?? dictionaries[defaultLocale].slides[id];
  if (!copy) throw new Error(`Missing Arabic hero copy for ${id}`);
  const lang = localized ? locale : defaultLocale;
  return { ...copy, lang, dir: localeInfo[lang].direction };
}
