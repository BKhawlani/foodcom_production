import type { Locale } from "../config/locales.ts";

export const applicationLocales = ["ar", "en"] as const;
const knownTranslationKeys = ["ar", "en", "tr", "id"] as const;
export const applicationFieldTypes = [
  "short_text", "long_text", "email", "phone", "number", "date", "select", "radio",
  "multi_select", "checkbox", "country", "nationality", "file",
] as const;

export type ApplicationFieldType = typeof applicationFieldTypes[number];
// Legacy published versions may still contain tr/id; keep reading those snapshots without requiring them.
export interface LocalizedValue { ar?: string; en?: string; tr?: string; id?: string }
export interface PublishedOption { value: string; label: LocalizedValue }
export interface PublishedField {
  id: string;
  key: string;
  type: ApplicationFieldType;
  label: LocalizedValue;
  placeholder: LocalizedValue;
  helpText: LocalizedValue;
  required: boolean;
  order: number;
  validation: Record<string, unknown>;
  options: PublishedOption[];
}
export interface PublishedSection {
  id: string;
  title: LocalizedValue;
  description: LocalizedValue;
  order: number;
  fields: PublishedField[];
}
export interface PublishedApplicationForm {
  version: number;
  title: LocalizedValue;
  sections: PublishedSection[];
}

export class PublishedFormError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super("Published application form request failed");
    this.name = "PublishedFormError";
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function localized(value: unknown): value is LocalizedValue {
  return record(value) && Object.keys(value).every((locale) => knownTranslationKeys.includes(locale as typeof knownTranslationKeys[number])) &&
    knownTranslationKeys.every((locale) => value[locale] === undefined || typeof value[locale] === "string");
}

function safeTextMap(value: unknown, required: boolean): value is LocalizedValue {
  return localized(value) && applicationLocales.every((locale) => typeof value[locale] === "string" &&
    (!required || value[locale]!.trim().length > 0));
}

function isOption(value: unknown): value is PublishedOption {
  return record(value) && typeof value.value === "string" && value.value.length <= 128 && safeTextMap(value.label, true);
}

function isField(value: unknown): value is PublishedField {
  if (!record(value)) return false;
  const type = value.type;
  const validationKeys: Record<ApplicationFieldType, string[]> = {
    short_text: ["minLength", "maxLength"], long_text: ["minLength", "maxLength"], email: ["minLength", "maxLength"],
    phone: ["minLength", "maxLength"], number: ["min", "max"], date: ["minDate", "maxDate"],
    select: [], radio: [], multi_select: [], checkbox: [], country: [], nationality: [],
    file: ["allowedTypes", "maxBytes", "maxFiles", "minFiles"],
  };
  if (typeof type !== "string" || !applicationFieldTypes.includes(type as ApplicationFieldType)) return false;
  const validation = record(value.validation) ? value.validation : null;
  if (!validation || Object.keys(validation).some((key) => !validationKeys[type as ApplicationFieldType].includes(key))) return false;
  if (type === "file") {
    const allowed = validation.allowedTypes;
    if (!Array.isArray(allowed) || allowed.length < 1 || allowed.some((item) => !["application/pdf", "image/jpeg", "image/png"].includes(String(item))) ||
        typeof validation.maxBytes !== "number" || validation.maxBytes < 1 || validation.maxBytes > 10 * 1024 * 1024 ||
        !Number.isInteger(validation.maxFiles) || (validation.maxFiles as number) < 1 || (validation.maxFiles as number) > 5 ||
        (validation.minFiles !== undefined && (!Number.isInteger(validation.minFiles) || (validation.minFiles as number) < 0 || (validation.minFiles as number) > (validation.maxFiles as number)))) return false;
  }
  if (["short_text", "long_text", "email", "phone"].includes(type) &&
      [validation.minLength, validation.maxLength].some((item) => item !== undefined && (!Number.isInteger(item) || (item as number) < 0 || (item as number) > 10_000))) return false;
  if (typeof validation.minLength === "number" && typeof validation.maxLength === "number" && validation.minLength > validation.maxLength) return false;
  if (type === "number" && [validation.min, validation.max].some((item) => item !== undefined && (typeof item !== "number" || !Number.isFinite(item) || item < 0 || item > 1_000_000_000_000))) return false;
  if (typeof validation.min === "number" && typeof validation.max === "number" && validation.min > validation.max) return false;
  if (type === "date" && [validation.minDate, validation.maxDate].some((item) => item !== undefined && (typeof item !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(item) || !Number.isFinite(new Date(`${item}T00:00:00Z`).valueOf())))) return false;
  if (typeof validation.minDate === "string" && typeof validation.maxDate === "string" && validation.minDate > validation.maxDate) return false;
  const optionsValid = Array.isArray(value.options) && value.options.length <= 40 && value.options.every(isOption);
  const expectsOptions = ["select", "radio", "multi_select"].includes(type);
  const optionCount = Array.isArray(value.options) ? value.options.length : -1;
  const optionValues = optionsValid ? (value.options as PublishedOption[]).map((item) => item.value) : [];
  if (!optionsValid || (expectsOptions && optionCount < 1 && value.required === true) ||
      (!expectsOptions && optionCount !== 0) || new Set(optionValues).size !== optionValues.length) return false;
  return typeof value.id === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(value.id) &&
    typeof value.key === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(value.key) &&
    safeTextMap(value.label, true) && localized(value.placeholder) && localized(value.helpText) &&
    typeof value.required === "boolean" && typeof value.order === "number" && Number.isSafeInteger(value.order);
}

function isSection(value: unknown): value is PublishedSection {
  if (!record(value)) return false;
  return typeof value.id === "string" && /^[a-z][a-z0-9_-]{0,63}$/.test(value.id) &&
    safeTextMap(value.title, true) && localized(value.description) && typeof value.order === "number" && Number.isSafeInteger(value.order) &&
    Array.isArray(value.fields) && value.fields.every(isField);
}

export function parsePublishedApplicationForm(value: unknown): PublishedApplicationForm | null {
  if (!record(value) || value.schemaVersion !== 1 || !record(value.data)) return null;
  const data = value.data;
  if (typeof data.version !== "number" || !Number.isSafeInteger(data.version) || data.version < 1 || !safeTextMap(data.title, true) ||
      !Array.isArray(data.sections) || data.sections.length < 1 || data.sections.length > 12 || !data.sections.every(isSection)) return null;
  const sectionIds = new Set<string>();
  const fieldIds = new Set<string>();
  const fieldKeys = new Set<string>();
  for (const section of data.sections as PublishedSection[]) {
    if (sectionIds.has(section.id)) return null;
    sectionIds.add(section.id);
    for (const field of section.fields) {
      if (fieldIds.has(field.id) || fieldKeys.has(field.key)) return null;
      fieldIds.add(field.id);
      fieldKeys.add(field.key);
    }
  }
  if (fieldIds.size > 80) return null;
  return data as unknown as PublishedApplicationForm;
}

export async function getPublishedApplicationForm(): Promise<PublishedApplicationForm> {
  let response: Response;
  try {
    response = await fetch("/api/candidate/application-form", {
      method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(12_000), headers: { Accept: "application/json" },
    });
  } catch {
    throw new PublishedFormError("NETWORK_UNAVAILABLE", 0);
  }
  if (!response.ok) {
    let code = response.status === 404 ? "APPLICATION_FORM_UNAVAILABLE" : "REQUEST_FAILED";
    try {
      const body: unknown = await response.json();
      if (record(body) && record(body.error) && typeof body.error.code === "string") code = body.error.code;
      else if (record(body) && typeof body.code === "string") code = body.code;
    } catch { /* Keep the generic status-derived code. */ }
    throw new PublishedFormError(code, response.status);
  }
  const body: unknown = await response.json().catch(() => undefined);
  const form = parsePublishedApplicationForm(body);
  if (!form) throw new PublishedFormError("INVALID_APPLICATION_FORM", response.status);
  return form;
}

export function textFor(value: LocalizedValue, locale: Locale): string {
  return value[locale]?.trim() || value.ar?.trim() || value.en?.trim() || "";
}
