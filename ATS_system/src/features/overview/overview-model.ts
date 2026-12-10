import type { DashboardSnapshot } from '../../data/dashboard-repository'
import type { Overview } from '../../data/dashboard-dto'
import { fieldGroup } from '../../domain/recruitment'
import type { ResumeStatus } from '../../domain/recruitment'
import { dayInMs, reportingDay } from '../../shared/reporting-date'

export const dateRanges = ['7', '30', '90', 'all'] as const
export type DateRange = typeof dateRanges[number]

type FieldGroup = ReturnType<typeof fieldGroup>

export function buildOverview(snapshot: DashboardSnapshot, range: DateRange) {
  const asOf = Date.parse(snapshot.asOf)
  const today = reportingDay(snapshot.asOf)
  const start = range === 'all' ? -Infinity : today - Number(range) + 1
  const bucketDays = range === '90' || range === 'all' ? 7 : 1
  const applications = snapshot.candidates
    .flatMap(({ candidate, applications }) => applications.map((entry) => ({
      ...entry, candidate, day: reportingDay(entry.application.submittedAt),
    })))
    .filter(({ application, day }) => day >= start && Date.parse(application.submittedAt) <= asOf)
    .sort((left, right) => right.application.submittedAt.localeCompare(left.application.submittedAt))

  const uniqueResumes = new Map(applications.map(({ resume }) => [resume.id, resume]))
  const fields = new Map<FieldGroup, number>()
  const dailyCounts = new Map<number, number>()
  for (const { application, day } of applications) {
    const field = fieldGroup(application.preferredField)
    fields.set(field, (fields.get(field) ?? 0) + 1)
    dailyCounts.set(day, (dailyCounts.get(day) ?? 0) + 1)
  }

  const first = applications.at(-1)?.day
  const activityStart = range === 'all' ? first : start
  const activity = []
  if (activityStart !== undefined && dailyCounts.size > 0) {
    for (let day = activityStart; day <= today; day += bucketDays) {
      let count = 0
      for (let cursor = day; cursor < day + bucketDays && cursor <= today; cursor += 1) {
        count += dailyCounts.get(cursor) ?? 0
      }
      activity.push({ date: new Date(day * dayInMs).toISOString(), count })
    }
  }

  const queue: Record<ResumeStatus, number> = { pending: 0, processing: 0, completed: 0, retrying: 0, failed: 0 }
  for (const task of snapshot.tasks) queue[task.status] += 1
  const resumes = Array.from(uniqueResumes.values())

  return {
    totalCandidates: new Set(snapshot.candidates.map(({ candidate }) => candidate.id)).size,
    newApplications: applications.length,
    analyzedResumes: resumes.filter(({ status }) => status === 'completed').length,
    awaitingResumes: resumes.filter(({ status }) => status === 'pending' || status === 'retrying').length,
    fields: Array.from(fields, ([field, count]) => ({ field, count })).sort((left, right) => right.count - left.count || left.field.localeCompare(right.field)),
    activity,
    bucketDays,
    queue,
    taskCount: snapshot.tasks.length,
    recent: applications.slice(0, 6),
  }
}

export type OverviewModel = ReturnType<typeof buildOverview>

export function overviewProjection(snapshot: DashboardSnapshot, range: DateRange): Overview {
  const { recent, activity, queue, taskCount: _taskCount, ...data } = buildOverview(snapshot, range)
  return {
    ...data, asOf: snapshot.asOf, range, reportingTimeZone: 'Asia/Aden', statusCounts: queue,
    activity: activity.map(({ date, count }) => ({ date: date.slice(0, 10), count })),
    recent: recent.map(({ candidate, application, resume }) => ({
      candidateId: candidate.id, candidateName: candidate.submitted.name, candidateLanguage: candidate.language ?? null,
      applicationId: application.id, submittedAt: application.submittedAt, preferredField: application.preferredField,
      currentTitle: resume.extracted?.currentTitle ?? null, resumeId: resume.id, resumeLanguage: resume.language, analysisStatus: resume.status,
    })),
  }
}
