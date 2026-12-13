import {
  getCountries, getCountryCallingCode, getExampleNumber, parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js/core";
import metadata from "libphonenumber-js/metadata.max.json";
import examples from "libphonenumber-js/examples.mobile.json";
import type { Locale } from "../config/locales.ts";

export const defaultPhoneRegion = "SA";
export type PhoneRegion = CountryCode | `+${string}`;
export const phoneRegions: PhoneRegion[] = [
  ...getCountries(metadata), ...Object.keys(metadata.nonGeographic ?? {}).map((code) => `+${code}` as const),
];

export function callingCode(region: PhoneRegion) {
  return isService(region) ? region : `+${getCountryCallingCode(region, metadata)}`;
}

export function exampleNationalPhone(region: PhoneRegion, locale: Locale) {
  if (isService(region)) return "";
  const example = getExampleNumber(region, examples, metadata)?.formatNational() ?? "";
  if (locale !== "ar") return example;
  const digits = new Intl.NumberFormat("ar-u-nu-arab", { useGrouping: false });
  return example.replace(/[0-9]+/g, (group) =>
    "\u200e" + group.replace(/[0-9]/g, (digit) => digits.format(Number(digit))) + "\u200e");
}

function isService(region: PhoneRegion): region is `+${string}` {
  return region.startsWith("+");
}

export function westernDigits(value: string) {
  return value.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15));
}

export function readPhone(value: string, region: PhoneRegion, minDigits: number) {
  const text = westernDigits(value).replace(/[\u061C\u200E\u200F]/g, "")
    .replace(/＋/g, "+").replace(/[‐‑‒–—−]/g, "-").trim();
  if (!/^\+?[\d\s().-]+$/.test(text)) return;
  const input = text.replace(/[\s().-]/g, "").replace(/^00(?=[1-9])/, "+");
  const options = isService(region) ? { defaultCallingCode: region.slice(1) } : { defaultCountry: region };
  const number = parsePhoneNumberFromString(input, { ...options, extract: false }, metadata);
  if (!number?.isValid() || !/^\+[1-9]\d{6,14}$/.test(number.number) || number.number.length <= minDigits) return;
  const international = input.startsWith("+") || `+${number.countryCallingCode}` !== callingCode(region);
  if (!international && !isService(region) && number.country !== region &&
      !number.getPossibleCountries().includes(region)) return;
  return { number, international };
}
