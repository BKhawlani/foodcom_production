export const locales = ["ar", "en", "tr", "id"] as const;
export type Locale = (typeof locales)[number];

export const defaultLocale = "ar" satisfies Locale;

export const localeInfo = {
  ar: { direction: "rtl", label: "العربية" },
  en: { direction: "ltr", label: "English" },
  tr: { direction: "ltr", label: "Türkçe" },
  id: { direction: "ltr", label: "Bahasa Indonesia" },
} as const satisfies Record<Locale, { direction: "rtl" | "ltr"; label: string }>;
