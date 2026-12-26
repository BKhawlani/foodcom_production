import type { CandidateRecord, DashboardSnapshot } from '../../data/dashboard-repository'
import { compareApplications } from '../../data/dashboard-repository'
import { fieldGroup } from '../../domain/recruitment'
import type { Application, Candidate, CandidateId, Education, Resume } from '../../domain/recruitment'
import { ar, en } from '../../shared/i18n/messages'
import { fieldLabels } from '../../shared/i18n/recruitment-labels'
import { dayInMs, reportingDay } from '../../shared/reporting-date'
import { normalizeDigits, normalizeSearchText } from '../../shared/search-text'

const educationRank = { secondary: 1, diploma: 2, bachelor: 3, master: 4, doctorate: 5 }
const rank = (education: Education) => education.level ? educationRank[education.level] : 0

export function highestEducation(education: readonly Education[] | null | undefined) {
  return education?.reduce<Education | null>((best, next) => {
    if (!best || rank(next) > rank(best)) return next
    if (rank(next) === rank(best) && (next.completionYear ?? 0) > (best.completionYear ?? 0)) return next
    return best
  }, null) ?? null
}

export interface CandidateRow {
  candidate: Omit<Candidate, 'submitted'> & { submitted: Omit<Candidate['submitted'], 'email'> & { email: string | null } }
  resume: (Pick<Resume, 'language'> & { status: Resume['status'] | null }) | null
  applicationId: string | null
  applicationStatus: Application['status'] | null
  appliedAt: string | null
  appliedDay: number | null
  applicationCount: number | null
  preferredField: string | null
  preferredFieldLabel: string | null
  title: string | null
  experience: number | string | null
  education: string | null
  specialization: string | null
  skills: string[]
}

export function buildCandidateRows(snapshot: DashboardSnapshot): Array<CandidateRow & { candidate: Candidate; resume: Resume | null; applicationCount: number }> {
  const records = new Map<CandidateId, { candidate: Candidate; applications: Map<string, CandidateRecord['applications'][number]> }>()
  const asOf = Date.parse(snapshot.asOf)
  for (const { candidate, applications } of snapshot.candidates) {
    let record = records.get(candidate.id)
    if (!record) {
      record = { candidate, applications: new Map() }
      records.set(candidate.id, record)
    }
    for (const entry of applications) {
      const { application } = entry
      if (application.candidateId !== candidate.id || !(Date.parse(application.submittedAt) <= asOf)) continue
      if (!record.applications.has(application.id)) record.applications.set(application.id, entry)
    }
  }

  return Array.from(records.values(), ({ candidate, applications }) => {
    const latest = Array.from(applications.values()).sort((left, right) => compareApplications(left.application, right.application))[0]
    const resume = latest && latest.application.resumeId === latest.resume.id ? latest.resume : null
    const application = latest?.application
    const extracted = resume?.extracted
    const education = highestEducation(extracted?.education)
    return {
      candidate, resume, applicationId: application?.id ?? null,
      applicationStatus: application?.status ?? null,
      appliedAt: application?.submittedAt ?? null,
      appliedDay: application ? reportingDay(application.submittedAt) : null,
      applicationCount: applications.size,
      preferredField: application?.preferredField?.trim() || null,
      preferredFieldLabel: null,
      title: extracted?.currentTitle?.trim() || null,
      experience: null,
      education: education?.qualification?.trim() || null,
      specialization: education?.specialization?.trim() || null,
      skills: extracted?.skills?.map(({ name }) => name.trim()).filter(Boolean) ?? [],
    }
  })
}

function phoneDigits(value: string) {
  return normalizeDigits(value).replace(/[^0-9]/g, '')
}

export function matchesSearch(row: CandidateRow, query: string) {
  const normalized = normalizeSearchText(query)
  if (!normalized) return true
  const { name, email, phone } = row.candidate.submitted
  const field = fieldLabels[fieldGroup(row.preferredField)]
  const fields = [
    name, email, phone, row.title, row.preferredField, en[field], ar[field], row.specialization, ...row.skills,
  ].filter((value): value is string => Boolean(value)).map(normalizeSearchText)
  const digits = phoneDigits(normalized)
  if (digits && /^[0-9\s+().\p{Pd}٫٬]+$/u.test(normalized) && phoneDigits(phone ?? '').includes(digits)) return true
  return normalized.split(' ').every((token) => fields.some((value) => value.includes(token)))
}

export const facetKeys = ['field', 'title', 'education', 'specialization', 'city', 'skill', 'status'] as const
export type Facet = typeof facetKeys[number]
export type FilterGroup = Facet | 'experience' | 'date'
export type CandidateFilters = Record<Facet, string> & {
  minExperience: string; maxExperience: string; experienceMissing: boolean
  dateFrom: string; dateTo: string; dateMissing: boolean
}

export const emptyFilters: CandidateFilters = {
  field: '', title: '', education: '', specialization: '', city: '', skill: '', status: '',
  minExperience: '', maxExperience: '', experienceMissing: false, dateFrom: '', dateTo: '', dateMissing: false,
}

export const missingFacet = 'missing'
export const facetOption = (value: string) => `value:${value}`
export const decodeFacet = (value: string) => value.slice('value:'.length)

export function facetValues(row: CandidateRow, key: Facet): string[] {
  switch (key) {
    case 'field': return row.preferredField ? [fieldGroup(row.preferredField)] : []
    case 'title': return row.title ? [row.title] : []
    case 'education': return row.education ? [row.education] : []
    case 'specialization': return row.specialization ? [row.specialization] : []
    case 'city': return row.candidate.submitted.city ? [row.candidate.submitted.city] : []
    case 'skill': return row.skills
    case 'status': return row.resume?.status ? [row.resume.status] : []
  }
}

export function activeFilterGroups(filters: CandidateFilters): FilterGroup[] {
  const groups: FilterGroup[] = facetKeys.filter((key) => Boolean(filters[key]))
  if (filters.experienceMissing || filters.minExperience || filters.maxExperience) groups.push('experience')
  if (filters.dateMissing || filters.dateFrom || filters.dateTo) groups.push('date')
  return groups
}

export function clearCandidateFilter(filters: CandidateFilters, group: FilterGroup): CandidateFilters {
  if (group === 'experience') return { ...filters, experienceMissing: false, minExperience: '', maxExperience: '' }
  if (group === 'date') return { ...filters, dateMissing: false, dateFrom: '', dateTo: '' }
  return { ...filters, [group]: '' }
}

function numericExperienceValue(value: CandidateRow['experience']): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string') return null
  const normalized = normalizeDigits(value.trim())
  if (!/^\d+(?:\.\d+)?$/.test(normalized)) return null
  const numeric = Number(normalized)
  return Number.isFinite(numeric) ? numeric : null
}

export function filterCandidateRows<T extends CandidateRow>(rows: readonly T[], search: string, filters: CandidateFilters) {
  const fromDay = filters.dateFrom ? Date.parse(filters.dateFrom) / dayInMs : -Infinity
  const toDay = filters.dateTo ? Date.parse(filters.dateTo) / dayInMs : Infinity
  const minYears = filters.minExperience ? Number(filters.minExperience) : -Infinity
  const maxYears = filters.maxExperience ? Number(filters.maxExperience) : Infinity

  return rows.filter((row) => {
    if (!matchesSearch(row, search)) return false
    for (const key of facetKeys) {
      const filter = filters[key]
      if (!filter) continue
      const values = facetValues(row, key)
      if (filter === missingFacet ? values.length > 0 : !values.includes(decodeFacet(filter))) return false
    }
    if (filters.experienceMissing && row.experience !== null) return false
    if (filters.minExperience || filters.maxExperience) {
      const experience = numericExperienceValue(row.experience)
      if (experience === null || experience < minYears || experience > maxYears) return false
    }
    if (filters.dateMissing && row.appliedDay !== null) return false
    if ((filters.dateFrom || filters.dateTo) &&
      (row.appliedDay === null || row.appliedDay < fromDay || row.appliedDay > toDay)) return false
    return true
  })
}
