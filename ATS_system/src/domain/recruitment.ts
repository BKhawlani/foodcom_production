export type CandidateId = `candidate-${string}`
export type ApplicationId = `application-${string}`
export type ResumeId = `resume-${string}`
export type AIQueueTaskId = `task-${string}`
export const professionalFields = ['operations', 'quality', 'logistics', 'sales', 'finance', 'maintenance'] as const
export type ProfessionalField = typeof professionalFields[number]

export function fieldGroup(value: string | null): ProfessionalField | 'unspecified' | 'other' {
  const normalized = value?.trim()
  if (!normalized) return 'unspecified'
  return professionalFields.find((field) => field === normalized) ?? 'other'
}

export interface Candidate {
  id: CandidateId
  language?: 'ar' | 'en' | null
  submitted: {
    name: string
    email: string
    phone: string | null
    city: string | null
    nationality?: string | null
    country?: string | null
  }
}

export interface Application {
  id: ApplicationId
  candidateId: CandidateId
  resumeId: ResumeId
  preferredField: string | null
  submittedAt: string
  status?: 'received' | 'underReview' | 'closed' | 'interviewRequested' | 'interviewScheduled' | 'accepted' | 'notSelected'
  dynamicResponse?: {
    reference: string; formVersion: number; submittedAt: string | null; answers: Record<string, unknown>;
    configuration: { title?: Record<string, string>; sections?: Array<Record<string, unknown>> };
    documents: Array<{ id: string; fieldId: string; fieldKey: string; filename: string; mediaType: string;
      size: number; uploadedAt: string | null; downloadUrl: string | null }>
  } | null
}

export interface WorkExperience {
  title: string
  employer: string | null
  start: string | null
  end: string | null
  description: string | null
}

export interface Education {
  qualification: string
  level?: 'secondary' | 'diploma' | 'bachelor' | 'master' | 'doctorate'
  specialization: string | null
  institution: string | null
  completionYear: number | null
}

export interface Skill {
  name: string
}

export interface Certification {
  name: string
  issuer: string | null
  issuedOn: string | null
}

export interface Language {
  name: string
  proficiency: string | null
}

export interface ExtractedResume {
  requiresReview?: boolean
  provider?: AIProvider | null
  model?: string | null
  currentTitle: string | null
  yearsOfExperience: number | null
  summary: string | null
  experience: WorkExperience[] | null
  education: Education[] | null
  skills: Skill[] | null
  certifications: Certification[] | null
  languages: Language[] | null
}

export type AIProvider = 'gemini' | 'nvidia'
export type ResumeStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'retrying'

export function canRetryTask(status: ResumeStatus) {
  return status === 'failed'
}

export interface Resume {
  id: ResumeId
  fileName: string
  language: 'ar' | 'en' | null
  status: ResumeStatus
  extracted: ExtractedResume | null
  provider: AIProvider | null
  analyzedAt: string | null
}

export interface AIQueueTask {
  id: AIQueueTaskId
  resumeId: ResumeId
  status: ResumeStatus
  provider: AIProvider | null
  model?: string | null
  attempts: number
  lastErrorCode: string | null
  queuedAt: string
  startedAt: string | null
  finishedAt: string | null
  retryAt: string | null
}

export interface User {
  id: string
  name: string
  email: string
  role: 'admin' | 'hr'
}
