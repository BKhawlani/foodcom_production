import { expect, it } from 'vitest'
import { createSyntheticSnapshot } from '../../data/synthetic-recruitment'
import { buildQueue, filterQueue } from './queue-model'

it('counts each task once across status and provider totals, retaining unassigned tasks', () => {
  const snapshot = createSyntheticSnapshot(new Date('2026-12-09T12:00:00Z'))
  const queue = buildQueue(snapshot)
  expect(Object.values(queue.statuses).reduce((sum, count) => sum + count, 0)).toBe(snapshot.tasks.length)
  expect(queue.providers.unassigned).toBe(snapshot.tasks.filter(({ provider }) => provider === null).length)
  expect(Object.values(queue.providers).reduce((sum, count) => sum + count, 0)).toBe(snapshot.tasks.length)
  for (const { task, owner } of queue.rows) {
    expect(owner?.applicationId).toBe(task.resumeId.replace('resume-', 'application-'))
  }
})

it('combines normalized source-name and ID search with status and provider filters', () => {
  const snapshot = createSyntheticSnapshot(new Date('2026-12-09T12:00:00Z'))
  const queue = buildQueue(snapshot)
  const salma = queue.rows.find(({ task }) => task.id === 'task-1-1')!
  const found = filterQueue(queue.rows, 'سَلْمَى TASK-١-١', salma.task.status, salma.task.provider ?? 'unassigned')
  expect(found).toEqual([salma])
  expect(filterQueue(queue.rows, 'TASK-١-١', '', salma.task.provider === 'gemini' ? 'nvidia' : 'gemini')).toEqual([])
})
