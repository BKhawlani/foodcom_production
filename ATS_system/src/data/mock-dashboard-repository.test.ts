import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockDashboardRepository } from './mock-dashboard-repository'

afterEach(() => { vi.useRealTimers() })

describe('mock dashboard repository', () => {
  it('fails one read in the error scenario and returns real fixture rows on retry', async () => {
    vi.useFakeTimers()
    const repository = createMockDashboardRepository('error')
    const failed = expect(repository.getSnapshot()).rejects.toThrow('Simulated dashboard read failure')
    await vi.advanceTimersByTimeAsync(480)
    await failed
    const retry = repository.getSnapshot()
    await vi.advanceTimersByTimeAsync(480)
    expect((await retry).candidates).toHaveLength(18)
  })

  it('honors cancellation without consuming the simulated failure', async () => {
    vi.useFakeTimers()
    const repository = createMockDashboardRepository('error')
    const request = new AbortController()
    const cancelled = expect(repository.getSnapshot(request.signal)).rejects.toMatchObject({ name: 'AbortError' })
    request.abort()
    await cancelled
    const failed = expect(repository.getSnapshot()).rejects.toThrow('Simulated dashboard read failure')
    await vi.advanceTimersByTimeAsync(480)
    await failed
  })

  it('guards retries by mock role and atomically updates the linked resume once', async () => {
    vi.useFakeTimers()
    const repository = createMockDashboardRepository()
    const initialRead = repository.getSnapshot()
    await vi.advanceTimersByTimeAsync(480)
    const before = await initialRead
    const failed = before.tasks.find(({ status }) => status === 'failed')!
    const completed = before.tasks.find(({ status }) => status === 'completed')!
    await expect(repository.retryTask(failed.id, 'hr')).rejects.toThrow('Mock role')
    const notEligible = expect(repository.retryTask(completed.id, 'admin')).rejects.toThrow('cannot be retried')
    const retry = repository.retryTask(failed.id, 'admin')
    const duplicate = expect(repository.retryTask(failed.id, 'admin')).rejects.toThrow('cannot be retried')
    await vi.advanceTimersByTimeAsync(250)
    await Promise.all([notEligible, duplicate])
    const retried = await retry
    expect(retried).toMatchObject({ id: failed.id, status: 'retrying', attempts: failed.attempts, lastErrorCode: failed.lastErrorCode })
    expect(retried.retryAt).toBe(new Date().toISOString())
    const fresh = repository.getSnapshot()
    await vi.advanceTimersByTimeAsync(480)
    const after = await fresh
    expect(after.tasks.find(({ id }) => id === failed.id)).toBe(retried)
    expect(after.candidates.flatMap(({ applications }) => applications).find(({ resume }) => resume.id === failed.resumeId)?.resume)
      .toMatchObject({ status: 'retrying', extracted: null })
    expect(before.tasks.find(({ id }) => id === failed.id)?.status).toBe('failed')
  })
})
