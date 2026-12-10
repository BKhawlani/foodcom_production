import type { DashboardSnapshot } from '../../data/dashboard-repository'
import type { TaskDetail } from '../../data/dashboard-dto'
import { syntheticProviders } from '../../data/synthetic-ai-config'
import type { AIProvider, AIQueueTask, ApplicationId, Candidate, ResumeStatus } from '../../domain/recruitment'
import { normalizeSearchText } from '../../shared/search-text'

export const queueStatuses = ['pending', 'processing', 'completed', 'retrying', 'failed'] as const satisfies readonly ResumeStatus[]
export const queueProviders = ['gemini', 'nvidia'] as const satisfies readonly AIProvider[]

export interface QueueRow {
  task: AIQueueTask
  owner?: { candidate: Candidate; applicationId: ApplicationId }
}

export type QueueDisplayRow = {
  task: Pick<TaskDetail, 'id' | 'resumeId' | 'status' | 'provider' | 'attempts' | 'queuedAt' | 'startedAt' | 'finishedAt' | 'retryAt' | 'lastErrorCode'> & { model?: string | null }
  owner?: { candidate: { id: string; language?: Candidate['language']; submitted: { name: string | null } }; applicationId: string | null }
}

export function adaptHttpTask(task: TaskDetail): QueueDisplayRow {
  return { task, owner: task.candidateId ? {
    candidate: { id: task.candidateId, language: task.candidateLanguage, submitted: { name: task.candidateName } },
    applicationId: task.applicationId,
  } : undefined }
}

export function buildQueue(snapshot: DashboardSnapshot) {
  const owners = new Map(snapshot.candidates.flatMap(({ candidate, applications }) =>
    applications.map(({ resume, application }) => [resume.id, { candidate, applicationId: application.id }] as const)))
  const statuses: Record<ResumeStatus, number> = { pending: 0, processing: 0, completed: 0, retrying: 0, failed: 0 }
  const providers: Record<AIProvider | 'unassigned', number> = { gemini: 0, nvidia: 0, unassigned: 0 }
  const rows: QueueRow[] = snapshot.tasks.map((task) => {
    statuses[task.status]++
    providers[task.provider ?? 'unassigned']++
    return { task, owner: owners.get(task.resumeId) }
  })
  return { rows, statuses, providers }
}

export function filterQueue(rows: QueueRow[], search: string, status: string, provider: string) {
  const tokens = normalizeSearchText(search).split(' ').filter(Boolean)
  return rows.filter(({ task, owner }) => {
    if (status && task.status !== status) return false
    if (provider && (task.provider ?? 'unassigned') !== provider) return false
    if (!tokens.length) return true
    const haystack = normalizeSearchText([
      task.id, task.resumeId, owner?.candidate.submitted.name, task.model,
      task.provider && syntheticProviders[task.provider].name,
    ].join(' '))
    return tokens.every((token) => haystack.includes(token))
  })
}
