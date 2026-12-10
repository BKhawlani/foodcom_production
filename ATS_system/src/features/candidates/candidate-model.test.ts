import { describe, expect, it } from 'vitest'
import { createSyntheticSnapshot } from '../../data/synthetic-recruitment'
import { buildOverview } from '../overview/overview-model'
import {
  activeFilterGroups, buildCandidateRows, clearCandidateFilter, emptyFilters, facetOption, filterCandidateRows, missingFacet,
} from './candidate-model'

const snapshot = createSyntheticSnapshot(new Date('2026-12-09T12:00:00Z'))
const rows = buildCandidateRows(snapshot)

describe('candidate projection', () => {
  it('agrees with the overview and treats repeated applications as one person', () => {
    expect(rows).toHaveLength(buildOverview(snapshot, 'all').totalCandidates)
    expect(rows.reduce((count, row) => count + row.applicationCount, 0)).toBe(53)
    expect(rows[0]).toMatchObject({ applicationId: 'application-1-1', applicationCount: 4, education: 'بكالوريوس', specialization: 'علوم الأغذية' })
    expect(rows.find(({ candidate }) => candidate.id === 'candidate-3')).toMatchObject({
      applicationId: 'application-3-1', resume: { status: 'pending' }, experience: null, title: null, education: null,
    })
  })

  it('merges duplicate candidate records and breaks submission ties by application ID', () => {
    const record = snapshot.candidates[0]!
    const [newest, next] = record.applications
    const tied = { ...next!, application: { ...next!.application, submittedAt: newest!.application.submittedAt } }
    const result = buildCandidateRows({
      ...snapshot,
      candidates: [{ ...record, applications: [tied] }, { ...record, applications: [newest!, tied] }],
    })
    expect(result).toHaveLength(1)
    expect(result[0]).toMatchObject({ applicationId: 'application-1-1', applicationCount: 2 })
  })

  it('retains candidates without an application and hides mismatched resumes', () => {
    const record = snapshot.candidates[0]!
    expect(buildCandidateRows({ ...snapshot, candidates: [{ ...record, applications: [] }] })[0])
      .toMatchObject({ applicationId: null, applicationCount: 0, resume: null, experience: null })
    const [first, second] = record.applications
    expect(buildCandidateRows({ ...snapshot, candidates: [{ ...record, applications: [{ ...first!, resume: second!.resume }] }] })[0])
      .toMatchObject({ applicationId: 'application-1-1', resume: null, experience: null })
  })
})

describe('candidate discovery', () => {
  it('matches Arabic spelling variants, phone digits, names, email, fields, specialization and skills', () => {
    function ids(term: string) {
      return filterCandidateRows(rows, term, emptyFilters).map(({ candidate }) => candidate.id)
    }
    expect(ids('سَلْمَي الحـارثي')).toEqual(['candidate-1'])
    expect(ids('٢٠٢٫٥٥٥٫٠١٠١')).toEqual(['candidate-1'])
    expect(ids('NADIA Production')).toEqual(['candidate-2'])
    expect(ids('APPLICANT-2@EXAMPLE.TEST')).toEqual(['candidate-2'])
    expect(ids('العمليات LEAN')).toEqual(['candidate-2'])
    expect(ids('Industrial Engineering')).toEqual(['candidate-2'])
    expect(ids('HACCP')).toEqual(['candidate-1', 'candidate-4', 'candidate-11', 'candidate-17'])
    expect(rows[0]?.candidate.submitted.name).toBe('سلمى الحارثي')
  })

  it('combines facets and inclusive Aden calendar dates with numeric experience', () => {
    const filters = {
      ...emptyFilters, field: facetOption('quality'), skill: facetOption('HACCP'),
      minExperience: '6', dateFrom: '2026-12-09', dateTo: '2026-12-09',
    }
    expect(activeFilterGroups(filters)).toEqual(['field', 'skill', 'experience', 'date'])
    expect(filterCandidateRows(rows, '', filters).map(({ candidate }) => candidate.id)).toEqual(['candidate-1'])
    expect(activeFilterGroups(clearCandidateFilter(filters, 'date'))).toEqual(['field', 'skill', 'experience'])
  })

  it('allows explicit missing filters and never counts unknown experience as zero', () => {
    expect(filterCandidateRows(rows, '', { ...emptyFilters, experienceMissing: true }).every(({ experience }) => experience === null)).toBe(true)
    expect(filterCandidateRows(rows, '', { ...emptyFilters, minExperience: '0' }).every(({ experience }) => experience !== null)).toBe(true)
    expect(filterCandidateRows(rows, '', { ...emptyFilters, field: missingFacet }).map(({ candidate }) => candidate.id))
      .toEqual(['candidate-9', 'candidate-14'])
  })
})
