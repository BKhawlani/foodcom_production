import { describe, expect, it } from 'vitest'
import { createSyntheticSnapshot } from '../../data/synthetic-recruitment'
import { fieldGroup } from '../../domain/recruitment'
import { buildOverview, dateRanges } from './overview-model'

const snapshot = createSyntheticSnapshot(new Date('2026-12-09T12:00:00Z'))

describe('overview calculations', () => {
  it('keeps candidates, applications, unique resumes, and task counts distinct', () => {
    const expected = {
      '7': [9, 4, 3], '30': [33, 27, 3], '90': [47, 40, 3], all: [53, 46, 3],
    }
    for (const range of dateRanges) {
      const model = buildOverview(snapshot, range)
      expect(model.totalCandidates).toBe(18)
      expect([model.newApplications, model.analyzedResumes, model.awaitingResumes]).toEqual(expected[range])
      expect(model.activity.reduce((sum, point) => sum + point.count, 0)).toBe(model.newApplications)
      expect(model.fields.reduce((sum, field) => sum + field.count, 0)).toBe(model.newApplications)
      expect(model.queue).toEqual({ pending: 2, processing: 1, completed: 46, retrying: 1, failed: 3 })
      expect(model.taskCount).toBe(53)
      expect(model.recent).toHaveLength(6)
      expect(model.recent[0]?.candidate.submitted.name).toBe('سلمى الحارثي')
    }
  })

  it('uses inclusive Aden calendar days and ignores applications after the snapshot instant', () => {
    const [candidate] = snapshot.candidates
    const [outside, inside, future] = candidate!.applications
    const model = buildOverview({
      asOf: '2026-12-09T21:30:00Z',
      tasks: [],
      candidates: [{
        candidate: candidate!.candidate,
        applications: [
          { ...outside!, application: { ...outside!.application, submittedAt: '2026-12-03T20:59:59Z' } },
          { ...inside!, application: { ...inside!.application, submittedAt: '2026-12-03T21:00:00Z' } },
          { ...future!, application: { ...future!.application, submittedAt: '2026-12-09T21:31:00Z' } },
        ],
      }],
    }, '7')
    expect(model.newApplications).toBe(1)
    expect(model.activity[0]).toEqual({ date: '2026-12-04T00:00:00.000Z', count: 1 })
    expect(model.activity).toHaveLength(7)
  })

  it('preserves missing fields and returns empty datasets without chart buckets', () => {
    expect(fieldGroup(null)).toBe('unspecified')
    expect(fieldGroup('  ')).toBe('unspecified')
    expect(fieldGroup('unmapped department')).toBe('other')
    expect(buildOverview({ ...snapshot, candidates: [], tasks: [] }, 'all')).toMatchObject({
      totalCandidates: 0, newApplications: 0, analyzedResumes: 0, awaitingResumes: 0, fields: [], activity: [], recent: [],
    })
  })
})
