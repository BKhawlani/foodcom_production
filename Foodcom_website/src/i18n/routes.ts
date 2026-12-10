import { localeInfo, locales, type Locale } from "../config/locales.ts";
import { homepageAnchors, type NavigationDestination } from "../config/navigation.ts";
import { serviceAnchor, type ServiceId } from "../config/services.ts";

export function localePath(locale: Locale, pagePath: `/${string}` = "/") {
  const path = pagePath.endsWith("/") ? pagePath : `${pagePath}/`;
  return `/${locale}${path}`;
}

export function localeLinks(pagePath: `/${string}` = "/") {
  return locales.map((locale) => ({
    locale,
    href: localePath(locale, pagePath),
    ...localeInfo[locale],
  }));
}

export function aboutPath(locale: Locale) {
  return navigationPath(locale, "about");
}

export function navigationPath(locale: Locale, destination: NavigationDestination) {
  if (destination === "careers" || destination === "contact") {
    return localePath(locale, `/${destination}/`);
  }
  return `${localePath(locale)}#${encodeURIComponent(homepageAnchors[destination][locale])}`;
}

export function servicePath(locale: Locale, id: ServiceId) {
  return `${localePath(locale)}#${serviceAnchor(id)}`;
}
