import { createColumnHelper } from '@tanstack/react-table'
import type { ColumnSizingState, VisibilityState } from '@tanstack/react-table'
import type { TFunction } from 'i18next'
import { Link } from 'react-router-dom'
import { fieldGroup } from '../../domain/recruitment'
import { formatDate, formatNumber } from '../../shared/i18n'
import type { AppLanguage, MessageKey } from '../../shared/i18n'
import { fieldLabels, statusLabels } from '../../shared/i18n/recruitment-labels'
import { applicationStatusLabels } from '../candidate-profile/profile-model'
import { StatusIndicator } from '../../shared/ui/feedback'
import type { CandidateRow } from './candidate-model'

export const columnDefinitions = {
  name: { label: 'candidateFullName', size: 148 },
  title: { label: 'jobTitle', size: 147 },
  field: { label: 'field', size: 112 },
  experience: { label: 'yearsExperience', size: 100 },
  education: { label: 'highestEducation', size: 105 },
  specialization: { label: 'specialization', size: 117 },
  city: { label: 'city', size: 86 },
  applied: { label: 'latestApplication', size: 112 },
  applicationStatus: { label: 'applicationStatus', size: 156 },
  status: { label: 'resumeAnalysisStatus', size: 148 },
  email: { label: 'email', size: 196, optional: true },
  phone: { label: 'phone', size: 144, optional: true },
  nationality: { label: 'nationality', size: 110, optional: true },
  country: { label: 'country', size: 110, optional: true },
  skill: { label: 'skills', size: 192, optional: true },
  applicationCount: { label: 'applicationTotal', size: 100, optional: true },
} as const satisfies Record<string, { label: MessageKey; size: number; optional?: boolean }>

export type CandidateColumn = keyof typeof columnDefinitions
export const candidateColumns = Object.keys(columnDefinitions) as CandidateColumn[]
export const resizableColumns = ['name', 'title', 'field', 'specialization', 'skill', 'email'] as const
export type ResizableColumn = typeof resizableColumns[number]
export const minimumWidth = 104
export const maximumWidth = 320

export function defaultColumnVisibility(): VisibilityState {
  return Object.fromEntries(candidateColumns.filter((id) => 'optional' in columnDefinitions[id]).map((id) => [id, false]))
}

export type ColumnPreferences = { visibility: VisibilityState; sizing: ColumnSizingState }
const preferencesKey = 'foodcom.candidateColumns'

export function defaultColumnPreferences(): ColumnPreferences {
  return { visibility: defaultColumnVisibility(), sizing: {} }
}

export function readColumnPreferences() {
  const preferences = defaultColumnPreferences()
  try {
    const saved = JSON.parse(localStorage.getItem(preferencesKey) ?? 'null') as Partial<ColumnPreferences> | null
    for (const id of candidateColumns) {
      const visible = saved?.visibility?.[id]
      if (id !== 'name' && typeof visible === 'boolean') preferences.visibility[id] = visible
    }
    for (const id of resizableColumns) {
      const width = saved?.sizing?.[id]
      if (typeof width === 'number' && width >= minimumWidth && width <= maximumWidth) preferences.sizing[id] = width
    }
  } catch {
    // The table can continue with the default columns if local storage is unavailable.
  }
  return preferences
}

export function saveColumnPreferences(preferences: ColumnPreferences) {
  try {
    localStorage.setItem(preferencesKey, JSON.stringify(preferences))
  } catch {
    // Keep the current view when preferences cannot be written.
  }
}

const helper = createColumnHelper<CandidateRow>()

export function createCandidateColumns(t: TFunction, language: AppLanguage, beforeProfile: () => void) {
  const collator = new Intl.Collator(language, { numeric: true, sensitivity: 'base' })
  const column = (id: CandidateColumn) => ({ id, header: t(columnDefinitions[id].label), size: columnDefinitions[id].size })
  const unavailable = <span className="candidate-missing">{t('unavailable')}</span>
  const text = (value: string | null | undefined, lang?: string | null) => value ? <bdi lang={lang ?? undefined}>{value}</bdi> : unavailable
  const textColumn = (id: CandidateColumn, accessor: (row: CandidateRow) => string | null | undefined, source: 'candidate' | 'resume') =>
    helper.accessor((row) => accessor(row) ?? undefined, {
      ...column(id), sortUndefined: 'last',
      enableSorting: id !== 'nationality' && id !== 'country',
      sortingFn: (a, b, columnId) => collator.compare(a.getValue(columnId), b.getValue(columnId)),
      cell: ({ getValue, row }) => text(getValue(), source === 'candidate' ? row.original.candidate.language : row.original.resume?.language),
    })

  return [
    helper.display({ id: 'selection', size: 42 }),
    helper.accessor(({ candidate }) => candidate.submitted.name, {
      ...column('name'), enableHiding: false,
      sortingFn: (a, b, id) => collator.compare(a.getValue(id), b.getValue(id)),
      cell: ({ getValue, row: { original } }) => (
        <Link className="candidate-name-link" to={`/candidates/${original.candidate.id}`} onClick={beforeProfile}>
          <bdi lang={original.candidate.language ?? undefined}>{getValue()}</bdi>
        </Link>
      ),
    }),
    helper.accessor((row) => row.applicationStatus ?? undefined, {
      ...column('applicationStatus'), sortUndefined: 'last',
      sortingFn: (a, b, id) => collator.compare(a.getValue(id), b.getValue(id)),
      cell: ({ getValue }) => {
        const value = getValue()
        return value ? <span className={`candidate-application-status candidate-application-status--${value}`}>{t(applicationStatusLabels[value])}</span>
          : <span className="candidate-missing">{t('unavailable')}</span>
      },
    }),
    textColumn('title', (row) => row.title, 'resume'),
    helper.accessor((row) => row.preferredFieldLabel ?? (row.preferredField ? t(fieldLabels[fieldGroup(row.preferredField)]) : undefined), {
      ...column('field'), sortUndefined: 'last',
      sortingFn: (a, b, id) => collator.compare(a.getValue(id), b.getValue(id)),
      cell: ({ getValue }) => getValue() ?? t('fieldUnspecified'),
    }),
    helper.accessor((row) => row.experience ?? undefined, {
      ...column('experience'), sortUndefined: 'last', sortingFn: (a, b, id) => {
        const left = a.getValue<number | string | null>(id)
        const right = b.getValue<number | string | null>(id)
        return typeof left === 'number' && typeof right === 'number'
          ? left - right : collator.compare(String(left ?? ''), String(right ?? ''))
      },
      cell: ({ getValue }) => {
        const value = getValue()
        if (value === undefined) return unavailable
        return typeof value === 'number' ? t('yearsUnit', { years: formatNumber(value, language) }) : <bdi>{value}</bdi>
      },
    }),
    textColumn('education', (row) => row.education, 'resume'),
    textColumn('specialization', (row) => row.specialization, 'resume'),
    textColumn('city', (row) => row.candidate.submitted.city, 'candidate'),
    helper.accessor((row) => row.appliedAt ? Date.parse(row.appliedAt) : undefined, {
      ...column('applied'), sortUndefined: 'last', sortingFn: 'basic',
      cell: ({ row }) => row.original.appliedAt ? <time dateTime={row.original.appliedAt}>{formatDate(row.original.appliedAt, language)}</time> : unavailable,
    }),
    helper.accessor((row) => row.resume?.status ? t(statusLabels[row.resume.status]) : undefined, {
      ...column('status'), sortUndefined: 'last',
      sortingFn: (a, b, id) => collator.compare(a.getValue(id), b.getValue(id)),
      cell: ({ row }) => row.original.resume?.status ? <StatusIndicator status={row.original.resume.status} /> : <span className="candidate-missing">{t('analysisUnavailable')}</span>,
    }),
    textColumn('email', (row) => row.candidate.submitted.email, 'candidate'),
    textColumn('phone', (row) => row.candidate.submitted.phone, 'candidate'),
    textColumn('nationality', (row) => row.candidate.submitted.nationality, 'candidate'),
    textColumn('country', (row) => row.candidate.submitted.country, 'candidate'),
    textColumn('skill', (row) => row.skills.join(language === 'ar' ? '، ' : ', ') || null, 'resume'),
    helper.accessor((row) => row.applicationCount, {
      ...column('applicationCount'), sortingFn: 'basic',
      cell: ({ getValue }) => { const count = getValue(); return count === null ? unavailable : formatNumber(count, language) },
    }),
  ]
}
