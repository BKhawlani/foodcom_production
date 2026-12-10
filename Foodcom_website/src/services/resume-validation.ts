import { maxResumeBytes } from "./recruitment-contract.ts";

export type ResumeIssue = "invalidType" | "invalidSize" | "invalidPdf" | "tooManyPages" | "pageImagesTooLarge";

export function resumeFileIssue(file: File): ResumeIssue | undefined {
  if (!/\.pdf$/i.test(file.name) || file.type !== "application/pdf") return "invalidType";
  if (!file.size || file.size > maxResumeBytes) return "invalidSize";
  return undefined;
}

export async function hasPdfSignature(file: File) {
  return /^%PDF-\d\.\d/.test(await file.slice(0, 8).text());
}
