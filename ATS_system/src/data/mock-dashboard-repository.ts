import { delay } from '../shared/delay'
import { canRetryTask } from '../domain/recruitment'
import type { DashboardRepository } from './dashboard-repository'
import { createSyntheticSnapshot } from './synthetic-recruitment'

export type MockDataScenario = 'default' | 'empty' | 'error'
const assets: Record<string, () => Promise<string>> = import.meta.env.PROD ? {} :
  import.meta.glob<string>('./resumes/*.pdf', { query: '?inline', import: 'default' })

export function createMockDashboardRepository(scenario: MockDataScenario = 'default', reference = new Date()): DashboardRepository {
  if (import.meta.env.PROD) throw new Error('Dashboard fixtures require the development server')
  const fixture = createSyntheticSnapshot(reference)
  let snapshot = scenario === 'empty' ? { ...fixture, candidates: [], tasks: [] } : fixture
  let shouldFail = scenario === 'error'
  const knownResumes = new Set(snapshot.candidates.flatMap(({ applications }) => applications.map(({ resume }) => resume.id)))

  return {
    async getSnapshot(signal) {
      await delay(480, signal)
      if (shouldFail) {
        shouldFail = false
        throw new Error('Simulated dashboard read failure')
      }
      return snapshot
    },
    async getCandidate(id, signal) {
      await delay(250, signal)
      return snapshot.candidates.find(({ candidate }) => candidate.id === id) ?? null
    },
    async retryTask(id, mockRole) {
      if (mockRole !== 'admin') throw new Error('Mock role cannot retry analysis')
      await delay(250)
      const task = snapshot.tasks.find((item) => item.id === id)
      if (!task || !canRetryTask(task.status)) throw new Error('Task cannot be retried')
      const next = { ...task, status: 'retrying' as const, retryAt: new Date().toISOString() }
      snapshot = {
        ...snapshot,
        tasks: snapshot.tasks.map((item) => item.id === id ? next : item),
        candidates: snapshot.candidates.map((record) => ({
          ...record,
          applications: record.applications.map((entry) => entry.resume.id === task.resumeId
            ? { ...entry, resume: { ...entry.resume, status: next.status } }
            : entry),
        })),
      }
      return next
    },
    async getResumeContent(id, signal) {
      if (!knownResumes.has(id)) return null
      const asset = assets[`./resumes/${id}.pdf`]
      if (!asset) return null
      signal?.throwIfAborted()
      const source = await asset()
      signal?.throwIfAborted()
      const delimiter = source.indexOf(',')
      if (!source.startsWith('data:application/pdf;base64,') || delimiter < 0) throw new Error('Invalid synthetic PDF asset')
      const bytes = Uint8Array.from(atob(source.slice(delimiter + 1)), (character) => character.charCodeAt(0))
      return new Blob([bytes], { type: 'application/pdf' })
    },
  }
}
