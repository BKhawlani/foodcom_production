import { defaultLocale, localeInfo, type Locale } from "../config/locales.ts";
import ar from "../content/ar/common.json" with { type: "json" };
import en from "../content/en/common.json" with { type: "json" };
import tr from "../content/tr/common.json" with { type: "json" };
import id from "../content/id/common.json" with { type: "json" };

type TranslationKey = keyof typeof ar;

const dictionaries: Record<Locale, Partial<Record<TranslationKey, string>>> = {
  ar,
  en,
  tr,
  id,
};

export function translate(locale: Locale, key: TranslationKey) {
  const localizedText = dictionaries[locale][key]?.trim();
  const language = localizedText ? locale : defaultLocale;

  return {
    text: localizedText || ar[key],
    lang: language,
    dir: localeInfo[language].direction,
  };
}
