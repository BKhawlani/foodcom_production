import type { AIProvider, ExtractedResume, ResumeStatus } from '../domain/recruitment'

export type Locale = 'ar' | 'en'
export interface PageQuery { page: number; pageSize: 10 | 25 | 50; q?: string; field?: string }
export type CandidateApplicationStatus = 'received' | 'underReview' | 'closed' | 'interviewRequested' | 'interviewScheduled' | 'accepted' | 'notSelected'
export type CandidateApplicationFilterStatus = Exclude<CandidateApplicationStatus, 'closed' | 'interviewRequested'>
export interface CandidateQuery extends PageQuery { applicationStatus?: CandidateApplicationFilterStatus; locale?: Locale }
export interface TaskQuery extends PageQuery { status?: ResumeStatus; provider?: AIProvider | 'unassigned' }
export type OverviewRange = '7' | '30' | '90' | 'all'
export interface Page<T> { items: T[]; page: number; pageSize: number; total: number; totalPages: number; asOf: string | null }

export interface CandidateIdentity {
  id: string
  language: Locale | null
  submitted: { name: string; email: string | null; phone: string | null; city: string | null; country: string | null; nationality: string | null }
}

export type CandidateRow = CandidateIdentity['submitted'] & {
  id: string
  language: Locale | null
  currentTitle: string | null
  preferredField: string | null
  yearsOfExperience: number | string | null
  education: string | null
  specialization: string | null
  skills: string[] | null
  applicationCount: number | null
  latestApplicationId: string | null
  applicationStatus: CandidateApplicationStatus | null
  resumeId: string | null
  appliedAt: string | null
  analysisStatus: ResumeStatus | null
}

export interface ResumeMetadata {
  id: string
  fileName: string | null
  language: Locale | null
  status: ResumeStatus | null
  provider: AIProvider | null
  analyzedAt: string | null
  contentAvailable: boolean | null
}

export interface ApplicationSummary {
  id: string
  candidateId: string
  submittedAt: string | null
  preferredField: string | null
  jobId: string | null
  jobTitle: string | null
  yearsOfExperience?: number | string | null
  status: 'received' | 'underReview' | 'closed' | 'interviewRequested' | 'interviewScheduled' | 'accepted' | 'notSelected' | null
  dynamicResponse?: {
    reference: string; formVersion: number; submittedAt: string | null;
    answers: Record<string, unknown>; configuration: { title?: Record<string, string>; sections?: Array<Record<string, unknown>> };
    documents: Array<{ id: string; fieldId: string; fieldKey: string; filename: string; mediaType: string;
      size: number; uploadedAt: string | null; downloadUrl: string | null }>;
  } | null
  resume: ResumeMetadata | null
}

export interface CandidateDetail {
  candidate: CandidateIdentity
  totalApplications: number
  applications: ApplicationSummary[]
  latestApplicationId: string | null
  selectedApplicationId: string | null
  extraction: (ExtractedResume & { resumeId: string; language: Locale | null }) | null
  analysis: TaskDetail | null
  navigation: { previousId: string | null; nextId: string | null; source: 'default' | 'view' } | null
}

export interface TaskDetail {
  id: string
  resumeId: string | null
  candidateId: string | null
  candidateName: string | null
  candidateLanguage: Locale | null
  applicationId: string | null
  status: ResumeStatus | null
  provider: AIProvider | null
  attempts: number | null
  queuedAt: string | null
  startedAt: string | null
  finishedAt: string | null
  retryAt: string | null
  model: string | null
  lastErrorCode: string | null
}

export type StatusCounts = Record<ResumeStatus, number | null>
export type ProviderCounts = Record<AIProvider | 'unassigned', number | null>
export interface Overview {
  asOf: string | null
  reportingTimeZone: string | null
  range: OverviewRange | null
  bucketDays: number | null
  totalCandidates: number | null
  newApplications: number | null
  analyzedResumes: number | null
  awaitingResumes: number | null
  activity: { date: string; count: number }[] | null
  fields: { field: string; count: number }[] | null
  statusCounts: StatusCounts | null
  recent: {
    candidateId: string; candidateName: string; candidateLanguage: Locale | null; applicationId: string
    submittedAt: string; preferredField: string | null; currentTitle: string | null
    resumeId: string | null; resumeLanguage: Locale | null; analysisStatus: ResumeStatus | null
  }[] | null
}

// storageKey is private and must never be serialized by the API.
export interface ResolvedResume {
  id: string
  candidateId: string
  storageKey: string
  fileName: string
  mimeType: 'application/pdf'
  fileSize: number
  pageCount: number | null
  uploadedAt: string | null
}

