import { z } from 'zod'
import { delay } from '../../shared/delay'

const fixturesAvailable = !import.meta.env || !import.meta.env.PROD

export const demoCredentials = fixturesAvailable ? {
  email: 'recruitment@foodcom.example',
  password: 'FoodcomDemo04',
} : { email: '', password: '' }

export const loginSchema = z.object({
  email: z.string().trim().pipe(z.email()),
  password: z.string().min(1),
})

export type LoginCredentials = z.infer<typeof loginSchema>
export const DEMO_SESSION_KEY = 'foodcom.demoSession'
const sessionSchema = z.object({ expiresAt: z.number().finite() })
export type DemoSession = z.infer<typeof sessionSchema>

const hour = 60 * 60 * 1_000

export async function authenticateDemo(credentials: LoginCredentials, remember: boolean, signal?: AbortSignal) {
  if (!fixturesAvailable) return null
  await delay(550, signal)
  if (credentials.email.toLowerCase() !== demoCredentials.email || credentials.password !== demoCredentials.password) {
    return null
  }
  return { expiresAt: Date.now() + hour * (remember ? 24 * 7 : 8) }
}

export function parseDemoSession(value: string | null, now = Date.now()): DemoSession | null {
  try {
    const result = sessionSchema.safeParse(JSON.parse(value ?? 'null'))
    return result.success && result.data.expiresAt > now ? result.data : null
  } catch {
    return null
  }
}

function storageFor(remember: boolean) {
  try {
    return remember ? window.localStorage : window.sessionStorage
  } catch {
    return null
  }
}

export function readDemoSession(): DemoSession | null {
  for (const remember of [false, true]) {
    try {
      const session = parseDemoSession(storageFor(remember)?.getItem(DEMO_SESSION_KEY) ?? null)
      if (session) return session
    } catch {
      // Storage can be unavailable while the current tab still supports an in-memory session.
    }
  }
  return null
}

export function clearDemoSession() {
  for (const remember of [false, true]) {
    try {
      storageFor(remember)?.removeItem(DEMO_SESSION_KEY)
    } catch {
      // The in-memory session is cleared independently.
    }
  }
}

export function persistDemoSession(session: DemoSession, remember: boolean) {
  clearDemoSession()
  try {
    storageFor(remember)?.setItem(DEMO_SESSION_KEY, JSON.stringify(session))
  } catch {
    // Continue with an in-memory session when storage cannot be written.
  }
}
