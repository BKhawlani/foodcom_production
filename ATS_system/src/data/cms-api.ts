import { z } from 'zod'
import { json } from './http-dashboard'

const revision = z.object({
  id: z.string(),
  revisionNumber: z.number().int().nonnegative(),
  source: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  createdBy: z.string().nullable(),
  isDraft: z.boolean(),
  isPublished: z.boolean(),
  createdByName: z.string().nullable().optional(),
  change: z.object({ sectionId: z.string().optional(), locale: z.enum(['ar', 'en', 'tr', 'id']).optional(),
    previousRevisionId: z.string().optional(), restoredFromRevisionId: z.string().optional() }).nullable().optional(),
  deletable: z.boolean().optional(),
  deletionStatus: z.enum(['queued', 'cleaning', 'deleting', 'completed', 'failed']).nullable().optional(),
  deletionJobId: z.string().nullable().optional(),
  hasAvailableRelease: z.boolean().optional(),
})

export const cmsStatusSchema = z.object({
  contentKey: z.string(),
  schemaVersion: z.number().int().positive(),
  lockVersion: z.number().int().nonnegative(),
  draft: revision,
  published: revision,
})

const section = z.object({ id: z.string(), content: z.unknown() })
const mutationResult = z.object({
  changed: z.boolean(),
  status: cmsStatusSchema,
  section: z.record(z.string(), z.unknown()),
  revision: z.object({ id: z.string(), revisionNumber: z.number().int().nonnegative() }).passthrough().optional(),
})

export const cmsSectionsSchema = z.object({
  items: z.array(section),
  lockVersion: z.number().int().nonnegative(),
  draftRevisionId: z.string(),
})

export const cmsSectionSchema = section.extend({
  lockVersion: z.number().int().nonnegative(),
  draftRevisionId: z.string(),
})

const snapshot = z.object({
  schema_version: z.literal(1),
  locales: z.tuple([z.literal('ar'), z.literal('en'), z.literal('tr'), z.literal('id')]),
  sections: z.record(z.string(), z.unknown()),
})
export const cmsRevisionListSchema = z.object({ items: z.array(revision), page: z.number().int().positive(), pageSize: z.number().int().positive(), total: z.number().int().nonnegative() })
export const cmsRevisionDetailSchema = revision.extend({ snapshot })
export const cmsRevisionDeletionSchema = z.object({ id: z.string(), revisionId: z.string(), revisionNumber: z.number().int(),
  status: z.enum(['queued', 'cleaning', 'deleting', 'completed', 'failed']), createdAt: z.iso.datetime({ offset: true }),
  completedAt: z.iso.datetime({ offset: true }).nullable(), errorCode: z.string().nullable(),
  deletedPreviews: z.number().int().nonnegative(), deletedReleases: z.number().int().nonnegative() })
export const cmsRevisionRestoreSchema = z.object({ status: cmsStatusSchema, revision })
export const cmsPreviewSchema = z.object({ id: z.string(), revisionId: z.string(), status: z.enum(['queued', 'exporting', 'building', 'validating', 'ready', 'failed', 'expired']),
  createdAt: z.iso.datetime({ offset: true }), completedAt: z.iso.datetime({ offset: true }).nullable(), expiresAt: z.iso.datetime({ offset: true }).nullable(),
  errorCode: z.string().nullable(), isCurrentDraft: z.boolean(), url: z.string().nullable() })
export const cmsPreviewsSchema = z.object({ items: z.array(cmsPreviewSchema) })
export const cmsPublicationSchema = z.object({ id: z.string(), revisionId: z.string(), releaseId: z.string().nullable(),
  status: z.enum(['queued', 'exporting', 'building', 'validating', 'activating', 'published', 'failed']),
  createdAt: z.iso.datetime({ offset: true }), completedAt: z.iso.datetime({ offset: true }).nullable(),
  activatedAt: z.iso.datetime({ offset: true }).nullable(), errorCode: z.string().nullable(),
  isCurrentDraft: z.boolean(), isPublished: z.boolean(), isCurrentBuild: z.boolean().optional() })
export const cmsPublicationsSchema = z.object({ items: z.array(cmsPublicationSchema),
  lastPublishedAt: z.iso.datetime({ offset: true }).nullable(), publishedRevisionId: z.string().nullable() })
export const cmsRollbackSchema = z.object({ id: z.string(), revisionId: z.string(), status: z.enum(['queued', 'activating', 'completed', 'failed']),
  createdAt: z.iso.datetime({ offset: true }), completedAt: z.iso.datetime({ offset: true }).nullable(), errorCode: z.string().nullable() })
export const cmsReleaseStorageSchema = z.object({ releaseCount: z.number().int().nonnegative(), storageBytes: z.number().int().nonnegative(),
  availableBytes: z.number().int().nonnegative(), retentionLimit: z.number().int().positive(),
  activeRevisionNumber: z.number().int().positive().nullable(), activeReleaseAvailable: z.boolean() })
export type CmsRevision = z.infer<typeof revision>
export type CmsRevisionDetail = z.infer<typeof cmsRevisionDetailSchema>

export const cmsMediaMetadataSchema = z.object({
  id: z.string(), originalFilename: z.string(), category: z.string().nullable(), mimeType: z.string(),
  byteSize: z.number().int().nonnegative(), width: z.number().int().positive().nullable(), height: z.number().int().positive().nullable(),
  sha256: z.string(), status: z.string(), createdAt: z.iso.datetime({ offset: true }).nullable(),
  assetRole: z.enum(['legacy', 'source', 'variant']).optional(),
})
export const cmsMediaVariantSchema = z.object({
  id: z.string(), variantId: z.string(), type: z.string(), profile: z.string(), profileVersion: z.number().int().positive(),
  src: z.string(), mimeType: z.string(), targetWidth: z.number().int().positive(),
  width: z.number().int().positive().nullable(), height: z.number().int().positive().nullable(), byteSize: z.number().int().nonnegative(),
  sha256: z.string(), focalPoint: z.object({ x: z.number(), y: z.number() }).optional(), crop: z.unknown().optional(),
  mobileSourceMediaId: z.string().nullable().optional(),
  variantSetId: z.string().optional(),
})
export const cmsMediaItemSchema = cmsMediaMetadataSchema
const cmsUploadedMediaMetadataSchema = cmsMediaMetadataSchema.extend({
  width: z.number().int().positive(), height: z.number().int().positive(),
})
export const cmsMediaListSchema = z.object({ items: z.array(cmsMediaItemSchema), page: z.number().int(), pageSize: z.number().int(), total: z.number().int() })
export const cmsMediaDetailSchema = cmsMediaMetadataSchema.extend({ sourceMediaId: z.string().nullable().optional(), variants: z.array(cmsMediaVariantSchema) })
export const cmsMediaVariantsSchema = z.object({ items: z.array(cmsMediaVariantSchema) })
export const cmsMediaUsageSchema = z.object({ items: z.array(z.object({
  revisionId: z.string(), revisionNumber: z.number().int(), fieldPath: z.string(), isDraft: z.boolean(), isPublished: z.boolean(),
})) })
export const cmsMediaProfileSchema = z.object({
  id: z.string(), version: z.number().int().positive(), categories: z.array(z.string()), slotId: z.string().nullable(),
  minimumResolution: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }),
  preservesTransparency: z.boolean(), lossless: z.boolean(), automaticCropping: z.boolean(),
  variants: z.array(z.object({ type: z.string(), width: z.number().int().positive(), height: z.number().int().positive().nullable(),
    format: z.string(), quality: z.number(), crop: z.boolean(), upscaling: z.boolean() })),
})
export const cmsMediaProfilesSchema = z.object({ items: z.array(cmsMediaProfileSchema), uploadLimits: z.object({
  maxBytes: z.number().int().positive(), maxPixels: z.number().int().positive(), maxDimension: z.number().int().positive(),
}) })
export const cmsMediaUploadResultSchema = z.object({
  media: cmsUploadedMediaMetadataSchema, profile: z.string(), profileVersion: z.number().int().positive(), deduplicated: z.boolean(),
  warnings: z.array(z.string()), variants: z.array(cmsMediaVariantSchema.omit({ profile: true, profileVersion: true, focalPoint: true, crop: true })),
})

export const cmsContentSchema = cmsStatusSchema.extend({
  draftContent: snapshot,
  publishedContent: snapshot,
})

export type CmsStatus = z.infer<typeof cmsStatusSchema>
export type CmsSections = z.infer<typeof cmsSectionsSchema>
export type CmsSection = z.infer<typeof cmsSectionSchema>
export type CmsContent = z.infer<typeof cmsContentSchema>
export type CmsMutationResult = z.infer<typeof mutationResult>
export type CmsMediaMetadata = z.infer<typeof cmsMediaMetadataSchema>
export type CmsMediaVariant = z.infer<typeof cmsMediaVariantSchema>
export type CmsMediaProfile = z.infer<typeof cmsMediaProfileSchema>
export type CmsMediaProfiles = z.infer<typeof cmsMediaProfilesSchema>
export type CmsMediaDetail = z.infer<typeof cmsMediaDetailSchema>
export type CmsMediaUploadResult = z.infer<typeof cmsMediaUploadResultSchema>
export type CmsImageSettings = {
  focalX: number; focalY: number; crop: { x: number; y: number; width: number; height: number } | null;
  mobileFocalX: number; mobileFocalY: number; mobileCrop: { x: number; y: number; width: number; height: number } | null;
  mobileSourceMediaId?: string | null; baseVariantId?: string;
}

function mediaListUrl(params: { page?: number; pageSize?: number; search?: string; category?: string; profile?: string }) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') query.set(key, String(value))
  return `/api/admin/cms/media${query.size ? `?${query}` : ''}`
}

export const cmsApi = {
  revisions: (page: number, pageSize: number, signal: AbortSignal) => json(`/api/admin/cms/revisions?page=${page}&pageSize=${pageSize}`, cmsRevisionListSchema, { signal, cache: 'no-store' }),
  revision: (revisionId: string, signal: AbortSignal) => json(`/api/admin/cms/revisions/${encodeURIComponent(revisionId)}`, cmsRevisionDetailSchema, { signal, cache: 'no-store' }),
  deleteRevision: (revisionId: string, csrfToken: string) => json(`/api/admin/cms/revisions/${encodeURIComponent(revisionId)}/deletion`, cmsRevisionDeletionSchema, {
    method: 'POST', headers: { 'X-CSRF-Token': csrfToken }, body: JSON.stringify({}),
  }, true),
  revisionDeletion: (jobId: string, signal?: AbortSignal) => json(`/api/admin/cms/revision-deletions/${encodeURIComponent(jobId)}`, cmsRevisionDeletionSchema, { signal, cache: 'no-store' }),
  restoreRevision: (revisionId: string, lockVersion: number, csrfToken: string) => json(`/api/admin/cms/revisions/${encodeURIComponent(revisionId)}/restore`, cmsRevisionRestoreSchema, {
    method: 'POST', headers: { 'X-CSRF-Token': csrfToken }, body: JSON.stringify({ lockVersion }),
  }),
  releaseStorage: (signal?: AbortSignal) => json('/api/admin/cms/release-storage', cmsReleaseStorageSchema, { signal, cache: 'no-store' }),
  content: (signal: AbortSignal) => json('/api/admin/cms/', cmsContentSchema, { signal, cache: 'no-store' }),
  status: (signal: AbortSignal) => json('/api/admin/cms/status', cmsStatusSchema, { signal, cache: 'no-store' }),
  sections: (signal: AbortSignal) => json('/api/admin/cms/sections', cmsSectionsSchema, { signal, cache: 'no-store' }),
  section: (sectionId: string, signal: AbortSignal) =>
    json(`/api/admin/cms/sections/${encodeURIComponent(sectionId)}`, cmsSectionSchema, { signal, cache: 'no-store' }),
  replaceSection: (sectionId: string, lockVersion: number, content: unknown, csrfToken: string) =>
    json(`/api/admin/cms/sections/${encodeURIComponent(sectionId)}`, mutationResult, {
      method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify({ lockVersion, content }),
    }),
  patchSectionLocale: (sectionId: string, locale: string, lockVersion: number, content: unknown, csrfToken: string) =>
    json(`/api/admin/cms/sections/${encodeURIComponent(sectionId)}/locales/${encodeURIComponent(locale)}`, mutationResult, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify({ lockVersion, content }),
    }),
  mediaProfiles: (signal: AbortSignal) => json('/api/admin/cms/media/profiles', cmsMediaProfilesSchema, { signal, cache: 'no-store' }),
  mediaList: (params: { page?: number; pageSize?: number; search?: string; category?: string; profile?: string }, signal: AbortSignal) =>
    json(mediaListUrl(params), cmsMediaListSchema, { signal, cache: 'no-store' }),
  mediaDetail: (mediaId: string, signal: AbortSignal) =>
    json(`/api/admin/cms/media/${encodeURIComponent(mediaId)}`, cmsMediaDetailSchema, { signal, cache: 'no-store' }),
  mediaVariants: (mediaId: string, signal: AbortSignal) =>
    json(`/api/admin/cms/media/${encodeURIComponent(mediaId)}/variants`, cmsMediaVariantsSchema, { signal, cache: 'no-store' }),
  mediaUsage: (mediaId: string, signal: AbortSignal) =>
    json(`/api/admin/cms/media/${encodeURIComponent(mediaId)}/usage`, cmsMediaUsageSchema, { signal, cache: 'no-store' }),
  regenerateMedia: (mediaId: string, profile: string, settings: CmsImageSettings, csrfToken: string) =>
    json(`/api/admin/cms/media/${encodeURIComponent(mediaId)}/variants/regenerate`, cmsMediaUploadResultSchema, {
      method: 'POST', headers: { 'X-CSRF-Token': csrfToken }, body: JSON.stringify({ profile, ...settings }),
    }, true, 90_000),
  uploadMedia: (file: File, category: string, profile: string, csrfToken: string, settings?: CmsImageSettings, mobileFile?: File) => {
    const body = new FormData()
    body.append('file', file)
    body.append('category', category)
    body.append('profile', profile)
    if (settings) {
      body.append('focal_x', String(settings.focalX)); body.append('focal_y', String(settings.focalY))
      body.append('mobile_focal_x', String(settings.mobileFocalX)); body.append('mobile_focal_y', String(settings.mobileFocalY))
      if (settings.crop) body.append('crop', JSON.stringify(settings.crop))
      body.append('mobile_crop', JSON.stringify(settings.mobileCrop))
    }
    if (mobileFile) body.append('mobile_image', mobileFile)
    return json('/api/admin/cms/media', cmsMediaUploadResultSchema, {
      method: 'POST', headers: { 'X-CSRF-Token': csrfToken }, body,
    }, true, 90_000)
  },
  mediaPreviewUrl: (mediaId: string) => `/api/admin/cms/media/${encodeURIComponent(mediaId)}/preview`,
  mediaVariantPreviewUrl: (mediaId: string, variantId: string) =>
    `/api/admin/cms/media/${encodeURIComponent(mediaId)}/variants/${encodeURIComponent(variantId)}/preview`,
  previews: (signal?: AbortSignal) => json('/api/admin/cms/previews', cmsPreviewsSchema, { signal, cache: 'no-store' }),
  createPreview: (revisionId: string, csrfToken: string) => json('/api/admin/cms/previews', cmsPreviewSchema, {
    method: 'POST', headers: { 'X-CSRF-Token': csrfToken }, body: JSON.stringify({ revisionId }),
  }, true),
  retryPreview: (id: string, csrfToken: string) => json(`/api/admin/cms/previews/${encodeURIComponent(id)}/retry`, cmsPreviewSchema, {
    method: 'POST', headers: { 'X-CSRF-Token': csrfToken },
  }, true),
  publications: (signal?: AbortSignal) => json('/api/admin/cms/publications', cmsPublicationsSchema, { signal, cache: 'no-store' }),
  createPublication: (revisionId: string, csrfToken: string) => json('/api/admin/cms/publications', cmsPublicationSchema, {
    method: 'POST', headers: { 'X-CSRF-Token': csrfToken }, body: JSON.stringify({ revisionId }),
  }, true),
  retryPublication: (id: string, csrfToken: string) => json(`/api/admin/cms/publications/${encodeURIComponent(id)}/retry`, cmsPublicationSchema, {
    method: 'POST', headers: { 'X-CSRF-Token': csrfToken },
  }, true),
  createRollback: (revisionId: string, csrfToken: string) => json('/api/admin/cms/publications/rollbacks', cmsRollbackSchema, {
    method: 'POST', headers: { 'X-CSRF-Token': csrfToken }, body: JSON.stringify({ revisionId }),
  }, true),
  rollback: (id: string, signal?: AbortSignal) => json(`/api/admin/cms/publications/rollbacks/${encodeURIComponent(id)}`, cmsRollbackSchema,
    { signal, cache: 'no-store' }),
}
