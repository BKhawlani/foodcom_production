import { CandidateApiError, candidateApiRequest } from "./auth-client.ts";

export interface SubmittedDocument {
  id: string; fieldId: string; filename: string; mediaType: string; size: number; uploadedAt: string; downloadUrl: string;
}
export interface SubmittedApplication {
  reference: string;
  submittedAt: string;
  lastStatusUpdate: string;
  status: "under_review" | "interview_requested" | "interview_scheduled" | "accepted" | "not_selected";
  formVersion: number;
  candidate: { name: string };
  preferredPosition: { id: string; label: Record<string, string> } | null;
  vacancy: { id: string; title: string; location: string | null } | null;
  sections: Array<{ id: string; title: Record<string, string>; fields: Array<{
    id: string; key: string; type: string; label: Record<string, string>; value: unknown;
    options: Array<{ value: string; label: Record<string, string> }>;
    documents: SubmittedDocument[];
  }> }>;
  interview: { status: string; scheduledAt: string | null; timeZone: string | null; type: string | null;
    location: string | null; meetingLink: string | null; instructions: string | null } | null;
  updates: Array<{ status: "under_review" | "interview_requested" | "interview_scheduled" | "accepted" | "not_selected"; createdAt: string }>;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function getSubmittedApplication(): Promise<SubmittedApplication> {
  const response = await candidateApiRequest("/api/candidate/application", { method: "GET" });
  if (!response.ok) {
    let code = "APPLICATION_REQUEST_FAILED";
    try { const body: unknown = await response.json(); if (object(body) && object(body.error) && typeof body.error.code === "string") code = body.error.code; } catch { /* Generic code only. */ }
    throw new CandidateApiError(code, response.status);
  }
  const payload: unknown = await response.json();
  if (!object(payload) || payload.schemaVersion !== 1 || !object(payload.data)) throw new CandidateApiError("INVALID_RESPONSE", 200);
  const data = payload.data;
  if (typeof data.reference !== "string" || typeof data.submittedAt !== "string" || typeof data.lastStatusUpdate !== "string" ||
      typeof data.status !== "string" || !["under_review", "interview_requested", "interview_scheduled", "accepted", "not_selected"].includes(data.status) ||
      !object(data.candidate) || typeof data.candidate.name !== "string" || !Array.isArray(data.sections) ||
      !Array.isArray(data.updates) || !data.updates.every((item) => object(item) && typeof item.createdAt === "string" &&
        typeof item.status === "string" && ["under_review", "interview_requested", "interview_scheduled", "accepted", "not_selected"].includes(item.status))) {
    throw new CandidateApiError("INVALID_RESPONSE", 200);
  }
  return data as unknown as SubmittedApplication;
}

export async function submitCurrentApplication(): Promise<{ submitted: true; alreadySubmitted: boolean; application: SubmittedApplication }> {
  const response = await candidateApiRequest("/api/candidate/application-drafts/current/submit", { method: "POST" });
  if (!response.ok) {
    let code = "APPLICATION_SUBMISSION_FAILED";
    let details: Record<string, unknown> | null = null;
    try {
      const body: unknown = await response.json();
      if (object(body) && object(body.error) && typeof body.error.code === "string") {
        code = body.error.code; details = body.error;
      }
    } catch { /* Safe generic error. */ }
    throw new CandidateApiError(code, response.status, null, details);
  }
  const payload: unknown = await response.json();
  if (!object(payload) || payload.schemaVersion !== 1 || !object(payload.data) ||
      payload.data.submitted !== true || typeof payload.data.alreadySubmitted !== "boolean" || !object(payload.data.application)) {
    throw new CandidateApiError("INVALID_RESPONSE", 200);
  }
  const appData = payload.data.application;
  if (typeof appData.reference !== "string" || typeof appData.submittedAt !== "string" ||
      !object(appData.candidate) || typeof appData.candidate.name !== "string") {
    throw new CandidateApiError("INVALID_RESPONSE", 200);
  }
  return payload.data as unknown as { submitted: true; alreadySubmitted: boolean; application: SubmittedApplication };
}
