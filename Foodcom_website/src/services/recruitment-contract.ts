const previewSubmissionApi = import.meta.env.CMS_PREVIEW && import.meta.env.CMS_PREVIEW_ID
  ? `/api/admin/cms/previews/${encodeURIComponent(import.meta.env.CMS_PREVIEW_ID)}/submission-disabled` : null;
export const careersApi = previewSubmissionApi ? `${previewSubmissionApi}/careers` : "/api/careers/apply";
export const careersVerifyApi = previewSubmissionApi ? `${previewSubmissionApi}/careers-verify` : "/api/careers/verify";
export const careersConfigApi = "/api/careers/config";
export const turnstileAction = "careers_apply";
export const maxResumeBytes = 5_000_000;
export const maxPageCount = 5;
export const maxPageImageBytes = 10_000_000;
export const maxRequestBytes = 20_050_000;
export const pdfDataPrefix = "data:application/pdf;base64,";
export const pngDataPrefix = "data:image/png;base64,";

export interface StoredApplication {
  success: true;
  application_id: string;
  status: "RECEIVED";
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isStoredApplication(value: unknown): value is StoredApplication {
  return isRecord(value) && value.success === true && value.status === "RECEIVED" &&
    typeof value.application_id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value.application_id);
}
