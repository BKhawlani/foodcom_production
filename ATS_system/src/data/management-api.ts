import { z } from 'zod'
import { json } from './http-dashboard'

const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/)
const receipt = z.strictObject({ id: key })
const mutation = <T extends z.ZodType>(detail: T) => z.union([detail, receipt])
const instant = z.iso.datetime({ offset: true })
const text = z.string().nullable()
const names = z.array(z.string())
const page = <T extends z.ZodType>(item: T) => z.object({
  items: z.array(item), page: z.int().positive(), pageSize: z.int().positive(), total: z.int().nonnegative(),
})
const user = z.object({
  id: key, name: z.string(), email: z.email(), active: z.boolean(), deletedAt: instant.nullable(),
  lastLoginAt: instant.nullable(), roleIds: z.array(key), permissions: names,
})
const atsUser = user.extend({ atsAccess: z.boolean(), canManageAts: z.boolean(), canEdit: z.boolean(), canReset: z.boolean() })
const option = z.object({ id: key, name: z.string() })
const role = option.extend({ system: z.boolean(), permissionIds: names, created_at: instant, updated_at: instant })
const audit = z.object({
  id: key, actor_id: key.nullable(), action: z.string(), entity_type: z.string(), entity_id: text,
  request_id: z.string(), details: z.record(z.string(), z.unknown()), created_at: instant,
})
const session = z.object({ id: key, createdAt: instant, expiresAt: instant })
const reset = z.object({ resetToken: z.string().regex(/^[a-f0-9]{64}$/), expiresAt: instant })
const job = z.object({
  id: key, title: z.string(), department: text, location: text, employment_type: text,
  description: text, requirements: text, status: z.string(),
})
const candidate = z.object({
  id: key, name: z.string(), email: text, phone: text, nationality: text, country: text, city: text,
})
const application = z.object({ id: key, candidate_id: key, status: z.string(), notes: text })
const interview = z.object({ id: key, application_id: key, interviewer_id: key.nullable(), interview_type: text,
  scheduled_at: instant.nullable(), meeting_link: text, status: text, timezone: text, location: text,
  instructions: text, created_at: instant, updated_at: instant }).nullable()
const history = z.object({
  id: key, actor_id: key.nullable(), action: z.string(), old_status: text, new_status: text, created_at: instant,
})
export type AdminUser = z.infer<typeof user> & Partial<z.infer<typeof atsUser>>
export type AdminRole = z.infer<typeof role>
export type Job = z.infer<typeof job>
export type OperationalCandidate = z.infer<typeof candidate>
export type ManagedApplication = z.infer<typeof application>
export type InterviewInput = { status: 'requested' | 'scheduled' | 'cancelled'; interviewType?: string | null;
  scheduledAt?: string | null; timeZone?: string | null; location?: string | null; meetingLink?: string | null;
  instructions?: string | null }
export type JobInput = Pick<Job, 'title' | 'department' | 'location' | 'employment_type' | 'description' | 'requirements'>
export type RoleInput = Pick<AdminRole, 'name' | 'permissionIds'>
export type UserInput = { name: string; email: string; password: string; roleIds: string[] }

const segment = encodeURIComponent
const userPath = (id: string) => `/api/admin/users/${segment(id)}`
function search(path: string, number: number, q?: string) {
  return `${path}?${new URLSearchParams({ page: String(number), pageSize: '25', ...(q?.trim() ? { q: q.trim() } : {}) })}`
}

export function secured(csrf: string | undefined, method: string, body?: object): RequestInit {
  if (!csrf) throw new Error('Missing session CSRF token')
  return { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { 'X-CSRF-Token': csrf } }
}

const atsUsersPath = '/api/v1/ats-users'
const atsUserPath = (id: string) => `${atsUsersPath}/${segment(id)}`

export const atsManagement = {
  users: (number: number, q: string, signal: AbortSignal) => json(search(atsUsersPath, number, q), page(atsUser), { signal }),
  roleOptions: (signal: AbortSignal) => json(atsUsersPath + '/role-options', z.array(option), { signal }),
  createUser: (body: UserInput, csrf: string | undefined) => json(atsUsersPath, atsUser, secured(csrf, 'POST', body)),
  link: (body: { email: string; roleId: string }, csrf: string | undefined) =>
    json(atsUsersPath + '/link', z.undefined(), secured(csrf, 'POST', body)),
  updateUser: (id: string, body: Pick<AdminUser, 'name' | 'email'>, csrf: string | undefined) =>
    json(atsUserPath(id), atsUser, secured(csrf, 'PATCH', body)),
  assign: (id: string, roleId: string, present: boolean, csrf: string | undefined) =>
    json(`${atsUserPath(id)}/roles/${segment(roleId)}`, mutation(atsUser), secured(csrf, present ? 'PUT' : 'DELETE')),
  access: (id: string, enabled: boolean, csrf: string | undefined) =>
    json(atsUserPath(id) + '/access', atsUser, secured(csrf, 'PUT', { enabled })),
}

export const management = {
  users: (number: number, q: string, signal: AbortSignal) => json(search('/api/admin/users', number, q), page(user), { signal }),
  user: (id: string, signal: AbortSignal) => json(userPath(id), user, { signal }),
  createUser: (body: UserInput, csrf: string | undefined) => json('/api/admin/users', mutation(user), secured(csrf, 'POST', body)),
  updateUser: (id: string, body: Pick<AdminUser, 'name' | 'email'>, csrf: string | undefined) =>
    json(userPath(id), mutation(user), secured(csrf, 'PATCH', body)),
  userState: (id: string, action: 'activate' | 'deactivate' | 'delete', csrf: string | undefined) =>
    json(action === 'delete' ? userPath(id) : userPath(id) + '/' + action, mutation(user), secured(csrf, action === 'delete' ? 'DELETE' : 'POST')),
  sessions: (id: string, signal: AbortSignal) => json(userPath(id) + '/sessions', z.array(session), { signal }),
  revoke: (id: string, sessionId: string | undefined, csrf: string | undefined) =>
    json(userPath(id) + (sessionId ? `/sessions/${segment(sessionId)}` : '/revoke-sessions'), z.undefined(),
      secured(csrf, sessionId ? 'DELETE' : 'POST')),
  reset: (id: string, csrf: string | undefined) => json(userPath(id) + '/reset-password', reset, secured(csrf, 'POST')),
  revokeReset: (id: string, csrf: string | undefined) =>
    json(userPath(id) + '/reset-password', z.undefined(), secured(csrf, 'DELETE')),
  redeem: (token: string, password: string) => json('/api/account/reset-password', z.undefined(),
    { method: 'POST', body: JSON.stringify({ token, password }) }, false),
  roleOptions: (signal: AbortSignal, assignedOnly = false) =>
    json('/api/admin/role-options' + (assignedOnly ? '?assignedOnly=true' : ''), z.array(option), { signal }),
  roles: (number: number, q: string, signal: AbortSignal) => json(search('/api/admin/roles', number, q), page(role), { signal }),
  role: (id: string, signal: AbortSignal) => json(`/api/admin/roles/${segment(id)}`, role, { signal }),
  catalog: (signal: AbortSignal) => json('/api/admin/permissions', z.array(z.object({ id: z.string(), description: z.string() })), { signal }),
  saveRole: (id: string | undefined, body: RoleInput, csrf: string | undefined) =>
    json(id ? `/api/admin/roles/${segment(id)}` : '/api/admin/roles', mutation(role), secured(csrf, id ? 'PATCH' : 'POST', body)),
  assign: (id: string, roleId: string, present: boolean, csrf: string | undefined) =>
    json(`${userPath(id)}/roles/${segment(roleId)}`, z.undefined(), secured(csrf, present ? 'PUT' : 'DELETE')),
  audit: (number: number, signal: AbortSignal) => json(search('/api/admin/audit-logs', number), page(audit), { signal }),
  jobs: (signal: AbortSignal) => json('/api/v1/jobs', z.array(job), { signal }),
  saveJob: (id: string | undefined, body: JobInput, csrf: string | undefined) =>
    json(id ? `/api/v1/jobs/${segment(id)}` : '/api/v1/jobs', mutation(job), secured(csrf, id ? 'PATCH' : 'POST', body)),
  jobState: (id: string, action: 'activate' | 'close' | 'delete', csrf: string | undefined) =>
    json(`/api/v1/jobs/${segment(id)}` + (action === 'delete' ? '' : `/${action}`), mutation(job), secured(csrf, action === 'delete' ? 'DELETE' : 'POST')),
  candidate: (id: string, signal: AbortSignal) => json(`/api/v1/candidates/${segment(id)}`, candidate, { signal }),
  correctCandidate: ({ id, ...values }: OperationalCandidate, csrf: string | undefined) =>
    json(`/api/v1/candidates/${segment(id)}`, mutation(candidate), secured(csrf, 'PATCH', values)),
  deleteCandidate: (id: string, csrf: string | undefined) =>
    json(`/api/v1/candidates/${segment(id)}`, z.undefined(), secured(csrf, 'DELETE', { confirm: true })),
  application: (id: string, signal: AbortSignal) => json(`/api/v1/applications/${segment(id)}`, application, { signal }),
  updateApplication: (id: string, body: { status?: string; notes?: string | null }, csrf: string | undefined) =>
    json(`/api/v1/applications/${segment(id)}`, mutation(application), secured(csrf, 'PATCH', body)),
  updateWorkflow: (id: string, body: { status: string; notes: string | null; interview?: InterviewInput }, csrf: string | undefined) =>
    json(`/api/v1/applications/${segment(id)}/workflow`, receipt, secured(csrf, 'PUT', body)),
  interview: (id: string, signal: AbortSignal) => json(`/api/v1/applications/${segment(id)}/interview`, interview, { signal }),
  updateInterview: (id: string, body: { status: 'requested' | 'scheduled' | 'cancelled'; interviewType?: string | null;
    scheduledAt?: string | null; timeZone?: string | null; location?: string | null; meetingLink?: string | null;
    instructions?: string | null }, csrf: string | undefined) =>
    json(`/api/v1/applications/${segment(id)}/interview`, receipt, secured(csrf, 'PUT', body)),
  history: (id: string, signal: AbortSignal) => json(`/api/v1/applications/${segment(id)}/history`, z.array(history), { signal }),
  retry: (id: string, csrf: string | undefined) => json(`/api/v1/ai-tasks/${segment(id)}/retry`,
    z.object({ id: key, status: z.literal('pending') }), secured(csrf, 'POST')),
}
