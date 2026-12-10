import { describe, expect, it } from 'vitest'
import { createSyntheticSnapshot } from '../../data/synthetic-recruitment'
import { buildCandidateRows } from '../candidates/candidate-model'
import { buildProfile, candidateNeighbors, initials } from './profile-model'

const snapshot = createSyntheticSnapshot(new Date('2026-12-09T12:00:00Z'))

describe('profile application provenance', () => {
  it('uses the Candidates latest application and keeps stable associated entities', () => {
    const list = buildCandidateRows(snapshot)
    for (const row of list) {
      const profile = buildProfile(snapshot, row.candidate.id, null)
      expect(profile?.selected?.application.id).toBe(row.applicationId)
      expect(profile?.task?.resumeId).toBe(profile?.resume?.id)
      expect(profile?.task?.status).toBe(profile?.resume?.status)
    }
  })

  it('uses the historical extraction without overwriting submitted identity', () => {
    const current = buildProfile(snapshot, 'candidate-1', null)
    const past = buildProfile(snapshot, 'candidate-1', 'application-1-2')
    expect(current?.resume?.extracted?.currentTitle).toBe('أخصائية ضمان الجودة')
    expect(past?.resume?.extracted?.currentTitle).toBe('مراقبة جودة')
    expect(past?.resume?.id).toBe('resume-1-2')
    expect(past?.candidate.submitted).toEqual(current?.candidate.submitted)
  })

  it('keeps an incomplete document association without producing extracted facts', () => {
    const pending = buildProfile(snapshot, 'candidate-3', 'application-2-1')
    expect(pending?.resume).toMatchObject({ id: 'resume-3-1', status: 'pending', extracted: null })
    expect(pending?.task?.attempts).toBe(0)
    expect(buildProfile(snapshot, 'unknown-candidate', null)).toBeNull()
  })

  it('keeps previous and next within the active candidate context', () => {
    expect(candidateNeighbors(snapshot, 'candidate-1', ['candidate-4', 'candidate-1', 'candidate-3']))
      .toEqual({ previous: 'candidate-4', next: 'candidate-3' })
    expect(candidateNeighbors(snapshot, 'candidate-4', ['candidate-4'])).toEqual({ previous: undefined, next: undefined })
    expect(initials('  سلمى   الحارثي ')).toBe('سا')
    expect(initials('Nadia Karim')).toBe('NK')
  })
})
