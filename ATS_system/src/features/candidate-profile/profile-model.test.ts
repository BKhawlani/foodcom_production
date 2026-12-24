import { describe, expect, it } from 'vitest'
import { createSyntheticSnapshot } from '../../data/synthetic-recruitment'
import { buildCandidateRows } from '../candidates/candidate-model'
import { buildProfile, candidateNeighbors, displayCountryName, initials } from './profile-model'
import { claimMappedField, isDuplicatePrimaryResume } from './profile-information'

const snapshot = createSyntheticSnapshot(new Date('2026-12-09T12:00:00Z'))

describe('profile application provenance', () => {
  it('automatically displays a sole application and requires explicit selection for historical multiples', () => {
    const list = buildCandidateRows(snapshot)
    for (const row of list) {
      const profile = buildProfile(snapshot, row.candidate.id, null)
      if (profile?.applications.length === 1) expect(profile.selected?.application.id).toBe(row.applicationId)
      else expect(profile?.selected).toBeNull()
      if (profile?.selected) {
        expect(profile.task?.resumeId).toBe(profile.resume?.id)
        expect(profile.task?.status).toBe(profile.resume?.status)
      }
    }
  })

  it('uses the historical extraction without overwriting submitted identity', () => {
    const current = buildProfile(snapshot, 'candidate-1', null)
    const past = buildProfile(snapshot, 'candidate-1', 'application-1-2')
    expect(current?.selected).toBeNull()
    expect(past?.resume?.extracted?.currentTitle).toBe('مراقبة جودة')
    expect(past?.resume?.id).toBe('resume-1-2')
    expect(past?.candidate.submitted).toEqual(current?.candidate.submitted)
  })

  it('localizes ISO country codes while preserving legacy country names and unknown values', () => {
    expect(displayCountryName('SA', 'en')).toBe('Saudi Arabia')
    expect(displayCountryName('YE', 'ar')).toBe('اليمن')
    expect(displayCountryName('EG', 'en')).toBe('Egypt')
    expect(displayCountryName('Saudi Arabia', 'ar')).toBe('Saudi Arabia')
    expect(displayCountryName('ZZ', 'en')).toBe('ZZ')
    expect(displayCountryName(null, 'en')).toBeNull()
  })

  it('deduplicates only identical mapped fields and the known primary resume association', () => {
    const seen = new Set<string>()
    expect(claimMappedField('candidate.phone', seen)).toBe(true)
    expect(claimMappedField('candidate.phone', seen)).toBe(false)
    expect(claimMappedField(null, seen)).toBe(true)
    expect(isDuplicatePrimaryResume('primary_resume', 'resume-a', 'resume-a')).toBe(true)
    expect(isDuplicatePrimaryResume('experience_certificate', 'resume-a', 'resume-a')).toBe(false)
    expect(isDuplicatePrimaryResume('primary_resume', 'resume-a', 'resume-b')).toBe(false)
  })

  it('keeps an incomplete document association without producing extracted facts', () => {
    const pending = buildProfile(snapshot, 'candidate-3', 'application-3-1')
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
