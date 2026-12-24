import { locales, type Locale } from "../config/locales.ts";

export const APPLICATION_INTENT_STORAGE_KEY = "foodcom.application-intent.v1";
const JOB_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const INTENT_LIFETIME_MS = 6 * 60 * 60 * 1000;

export type ApplicationIntent =
  | { version: 1; type: "job"; jobId: string; locale: Locale; expiresAt: number }
  | { version: 1; type: "general"; locale: Locale; expiresAt: number };

export function createApplicationIntent(type: "job" | "general", locale: Locale, jobId?: unknown, now = Date.now()): ApplicationIntent | null {
  if (!locales.includes(locale) || !Number.isFinite(now)) return null;
  if (type === "job") {
    if (typeof jobId !== "string" || !JOB_ID_PATTERN.test(jobId)) return null;
    return { version: 1, type, jobId, locale, expiresAt: now + INTENT_LIFETIME_MS };
  }
  return { version: 1, type, locale, expiresAt: now + INTENT_LIFETIME_MS };
}

export function isApplicationIntent(value: unknown, now = Date.now()): value is ApplicationIntent {
  if (!value || typeof value !== "object" || !Number.isFinite(now)) return false;
  const intent = value as Record<string, unknown>;
  if (intent.version !== 1 || !locales.includes(intent.locale as Locale) ||
      typeof intent.expiresAt !== "number" || !Number.isFinite(intent.expiresAt) || intent.expiresAt <= now ||
      intent.expiresAt > now + INTENT_LIFETIME_MS + 60_000) return false;
  if (intent.type === "general") return Object.keys(intent).sort().join("|") === "expiresAt|locale|type|version";
  return intent.type === "job" && Object.keys(intent).sort().join("|") === "expiresAt|jobId|locale|type|version" &&
    typeof intent.jobId === "string" && JOB_ID_PATTERN.test(intent.jobId);
}

export function saveApplicationIntent(intent: ApplicationIntent, storage?: Pick<Storage, "setItem">): boolean {
  try {
    if (!isApplicationIntent(intent)) return false;
    const target = storage ?? window.sessionStorage;
    target.setItem(APPLICATION_INTENT_STORAGE_KEY, JSON.stringify(intent));
    return true;
  } catch { return false; }
}

export function readApplicationIntent(storage?: Pick<Storage, "getItem" | "removeItem">, now = Date.now()): ApplicationIntent | null {
  try {
    const target = storage ?? window.sessionStorage;
    const raw = target.getItem(APPLICATION_INTENT_STORAGE_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (isApplicationIntent(value, now)) return value;
    target.removeItem(APPLICATION_INTENT_STORAGE_KEY);
  } catch { return null; }
  return null;
}

/** Fixed same-origin path for the future candidate authentication flow. */
export function candidateEntryPath(locale: Locale): string {
  return `/${locale}/login/`;
}

export function clearApplicationIntent(storage?: Pick<Storage, "removeItem">): void {
  try { (storage ?? sessionStorage).removeItem(APPLICATION_INTENT_STORAGE_KEY); } catch { /* Private browsing may deny storage access. */ }
}
