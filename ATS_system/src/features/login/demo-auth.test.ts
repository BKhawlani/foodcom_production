import { afterEach, describe, expect, it, vi } from 'vitest'
import { authenticateDemo, demoCredentials, loginSchema, parseDemoSession } from './demo-auth'

afterEach(() => { vi.useRealTimers() })

describe('demo authentication', () => {
  it('validates an email address and requires a password without trimming the password', () => {
    expect(loginSchema.safeParse({ email: 'abc', password: '' }).success).toBe(false)
    expect(loginSchema.parse({ email: ' demo@example.test ', password: ' abc ' })).toEqual({ email: 'demo@example.test', password: ' abc ' })
  })

  it('accepts the sample account, rejects a wrong password, and provides a longer remembered expiry', async () => {
    vi.useFakeTimers()
    const now = Date.now()
    const tab = authenticateDemo(demoCredentials, false)
    const remembered = authenticateDemo(demoCredentials, true)
    const wrong = authenticateDemo({ ...demoCredentials, password: 'incorrect' }, false)
    await vi.advanceTimersByTimeAsync(550)
    await expect(tab).resolves.toEqual({ expiresAt: now + 550 + 8 * 3_600_000 })
    await expect(remembered).resolves.toEqual({ expiresAt: now + 550 + 7 * 24 * 3_600_000 })
    await expect(wrong).resolves.toBeNull()
  })

  it('ignores malformed and expired markers', () => {
    expect(parseDemoSession('{')).toBeNull()
    expect(parseDemoSession('{"expiresAt":"500"}', 100)).toBeNull()
    expect(parseDemoSession('{"expiresAt":100}', 100)).toBeNull()
    expect(parseDemoSession('{"expiresAt":500}', 100)).toEqual({ expiresAt: 500 })
  })
})
