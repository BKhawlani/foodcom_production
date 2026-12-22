import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, BriefcaseBusiness, Building2, CheckCircle2, Clock3, Eye, FileText, Globe2, House, Image, Layers3, MapPin, PanelsTopLeft, ScrollText } from 'lucide-react'
import { z } from 'zod'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Link, Outlet, useLocation, useParams } from 'react-router-dom'
import './content.css'
import { getPublishedWebsiteUrl } from './published-website-url'
import { useDemoSession } from '../../app/demo-session'
import { AccessDenied, useRouteAccess } from '../../app/permissions'
import { DashboardApiError, json } from '../../data/http-dashboard'
import { cmsApi, type CmsStatus } from '../../data/cms-api'
import { formatDate, normalizeLanguage } from '../../shared/i18n'
import { EmptyState, ErrorState } from '../../shared/ui/feedback'
import { cmsGroupForSection, cmsGroups, cmsLocales, cmsSectionForId, type CmsGroupId, type CmsLocale } from './cms-content'
import { CmsSectionEditor } from './cms-section-editor'

function deferCmsRequest<T>(signal: AbortSignal, request: (signal: AbortSignal) => Promise<T>) {
  return new Promise<T>((resolve, reject) => {
    let timer = 0
    const cancel = () => {
      window.clearTimeout(timer)
      reject(signal.reason ?? new DOMException('Request cancelled', 'AbortError'))
    }
    timer = window.setTimeout(() => {
      signal.removeEventListener('abort', cancel)
      if (signal.aborted) return cancel()
      void request(signal).then(resolve, reject)
    }, 0)
    signal.addEventListener('abort', cancel, { once: true })
  })
}
import { CmsMediaLibrary } from './cms-media'
import { CmsRevisionHistory } from './cms-revisions'
import { useCmsRestorationSync } from './cms-revision-cache'

function useCmsGate(enabled: boolean) {
  const { session } = useDemoSession()
  return useQuery({
    queryKey: ['cms-access', session?.userId],
    queryFn: async ({ signal }) => {
      await json('/api/admin/content', z.undefined(), { signal, cache: 'no-store' })
      return true
    },
    staleTime: 60_000,
    retry: false,
    enabled,
  })
}

export function ContentManagement() {
  useCmsRestorationSync()
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const canVisit = useRouteAccess()
  const allowed = canVisit(pathname)
  const gate = useCmsGate(allowed)
  if (!allowed) return <AccessDenied />
  if (gate.isPending || gate.isFetching) return <p className="cms-page-state" role="status">{t('cmsLoading')}</p>
  if (gate.error instanceof DashboardApiError && gate.error.status === 403) return <AccessDenied />
  if (gate.isError) return <ErrorState title={t('cmsLoadError')} description={t('cmsLoadErrorBody')} onRetry={() => void gate.refetch()} />
  return <Outlet />
}

function CmsPageHeader({ title, description, backTo = '/content' }: { title: string; description: string; backTo?: string }) {
  const { t } = useTranslation()
  const { i18n } = useTranslation()
  const BackIcon = i18n.dir() === 'rtl' ? ArrowRight : ArrowLeft
  return (
    <header className="cms-page-header">
      <Link className="cms-back-link" to={backTo}><BackIcon aria-hidden="true" />{t('cmsBackToOverview')}</Link>
      <div className="page-intro"><h1>{title}</h1><p>{description}</p></div>
    </header>
  )
}

function StatusBadge({ children, tone }: { children: string; tone: 'draft' | 'published' | 'current' }) {
  return <span className={`cms-status-badge cms-status-badge--${tone}`}><span aria-hidden="true" />{children}</span>
}

function RevisionCard({ kind, revision, current }: { kind: 'draft' | 'published'; revision: CmsStatus['draft']; current: boolean }) {
  const { t, i18n } = useTranslation()
  const label = kind === 'draft' ? t('cmsDraft') : t('cmsPublished')
  return (
    <article className="cms-revision-card">
      <div className="cms-revision-topline">
        <span className="cms-revision-label">{kind === 'draft' ? <FileText aria-hidden="true" /> : <BookOpen aria-hidden="true" />}{label}</span>
        <StatusBadge tone={current ? 'current' : kind}>{current ? t('cmsInSync') : kind === 'draft' ? t('cmsUnpublishedChanges') : t('cmsLiveVersion')}</StatusBadge>
      </div>
      <p className="cms-revision-number">{t('cmsRevisionNumber', { number: revision.revisionNumber })}</p>
      <p className="cms-revision-meta"><Clock3 aria-hidden="true" />
        <time dateTime={revision.createdAt}>{formatDate(revision.createdAt, normalizeLanguage(i18n.resolvedLanguage), 'timestamp')}</time>
      </p>
    </article>
  )
}

function OverviewStat({ icon: Icon, label, value }: { icon: typeof House; label: string; value: string }) {
  return <div className="cms-stat"><span className="cms-stat-icon"><Icon aria-hidden="true" /></span><span><strong>{value}</strong><span>{label}</span></span></div>
}

export function CmsOverview() {
  const { t } = useTranslation()
  const { session } = useDemoSession()
  const queryClient = useQueryClient()
  const status = useQuery({
    queryKey: ['cms-status', session?.userId],
    queryFn: ({ signal }) => cmsApi.status(signal),
    retry: false,
  })
  const canReadMedia = session?.permissions?.includes('cms.media.read') === true
  const canReadRevisions = session?.permissions?.includes('cms.revisions.read') === true
  const canPublish = session?.permissions?.includes('cms.content.publish') === true

  if (status.isPending) return <p className="cms-page-state" role="status">{t('cmsLoadingStatus')}</p>
  if (status.error instanceof DashboardApiError && status.error.status === 403) return <AccessDenied />
  if (status.error instanceof DashboardApiError && status.error.code === 'CMS_NOT_INITIALIZED') {
    return <div className="cms-page"><CmsPageHeader title={t('cmsOverviewTitle')} description={t('cmsOverviewBody')} />
      <EmptyState headingLevel={2} title={t('cmsNotInitialized')} description={t('cmsNotInitializedBody')} />
    </div>
  }
  if (status.isError) return <ErrorState title={t('cmsLoadError')} description={t('cmsLoadErrorBody')} onRetry={() => void status.refetch()} />

  const current = status.data.draft.id === status.data.published.id
  return <CmsOverviewView status={status.data} current={current} canReadMedia={canReadMedia} canReadRevisions={canReadRevisions}
    canCreatePreview={session?.permissions?.includes('cms.preview.create') === true} canPublish={canPublish} csrfToken={session?.csrfToken ?? ''}
    onPublished={() => void queryClient.invalidateQueries({ queryKey: ['cms-status', session?.userId] })} />
}

export function CmsOverviewView({ status, current, canReadMedia, canReadRevisions, canCreatePreview = false, canPublish = false, csrfToken = '', onPublished = () => undefined }: {
  status: CmsStatus; current: boolean; canReadMedia: boolean; canReadRevisions: boolean; canCreatePreview?: boolean; canPublish?: boolean; csrfToken?: string; onPublished?: () => void
}) {
  const { t } = useTranslation()
  return (
    <section className="cms-page">
      <CmsPageHeader title={t('cmsOverviewTitle')} description={t('cmsOverviewBody')} backTo="/" />
      <div className="cms-overview-grid" aria-label={t('cmsRevisionStatus')}>
        <RevisionCard kind="draft" revision={status.draft} current={current} />
        <RevisionCard kind="published" revision={status.published} current={current} />
      </div>
      {(canCreatePreview || canPublish) && <section className="cms-website-publishing" aria-labelledby="cms-website-publishing-heading">
        <header className="cms-publishing-heading"><div><h2 id="cms-website-publishing-heading">{t('cmsWebsitePublishingTitle')}</h2>
          <p>{t('cmsWebsitePublishingBody')}</p></div></header>
        <div className="cms-publishing-grid">
          {canCreatePreview && <CmsPreviewPanel draft={status.draft} published={status.published} csrfToken={csrfToken} />}
          {canPublish && <CmsPublicationPanel draft={status.draft} published={status.published} csrfToken={csrfToken} onPublished={onPublished} />}
        </div>
      </section>}

      <section className="cms-inventory" aria-labelledby="cms-inventory-heading">
        <div className="cms-section-heading"><div><h2 id="cms-inventory-heading">{t('cmsWebsiteContent')}</h2>
          <p>{t('cmsWebsiteContentBody')}</p></div></div>
        <div className="cms-stats-grid">
          <OverviewStat icon={PanelsTopLeft} label={t('cmsPages')} value={String(cmsGroups.filter(group => group.id !== 'branding-footer').length)} />
          <OverviewStat icon={Layers3} label={t('cmsSections')} value={String(cmsGroups.reduce((total, group) => total + group.sections.length, 0))} />
          <OverviewStat icon={Globe2} label={t('cmsWebsiteLocales')} value={String(cmsLocales.length)} />
        </div>
        <div className="cms-locale-list" aria-label={t('cmsSupportedLocales')}>
          {cmsLocales.map(locale => <span key={locale} lang={locale} dir={locale === 'ar' ? 'rtl' : 'ltr'}>{t(`cmsLocale_${locale}`)}</span>)}
        </div>
      </section>

      <section className="cms-navigation-section" aria-labelledby="cms-pages-heading">
        <div className="cms-section-heading"><div><h2 id="cms-pages-heading">{t('cmsManagePages')}</h2>
          <p>{t('cmsManagePagesBody')}</p></div></div>
        <div className="cms-page-cards">
          {cmsGroups.map(group => <CmsNavigationCard key={group.id} groupId={group.id} />)}
        </div>
      </section>

      <nav className="cms-utility-nav" aria-label={t('cmsAdditionalTools')}>
        {canReadMedia && <UtilityLink to="/content/media" icon={Image} title={t('cmsMediaLibrary')} description={t('cmsMediaLibraryBody')} />}
        {canReadRevisions && <UtilityLink to="/content/revisions" icon={ScrollText} title={t('cmsRevisionHistory')} description={t('cmsRevisionHistoryBody')} />}
      </nav>
    </section>
  )
}

function CmsPublicationPanel({ draft, published, csrfToken, onPublished }: { draft: CmsStatus['draft']; published: CmsStatus['published']; csrfToken: string; onPublished: () => void }) {
  const { t, i18n } = useTranslation()
  const [confirming, setConfirming] = useState(false)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const announcedPublication = useRef<string | null>(null)
  const query = useQuery({ queryKey: ['cms-publications'], queryFn: ({ signal }) => deferCmsRequest(signal, cmsApi.publications),
    refetchInterval: (state) => state.state.data?.items[0] && ['queued', 'exporting', 'building', 'validating', 'activating'].includes(state.state.data.items[0].status) ? 3000 : false,
    staleTime: 1000, retry: false })
  const publications = query.data?.items ?? []
  const activeStatuses = ['queued', 'exporting', 'building', 'validating', 'activating']
  // History ordering is not a reliable indicator of the state relevant to the current site.
  // An old failed job must not replace the successful job for the published revision.
  const latest = publications.find(item => activeStatuses.includes(item.status) && item.isCurrentDraft)
    ?? publications.find(item => activeStatuses.includes(item.status))
    ?? publications.find(item => item.status === 'published' && item.isPublished && item.revisionId === published.id && item.isCurrentBuild === true)
    ?? publications.find(item => item.isCurrentDraft)
    ?? publications[0]
  const create = useMutation({ mutationFn: () => cmsApi.createPublication(draft.id, csrfToken),
    onSuccess: () => { closeConfirmation(); void query.refetch() } })
  const retry = useMutation({ mutationFn: () => cmsApi.retryPublication(latest!.id, csrfToken), onSuccess: () => void query.refetch() })
  useEffect(() => {
    if (confirming && dialogRef.current && !dialogRef.current.open) dialogRef.current.showModal()
  }, [confirming])
  const active = Boolean(latest && activeStatuses.includes(latest.status))
  const websiteAlreadyCurrent = draft.id === published.id && latest?.revisionId === published.id &&
    latest.status === 'published' && latest.isPublished && latest.isCurrentBuild === true
  useEffect(() => {
    if (latest?.status === 'published' && latest.isPublished && announcedPublication.current !== latest.id) {
      announcedPublication.current = latest.id
      onPublished()
    }
  }, [latest?.id, latest?.isPublished, latest?.status, onPublished])
  const labels = { queued: 'cmsPublishQueued', exporting: 'cmsPublishBuilding', building: 'cmsPublishBuilding',
    validating: 'cmsPublishValidating', activating: 'cmsPublishActivating', published: 'cmsPublishSuccess', failed: 'cmsPublishFailed' } as const
  const locale = normalizeLanguage(i18n.resolvedLanguage)
  const statusKey = latest ? labels[latest.status] : draft.id === published.id ? 'cmsPublishSuccess' : undefined
  const statusRevision = latest?.revisionId === draft.id ? draft.revisionNumber
    : latest?.revisionId === published.id ? published.revisionNumber : undefined
  const closeConfirmation = () => {
    if (dialogRef.current?.open) dialogRef.current.close()
    setConfirming(false)
  }
  const websiteUrl = getPublishedWebsiteUrl(typeof window === 'undefined' ? '' : window.location.hostname,
    import.meta.env.VITE_PUBLIC_WEBSITE_URL)
  return <article className="cms-publishing-card" aria-labelledby="cms-publish-heading">
    <header className="cms-publishing-card-heading"><span className="cms-publishing-icon" aria-hidden="true"><Globe2 /></span>
      <div><h3 id="cms-publish-heading">{t('cmsPublishTitle')}</h3><p>{t('cmsPublishBody')}</p></div>
    </header>
    <div className="cms-publishing-revisions">
      <span>{t('cmsDraftRevisionNumber', { number: draft.revisionNumber })}</span>
      <span>{t('cmsPublishedRevisionNumber', { number: published.revisionNumber })}</span>
    </div>
    <div className="cms-publishing-card-actions">
      <button type="button" className="button button--primary" disabled={query.isPending || active || create.isPending || websiteAlreadyCurrent}
        onClick={() => setConfirming(true)}>{t('cmsPublishButton')}</button>
      <a className="button button--secondary" href={websiteUrl} target="_blank" rel="noopener noreferrer">
        <ArrowUpRight aria-hidden="true" />{t('cmsOpenPublishedWebsite')}
      </a>
    </div>
    {query.isError && <p role="alert">{t('cmsPublishLoadError')}</p>}
    {create.isError && <p role="alert">{t(create.error instanceof DashboardApiError && create.error.code === 'CMS_DRAFT_CHANGED' ? 'cmsPreviewDraftChanged' : 'cmsPublishError')}</p>}
    {statusKey && <div className={`cms-publishing-state cms-publishing-state--${latest?.status ?? 'published'}`} role="status" aria-live="polite">
      <strong>{t(statusKey)}</strong>
      {statusRevision && <span>{t('cmsPublishPinned', { number: statusRevision })}</span>}
      {latest && !latest.isCurrentDraft && <span className="cms-publishing-old">{t('cmsPublishOlder')}</span>}
      {latest?.createdAt && <time dateTime={latest.createdAt}>{formatDate(latest.createdAt, locale, 'timestamp')}</time>}
      {latest?.activatedAt && <time dateTime={latest.activatedAt}>{t('cmsPublishLast', { date: formatDate(latest.activatedAt, locale, 'timestamp') })}</time>}
      {!latest?.activatedAt && query.data?.lastPublishedAt && <time dateTime={query.data.lastPublishedAt}>{t('cmsPublishLast', { date: formatDate(query.data.lastPublishedAt, locale, 'timestamp') })}</time>}
      {latest?.status === 'failed' && <button type="button" className="button button--secondary" disabled={retry.isPending} onClick={() => retry.mutate()}>{t('cmsPublishRetry')}</button>}
      {retry.isError && <span role="alert">{t('cmsPublishError')}</span>}
    </div>}
    <dialog ref={dialogRef} className="cms-publish-dialog" dir={i18n.dir()} aria-labelledby="cms-publish-confirm-title" aria-describedby="cms-publish-confirm-copy"
      onClose={() => setConfirming(false)}>
      <span className="cms-publish-dialog-icon" aria-hidden="true"><CheckCircle2 /></span>
      <h2 id="cms-publish-confirm-title">{t('cmsPublishConfirmTitle')}</h2>
      <p id="cms-publish-confirm-copy">{t('cmsPublishConfirmBody', { number: draft.revisionNumber })}</p>
      {create.isError && <p className="cms-publish-dialog-error" role="alert">{t(create.error instanceof DashboardApiError && create.error.code === 'CMS_DRAFT_CHANGED' ? 'cmsPreviewDraftChanged' : 'cmsPublishError')}</p>}
      <div className="cms-publish-dialog-actions">
        <button type="button" className="button button--secondary" disabled={create.isPending} onClick={closeConfirmation}>{t('cmsPublishCancel')}</button>
        <button type="button" className="button button--primary" disabled={create.isPending} onClick={() => create.mutate()}>{t(create.isPending ? 'cmsPublishStarting' : 'cmsPublishConfirm')}</button>
      </div>
    </dialog>
  </article>
}

function CmsPreviewPanel({ draft, published, csrfToken }: { draft: CmsStatus['draft']; published: CmsStatus['published']; csrfToken: string }) {
  const { t, i18n } = useTranslation()
  const query = useQuery({ queryKey: ['cms-previews'], queryFn: ({ signal }) => deferCmsRequest(signal, cmsApi.previews),
    refetchInterval: (state) => {
      const status = state.state.data?.items[0]?.status
      return status && ['queued', 'exporting', 'building', 'validating'].includes(status) ? 3000 : false
    }, staleTime: 1000, retry: false })
  const create = useMutation({ mutationFn: () => cmsApi.createPreview(draft.id, csrfToken),
    onSuccess: () => void query.refetch() })
  const latest = query.data?.items[0]
  const retry = useMutation({ mutationFn: () => cmsApi.retryPreview(latest!.id, csrfToken),
    onSuccess: () => void query.refetch() })
  const locale = normalizeLanguage(i18n.resolvedLanguage)
  const statusLabel = latest ? t(({ queued: 'cmsPreviewQueued', exporting: 'cmsPreviewExporting', building: 'cmsPreviewBuilding',
    validating: 'cmsPreviewValidating', ready: 'cmsPreviewReady', failed: 'cmsPreviewFailed', expired: 'cmsPreviewExpired' } as const)[latest.status]) : ''
  const previewRevision = latest?.revisionId === draft.id ? draft.revisionNumber
    : latest?.revisionId === published.id ? published.revisionNumber : undefined
  return <article className="cms-publishing-card" aria-labelledby="cms-preview-heading">
    <header className="cms-publishing-card-heading"><span className="cms-publishing-icon" aria-hidden="true"><Eye /></span>
      <div><h3 id="cms-preview-heading">{t('cmsPreviewTitle')}</h3><p>{t('cmsPreviewBody')}</p></div>
    </header>
    <p className="cms-publishing-current-revision">{t('cmsPreviewPinnedRevision', { number: draft.revisionNumber })}</p>
    {create.isError && <p role="alert">{t(create.error instanceof DashboardApiError && create.error.code === 'CMS_DRAFT_CHANGED'
      ? 'cmsPreviewDraftChanged' : 'cmsPreviewCreateError')}</p>}
    {query.isError && <p role="alert">{t('cmsPreviewLoadError')}</p>}
    {latest && <div className={`cms-publishing-state cms-publishing-state--${latest.status}`} role="status" aria-live="polite">
      <strong>{statusLabel}</strong>
      {previewRevision && <span>{t('cmsPreviewRevisionNumber', { number: previewRevision })}</span>}
      {!latest.isCurrentDraft && <span className="cms-publishing-old">{t('cmsPreviewOlderDraft')}</span>}
      <time dateTime={latest.createdAt}>{formatDate(latest.createdAt, locale, 'timestamp')}</time>
      {latest.expiresAt && <time dateTime={latest.expiresAt}>{t('cmsPreviewExpires', { date: formatDate(latest.expiresAt, locale, 'timestamp') })}</time>}
      {latest.status === 'failed' && <button type="button" className="button button--secondary" disabled={retry.isPending} onClick={() => retry.mutate()}>{t('cmsPreviewRetry')}</button>}
      {retry.isError && <span role="alert">{t('cmsPreviewRetryError')}</span>}
    </div>}
    <div className="cms-publishing-card-actions">
      <button type="button" className="button button--primary" disabled={create.isPending || Boolean(latest && ['queued', 'exporting', 'building', 'validating'].includes(latest.status))}
        onClick={() => create.mutate()}>{t(create.isPending ? 'cmsPreviewStarting' : 'cmsPreviewCreate')}</button>
      {latest?.status === 'ready' && latest.url && <a className="button button--secondary" href={latest.url} target="_blank" rel="noopener noreferrer"><ArrowUpRight aria-hidden="true" />{t('cmsPreviewOpen')}</a>}
    </div>
  </article>
}

function CmsNavigationCard({ groupId }: { groupId: CmsGroupId }) {
  const { t, i18n } = useTranslation()
  const group = cmsGroups.find(item => item.id === groupId)!
  const icons = { home: House, careers: BriefcaseBusiness, contact: MapPin, 'branding-footer': Building2 } as const
  const Icon = icons[group.id]
  const DirectionIcon = i18n.dir() === 'rtl' ? ArrowLeft : ArrowRight
  return (
    <Link className="cms-page-card" to={group.path}>
      <span className="cms-card-icon"><Icon aria-hidden="true" /></span>
      <span className="cms-card-copy"><strong>{t(group.label)}</strong><span>{t(group.description)}</span>
        <small>{t('cmsSectionCount', { count: group.sections.length })}</small></span>
      <DirectionIcon className="cms-card-arrow" aria-hidden="true" />
    </Link>
  )
}

function UtilityLink({ to, icon: Icon, title, description }: { to: string; icon: typeof Image; title: string; description: string }) {
  const { i18n } = useTranslation()
  const DirectionIcon = i18n.dir() === 'rtl' ? ArrowLeft : ArrowUpRight
  return <Link className="cms-utility-link" to={to}><Icon aria-hidden="true" />
    <span><strong>{title}</strong><small>{description}</small></span><DirectionIcon aria-hidden="true" />
  </Link>
}

export function CmsSectionGroup({ groupId }: { groupId: CmsGroupId }) {
  const { t } = useTranslation()
  const { session } = useDemoSession()
  const group = cmsGroups.find(item => item.id === groupId)!
  const sections = useQuery({
    queryKey: ['cms-sections', session?.userId],
    queryFn: ({ signal }) => cmsApi.sections(signal),
    retry: false,
  })
  if (sections.error instanceof DashboardApiError && sections.error.status === 403) return <AccessDenied />
  if (sections.error instanceof DashboardApiError && sections.error.code === 'CMS_NOT_INITIALIZED') {
    return <div className="cms-page"><CmsPageHeader title={t(group.label)} description={t(group.description)} />
      <EmptyState headingLevel={2} title={t('cmsNotInitialized')} description={t('cmsNotInitializedBody')} />
    </div>
  }
  if (sections.isPending || sections.isFetching) return <p className="cms-page-state" role="status">{t('cmsLoadingSections')}</p>
  if (sections.isError) return <ErrorState title={t('cmsLoadError')} description={t('cmsLoadSectionsErrorBody')} onRetry={() => void sections.refetch()} />

  return <div className="cms-page">
    <CmsPageHeader title={t(group.label)} description={t(group.description)} />
    <CmsSectionGroupView groupId={groupId} availableSectionIds={sections.data.items.map(item => item.id)} />
  </div>
}

export function CmsSectionGroupView({ groupId, availableSectionIds }: { groupId: CmsGroupId; availableSectionIds: string[] }) {
  const { t } = useTranslation()
  const group = cmsGroups.find(item => item.id === groupId)!
  const available = new Set(availableSectionIds)
  const entries = group.sections.filter(item => available.has(item.id))
  if (entries.length === 0) return <EmptyState headingLevel={2} title={t('cmsNoSections')} description={t('cmsNoSectionsBody')} />
  return <nav className="cms-section-list" aria-label={t('cmsSectionsFor', { page: t(group.label) })}>
    {entries.map(item => <CmsSectionLink key={item.id} group={group} sectionId={item.id} />)}
  </nav>
}

function CmsSectionLink({ group, sectionId }: { group: (typeof cmsGroups)[number]; sectionId: string }) {
  const { t, i18n } = useTranslation()
  const section = cmsSectionForId(sectionId)!
  const DirectionIcon = i18n.dir() === 'rtl' ? ArrowLeft : ArrowRight
  return <Link className="cms-section-link" to={`${group.path}/${section.path}`}>
    <span className="cms-section-link-index" aria-hidden="true">{String(group.sections.indexOf(section) + 1).padStart(2, '0')}</span>
    <span className="cms-section-link-content"><strong>{t(section.label)}</strong><span>{t(section.description)}</span></span>
    <DirectionIcon aria-hidden="true" />
  </Link>
}

export function CmsSectionDetail({ groupId }: { groupId: CmsGroupId }) {
  const { sectionPath = '' } = useParams()
  const { t } = useTranslation()
  const { session } = useDemoSession()
  const [editorReloadKey, setEditorReloadKey] = useState(0)
  const routeGroup = cmsGroups.find(item => item.id === groupId)!
  const definition = routeGroup.sections.find(item => item.path === sectionPath)
  const sectionId = definition?.id ?? ''
  const group = cmsGroupForSection(sectionId)
  const detail = useQuery({
    queryKey: ['cms-section', session?.userId, sectionId],
    queryFn: ({ signal }) => cmsApi.section(sectionId, signal),
    enabled: Boolean(definition),
    retry: false,
  })
  if (!definition || !group) return <ErrorState title={t('cmsSectionNotFound')} description={t('cmsSectionNotFoundBody')} />
  if (detail.error instanceof DashboardApiError && detail.error.status === 403) return <AccessDenied />
  if (detail.error instanceof DashboardApiError && detail.error.code === 'CMS_NOT_INITIALIZED') {
    return <div className="cms-page"><CmsPageHeader title={t(definition.label)} description={t(definition.description)} backTo={group.path} />
      <EmptyState headingLevel={2} title={t('cmsNotInitialized')} description={t('cmsNotInitializedBody')} />
    </div>
  }
  if (detail.isPending) return <p className="cms-page-state" role="status">{t('cmsLoadingSection')}</p>
  if (detail.error instanceof DashboardApiError && detail.error.status === 404) {
    return <ErrorState title={t('cmsSectionNotFound')} description={t('cmsSectionNotFoundBody')} />
  }
  if (detail.isError) return <ErrorState title={t('cmsLoadError')} description={t('cmsLoadSectionErrorBody')} onRetry={() => void detail.refetch()} />
  const canEdit = Boolean(session?.permissions?.includes('cms.drafts.edit'))
  return <div className="cms-page">
    <CmsPageHeader title={t(definition.label)} description={t(definition.description)} backTo={group.path} />
    {canEdit ? <CmsSectionEditor key={editorReloadKey} sectionId={sectionId} content={detail.data.content} lockVersion={detail.data.lockVersion}
      onReload={() => { void detail.refetch().then(() => setEditorReloadKey(key => key + 1)) }} />
      : <><div className="cms-readonly-note"><FileText aria-hidden="true" /><p>{t('cmsReadOnlySection')}</p></div>
        <CmsContentTree value={detail.data.content} /></>}
  </div>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isLocale(value: string): value is CmsLocale {
  return cmsLocales.includes(value as CmsLocale)
}

function isLocaleText(value: Record<string, unknown>): value is Record<CmsLocale, string> {
  const keys = Object.keys(value)
  return keys.length > 0 && keys.every(isLocale) && keys.every(key => typeof value[key] === 'string')
}

function humanize(value: string) {
  return value.replaceAll('_', ' ').replace(/\b\w/g, letter => letter.toUpperCase())
}

export function CmsContentTree({ value }: { value: unknown }) {
  const { t } = useTranslation()
  return <div className="cms-content-tree" aria-label={t('cmsSectionContent')}>
    {renderValue(value, 'content', t)}
  </div>
}

function renderValue(value: unknown, key: string, t: TFunction): ReactNode {
  if (value === null || value === undefined) return null
  if (Array.isArray(value)) return <div className="cms-data-collection" key={key}>
    {value.map((item, index) => <article className="cms-data-item" key={isRecord(item) && typeof item.id === 'string' ? item.id : `${key}-${index}`}>
      {isRecord(item) && typeof item.id === 'string' && <h3>{humanize(item.id)}</h3>}
      {renderEntries(isRecord(item) ? item : { value: item }, `${key}-${index}`, t)}
    </article>)}
  </div>
  if (isRecord(value)) {
    const localized = value.values
    if (isRecord(localized) && isLocaleText(localized)) {
      return <section className="cms-text-field" key={key}>
        <h3>{humanize(key)}</h3>
        <LocaleValues values={localized} />
      </section>
    }
    const translations = value.translations
    if (isRecord(translations)) {
      return <section className="cms-data-group" key={key}>
        <h3>{humanize(key)}</h3>
        {cmsLocales.map(locale => {
          const translation = translations[locale]
          return isRecord(translation) ? <article className="cms-locale-content" key={locale} lang={locale} dir={locale === 'ar' ? 'rtl' : 'ltr'}>
            <h4>{t(`cmsLocale_${locale}`)}</h4>{renderEntries(translation, `${key}-${locale}`, t)}
          </article> : null
        })}
      </section>
    }
    return renderEntries(value, key, t)
  }
  if (typeof value === 'string') return <div className="cms-data-field" key={key}>
    <dt>{humanize(key)}</dt><dd>{key === 'src' ? <code>{value}</code> : value}</dd>
  </div>
  if (typeof value === 'number' || typeof value === 'boolean') return <div className="cms-data-field" key={key}>
    <dt>{humanize(key)}</dt><dd>{String(value)}</dd>
  </div>
  return null
}

function LocaleValues({ values }: { values: Record<CmsLocale, string> }) {
  const { t } = useTranslation()
  return <div className="cms-localized-values">
    {cmsLocales.map(locale => <div className="cms-locale-value" key={locale} lang={locale} dir={locale === 'ar' ? 'rtl' : 'ltr'}>
      <dt>{t(`cmsLocale_${locale}`)}</dt><dd>{values[locale]}</dd>
    </div>)}
  </div>
}

function renderEntries(value: Record<string, unknown>, key: string, t: TFunction): ReactNode {
  const entries = Object.entries(value).filter(([name]) => name !== 'media_id')
  return <dl className="cms-data-fields" key={key}>{entries.map(([name, child]) => renderValue(child, name, t))}</dl>
}

export function CmsPlaceholder({ kind }: { kind: 'media' | 'revisions' }) {
  return kind === 'media' ? <CmsMediaLibrary /> : <CmsRevisionHistory />
}
