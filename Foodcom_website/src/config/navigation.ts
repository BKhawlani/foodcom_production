import type { Locale } from "./locales.ts";

export const aboutAnchors = {
  ar: "عن-فودكوم",
  en: "about-foodcom",
  tr: "hakkimizda",
  id: "tentang-foodcom",
} satisfies Record<Locale, string>;

export const navigation = [
  { slug: "about", label: "navAbout" },
  { slug: "careers", label: "navCareers" },
  { slug: "contact", label: "navContact" },
] as const;

export const homepageAnchors = {
  about: aboutAnchors,
  capabilities: { ar: "التخطيط-التشغيلي", en: "operational-planning", tr: "operasyon-planlamasi", id: "perencanaan-operasional" },
  services: { ar: "خدماتنا", en: "services", tr: "hizmetlerimiz", id: "layanan-kami" },
  "why-choose-us": { ar: "لماذا-تختارنا", en: "why-choose-us", tr: "neden-bizi-secmelisiniz", id: "mengapa-memilih-kami" },
  partners: { ar: "شركاء-النجاح", en: "success-partners", tr: "basari-ortaklarimiz", id: "mitra-kesuksesan" },
} satisfies Record<string, Record<Locale, string>>;

export const footerNavigation = [
  navigation[0],
  { slug: "capabilities", label: "capabilitiesHeading" },
  { slug: "services", label: "servicesLabel" },
  { slug: "why-choose-us", label: "whyHeading" },
  { slug: "partners", label: "partnersHeading" },
  navigation[1],
  navigation[2],
] as const;

export type NavigationDestination = (typeof footerNavigation)[number]["slug"];
