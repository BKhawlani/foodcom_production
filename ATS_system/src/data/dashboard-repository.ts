import type {
  AIQueueTask,
  AIQueueTaskId,
  Application,
  Candidate,
  CandidateId,
  Resume,
  ResumeId,
  User,
} from '../domain/recruitment'

export interface CandidateRecord {
  candidate: Candidate
  applications: Array<{ application: Application; resume: Resume }>
}

export interface DashboardSnapshot {
  asOf: string
  candidates: CandidateRecord[]
  tasks: AIQueueTask[]
}

export interface DashboardRepository {
  getSnapshot(signal?: AbortSignal): Promise<DashboardSnapshot>
  getCandidate(id: CandidateId, signal?: AbortSignal): Promise<CandidateRecord | null>
  getResumeContent(id: ResumeId, signal?: AbortSignal): Promise<Blob | null>
  retryTask(id: AIQueueTaskId, mockRole: User['role']): Promise<AIQueueTask>
}

export function compareApplications(left: Application, right: Application) {
  return Date.parse(right.submittedAt) - Date.parse(left.submittedAt) || left.id.localeCompare(right.id)
}
