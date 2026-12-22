import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, Check, Crop, FileImage, ImagePlus, Search, Upload, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Link } from 'react-router-dom'
import { useDemoSession } from '../../app/demo-session'
import { DashboardApiError } from '../../data/http-dashboard'
import { cmsApi, type CmsMediaMetadata, type CmsMediaProfile, type CmsMediaUploadResult, type CmsMediaVariant } from '../../data/cms-api'
import { Button } from '../../shared/ui/controls'
import { EmptyState, ErrorState } from '../../shared/ui/feedback'
import { cmsGroups, cmsSectionForId } from './cms-content'
import type { MessageKey } from '../../shared/i18n'
import './cms-media.css'
import { CmsAdvancedImageEditor } from './cms-image-editor'

const PAGE_SIZE = 18
export type CmsImageReference = {
  desktop?: MediaReference
  mobile?: MediaReference
  alt: unknown
  decorative?: boolean
  object_position?: string | null
  mobile_breakpoint?: string | null
}
type MediaReference = { media_id: string; src: string; width: number; height: number; position?: string | null; sizes?: string | null; srcset: { media_id: string; src: string; width: number }[] }

export function CmsMediaLibrary() {
  const { t, i18n } = useTranslation()
  const { session } = useDemoSession()
  const canPreview = session?.permissions?.includes('cms.media.preview') === true
  const canUpload = session?.permissions?.includes('cms.media.upload') === true
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [profile, setProfile] = useState('')
  const [page, setPage] = useState(1)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [uploadOpen, setUploadOpen] = useState(false)
  const profiles = useQuery({ queryKey: ['cms-media-profiles'], queryFn: ({ signal }) => cmsApi.mediaProfiles(signal), retry: false })
  const listing = useQuery({
    queryKey: ['cms-media', session?.userId, page, search, category, profile],
    queryFn: ({ signal }) => cmsApi.mediaList({ page, pageSize: PAGE_SIZE, search, category, profile }, signal), retry: false,
  })
  const variantSummaries = useQueries({ queries: (listing.data?.items ?? []).map(media => ({
    queryKey: ['cms-media-card-variants', session?.userId, media.id],
    queryFn: ({ signal }: { signal: AbortSignal }) => cmsApi.mediaVariants(media.id, signal), retry: false,
  })) })
  const onUploaded = () => { setPage(1); setUploadOpen(false); void listing.refetch() }
  const pages = Math.max(1, Math.ceil((listing.data?.total ?? 0) / PAGE_SIZE))
  const direction = i18n.dir() === 'rtl' ? 'rtl' : 'ltr'

  if (profiles.error instanceof DashboardApiError && profiles.error.status === 403) return <AccessDeniedMedia />
  if (profiles.isPending || profiles.isFetching) return <p className="cms-page-state" role="status">{t('cmsMediaLoading')}</p>
  if (profiles.isError) return <div className="cms-page"><MediaHeader /><ErrorState title={t('cmsMediaLoadError')} description={t('cmsMediaLoadBody')} onRetry={() => void profiles.refetch()} /></div>
  return <div className="cms-page cms-media-page" dir={direction}>
    <MediaHeader />
    <section className="cms-media-toolbar" aria-label={t('cmsMediaFilters')}>
      <label className="cms-media-search"><span>{t('cmsMediaSearch')}</span><span className="cms-media-search-control"><Search aria-hidden="true" />
        <input type="search" value={search} onChange={event => { setSearch(event.currentTarget.value); setPage(1) }} placeholder={t('cmsMediaSearchHint')} /></span></label>
      <label><span>{t('cmsMediaCategory')}</span><select value={category} onChange={event => { setCategory(event.currentTarget.value); setPage(1); setProfile('') }}>
        <option value="">{t('cmsMediaAllCategories')}</option>{uniqueCategories(profiles.data.items).map(item => <option key={item} value={item}>{categoryName(item, t)}</option>)}
      </select></label>
      <label><span>{t('cmsMediaProfile')}</span><select value={profile} onChange={event => { setProfile(event.currentTarget.value); setPage(1) }}>
        <option value="">{t('cmsMediaAllProfiles')}</option>{profiles.data.items.filter(item => !category || item.categories.includes(category)).map(item =>
          <option key={item.id} value={item.id}>{humanize(item.id)} · v{item.version}</option>)}
      </select></label>
      {canUpload && <Button variant="primary" onClick={() => setUploadOpen(true)}><Upload aria-hidden="true" />{t('cmsMediaUploadImage')}</Button>}
    </section>
    {listing.error instanceof DashboardApiError && listing.error.status === 403 ? <AccessDeniedMedia />
      : listing.isPending || listing.isFetching ? <p className="cms-page-state" role="status">{t('cmsMediaLoading')}</p>
        : listing.isError ? <ErrorState title={t('cmsMediaLoadError')} description={t('cmsMediaLoadBody')} onRetry={() => void listing.refetch()} />
          : listing.data.items.length === 0 ? <EmptyState headingLevel={2} title={t('cmsMediaEmpty')} description={t('cmsMediaEmptyBody')} />
            : <>
              <p className="cms-media-count">{t('cmsMediaResultCount', { count: listing.data.total })}</p>
              <div className="cms-media-grid">{listing.data.items.map((item, index) => <MediaCard key={item.id} media={item} canPreview={canPreview}
                variants={variantSummaries[index]?.data?.items ?? []} onClick={() => setSelectedId(item.id)} />)}</div>
              <nav className="cms-media-pagination" aria-label={t('cmsMediaPagination')}>
                <Button disabled={page <= 1} onClick={() => setPage(current => Math.max(1, current - 1))}>{t('adminPrevious')}</Button>
                <span>{t('adminPageOf', { page, total: pages })}</span>
                <Button disabled={page >= pages} onClick={() => setPage(current => Math.min(pages, current + 1))}>{t('adminNext')}</Button>
              </nav>
            </>}
    {selectedId && <MediaDetailsDialog mediaId={selectedId} canPreview={canPreview} onClose={() => setSelectedId(null)} />}
    {uploadOpen && <CmsMediaUploadDialog profiles={profiles.data.items} limits={profiles.data.uploadLimits} onClose={() => setUploadOpen(false)} onUploaded={onUploaded} />}
  </div>
}

export function CmsMediaImageSlot({
  sectionId, slotId, title, value, canSelect, canPreview, canUpload, onSelect,
}: {
  sectionId: string; slotId: string; title: string; value: CmsImageReference; canSelect: boolean; canPreview: boolean;
  canUpload: boolean; onSelect: (image: CmsImageReference) => void
}) {
  const { t } = useTranslation()
  const profiles = useQuery({ queryKey: ['cms-media-profiles'], queryFn: ({ signal }) => cmsApi.mediaProfiles(signal), retry: false, enabled: canSelect || canUpload })
  const [pickerOpen, setPickerOpen] = useState(false)
  const [advancedSource, setAdvancedSource] = useState<CmsMediaMetadata | null>(null)
  const [advancedError, setAdvancedError] = useState(false)
  const [advancedLoading, setAdvancedLoading] = useState(false)
  const { session } = useDemoSession()
  const profile = profiles.data?.items.find(item => item.slotId === slotId)
    ?? profiles.data?.items.find(item => item.categories.includes(sectionId) && !item.slotId)
  const currentId = value.desktop?.media_id ?? value.mobile?.media_id
  return <div className="cms-editor-media-slot" data-media-id={currentId ?? ''}>
    <div className="cms-editor-media-preview">
      {canPreview && currentId ? <img src={cmsApi.mediaPreviewUrl(currentId)} alt="" loading="lazy" onError={event => { event.currentTarget.hidden = true }} />
        : <span className="cms-media-placeholder"><FileImage aria-hidden="true" />{t(canPreview ? 'cmsMediaNoPreview' : 'cmsMediaPreviewRestricted')}</span>}
    </div>
    <div className="cms-editor-media-slot-info"><strong>{title}</strong>
      <small>{profile ? `${humanize(profile.id)} · v${profile.version}` : categoryName(sectionId, t)}</small>
      <small>{currentId ? `${value.desktop?.width ?? value.mobile?.width} × ${value.desktop?.height ?? value.mobile?.height}` : t('cmsMediaNoAssignedImage')}</small>
    </div>
    <div className="cms-editor-media-actions">
      {(canSelect || canUpload) && <Button onClick={() => setPickerOpen(true)}><ImagePlus aria-hidden="true" />{t('cmsMediaReplaceImage')}</Button>}
      {canSelect && canPreview && currentId && profile && session?.permissions?.includes('cms.media.variants.generate') && <Button disabled={advancedLoading} onClick={() => {
        setAdvancedLoading(true); setAdvancedError(false)
        void cmsApi.mediaDetail(currentId, AbortSignal.timeout(15_000)).then(async detail => {
          setAdvancedSource(detail.sourceMediaId ? await cmsApi.mediaDetail(detail.sourceMediaId, AbortSignal.timeout(15_000)) : detail)
        }).catch(() => setAdvancedError(true)).finally(() => setAdvancedLoading(false))
      }}><Crop aria-hidden="true" />{t('cmsAdvancedTitle')}</Button>}
    </div>
    {advancedError && <p role="alert">{t('cmsAdvancedLoadFailed')}</p>}
    {advancedSource && profile && profiles.data && <CmsAdvancedImageEditor media={advancedSource} profile={profile} limits={profiles.data.uploadLimits}
      initialVariantId={advancedSource.id !== currentId ? currentId : undefined} onClose={() => setAdvancedSource(null)} onConfirm={result => {
        const image = canonicalImage(result.variants.map(item => ({ ...item, profile: result.profile, profileVersion: result.profileVersion })), profile.id, value)
        if (image) onSelect(image)
        setAdvancedSource(null)
      }} />}
    {pickerOpen && <CmsMediaPickerDialog sectionId={sectionId} current={value} profile={profile} limits={profiles.data?.uploadLimits} canPreview={canPreview} canUpload={canUpload}
      onClose={() => setPickerOpen(false)} onSelect={image => { onSelect(image); setPickerOpen(false) }} />}
  </div>
}

export function MediaCard({ media, canPreview, onClick, variants = [] }: { media: CmsMediaMetadata; canPreview: boolean; onClick: () => void; variants?: CmsMediaVariant[] }) {
  const { t, i18n } = useTranslation()
  return <button type="button" className="cms-media-card" onClick={onClick}>
    <span className="cms-media-card-image">{canPreview ? <AuthenticatedPreview src={cmsApi.mediaPreviewUrl(media.id)} alt="" className="" />
      : <span className="cms-media-preview-restricted"><FileImage aria-hidden="true" /><small>{t('cmsMediaPreviewRestricted')}</small></span>}</span>
    <span className="cms-media-card-name" title={media.originalFilename}>{media.originalFilename}</span>
    <span className="cms-media-card-category">{categoryName(media.category, t)}</span>
    <span className="cms-media-card-meta">{dimensions(media.width, media.height, t)} · {formatBytes(media.byteSize, i18n.language)}</span>
    <span className="cms-media-card-meta">{[...new Set(variants.map(item => `${humanize(item.profile)} · ${humanize(item.type)}`))].join(', ') || t('cmsMediaNoVariants')}</span>
    <span className="cms-media-card-meta">{formatDateTime(media.createdAt, i18n.language)}</span>
  </button>
}

function AuthenticatedPreview({ src, alt, className }: { src: string; alt: string; className: string }) {
  const { t } = useTranslation()
  const [unavailable, setUnavailable] = useState(false)
  useEffect(() => setUnavailable(false), [src])
  return unavailable
    ? <span className={`cms-media-preview-restricted ${className}`} role="img" aria-label={t('cmsMediaNoPreview')}><FileImage aria-hidden="true" /><small>{t('cmsMediaNoPreview')}</small></span>
    : <img className={className || undefined} src={src} alt={alt} loading="lazy" onError={() => setUnavailable(true)} />
}

function MediaHeader() {
  const { t, i18n } = useTranslation()
  const Back = i18n.dir() === 'rtl' ? ArrowRight : ArrowLeft
  return <header className="cms-page-header"><Link className="cms-back-link" to="/content"><Back aria-hidden="true" />{t('cmsBackToOverview')}</Link>
    <div className="page-intro"><h1>{t('cmsMediaLibrary')}</h1><p>{t('cmsMediaLibraryBody')}</p></div>
  </header>
}

function MediaDetailsDialog({ mediaId, canPreview, onClose }: { mediaId: string; canPreview: boolean; onClose: () => void }) {
  const { t } = useTranslation()
  const { session } = useDemoSession()
  const detail = useQuery({ queryKey: ['cms-media-detail', session?.userId, mediaId], queryFn: ({ signal }) => cmsApi.mediaDetail(mediaId, signal), retry: false })
  const variants = useQuery({ queryKey: ['cms-media-variants', session?.userId, mediaId], queryFn: ({ signal }) => cmsApi.mediaVariants(mediaId, signal), retry: false })
  const usageAssets = [mediaId, ...(detail.data?.variants.map(variant => variant.id) ?? [])]
  const variantUsages = useQueries({ queries: usageAssets.map(assetId => ({
    queryKey: ['cms-media-usage', session?.userId, assetId], queryFn: ({ signal }: { signal: AbortSignal }) => cmsApi.mediaUsage(assetId, signal), retry: false,
  })) })
  const [previewVariant, setPreviewVariant] = useState<CmsMediaVariant | null>(null)
  const profileSummaries = useMemo(() => [...new Map((detail.data?.variants ?? []).map(variant => [variant.profile, variant.profileVersion])).entries()], [detail.data])
  return <Dialog title={t('cmsMediaDetails')} onClose={onClose} className="cms-media-detail-dialog">
    {detail.isPending ? <p role="status">{t('cmsMediaLoading')}</p> : detail.isError ? <ErrorState title={t('cmsMediaLoadError')} description={t('cmsMediaLoadBody')} onRetry={() => void detail.refetch()} />
      : <>
        {canPreview && <AuthenticatedPreview className="cms-media-detail-preview" src={cmsApi.mediaPreviewUrl(mediaId)} alt={t('cmsMediaPreviewAlt', { name: detail.data.originalFilename })} />}
        <dl className="cms-media-details-grid">
          <Detail label={t('cmsMediaFilename')} value={detail.data.originalFilename} />
          <Detail label={t('cmsMediaCategory')} value={categoryName(detail.data.category, t)} />
          <Detail label={t('cmsMediaSourceDimensions')} value={dimensions(detail.data.width, detail.data.height, t)} />
          <Detail label={t('cmsMediaOriginalSize')} value={formatBytes(detail.data.byteSize, i18nLocale())} />
          <Detail label={t('cmsMediaUploaded')} value={formatDateTime(detail.data.createdAt, i18nLocale())} />
          <Detail label={t('cmsMediaProfiles')} value={profileSummaries.map(([name, version]) => `${humanize(String(name))} · v${version}`).join(', ') || t('cmsMediaNoVariants')} />
        </dl>
        {variants.isError ? <ErrorState title={t('cmsMediaVariantsError')} description={t('cmsMediaLoadBody')} onRetry={() => void variants.refetch()} />
          : variants.isPending ? <p role="status">{t('cmsMediaVariantsLoading')}</p> : <section className="cms-media-variants"><h3>{t('cmsMediaVariants')}</h3>
            {variants.data.items.length === 0 ? <p>{t('cmsMediaNoVariants')}</p> : variants.data.items.map(variant => <div className="cms-media-variant" key={variant.variantId}>
              <div><strong>{humanize(variant.type)}</strong><span>{humanize(variant.profile)} · v{variant.profileVersion}</span>
                <small>{dimensions(variant.width, variant.height, t)} · {formatBytes(variant.byteSize, i18nLocale())} · {variant.mimeType}</small>
              {reductionPercent(detail.data.byteSize, variant.byteSize) !== null && <small>{t('cmsMediaSmallerBy', { percent: reductionPercent(detail.data.byteSize, variant.byteSize) ?? 0 })}</small>}</div>
              {canPreview && <Button onClick={() => setPreviewVariant(variant)}>{t('cmsMediaPreviewVariant')}</Button>}
            </div>)}
          </section>}
        <section className="cms-media-usage"><h3>{t('cmsMediaUsage')}</h3>
          {variantUsages.some(query => query.isPending) ? <p role="status">{t('cmsMediaUsageLoading')}</p> : variantUsages.some(query => query.isError) ? <ErrorState title={t('cmsMediaUsageError')} description={t('cmsMediaLoadBody')} onRetry={() => { void Promise.all(variantUsages.map(query => query.refetch())) }} />
            : [...new Map(variantUsages.flatMap(query => query.data?.items ?? []).map(item => [`${item.revisionId}-${item.fieldPath}`, item])).values()].length === 0 ? <p>{t('cmsMediaNoUsage')}</p> : <ul>{[...new Map(variantUsages.flatMap(query => query.data?.items ?? []).map(item => [`${item.revisionId}-${item.fieldPath}`, item])).values()].map(item => <li key={`${item.revisionId}-${item.fieldPath}`}>
              <code>{item.fieldPath}</code><span>{t(item.isPublished ? 'cmsMediaUsedPublished' : item.isDraft ? 'cmsMediaUsedDraft' : 'cmsMediaUsedRevision', { number: item.revisionNumber })}</span>
            </li>)}</ul>}
        </section>
      </>}
    {canPreview && previewVariant && createPortal(<VariantPreviewDialog key={previewVariant.variantId} mediaId={mediaId} variant={previewVariant} onClose={() => setPreviewVariant(null)} />, document.body)}
  </Dialog>
}

export function VariantPreviewDialog({ mediaId, variant, onClose }: { mediaId: string; variant: CmsMediaVariant; onClose: () => void }) {
  const { t, i18n } = useTranslation()
  const [attempt, setAttempt] = useState(0)
  const [source, setSource] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let objectUrl: string | undefined
    setSource(null); setLoading(true); setFailed(false)
    void fetch(cmsApi.mediaVariantPreviewUrl(mediaId, variant.id), {
      credentials: 'same-origin', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
    }).then(async response => {
      if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw new Error('Preview unavailable')
      const blob = await response.blob()
      if (controller.signal.aborted) return
      objectUrl = URL.createObjectURL(blob)
      setSource(objectUrl)
    }).catch(() => { if (!controller.signal.aborted) { setFailed(true); setLoading(false) } })
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [mediaId, variant.id, attempt])
  return <Dialog title={`${t('cmsMediaPreviewVariant')} · ${humanize(variant.type)}`} onClose={onClose} className="cms-media-variant-dialog">
    <div dir={i18n.dir()}>
      <p className="cms-media-variant-metadata">{dimensions(variant.width, variant.height, t)} · {formatBytes(variant.byteSize, i18n.language)} · {variant.mimeType}</p>
      {loading && <p role="status">{t('cmsMediaLoading')}</p>}
      {failed && <ErrorState title={t('cmsMediaNoPreview')} description={t('cmsMediaLoadBody')} onRetry={() => setAttempt(value => value + 1)} />}
      {source && !failed && <img className="cms-media-variant-full-image" src={source} alt={`${humanize(variant.type)} — ${t('cmsMediaPreviewVariant')}`} onLoad={() => setLoading(false)} onError={() => { setFailed(true); setLoading(false) }} />}
    </div>
  </Dialog>
}

function CmsMediaPickerDialog({ sectionId, current, profile, limits, canPreview, canUpload, onClose, onSelect }: {
  sectionId: string; profile: CmsMediaProfile | undefined; limits?: { maxBytes: number; maxPixels: number; maxDimension: number };
  canPreview: boolean; canUpload: boolean; onClose: () => void; onSelect: (image: CmsImageReference) => void
  current: CmsImageReference
}) {
  const { t } = useTranslation()
  const { session } = useDemoSession()
  const [search, setSearch] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [pickerError, setPickerError] = useState<string | null>(null)
  const [page, setPage] = useState(1)
  const [processing, setProcessing] = useState(false)
  const [prepared, setPrepared] = useState<CmsMediaVariant[] | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const canGenerate = session?.permissions?.includes('cms.media.variants.generate') === true
  const listing = useQuery({
    queryKey: ['cms-media-picker', session?.userId, sectionId, profile?.id, search, page],
    queryFn: ({ signal }) => cmsApi.mediaList({ page, pageSize: 24, search }, signal),
    retry: false, enabled: Boolean(profile),
  })
  const detail = useQuery({ queryKey: ['cms-media-picker-detail', session?.userId, selected],
    queryFn: ({ signal }) => cmsApi.mediaDetail(selected!, signal), enabled: Boolean(selected), retry: false })
  const compatible = prepared ?? (detail.data?.category === sectionId ? detail.data.variants.filter(item => item.profileVersion === profile?.version) : [])
  async function processExisting() {
    if (!selected || !detail.data || !profile || !canUpload || !canPreview || !session?.csrfToken || processing) return
    setProcessing(true); setPickerError(null)
    try {
      const response = await fetch(cmsApi.mediaPreviewUrl(selected), { credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(30_000) })
      if (!response.ok) throw new DashboardApiError(response.status, 'CMS_MEDIA_UNAVAILABLE')
      const blob = await response.blob()
      const signature = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
      const mime = signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff ? 'image/jpeg'
        : signature[0] === 0x89 && String.fromCharCode(...signature.slice(1, 4)) === 'PNG' ? 'image/png'
          : String.fromCharCode(...signature.slice(0, 4)) === 'RIFF' && String.fromCharCode(...signature.slice(8, 12)) === 'WEBP' ? 'image/webp' : null
      if (!mime) { setPickerError(t('cmsMediaUnsupportedFormat')); return }
      const image = await createImageBitmap(blob)
      const sufficient = image.width >= profile.minimumResolution.width && image.height >= profile.minimumResolution.height
      image.close()
      if (!sufficient) { setPickerError(t('cmsMediaResolutionRequired')); return }
      const result = await cmsApi.uploadMedia(new File([blob], detail.data.originalFilename, { type: mime }), sectionId, profile.id, session.csrfToken)
      setPrepared(result.variants.map(item => ({ ...item, profile: result.profile, profileVersion: result.profileVersion })))
    } catch { setPickerError(t('cmsMediaProcessingFailed')) }
    finally { setProcessing(false) }
  }
  function choose(variants: readonly CmsMediaVariant[]) {
    if (!profile) return
    const image = canonicalImage(variants, profile.id, current)
    if (!image) { setPickerError(t('cmsMediaIncompatibleVariants')); return }
    onSelect(image)
  }
  return <Dialog title={t('cmsMediaChooseImage')} onClose={onClose} className="cms-media-picker-dialog">
    <div className="cms-media-picker-toolbar"><p>{profile ? `${humanize(profile.id)} · v${profile.version}` : t('cmsMediaMissingProfile')}</p>
      <label className="cms-media-search"><span>{t('cmsMediaSearch')}</span><span className="cms-media-search-control"><Search aria-hidden="true" />
        <input type="search" value={search} onChange={event => { setSearch(event.currentTarget.value); setPage(1) }} /></span></label>
      {canUpload && profile && <Button onClick={() => setUploadOpen(true)}><Upload aria-hidden="true" />{t('cmsMediaUploadForSlot')}</Button>}
    </div>
    {!profile ? <EmptyState title={t('cmsMediaMissingProfile')} description={t('cmsMediaSlotProfileMissing')} />
      : listing.isPending ? <p role="status">{t('cmsMediaLoading')}</p>
        : listing.isError ? <ErrorState title={t('cmsMediaLoadError')} description={t('cmsMediaLoadBody')} onRetry={() => void listing.refetch()} />
          : listing.data.items.length === 0 ? <EmptyState title={t('cmsMediaEmpty')} description={t('cmsMediaEmptyBody')} />
            : <><div className="cms-media-grid cms-media-picker-grid">{listing.data.items.map(media => <MediaCard key={media.id} media={media} canPreview={canPreview} onClick={() => { setSelected(media.id); setPrepared(null); setPickerError(null) }} />)}</div>
              <nav className="cms-media-pagination"><Button disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('adminPrevious')}</Button><span>{t('adminPageOf', { page, total: Math.ceil(listing.data.total / 24) })}</span><Button disabled={page * 24 >= listing.data.total} onClick={() => setPage(page + 1)}>{t('adminNext')}</Button></nav></>}
    {selected && <section className="cms-media-selection" aria-live="polite">
      {detail.isPending ? <p role="status">{t('cmsMediaLoading')}</p> : detail.isError ? <ErrorState title={t('cmsMediaLoadError')} description={t('cmsMediaLoadBody')} onRetry={() => void detail.refetch()} />
        : <><p>{t('cmsMediaSelected', { name: detail.data.originalFilename })}</p>
          {canGenerate && canPreview && (canUpload || detail.data.assetRole === 'source') && limits && profile && <Button onClick={() => setAdvancedOpen(true)}>{t('cmsAdvancedTitle')}</Button>}
          {profile && canonicalImage(compatible, profile.id) ? <Button variant="primary" onClick={() => choose(compatible)}><Check aria-hidden="true" />{t('cmsMediaUseImage')}</Button>
            : <><p>{t('cmsMediaNeedsProcessing')}</p>{canUpload && canPreview && <Button variant="primary" disabled={processing} onClick={() => void processExisting()}>{t(processing ? 'cmsMediaProcessing' : 'cmsMediaProcessExisting')}</Button>}</> }</>}
    </section>}
    {pickerError && <p role="alert">{pickerError}</p>}
    {advancedOpen && detail.data && profile && limits && <CmsAdvancedImageEditor media={detail.data} profile={profile} limits={limits} onClose={() => setAdvancedOpen(false)} onConfirm={result => {
      setPrepared(result.variants.map(item => ({ ...item, profile: result.profile, profileVersion: result.profileVersion }))); setAdvancedOpen(false)
    }} />}
    {uploadOpen && profile && <CmsMediaUploadDialog profiles={[profile]} limits={limits} fixedCategory={sectionId} fixedProfile={profile.id}
      onClose={() => setUploadOpen(false)} onUploaded={result => { choose(result.variants.map(item => ({ ...item, profile: result.profile, profileVersion: result.profileVersion }))); setUploadOpen(false) }} />}
  </Dialog>
}

function CmsMediaUploadDialog({ profiles, limits: providedLimits, fixedCategory, fixedProfile, onClose, onUploaded }: {
  profiles: CmsMediaProfile[]; limits?: { maxBytes: number; maxPixels: number; maxDimension: number };
  fixedCategory?: string; fixedProfile?: string; onClose: () => void; onUploaded: (result: CmsMediaUploadResult) => void
}) {
  const { t } = useTranslation()
  const { session } = useDemoSession()
  const queryClient = useQueryClient()
  const [file, setFile] = useState<File | null>(null)
  const [category, setCategory] = useState(fixedCategory ?? profiles[0]?.categories[0] ?? '')
  const [profileId, setProfileId] = useState(fixedProfile ?? profiles.find(item => item.categories.includes(category))?.id ?? '')
  const limits = providedLimits
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<CmsMediaUploadResult | null>(null)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const profileChoices = profiles.filter(item => item.categories.includes(category))
  const previewUrl = useMemo(() => file ? URL.createObjectURL(file) : null, [file])
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl) }, [previewUrl])
  const profile = profiles.find(item => item.id === profileId)
  const maxBytes = limits?.maxBytes
  function acceptFile(candidate?: File) {
    if (!candidate) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(candidate.type)) { setError(t('cmsMediaUnsupportedFormat')); return }
    if (maxBytes && candidate.size > maxBytes) { setError(t('cmsMediaFileTooLarge', { size: formatBytes(maxBytes, i18nLocale()) })); return }
    setFile(candidate); setError(null); setResult(null)
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!file || !profileId || !category || busy || !session?.csrfToken || !session.permissions?.includes('cms.media.upload')) return
    setBusy(true); setError(null)
    try {
      if (fixedProfile && profile) {
        const decoded = await createImageBitmap(file)
        const sufficient = decoded.width >= profile.minimumResolution.width && decoded.height >= profile.minimumResolution.height
        decoded.close()
        if (!sufficient) { setError(t('cmsMediaResolutionRequired')); return }
      }
      const uploaded = await cmsApi.uploadMedia(file, category, profileId, session.csrfToken)
      setResult(uploaded)
      await queryClient.invalidateQueries({ queryKey: ['cms-media'] })
    } catch (cause) {
      setError(cause instanceof DashboardApiError ? t(mediaErrorKey(cause.code)) : t('cmsMediaUploadFailed'))
    } finally { setBusy(false) }
  }
  return <Dialog title={t('cmsMediaUploadTitle')} onClose={onClose} className="cms-media-upload-dialog">
    <form className="cms-media-upload-form" onSubmit={event => void submit(event)}>
      <div className="cms-media-upload-body">
      <div className={`cms-media-dropzone${dragging ? ' is-dragging' : ''}`} onDragOver={event => { event.preventDefault(); setDragging(true) }}
        onDragLeave={() => setDragging(false)} onDrop={event => { event.preventDefault(); setDragging(false); acceptFile(event.dataTransfer.files[0]) }}>
        <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp" aria-label={t('cmsMediaChooseFile')} onChange={event => acceptFile(event.currentTarget.files?.[0])} />
        {previewUrl ? <img src={previewUrl} alt={t('cmsMediaLocalPreview')} /> : <ImagePlus aria-hidden="true" />}
        <p>{t('cmsMediaDropPrompt')}</p><Button type="button" onClick={() => fileInput.current?.click()}>{t('cmsMediaChooseFile')}</Button>
        <small>{t('cmsMediaAcceptedTypes')}{maxBytes ? ` · ${t('cmsMediaMaximumSize', { size: formatBytes(maxBytes, i18nLocale()) })}` : ''}</small>
      </div>
      {file && <p className="cms-media-selected-file">{file.name} · {formatBytes(file.size, i18nLocale())}</p>}
      {!fixedCategory && <label><span>{t('cmsMediaCategory')}</span><select value={category} onChange={event => {
        const next = event.currentTarget.value; setCategory(next); setProfileId(profiles.find(item => item.categories.includes(next))?.id ?? '')
      }}>{uniqueCategories(profiles).map(item => <option key={item} value={item}>{categoryName(item, t)}</option>)}</select></label>}
      {!fixedProfile && <label><span>{t('cmsMediaProfile')}</span><select value={profileId} onChange={event => setProfileId(event.currentTarget.value)}>
        {profileChoices.map(item => <option key={item.id} value={item.id}>{humanize(item.id)} · v{item.version}</option>)}
      </select></label>}
      {profile && <div className="cms-media-profile-summary"><strong>{humanize(profile.id)} · v{profile.version}</strong>
        <span>{t('cmsMediaMinimumResolution', { width: profile.minimumResolution.width, height: profile.minimumResolution.height })}</span>
        <span>{t('cmsMediaProfileVariants', { count: profile.variants.length })}</span>
        {profile.preservesTransparency && <span>{t('cmsMediaTransparencyPreserved')}</span>}
      </div>}
      {limits && <p className="cms-media-limit-note">{t('cmsMediaUploadLimits', { size: formatBytes(limits.maxBytes, i18nLocale()), pixels: formatNumber(limits.maxPixels, i18nLocale()), dimension: limits.maxDimension })}</p>}
      {error && <p role="alert" className="cms-media-error">{error}</p>}
      {result && <section className="cms-media-upload-result" aria-live="polite"><h3>{t(result.deduplicated ? 'cmsMediaUploadReused' : 'cmsMediaUploadDone')}</h3>
        {session?.permissions?.includes('cms.media.variants.generate') && session?.permissions?.includes('cms.media.preview') && profile && limits && <Button type="button" onClick={() => setAdvancedOpen(true)}>{t('cmsAdvancedTitle')}</Button>}
        <p>{t('cmsMediaGeneratedVariants', { count: result.variants.length })}</p>
        {result.warnings.map(warning => <p className="cms-media-warning" key={warning}>{t('cmsMediaWarning', { warning: humanize(warning) })}</p>)}
        <ul>{result.variants.map(variant => <li key={variant.variantId}>{humanize(variant.type)} · {variant.width} × {variant.height} · {formatBytes(variant.byteSize, i18nLocale())}</li>)}</ul>
      </section>}
      </div>
      <div className="cms-media-dialog-actions"><Button type="button" disabled={busy} onClick={onClose}>{t('cancel')}</Button>
        {result && fixedProfile ? <Button variant="primary" type="button" onClick={() => onUploaded(result)}>{t('cmsMediaUseImage')}</Button>
          : <Button variant="primary" type="submit" loading={busy} disabled={!file || !category || !profileId || busy}>{t(busy ? 'cmsMediaProcessing' : 'cmsMediaUploadTitle')}</Button>}
      </div>
    </form>
    {advancedOpen && result && profile && limits && <CmsAdvancedImageEditor media={result.media} profile={profile} limits={limits} onClose={() => setAdvancedOpen(false)} onConfirm={next => { setResult(next); setAdvancedOpen(false) }} />}
  </Dialog>
}

export function canonicalImage(variants: readonly CmsMediaVariant[], profileId: string, current?: CmsImageReference): CmsImageReference | null {
  const selectedSet = variants.find(item => item.profile === profileId)?.variantSetId
  const matching = variants.filter(item => item.profile === profileId && item.variantSetId === selectedSet)
  const desktop = makeReference(matching.filter(item => item.type === 'desktop' || item.type === 'tablet'))
  const mobile = makeReference(matching.filter(item => item.type === 'mobile'))
  if (!desktop && !mobile) return null
  return { desktop: desktop ? { ...current?.desktop, ...desktop } : undefined, mobile: mobile ? { ...current?.mobile, ...mobile } : undefined, alt: current?.alt ?? { values: { ar: '' } },
    decorative: current?.decorative ?? false, object_position: current?.object_position ?? null,
    mobile_breakpoint: current?.mobile_breakpoint ?? null }
}

function makeReference(variants: readonly CmsMediaVariant[]): MediaReference | null {
  const sorted = variants.filter((item): item is CmsMediaVariant & { width: number; height: number } =>
    item.width !== null && item.height !== null).sort((a, b) => a.width - b.width || a.targetWidth - b.targetWidth)
  if (!sorted.length) return null
  const primary = sorted.at(-1)!
  return { media_id: primary.id, src: primary.src, width: primary.width, height: primary.height,
    srcset: sorted.map(item => ({ media_id: item.id, src: item.src, width: item.width })) }
}

export function AccessDeniedMedia() {
  const { t } = useTranslation()
  return <div className="cms-page"><MediaHeader /><ErrorState title={t('accessDenied')} description={t('accessDeniedBody')} /></div>
}

export function Dialog({ title, className = '', onClose, children }: { title: string; className?: string; onClose: () => void; children: React.ReactNode }) {
  const { t } = useTranslation()
  const titleId = useId()
  const dialog = useRef<HTMLDivElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)
  const closeHandler = useRef(onClose)
  closeHandler.current = onClose
  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const background = [...document.body.children].filter((element): element is HTMLElement =>
      element instanceof HTMLElement && !element.contains(dialog.current) && element.tagName !== 'SCRIPT')
      .map(element => ({ element, inert: element.inert }))
    background.forEach(({ element }) => { element.inert = true })
    previousFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    close.current?.focus()
    const escape = (event: globalThis.KeyboardEvent) => {
      const dialogs = document.querySelectorAll('[role="dialog"]')
      if (event.key === 'Escape' && dialogs.item(dialogs.length - 1) === dialog.current) closeHandler.current()
    }
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('keydown', escape); document.body.style.overflow = previousOverflow; background.forEach(({ element, inert }) => { element.inert = inert }); previousFocus.current?.focus() }
  }, [])
  function trapFocus(event: React.KeyboardEvent) {
    const dialogs = document.querySelectorAll('[role="dialog"]')
    if (event.key !== 'Tab' || !dialog.current || dialogs.item(dialogs.length - 1) !== dialog.current) return
    const focusable = [...dialog.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href]')]
    if (!focusable.length) return
    const first = focusable[0]!; const last = focusable.at(-1)!
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
  }
  return createPortal(<div className="cms-media-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div ref={dialog} className={`cms-media-dialog ${className}`} role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={trapFocus}>
      <header><h2 id={titleId}>{title}</h2><Button ref={close} variant="ghost" iconOnly aria-label={t('close')} onClick={onClose}><X aria-hidden="true" /></Button></header>
      <div className="cms-media-dialog-content">{children}</div>
    </div>
  </div>, document.body)
}

function Detail({ label, value }: { label: string; value: string }) { return <div><dt>{label}</dt><dd>{value}</dd></div> }
function uniqueCategories(profiles: CmsMediaProfile[]) { return [...new Set(profiles.flatMap(profile => profile.categories))].sort() }
function categoryName(category: string | null, t: TFunction) {
  if (!category) return t('cmsMediaUncategorized')
  const section = cmsSectionForId(category)
  if (section) return t(section.label)
  const group = cmsGroups.find(item => item.id === category)
  return group ? t(group.label) : humanize(category)
}
function humanize(value: string) { return value.replaceAll('_', ' ').replaceAll('-', ' ').replace(/\b\w/g, letter => letter.toUpperCase()) }
function formatBytes(bytes: number, locale: string) {
  const language = locale === 'ar' ? 'ar-YE' : 'en-GB'
  const [unit, divisor] = bytes >= 1_000_000_000 ? ['gigabyte', 1_000_000_000]
    : bytes >= 1_000_000 ? ['megabyte', 1_000_000] : bytes >= 1_000 ? ['kilobyte', 1_000] : ['byte', 1]
  return new Intl.NumberFormat(language, { style: 'unit', unit: unit as 'gigabyte' | 'megabyte' | 'kilobyte' | 'byte',
    unitDisplay: 'short', maximumFractionDigits: 1 }).format(bytes / divisor)
}

function dimensions(width: number | null, height: number | null, t: TFunction) {
  return width !== null && height !== null ? `${width} × ${height}` : t('cmsMediaDimensionsUnavailable')
}
function formatDateTime(value: string | null, locale: string) { return value ? new Intl.DateTimeFormat(locale === 'ar' ? 'ar-YE' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—' }
function i18nLocale() { return typeof document !== 'undefined' && document.documentElement.lang === 'ar' ? 'ar' : 'en' }
function formatNumber(value: number, locale: string) { return new Intl.NumberFormat(locale === 'ar' ? 'ar-YE' : 'en-GB').format(value) }
function reductionPercent(source: number, derivative: number): number | null { return source > derivative && source > 0 ? Math.round((source - derivative) / source * 100) : null }
function mediaErrorKey(code: string): MessageKey {
  const mapping: Record<string, string> = {
    CMS_MEDIA_UPLOAD_TOO_LARGE: 'cmsMediaUploadTooLarge', CMS_MEDIA_PROFILE_CATEGORY_MISMATCH: 'cmsMediaCategoryMismatch',
    INVALID_CMS_MEDIA_SETTINGS: 'cmsMediaInvalidSettings', CMS_MEDIA_BUSY: 'cmsMediaBusy',
    CMS_MEDIA_PROCESSING_FAILED: 'cmsMediaProcessingFailed', INVALID_CMS_IMAGE: 'cmsMediaInvalidImage',
    UNSUPPORTED_CMS_IMAGE: 'cmsMediaUnsupportedFormat', CMS_IMAGE_TOO_LARGE: 'cmsMediaImageTooLarge',
  }
  return (mapping[code] ?? 'cmsMediaUploadFailed') as MessageKey
}
