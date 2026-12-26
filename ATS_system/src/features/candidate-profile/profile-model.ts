import { compareApplications } from '../../data/dashboard-repository'
import type { DashboardSnapshot } from '../../data/dashboard-repository'
import type { Application, ApplicationId, CandidateId, ExtractedResume, ResumeId } from '../../domain/recruitment'
import type { CandidateDetail, CandidateIdentity, ResumeMetadata, TaskDetail } from '../../data/dashboard-dto'
import type { MessageKey } from '../../shared/i18n'

export const applicationStatusLabels = {
  received: 'applicationStatusReceived', underReview: 'applicationStatusUnderReview', closed: 'applicationStatusClosed',
  interviewRequested: 'applicationStatusInterviewRequested', interviewScheduled: 'applicationStatusInterviewScheduled',
  accepted: 'applicationStatusAccepted', notSelected: 'applicationStatusRejected',
} satisfies Record<NonNullable<Application['status']>, MessageKey>

export const applicationStatusFilterLabels = {
  received: 'applicationStatusReceived', underReview: 'applicationStatusUnderReview',
  interviewScheduled: 'applicationStatusInterviewScheduled', accepted: 'applicationStatusAccepted',
  notSelected: 'applicationStatusRejected',
} satisfies Partial<Record<NonNullable<Application['status']>, MessageKey>>

export function buildProfile(snapshot: DashboardSnapshot, candidateId: string, applicationId: string | null) {
  const record = snapshot.candidates.find(({ candidate }) => candidate.id === candidateId)
  if (!record) return null
  const applications = record.applications
    .filter(({ application }) => application.candidateId === candidateId && Date.parse(application.submittedAt) <= Date.parse(snapshot.asOf))
    .toSorted((left, right) => compareApplications(left.application, right.application))
  const latest = applications[0] ?? null
  const selected = applicationId
    ? applications.find(({ application }) => application.id === applicationId) ?? null
    : applications.length === 1 ? applications[0] ?? null : null
  const resume = selected && selected.resume.id === selected.application.resumeId ? selected.resume : null
  const task = resume ? snapshot.tasks
    .filter((item) => item.resumeId === resume.id)
    .sort((left, right) => Date.parse(right.queuedAt) - Date.parse(left.queuedAt) || left.id.localeCompare(right.id))[0] ?? null : null
  return { candidate: record.candidate, applications, latest, selected, resume, task }
}

export function displayCountryName(value: string | null | undefined, language: 'ar' | 'en') {
  const text = value?.trim()
  if (!text) return null
  if (!/^[A-Z]{2,3}$/u.test(text)) return text
  try {
    if (new Intl.DisplayNames(['en'], { type: 'region' }).of(text) === 'Unknown Region') return text
    return new Intl.DisplayNames([language === 'ar' ? 'ar' : 'en'], { type: 'region' }).of(text) ?? text
  } catch {
    return text
  }
}

type ProfileApplication = Omit<Application, 'resumeId' | 'submittedAt'> & {
  resumeId: ResumeId | null; submittedAt: string | null; jobId?: string | null; jobTitle?: string | null
  yearsOfExperience?: number | string | null
}
export type ProfileResume = Omit<ResumeMetadata, 'id' | 'contentAvailable'> & { id: ResumeId; extracted: ExtractedResume | null }
interface ProfileEntry { application: ProfileApplication; resume: ProfileResume | null }
export interface CandidateProfileData {
  candidate: { id: CandidateId; language?: CandidateIdentity['language'];
    submitted: Omit<CandidateIdentity['submitted'], 'country' | 'nationality'> & Partial<Pick<CandidateIdentity['submitted'], 'country' | 'nationality'>> }
  applications: ProfileEntry[]
  latest: ProfileEntry | null
  selected: ProfileEntry | null
  resume: ProfileResume | null
  task: Pick<TaskDetail, 'provider' | 'attempts' | 'lastErrorCode'> & { model?: string | null } | null
}

export function adaptHttpProfile(data: CandidateDetail): CandidateProfileData {
  const applications = data.applications.map(({ resume, status, ...application }): ProfileEntry => ({
    application: { ...application, id: application.id as ApplicationId, candidateId: application.candidateId as CandidateId,
      resumeId: resume ? resume.id as ResumeId : null, status: status ?? undefined },
    resume: resume ? { ...resume, id: resume.id as ResumeId,
      extracted: data.selectedApplicationId === application.id ? data.extraction : null } : null,
  }))
  const selected = applications.find(({ application }) => application.id === data.selectedApplicationId) ?? null
  return {
    candidate: { ...data.candidate, id: data.candidate.id as CandidateId },
    applications, selected, latest: applications.find(({ application }) => application.id === data.latestApplicationId) ?? null,
    resume: selected?.resume ?? null, task: data.analysis,
  }
}

export function candidateNeighbors(snapshot: DashboardSnapshot, current: CandidateId, listOrder: readonly CandidateId[]) {
  const all = new Set(snapshot.candidates.map(({ candidate }) => candidate.id))
  const order = listOrder.includes(current) ? listOrder.filter((id) => all.has(id)) : Array.from(all)
  const index = order.indexOf(current)
  if (index === -1) return { previous: undefined, next: undefined }
  return { previous: order[index - 1], next: order[index + 1] }
}

export function initials(name: string) {
  return name.trim().split(/\s+/u).slice(0, 2).map((part) => Array.from(part)[0] ?? '').join('').toUpperCase()
}
