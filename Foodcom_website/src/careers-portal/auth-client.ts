export interface CandidateSession {
  email: string;
  verifiedAt: number;
  expiresAt: number;
}

export class CandidateApiError extends Error {
  constructor(readonly code: string, readonly status: number, readonly retryAfter: number | null = null,
              readonly details: Record<string, unknown> | null = null) {
    super("Candidate authentication request failed");
    this.name = "CandidateApiError";
  }
}

type SessionPayload = CandidateSession & { csrfToken: string };
let currentSession: CandidateSession | null | undefined;
let csrfToken: string | null = null;
let sessionRequest: Promise<CandidateSession | null> | null = null;
let sessionGeneration = 0;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function emitSessionChange() {
  window.dispatchEvent(new CustomEvent("foodcom:candidate-session-change", { detail: currentSession ?? null }));
}

function setSession(payload: SessionPayload | null, invalidatePending = true) {
  if (invalidatePending) {
    sessionGeneration++;
    sessionRequest = null;
  }
  currentSession = payload ? { email: payload.email, verifiedAt: payload.verifiedAt, expiresAt: payload.expiresAt } : null;
  csrfToken = payload?.csrfToken ?? null;
  emitSessionChange();
}

function isSessionPayload(value: unknown): value is { schemaVersion: 1; data: SessionPayload } {
  if (!value || typeof value !== "object") return false;
  const envelope = value as { schemaVersion?: unknown; data?: unknown };
  if (envelope.schemaVersion !== 1 || !envelope.data || typeof envelope.data !== "object") return false;
  const data = envelope.data as Record<string, unknown>;
  return typeof data.email === "string" && typeof data.verifiedAt === "number" &&
    typeof data.expiresAt === "number" && typeof data.csrfToken === "string" && data.csrfToken.length >= 32;
}

async function candidateRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("Content-Type") && !(typeof FormData !== "undefined" && init.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  if (init.method && !["GET", "HEAD"].includes(init.method.toUpperCase()) && csrfToken) {
    headers.set("X-CSRF-Token", csrfToken);
  }
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers, credentials: "same-origin", cache: "no-store", redirect: "error" });
  } catch {
    throw new CandidateApiError("NETWORK_UNAVAILABLE", 0);
  }
  if (!response.ok) {
    let code = "REQUEST_FAILED";
    let details: Record<string, unknown> | null = null;
    try {
      const body: unknown = await response.json();
      if (body && typeof body === "object") {
        const error = (body as { error?: unknown }).error;
        if (error && typeof error === "object" && typeof (error as { code?: unknown }).code === "string") {
          code = (error as { code: string }).code;
          details = error as Record<string, unknown>;
        } else if (typeof (body as { code?: unknown }).code === "string") code = (body as { code: string }).code;
      }
    } catch { /* Keep the generic local code. */ }
    const retryHeader = response.headers.get("Retry-After");
    const retryAfter = retryHeader && /^\d{1,5}$/.test(retryHeader) ? Number(retryHeader) : null;
    throw new CandidateApiError(code, response.status, retryAfter, details);
  }
  return response;
}

export function candidateApiRequest(path: string, init: RequestInit = {}) {
  return candidateRequest(path, init);
}

async function post(path: string, body: Record<string, unknown>): Promise<unknown> {
  const response = await candidateRequest(path, { method: "POST", body: JSON.stringify(body) });
  if (response.status === 204) return null;
  try {
    const value: unknown = await response.json();
    if (!value || typeof value !== "object" || (value as { schemaVersion?: unknown }).schemaVersion !== 1 ||
        !("data" in value)) throw new CandidateApiError("INVALID_RESPONSE", response.status);
    return (value as { data: unknown }).data;
  } catch (error) {
    if (error instanceof CandidateApiError) throw error;
    throw new CandidateApiError("INVALID_RESPONSE", response.status);
  }
}

export async function getCandidateSession(force = false): Promise<CandidateSession | null> {
  if (!force && currentSession !== undefined) return currentSession;
  if (sessionRequest) return sessionRequest;
  const generation = sessionGeneration;
  const pending = (async () => {
    try {
      const response = await candidateRequest("/api/candidate/session");
      const value: unknown = await response.json();
      if (!isSessionPayload(value)) throw new CandidateApiError("INVALID_RESPONSE", response.status);
      if (generation === sessionGeneration) setSession(value.data, false);
      return currentSession ?? null;
    } catch (error) {
      if (error instanceof CandidateApiError && error.status === 401) {
        if (generation === sessionGeneration) setSession(null);
        return currentSession ?? null;
      }
      throw error;
    }
  })().finally(() => {
    if (sessionRequest === pending) sessionRequest = null;
  });
  sessionRequest = pending;
  return pending;
}

export interface CandidateAccount {
  email: string;
  verification: "verified";
  verifiedAt: string;
  registeredAt: string;
  lastLoginAt: string | null;
  preferredLocale: "ar" | "en" | "tr" | "id";
}

export async function getCandidateAccount(): Promise<CandidateAccount> {
  const generation = sessionGeneration;
  try {
    const response = await candidateRequest("/api/candidate/account");
    const value: unknown = await response.json().catch(() => null);
    if (generation !== sessionGeneration) throw new CandidateApiError("UNAUTHENTICATED", 401);
    const data = isRecord(value) && value.schemaVersion === 1 ? value.data : null;
    const instant = (date: unknown) => typeof date === "string" && Number.isFinite(Date.parse(date));
    if (!isRecord(data) || typeof data.email !== "string" || data.verification !== "verified" ||
        !instant(data.verifiedAt) || !instant(data.registeredAt) ||
        (data.lastLoginAt !== null && !instant(data.lastLoginAt)) ||
        !["ar", "en", "tr", "id"].includes(String(data.preferredLocale))) {
      throw new CandidateApiError("INVALID_RESPONSE", response.status);
    }
    return data as unknown as CandidateAccount;
  } catch (error) {
    if (generation === sessionGeneration && error instanceof CandidateApiError && error.status === 401) setSession(null);
    throw error;
  }
}

export async function revokeCandidateSessions() {
  try {
    await candidateRequest("/api/candidate/account/revoke-sessions", { method: "POST" });
  } catch (error) {
    if (!(error instanceof CandidateApiError && error.status === 401)) throw error;
    setSession(null);
    throw error;
  }
  setSession(null);
}

export async function getCandidateAuthConfig(): Promise<{ turnstileRequired: boolean; turnstileSiteKey: string }> {
  const response = await candidateRequest("/api/candidate/auth/config");
  const value: unknown = await response.json();
  if (!isRecord(value) || value.schemaVersion !== 1 || !isRecord(value.data) ||
      typeof value.data.turnstileRequired !== "boolean" || typeof value.data.turnstileSiteKey !== "string") {
    throw new CandidateApiError("INVALID_RESPONSE", response.status);
  }
  return { turnstileRequired: value.data.turnstileRequired, turnstileSiteKey: value.data.turnstileSiteKey };
}

export async function registerCandidate(email: string, password: string, locale: string, turnstileToken?: string) {
  return post("/api/candidate/accounts", { email, password, locale, ...(turnstileToken ? { turnstile_token: turnstileToken } : {}) });
}

export async function requestVerification(email: string) {
  return post("/api/candidate/email-verification/request", { email });
}

export async function confirmVerification(email: string, code: string) {
  return post("/api/candidate/email-verification/confirm", { email, code });
}

export async function loginCandidate(email: string, password: string): Promise<CandidateSession> {
  const value = await post("/api/candidate/session", { email, password });
  if (!isSessionPayload({ schemaVersion: 1, data: value })) throw new CandidateApiError("INVALID_RESPONSE", 201);
  setSession(value as SessionPayload);
  return currentSession as CandidateSession;
}

export async function logoutCandidate() {
  try {
    await candidateRequest("/api/candidate/session", { method: "DELETE" });
    setSession(null);
  } catch (error) {
    if (error instanceof CandidateApiError && error.status === 401) setSession(null);
    else throw error;
  }
}

export async function requestPasswordRecovery(email: string) {
  return post("/api/candidate/password-recovery", { email });
}

export async function resetCandidatePassword(token: string, password: string) {
  return post("/api/candidate/password-recovery/confirm", { token, password });
}

export const PENDING_EMAIL_KEY = "foodcom.candidate.pending-email.v1";
export const VERIFICATION_RESEND_KEY = "foodcom.candidate.verification-resend-until.v1";

export function savePendingEmail(email: string) {
  try { sessionStorage.setItem(PENDING_EMAIL_KEY, email.trim()); } catch { /* The email can be re-entered. */ }
}

export function readPendingEmail(): string {
  try { return sessionStorage.getItem(PENDING_EMAIL_KEY) ?? ""; } catch { return ""; }
}

export function clearPendingEmail() {
  try { sessionStorage.removeItem(PENDING_EMAIL_KEY); sessionStorage.removeItem(VERIFICATION_RESEND_KEY); } catch { /* Best effort only. */ }
}
