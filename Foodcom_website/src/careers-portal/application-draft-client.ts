import { CandidateApiError, candidateApiRequest } from "./auth-client.ts";
import { parsePublishedApplicationForm, type PublishedApplicationForm } from "./application-form-contract.ts";
import type { ApplicationIntent } from "../services/application-intent.ts";

export interface DraftDocument {
  id: string;
  fieldId: string;
  filename: string;
  mediaType: string;
  size: number;
  uploadedAt: string;
  validationStatus: "validated";
}

export interface CandidateDraft {
  id: string;
  intent: { type: "job" | "general"; jobId: string | null };
  answers: Record<string, string | number | boolean | string[]>;
  currentStep: number;
  lockVersion: number;
  createdAt: string;
  updatedAt: string;
}

export interface DraftPayload {
  draft: CandidateDraft;
  form: PublishedApplicationForm;
  documents: DraftDocument[];
  vacancyAvailable: boolean;
  vacancy: { id: string; title: string; location: string | null } | null;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function data(response: Response): Promise<unknown> {
  if (!response.ok) {
    let code = "REQUEST_FAILED";
    try {
      const body: unknown = await response.json();
      if (object(body) && object(body.error) && typeof body.error.code === "string") code = body.error.code;
    } catch { /* Use a safe generic error. */ }
    throw new CandidateApiError(code, response.status);
  }
  if (response.status === 204) return null;
  try {
    const body: unknown = await response.json();
    if (!object(body) || body.schemaVersion !== 1 || !("data" in body)) throw new Error();
    return body.data;
  } catch {
    throw new CandidateApiError("INVALID_RESPONSE", response.status);
  }
}

function document(value: unknown): value is DraftDocument {
  return object(value) && typeof value.id === "string" && typeof value.fieldId === "string" &&
    typeof value.filename === "string" && typeof value.mediaType === "string" &&
    typeof value.size === "number" && value.size > 0 && typeof value.uploadedAt === "string" &&
    value.validationStatus === "validated";
}

function parseDraftPayload(value: unknown): DraftPayload {
  if (!object(value) || !object(value.draft) || !object(value.draft.intent) || !object(value.draft.answers) ||
      !Array.isArray(value.documents) || !value.documents.every(document) || typeof value.vacancyAvailable !== "boolean") {
    throw new CandidateApiError("INVALID_RESPONSE", 200);
  }
  const draft = value.draft as Record<string, unknown>;
  const intent = draft.intent as Record<string, unknown>;
  const draftAnswers = draft.answers as Record<string, unknown>;
  const answerValuesValid = Object.values(draftAnswers).every((answer) => typeof answer === "string" ||
    typeof answer === "number" && Number.isFinite(answer) || typeof answer === "boolean" ||
    Array.isArray(answer) && answer.every((item) => typeof item === "string"));
  if (typeof draft.id !== "string" || (intent.type !== "job" && intent.type !== "general") ||
      !(typeof intent.jobId === "string" || intent.jobId === null) || !answerValuesValid ||
      !Number.isSafeInteger(draft.currentStep) || !Number.isSafeInteger(draft.lockVersion) ||
      typeof draft.createdAt !== "string" || typeof draft.updatedAt !== "string") {
    throw new CandidateApiError("INVALID_RESPONSE", 200);
  }
  const parsed = parsePublishedApplicationForm({ schemaVersion: 1, data: value.form });
  if (!parsed || (intent.type === "job") !== Boolean(intent.jobId)) throw new CandidateApiError("INVALID_RESPONSE", 200);
  let vacancy: DraftPayload["vacancy"] = null;
  if (value.vacancy !== null) {
    if (!object(value.vacancy) || typeof value.vacancy.id !== "string" || typeof value.vacancy.title !== "string" ||
        !(typeof value.vacancy.location === "string" || value.vacancy.location === null)) throw new CandidateApiError("INVALID_RESPONSE", 200);
    vacancy = { id: value.vacancy.id, title: value.vacancy.title, location: value.vacancy.location };
  }
  return {
    draft: { id: draft.id, intent: { type: intent.type, jobId: intent.jobId },
      answers: draftAnswers as CandidateDraft["answers"], currentStep: draft.currentStep as number,
      lockVersion: draft.lockVersion as number, createdAt: draft.createdAt, updatedAt: draft.updatedAt },
    form: parsed, documents: value.documents, vacancyAvailable: value.vacancyAvailable, vacancy,
  };
}

async function request(path: string, init: RequestInit = {}) {
  return data(await candidateApiRequest(path, init));
}

export async function getCurrentDraft(): Promise<DraftPayload> {
  return parseDraftPayload(await request("/api/candidate/application-drafts/current"));
}

export async function startDraft(intent: ApplicationIntent): Promise<DraftPayload> {
  const payload = { type: intent.type, jobId: intent.type === "job" ? intent.jobId : null };
  return parseDraftPayload(await request("/api/candidate/application-drafts", { method: "POST", body: JSON.stringify(payload) }));
}

export async function saveDraft(lockVersion: number, answers: CandidateDraft["answers"], currentStep: number) {
  const value = await request("/api/candidate/application-drafts/current", {
    method: "PUT", body: JSON.stringify({ lockVersion, answers, currentStep }),
  });
  if (!object(value) || !Number.isSafeInteger(value.lockVersion) || typeof value.updatedAt !== "string" || !object(value.answers) || !Number.isSafeInteger(value.currentStep)) {
    throw new CandidateApiError("INVALID_RESPONSE", 200);
  }
  return value as { lockVersion: number; updatedAt: string; answers: CandidateDraft["answers"]; currentStep: number };
}

export async function discardDraft() {
  return request("/api/candidate/application-drafts/current", { method: "DELETE", body: JSON.stringify({ confirm: true }) });
}

export async function uploadDocument(fieldId: string, file: File, replaceDocumentId?: string) {
  const form = new FormData();
  form.set("fieldId", fieldId);
  form.set("file", file, file.name);
  if (replaceDocumentId) form.set("replaceDocumentId", replaceDocumentId);
  const value = await request("/api/candidate/application-drafts/current/documents", { method: "POST", body: form });
  if (!document(value)) throw new CandidateApiError("INVALID_RESPONSE", 201);
  return value;
}

export async function removeDocument(documentId: string) {
  return request("/api/candidate/application-drafts/current/documents", {
    method: "DELETE", body: JSON.stringify({ documentId }),
  });
}
