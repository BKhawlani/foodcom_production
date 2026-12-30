import { z } from 'zod'
import { json } from './http-dashboard'
import { secured } from './management-api'

const instant = z.iso.datetime({ offset: true })
const account = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/),
  email: z.string(),
  verification: z.enum(['verified', 'unverified']),
  verifiedAt: instant.nullable(),
  status: z.enum(['active', 'suspended']),
  registeredAt: instant,
  lastLoginAt: instant.nullable(),
  preferredLocale: z.enum(['ar', 'en', 'tr', 'id']),
})
const count = z.int().nonnegative()
const page = z.strictObject({
  items: z.array(account), page: z.int().positive(), pageSize: z.int().positive(), total: count,
  globalStats: z.strictObject({ total: count, verified: count, unverified: count, active: count, suspended: count }),
})
const detail = account.extend({ validSessions: count })
const statusResult = z.strictObject({ status: account.shape.status })
const recoveryResult = z.strictObject({ accepted: z.literal(true), delivery: z.enum(['accepted_by_smtp', 'failed', 'simulated']) })

export type CandidateAccount = z.infer<typeof account>
export type CandidateAccountStats = z.infer<typeof page>['globalStats']
export type CandidateAccountFilters = {
  q: string
  verification: CandidateAccount['verification'] | ''
  status: CandidateAccount['status'] | ''
  registeredFrom: string
  registeredTo: string
}
export type CandidateAccountSort = 'registeredAt' | 'email' | 'lastLoginAt'
export type CandidateAccountQuery = CandidateAccountFilters & {
  sort: CandidateAccountSort
  direction: 'asc' | 'desc'
  page: number
}

const path = '/api/admin/candidate-accounts'
const accountPath = (id: string) => `${path}/${encodeURIComponent(id)}`
export const candidateAccountKeys = {
  list: (query: CandidateAccountQuery) => ['candidate-accounts', 'list', query] as const,
  detail: (id: string) => ['candidate-accounts', 'detail', id] as const,
}

export const candidateAccountsApi = {
  list(query: CandidateAccountQuery, signal: AbortSignal) {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(query)) {
      if (value !== '') params.set(key, String(value))
    }
    return json(`${path}?${params}`, page, { signal, cache: 'no-store' })
  },
  detail(id: string, signal: AbortSignal) {
    return json(accountPath(id), detail, { signal, cache: 'no-store' })
  },
  setStatus: (id: string, status: CandidateAccount['status'], csrf?: string) =>
    json(`${accountPath(id)}/status`, statusResult, secured(csrf, 'PUT', { status })),
  revokeSessions: (id: string, csrf?: string) =>
    json(`${accountPath(id)}/revoke-sessions`, z.undefined(), secured(csrf, 'POST')),
  requestRecovery: (id: string, csrf?: string) =>
    json(`${accountPath(id)}/password-recovery`, recoveryResult, secured(csrf, 'POST')),
}
