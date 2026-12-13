import { z } from 'zod'
import { json } from './http-dashboard'
import { secured } from './management-api'

const endpoint = '/api/admin/inquiries'
const instant = z.iso.datetime({ offset: true })
const nullableText = z.string().nullable()
export const inquiryCategories = ['quotation', 'catering', 'partnership', 'feedback', 'general'] as const
export const inquiryStatuses = ['new', 'in_progress', 'resolved', 'closed'] as const
const row = z.object({
  id: z.string(), reference: z.string(), full_name: z.string(), company: nullableText,
  category: z.enum(inquiryCategories), status: z.enum(inquiryStatuses), assigned_to: nullableText,
  assignee: nullableText, read: z.boolean(), created_at: instant,
  archived_at: instant.nullable(), deleted_at: instant.nullable(),
})
const detail = row.extend({
  email: z.string(), phone: z.string(), message: z.string(), language: z.enum(['ar', 'en', 'tr', 'id']),
  source: z.string(), consent_at: instant.nullable(), privacy_notice_version: nullableText, updated_at: instant,
  archived_by: nullableText, deleted_by: nullableText,
})
const note = z.object({ id: z.string(), content: z.string(), author: z.string(), created_at: instant })
const employee = z.object({ id: z.string(), name: z.string(), eligible: z.boolean() })
export const inquiryHistoryActions = [
  'inquiries.received', 'inquiries.status_changed', 'inquiries.assigned', 'inquiries.note_added',
  'inquiries.archived', 'inquiries.unarchived', 'inquiries.deleted', 'inquiries.restored',
  'inquiries.viewed', 'inquiries.read', 'inquiries.unread',
] as const
const historyEvent = z.object({
  id: z.string(), action: z.enum(inquiryHistoryActions), actor: nullableText, created_at: instant,
})
const count = z.int().nonnegative()
const counts = z.object({ total: count, new: count, in_progress: count, resolved: count, closed: count })
const receipt = z.object({ id: z.string() })
const counted = z.object({ count })
const page = <T extends z.ZodType>(schema: T) => z.object({
  items: z.array(schema), total: count, page: z.int().positive(), pageSize: z.int().positive(),
})
const path = (id: string) => `${endpoint}/${encodeURIComponent(id)}`

export type InquiryRow = z.infer<typeof row>
export type InquiryDetail = z.infer<typeof detail>
export type InquiryEmployee = z.infer<typeof employee>
export type InquiryFolder = 'inbox' | 'archive' | 'trash'
export type InquirySort = 'date' | 'reference' | 'sender' | 'company' | 'category' | 'status' | 'assignee' | 'read'

export const inquiriesApi = {
  list: (parameters: URLSearchParams, signal: AbortSignal) => json(`${endpoint}?${parameters}`, page(row), { signal }),
  detail: (id: string, signal: AbortSignal) => json(path(id), detail, { signal }),
  notes: (id: string, number: number, signal: AbortSignal) => json(`${path(id)}/notes?page=${number}`, page(note), { signal }),
  history: (id: string, number: number, signal: AbortSignal) =>
    json(`${path(id)}/history?page=${number}`, page(historyEvent), { signal }),
  assignees: (signal: AbortSignal) => json(`${endpoint}/assignees`, z.array(employee), { signal }),
  stats: (signal: AbortSignal) => json(`${endpoint}/stats`, counts, { signal }),
  unread: (signal: AbortSignal) =>
    json(`${endpoint}/unread-count`, counted.extend({ latestReceivedAt: instant.nullable() }), { signal }),
  status: (id: string, status: InquiryRow['status'], csrf: string | undefined) =>
    json(`${path(id)}/status`, receipt, secured(csrf, 'PATCH', { status })),
  assign: (id: string, assigned_to: string | null, csrf: string | undefined) =>
    json(`${path(id)}/assignment`, receipt, secured(csrf, 'PUT', { assigned_to })),
  read: (id: string, read: boolean, csrf: string | undefined) =>
    json(`${path(id)}/read`, receipt, secured(csrf, 'PUT', { read })),
  note: (id: string, content: string, csrf: string | undefined) =>
    json(`${path(id)}/notes`, receipt, secured(csrf, 'POST', { content })),
  archive: (id: string, archived: boolean, csrf: string | undefined) =>
    json(`${path(id)}/archive`, receipt, secured(csrf, archived ? 'PUT' : 'DELETE')),
  trash: (id: string, csrf: string | undefined) => json(path(id), receipt, secured(csrf, 'DELETE')),
  restore: (id: string, csrf: string | undefined) => json(`${path(id)}/restore`, receipt, secured(csrf, 'POST')),
  purge: (id: string, csrf: string | undefined) => json(`${path(id)}/permanent`, receipt, secured(csrf, 'DELETE')),
  bulkTrash: (ids: string[], csrf: string | undefined) => json(`${endpoint}/bulk-delete`, counted, secured(csrf, 'POST', { ids })),
}
