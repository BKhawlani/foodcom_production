import type { Locale } from "../config/locales.ts";
import { careersApi, careersConfigApi, careersVerifyApi, isRecord, isStoredApplication } from "./recruitment-contract.ts";
import { getTurnstileToken } from "./careers-turnstile.ts";
import type { ResumeIssue } from "./resume-validation.ts";

export interface JobOpening {
  id: string;
  title: string;
  department: string | null;
  location: string | null;
  employmentType: string | null;
  description: string | null;
}

export async function listOpenJobs(): Promise<JobOpening[]> {
  const response = await fetch("/api/careers/jobs", { cache: "no-store", signal: AbortSignal.timeout(8_000) });
  if (!response.ok) throw new Error("Open jobs unavailable");
  const data: unknown = await response.json();
  if (!isRecord(data) || !Array.isArray(data.items)) throw new Error("Invalid jobs response");
  return data.items.map(item => {
    if (!isRecord(item) || typeof item.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(item.id)
      || typeof item.title !== "string" || !item.title.trim()) throw new Error("Invalid job");
    function optional(value: unknown): string | null {
      if (value === null || typeof value === "string") return value;
      throw new Error("Invalid job field");
    }
    return { id: item.id, title: item.title, department: optional(item.department), location: optional(item.location),
      employmentType: optional(item.employmentType), description: optional(item.description) };
  });
}

export interface CareerApplication {
  fullName: string;
  email: string;
  phone: string;
  nationality?: string;
  country?: string;
  city?: string;
  preferredField: string;
  jobId?: string;
  resume: File;
  consent: true;
  locale: Locale;
}

export type SubmissionPhase = "preparing" | "verifying" | "submitting";
const httpErrors = {
  400: "invalidRequest", 401: "unavailable", 403: "verificationFailed", 409: "conflict",
  408: "unavailable", 413: "requestTooLarge", 422: "invalidApplication", 429: "rateLimited",
  502: "unavailable", 503: "unavailable", 504: "unavailable",
} as const;
type SubmissionError = typeof httpErrors[keyof typeof httpErrors] | "offline" | "failed";
export type ApplicationOutcome =
  | { kind: "stored"; applicationId: string }
  | { kind: "invalid-resume"; issue: ResumeIssue }
  | { kind: "rejected"; message: SubmissionError };

export interface RecruitmentService {
  mode: "synthetic" | "live";
  submit(
    application: CareerApplication,
    options: { attemptKey: string; onProgress: (phase: SubmissionPhase) => void },
  ): Promise<ApplicationOutcome>;
  discard(): void;
}

export type RecruitmentReadiness =
  | { kind: "ready"; service: RecruitmentService }
  | { kind: "closed" | "unavailable" };

export async function getRecruitmentService(container: HTMLElement): Promise<RecruitmentReadiness> {
  let settings: unknown;
  try {
    const response = await fetch(careersConfigApi, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
    settings = await response.json();
    if (!response.ok) {
      return { kind: response.status === 503 && isRecord(settings) && settings.code === "closed" ? "closed" : "unavailable" };
    }
  } catch { return { kind: "unavailable" }; }
  if (!isRecord(settings) || typeof settings.siteKey !== "string" || !settings.siteKey.trim() ||
    (settings.mode !== "synthetic" && settings.mode !== "live")) return { kind: "unavailable" };
  const { siteKey } = settings;
  let prepared: { key: string; body: string; digest: string } | undefined;

  const service: RecruitmentService = {
    mode: settings.mode,
    discard() { prepared = undefined; },
    async submit(application, { attemptKey, onProgress }) {
      if (prepared?.key !== attemptKey) {
        onProgress("preparing");
        const pdf = await import("./resume-pdf.ts");
        try {
          const documents = await pdf.prepareResume(application.resume);
          const body = JSON.stringify({
              application: {
                full_name: application.fullName, email: application.email, phone: application.phone,
                nationality: application.nationality ?? "", country: application.country ?? "",
                city: application.city ?? "", preferred_field: application.preferredField,
                job_id: application.jobId ?? "", locale: application.locale, consent: application.consent,
                idempotency_key: attemptKey,
              },
              file_name: application.resume.name, ...documents,
          });
          const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body));
          prepared = { key: attemptKey, body, digest: Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2, "0")).join("") };
        } catch (error) {
          if (error instanceof pdf.ResumeError) return { kind: "invalid-resume", issue: error.issue };
          return { kind: "rejected", message: "failed" };
        }
      }
      onProgress("verifying");
      let token: string;
      try { token = await getTurnstileToken(container, siteKey, application.locale); }
      catch { return { kind: "rejected", message: "verificationFailed" }; }
      // Retries use the same application bytes and a fresh Turnstile challenge and upload permit.
      const { body, digest } = prepared;
      const headers = { "Content-Type": "application/json", Accept: "application/json" };
      try {
        const verification = await fetch(careersVerifyApi, {
          method: "POST", headers, body: JSON.stringify({ submission_id: attemptKey, body_sha256: digest, turnstile_token: token }),
          redirect: "error", signal: AbortSignal.timeout(20_000),
        });
        if (!verification.ok) {
          return { kind: "rejected", message: httpErrors[verification.status as keyof typeof httpErrors] ?? "failed" };
        }
        const authorization: unknown = await verification.json().catch(() => undefined);
        if (!isRecord(authorization) || typeof authorization.permit !== "string" || !/^[a-f0-9]{64}$/.test(authorization.permit)) {
          return { kind: "rejected", message: "unavailable" };
        }
        onProgress("submitting");
        const response = await fetch(careersApi, {
          method: "POST", headers: { ...headers, "X-Careers-Permit": authorization.permit },
          body, redirect: "error", signal: AbortSignal.timeout(70_000),
        });
        if (!response.ok) {
          return { kind: "rejected", message: httpErrors[response.status as keyof typeof httpErrors] ?? "failed" };
        }
        const result: unknown = await response.json().catch(() => undefined);
        if (!isStoredApplication(result)) return { kind: "rejected", message: "unavailable" };
        prepared = undefined;
        return { kind: "stored", applicationId: result.application_id };
      } catch { return { kind: "rejected", message: navigator.onLine ? "unavailable" : "offline" }; }
    },
  };
  return { kind: "ready", service };
}
