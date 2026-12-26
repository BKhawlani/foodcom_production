import { z } from 'zod'
import { resumePreviewMediaType } from './resume-preview'
import type { CandidateQuery, Locale, OverviewRange, Page, PageQuery, TaskQuery } from './dashboard-dto'

export const backendMode = import.meta.env.PROD || !['fixture', 'test'].includes(import.meta.env.MODE)
export const apiMode = backendMode
export const apiSessionExpired = 'foodcom:api-session-expired'
const root = '/api/dashboard'
const resource = (id: string) => encodeURIComponent(id)
const resumeContent = (id: string) => `${root}/resumes/${resource(id)}/content`
const maxPreviewBytes = 5_000_000

export class DashboardApiError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code) }
}

export async function fetchPrivatePdfPreview(path: string, signal: AbortSignal, maxBytes = maxPreviewBytes,
  acceptedTypes: readonly string[] = [resumePreviewMediaType, 'application/pdf']): Promise<Uint8Array> {
  const response = await fetch(path, {
    credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    headers: { Accept: acceptedTypes.join(', ') },
  })
  if (response.status === 401) window.dispatchEvent(new Event(apiSessionExpired))
  if (response.status !== 200) {
    void response.body?.cancel().catch(() => {})
    throw new DashboardApiError(response.status, 'PDF_UNAVAILABLE')
  }
  const length = Number(response.headers.get('content-length'))
  const type = response.headers.get('content-type')?.split(';')[0]?.trim()
  if (!Number.isSafeInteger(length) || length < 1 || length > maxBytes || !type || !acceptedTypes.includes(type)) {
    void response.body?.cancel().catch(() => {})
    throw new DashboardApiError(502, 'INVALID_RESPONSE')
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length !== length || new TextDecoder().decode(bytes.subarray(0, 5)) !== '%PDF-')
    throw new DashboardApiError(502, 'INVALID_RESPONSE')
  return bytes
}

export async function json<T>(path: string, schema: z.ZodType<T>, init: RequestInit = {}, expire = true, timeoutMs = 15_000): Promise<T> {
  const timeout = AbortSignal.timeout(timeoutMs)
  const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout
  const response = await fetch(path.startsWith('/api/') ? path : root + path, {
    ...init, signal, credentials: 'same-origin', redirect: 'error',
    headers: { Accept: 'application/json', ...(init.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
  })
  if (response.status === 401 && expire && typeof window !== 'undefined') window.dispatchEvent(new Event(apiSessionExpired))
  if (response.status === 204 && response.ok) return schema.parse(undefined)
  const body: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const error = z.object({ error: z.object({ code: z.string().regex(/^[A-Z_]{1,64}$/) }) }).safeParse(body)
    throw new DashboardApiError(response.status, error.data?.error.code ?? 'REQUEST_FAILED')
  }
  const result = z.object({ schemaVersion: z.literal(1), data: schema }).safeParse(body)
  if (!result.success) throw new DashboardApiError(502, 'INVALID_RESPONSE')
  return result.data.data
}

function url(path: string, params: Record<string, string | number | undefined>) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') query.set(key, String(value))
  return query.size ? `${path}?${query}` : path
}

const instant = z.iso.datetime({ offset: true })
const text = z.string().nullable()
const number = z.number().finite().nonnegative().nullable()
const integer = z.int().nonnegative()
const count = integer.nullable()
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
const locale = z.enum(['ar', 'en']).nullable()
const status = z.enum(['pending', 'processing', 'completed', 'retrying', 'failed']).nullable()
const provider = z.enum(['gemini', 'nvidia']).nullable()
const timestamp = instant.nullable()
const fields = { name: z.string(), email: text, phone: text, city: text, country: text, nationality: text }
const statusCounts = z.object({ pending: count, processing: count, completed: count, retrying: count, failed: count }).nullable()
const providerCounts = z.object({ gemini: count, nvidia: count, unassigned: count }).nullable()
const overview = z.object({
  asOf: timestamp, reportingTimeZone: text, range: z.enum(['7', '30', '90', 'all']).nullable(), bucketDays: z.int().positive().nullable(),
  totalCandidates: count, newApplications: count, analyzedResumes: count, awaitingResumes: count,
  activity: z.array(z.object({ date: z.iso.date(), count: integer })).nullable(),
  fields: z.array(z.object({ field: z.string(), count: integer })).nullable(), statusCounts,
  recent: z.array(z.object({
    candidateId: id, candidateName: z.string(), candidateLanguage: locale, applicationId: id, submittedAt: instant,
    preferredField: text, currentTitle: text, resumeId: id.nullable(), resumeLanguage: locale, analysisStatus: status,
  })).nullable(),
})
const candidate = z.object({
  id, language: locale, ...fields, currentTitle: text, preferredField: text,
  yearsOfExperience: z.union([z.number(), z.string()]).nullable(),
  education: text, specialization: text, skills: z.array(z.string()).nullable(), applicationCount: count,
  latestApplicationId: id.nullable(), resumeId: id.nullable(), appliedAt: timestamp, analysisStatus: status,
  applicationStatus: z.enum(['received', 'underReview', 'closed', 'interviewRequested', 'interviewScheduled', 'accepted', 'notSelected']).nullable(),
})
const professionalFieldOption = z.object({ value: z.string().min(1), label: z.string().min(1) })
const task = z.object({
  id, resumeId: id.nullable(), candidateId: id.nullable(), candidateName: text, candidateLanguage: locale,
  applicationId: id.nullable(), status, provider, attempts: count, queuedAt: timestamp, startedAt: timestamp,
  finishedAt: timestamp, retryAt: timestamp, model: text, lastErrorCode: text,
})
const resume = z.object({
  id, fileName: text, language: locale, status, provider, analyzedAt: timestamp, contentAvailable: z.boolean().nullable(),
})
const application = z.object({
  id, candidateId: id, submittedAt: timestamp, preferredField: text, jobId: id.nullable(), jobTitle: text,
  yearsOfExperience: z.union([z.number(), z.string()]).nullable().optional(),
  status: z.enum(['received', 'underReview', 'closed', 'interviewRequested', 'interviewScheduled', 'accepted', 'notSelected']).nullable(),
  resume: resume.nullable(), dynamicResponse: z.object({
    reference: z.string(), formVersion: integer, submittedAt: timestamp, answers: z.record(z.string(), z.unknown()),
    configuration: z.object({ title: z.record(z.string(), z.string()).optional(), sections: z.array(z.record(z.string(), z.unknown())).optional() }),
    documents: z.array(z.object({ id, fieldId: z.string(), fieldKey: z.string(), filename: z.string(), mediaType: z.string(),
      size: integer, uploadedAt: timestamp, downloadUrl: text })),
  }).nullable().optional(),
})
const extraction = z.object({
  resumeId: id, language: locale, currentTitle: text, summary: text, yearsOfExperience: number,
  requiresReview: z.boolean().optional(), provider: provider.optional(), model: text.optional(),
  experience: z.array(z.object({ title: z.string(), employer: text, start: text, end: text, description: text })).nullable(),
  education: z.array(z.object({ qualification: z.string(), level: z.enum(['secondary', 'diploma', 'bachelor', 'master', 'doctorate']).optional(),
    specialization: text, institution: text, completionYear: count })).nullable(),
  skills: z.array(z.object({ name: z.string() })).nullable(),
  certifications: z.array(z.object({ name: z.string(), issuer: text, issuedOn: text })).nullable(),
  languages: z.array(z.object({ name: z.string(), proficiency: text })).nullable(),
})
const profile = z.object({
  candidate: z.object({ id, language: locale, submitted: z.object(fields) }),
  totalApplications: integer, applications: z.array(application), selectedApplicationId: id.nullable(), latestApplicationId: id.nullable(),
  extraction: extraction.nullable(), analysis: task.nullable(),
  navigation: z.object({ previousId: id.nullable(), nextId: id.nullable(), source: z.enum(['default', 'view']) }).nullable(),
}).refine(({ candidate, applications, selectedApplicationId, latestApplicationId, extraction, analysis }) => {
  const selected = applications.find((item) => item.id === selectedApplicationId)
  return applications.every((item) => item.candidateId === candidate.id) &&
    (!selectedApplicationId || Boolean(selected)) &&
    (!latestApplicationId || applications.some((item) => item.id === latestApplicationId)) &&
    (!extraction || extraction.resumeId === selected?.resume?.id) &&
    (!analysis || analysis.resumeId === selected?.resume?.id && (!analysis.candidateId || analysis.candidateId === candidate.id))
})
const page = <T extends z.ZodType>(item: T) => z.object({
  items: z.array(item).max(50), page: z.int().positive(), pageSize: z.int().positive().max(50),
  total: integer, totalPages: integer, asOf: timestamp,
})
const pageMatches = (data: Page<unknown>, requested: PageQuery) =>
  data.page === requested.page && data.pageSize === requested.pageSize && data.items.length <= data.pageSize && data.items.length <= data.total
const candidatePage = page(candidate).extend({ professionalFieldOptions: z.array(professionalFieldOption) })
const taskPage = page(task).extend({ statusCounts, providerCounts })

export const httpDashboard = {
  integration: (signal: AbortSignal) => json('/integration', z.object({
    database: z.literal('connected'), storage: z.literal('private-filesystem'),
    aiProcessing: z.enum(['on', 'off', 'live']).optional(),
  }), { signal }),
  overview: (range: OverviewRange | undefined, signal: AbortSignal) => json(url('/overview', { range }), overview, { signal }),
  candidates: (query: CandidateQuery, signal: AbortSignal) =>
    json(url('/candidates', { ...query }), candidatePage.refine((data) => pageMatches(data, query)), { signal }),
  candidate: (id: string, applicationId: string | null, locale: Locale, signal: AbortSignal) =>
    json(url(`/candidates/${resource(id)}`, { applicationId: applicationId ?? undefined, locale }), profile.refine((data) => data.candidate.id === id), { signal }),
  tasks: (query: TaskQuery, signal: AbortSignal) =>
    json(url('/ai-tasks', { ...query }), taskPage.refine((data) => pageMatches(data, query)), { signal }),
  task: (id: string, signal: AbortSignal) => json(`/ai-tasks/${resource(id)}`, task.refine((data) => data.id === id), { signal }),
  async getResumePreview(id: string, signal: AbortSignal): Promise<Uint8Array> {
    return fetchPrivatePdfPreview(resumeContent(id) + '?disposition=inline', signal)
  },
  pdfDownloadUrl: (id: string) => resumeContent(id) + '?disposition=attachment',
}

const connectedSession = z.object({
  expiresAt: z.number().finite(), csrfToken: z.string().regex(/^[0-9a-f]{64}$/), email: z.email(),
  userId: id.optional(), name: z.string().optional(), roleIds: z.array(z.string()).optional(),
  permissions: z.array(z.string()).optional(),
})
const sessionUrl = '/session'
export type ConnectedSession = { expiresAt: number } & Partial<z.infer<typeof connectedSession>>
export const httpSession = {
  read: (signal: AbortSignal): Promise<ConnectedSession> => json(sessionUrl, connectedSession, { signal }, false),
  start: (input: { email: string; password: string; remember: boolean }, signal: AbortSignal) =>
    json(sessionUrl, connectedSession, { method: 'POST', body: JSON.stringify(input), signal }, false),
  end: (csrfToken?: string) => json(sessionUrl, z.undefined(), {
    method: 'DELETE', headers: csrfToken ? { 'X-CSRF-Token': csrfToken } : {},
  }, false),
}
