import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { ArrowLeft, ArrowRight, History, RotateCcw, Trash2, HardDrive } from 'lucide-react'
import { useDemoSession } from '../../app/demo-session'
import { AccessDenied } from '../../app/permissions'
import { cmsApi, type CmsRevision, type CmsRevisionDetail, type CmsStatus } from '../../data/cms-api'
import { DashboardApiError } from '../../data/http-dashboard'
import { Button } from '../../shared/ui/controls'
import { EmptyState, ErrorState } from '../../shared/ui/feedback'
import { formatDate, normalizeLanguage, type MessageKey } from '../../shared/i18n'
import { cmsLocales, cmsSectionDefinitions, cmsSectionForId } from './cms-content'
import { CMS_SECTION_EDITORS } from './cms-editor-schema'
import { Dialog, VariantPreviewDialog } from './cms-media'
import { compareRevisionFields, isRevisionRecord, revisionFields, revisionFieldKey, type RevisionField } from './cms-revision-model'
import { notifyCmsRestore, refreshCmsAfterRestore } from './cms-revision-cache'
import './cms-revisions.css'

export function CmsRevisionHistory() {
  const { t, i18n } = useTranslation()
  const { session } = useDemoSession()
  const client = useQueryClient()
  const [params, setParams] = useSearchParams()
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [section, setSection] = useState(params.get('view') === 'compare' ? 'all' : cmsSectionDefinitions[0]!.id)
  const [locale, setLocale] = useState('all')
  const [confirmation, setConfirmation] = useState<{ source: CmsRevision; current: CmsStatus } | null>(null)
  const [deleteConfirmation, setDeleteConfirmation] = useState<CmsRevision | null>(null)
  const [rollbackConfirmation, setRollbackConfirmation] = useState<CmsRevision | null>(null)
  const [rollbackJobId, setRollbackJobId] = useState<string | null>(null)
  const [deletionJobId, setDeletionJobId] = useState<string | null>(null)
  const [deletionSuccess, setDeletionSuccess] = useState<{ number: number; previews: number; releases: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<number | null>(null)
  const canRead = session?.permissions?.includes('cms.revisions.read') === true
  const canReadContent = session?.permissions?.includes('cms.content.read') === true
  const canRestore = session?.permissions?.includes('cms.revisions.restore') === true
  const canDelete = session?.permissions?.includes('cms.revisions.delete') === true
  const canRollback = session?.permissions?.includes('cms.releases.rollback') === true
  const history = useQuery({ queryKey: ['cms-revisions', session?.userId, page, pageSize],
    queryFn: ({ signal }) => cmsApi.revisions(page, pageSize, signal), enabled: canRead, retry: false })
  const status = useQuery({ queryKey: ['cms-status', session?.userId], queryFn: ({ signal }) => cmsApi.status(signal), enabled: canRead && canReadContent, retry: false })
  const storage = useQuery({ queryKey: ['cms-release-storage', session?.userId], queryFn: ({ signal }) => cmsApi.releaseStorage(signal), enabled: canRead, retry: false, refetchInterval: 15000 })
  const rollback = useQuery({ queryKey: ['cms-release-rollback', rollbackJobId], queryFn: ({ signal }) => cmsApi.rollback(rollbackJobId!, signal),
    enabled: Boolean(rollbackJobId), retry: false, refetchInterval: query => ['queued', 'activating'].includes(query.state.data?.status ?? '') ? 1200 : false })
  const selectedId = params.get('revision') ?? history.data?.items[0]?.id ?? ''
  const selected = useQuery({ queryKey: ['cms-revision', session?.userId, selectedId], queryFn: ({ signal }) => cmsApi.revision(selectedId, signal), enabled: canRead && !!selectedId, retry: false })
  const view = params.get('view') === 'compare' ? 'compare' : 'inspect'
  const comparisonId = params.get('compare') ?? (status.data?.draft.id !== selectedId ? status.data?.draft.id : status.data?.published.id) ?? history.data?.items.find(item => item.id !== selectedId)?.id ?? selectedId
  const comparison = useQuery({ queryKey: ['cms-revision', session?.userId, comparisonId], queryFn: ({ signal }) => cmsApi.revision(comparisonId, signal),
    enabled: canRead && view === 'compare' && !!comparisonId, retry: false })
  const deletion = useQuery({ queryKey: ['cms-revision-deletion', deletionJobId],
    queryFn: ({ signal }) => cmsApi.revisionDeletion(deletionJobId!, signal), enabled: Boolean(deletionJobId), retry: false,
    refetchInterval: query => ['queued', 'cleaning', 'deleting'].includes(query.state.data?.status ?? '') ? 1200 : false })
  const options = [...new Map([...(history.data?.items ?? []), ...(selected.data ? [selected.data] : []), ...(comparison.data ? [comparison.data] : []),
    ...(status.data ? [status.data.draft, status.data.published] : [])].map(item => [item.id, item])).values()]
  useEffect(() => {
    if (deletionJobId) return
    const pending = history.data?.items.find(item => item.deletionJobId && ['queued', 'cleaning', 'deleting'].includes(item.deletionStatus ?? ''))
    if (pending?.deletionJobId) setDeletionJobId(pending.deletionJobId)
  }, [deletionJobId, history.data?.items])
  useEffect(() => {
    if (!deletionJobId || deletion.data?.id !== deletionJobId || deletion.data.status !== 'completed') return
    const result = deletion.data
    setDeletionSuccess({ number: result.revisionNumber, previews: result.deletedPreviews, releases: result.deletedReleases })
    setPage(1)
    if (params.get('revision') === result.revisionId || params.get('compare') === result.revisionId) {
      setParams(previous => { const next = new URLSearchParams(previous); next.delete('revision'); next.delete('compare'); next.set('view', 'inspect'); return next })
    }
    void client.invalidateQueries({ queryKey: ['cms-revisions', session?.userId] })
    void client.invalidateQueries({ queryKey: ['cms-revision', session?.userId] })
    void client.invalidateQueries({ queryKey: ['cms-previews'] })
    void client.invalidateQueries({ queryKey: ['cms-publications'] })
    void client.invalidateQueries({ queryKey: ['cms-release-storage', session?.userId] })
    void client.invalidateQueries({ queryKey: ['cms-media'] })
    void client.invalidateQueries({ queryKey: ['cms-media-usage'] })
    setDeletionJobId(null)
  }, [client, deletion.data, deletionJobId, params, session?.userId, setParams])
  useEffect(() => {
    if (!rollbackJobId || rollback.data?.id !== rollbackJobId || rollback.data.status !== 'completed') return
    setRollbackJobId(null)
    void client.invalidateQueries({ queryKey: ['cms-status', session?.userId] })
    void client.invalidateQueries({ queryKey: ['cms-revisions', session?.userId] })
    void client.invalidateQueries({ queryKey: ['cms-release-storage', session?.userId] })
  }, [client, rollback.data, rollbackJobId, session?.userId])
  function select(id: string, compare = false) {
    if (compare) setSection('all')
    setParams(previous => { const next = new URLSearchParams(previous); next.set(compare ? 'compare' : 'revision', id); next.set('view', compare ? 'compare' : 'inspect'); return next })
    setSuccess(null); setError(null)
  }
  function historyPage(nextPage: number, size = pageSize) {
    if (selectedId && !params.has('revision')) setParams(previous => { const next = new URLSearchParams(previous); next.set('revision', selectedId); return next })
    setPageSize(size); setPage(nextPage)
  }
  async function prepareRestore() {
    if (!selected.data || !canRestore || !canReadContent || preparing || busy) return
    setPreparing(true); setError(null); setConflict(false)
    try {
      const current = await client.fetchQuery({ queryKey: ['cms-status', session?.userId], queryFn: ({ signal }) => cmsApi.status(signal), staleTime: 0 })
      setConfirmation({ source: selected.data, current })
    } catch (cause) { setError(cause instanceof DashboardApiError && cause.status === 403 ? t('cmsHistoryForbidden') : t('cmsHistoryLoadCurrent')) }
    finally { setPreparing(false) }
  }
  async function restore() {
    if (!confirmation || !canRestore || !session?.csrfToken || busy || conflict) return
    setBusy(true); setError(null)
    try {
      const result = await cmsApi.restoreRevision(confirmation.source.id, confirmation.current.lockVersion, session.csrfToken)
      const sourceId = confirmation.source.id
      setConfirmation(null)
      client.setQueryData(['cms-status', session.userId], result.status)
      await refreshCmsAfterRestore(client)
      notifyCmsRestore(result.revision.id)
      setPage(1)
      setSection('all')
      setParams({ revision: result.revision.id, compare: sourceId, view: 'compare' })
      setSuccess(result.revision.revisionNumber)
    } catch (cause) {
      if (cause instanceof DashboardApiError && cause.status === 409 && cause.code === 'CMS_REVISION_CONFLICT') { setConflict(true); setError(t('cmsHistoryConflict')) }
      else setError(cause instanceof DashboardApiError && cause.status === 403 ? t('cmsHistoryForbidden') : t('cmsHistoryRestoreFailed'))
    } finally { setBusy(false) }
  }
  async function removeRevision() {
    if (!deleteConfirmation || !canDelete || !session?.csrfToken || busy || deleteConfirmation.deletable !== true) return
    setBusy(true); setError(null); setDeletionSuccess(null)
    try {
      const result = await cmsApi.deleteRevision(deleteConfirmation.id, session.csrfToken)
      setDeleteConfirmation(null)
      setDeletionJobId(result.id)
      void client.invalidateQueries({ queryKey: ['cms-revisions', session.userId] })
    } catch (cause) {
      const code = cause instanceof DashboardApiError ? cause.code : ''
      setError(code === 'CMS_REVISION_BUSY' || code === 'CMS_REVISION_DELETION_PENDING' ? t('cmsHistoryDeletionBusy')
        : code === 'CMS_REVISION_PROTECTED' ? t('cmsHistoryDeletionProtected')
          : cause instanceof DashboardApiError && cause.status === 403 ? t('cmsHistoryForbidden') : t('cmsHistoryDeletionFailed'))
    } finally { setBusy(false) }
  }
  async function rollbackToRevision() {
    if (!rollbackConfirmation || !canRollback || !session?.csrfToken || busy || !rollbackConfirmation.hasAvailableRelease) return
    setBusy(true); setError(null)
    try {
      const result = await cmsApi.createRollback(rollbackConfirmation.id, session.csrfToken)
      setRollbackConfirmation(null); setRollbackJobId(result.id)
    } catch (cause) {
      const code = cause instanceof DashboardApiError ? cause.code : ''
      setError(code === 'CMS_RELEASE_UNAVAILABLE' ? t('cmsHistoryRollbackUnavailable')
        : cause instanceof DashboardApiError && cause.status === 403 ? t('cmsHistoryForbidden') : t('cmsHistoryRollbackFailed'))
    } finally { setBusy(false) }
  }
  async function reloadStatus() {
    setPreparing(true)
    try {
      await client.fetchQuery({ queryKey: ['cms-status', session?.userId], queryFn: ({ signal }) => cmsApi.status(signal), staleTime: 0 })
      await refreshCmsAfterRestore(client); setConfirmation(null); setConflict(false); setError(null)
    } catch { setError(t('cmsHistoryLoadCurrent')) }
    finally { setPreparing(false) }
  }
  const Back = i18n.dir() === 'rtl' ? ArrowRight : ArrowLeft
  if (!canRead) return <AccessDenied />
  return <div className="cms-page cms-history-page" dir={i18n.dir()}>
    <header className="cms-page-header"><Link className="cms-back-link" to="/content"><Back aria-hidden="true" />{t('cmsBackToOverview')}</Link>
      <div className="page-intro"><h1>{t('cmsRevisionHistory')}</h1><p>{t('cmsHistoryDescription')}</p></div></header>
    {success !== null && <p role="status" className="cms-history-notice">{t('cmsHistoryRestored', { number: success })}</p>}
    {deletionSuccess && <p role="status" className="cms-history-notice">{t('cmsHistoryDeletionComplete', deletionSuccess)}</p>}
    {deletionJobId && deletion.data && deletion.data.id === deletionJobId && deletion.data.status !== 'completed' && <p role="status" aria-live="polite" className="cms-history-notice">
      {t(deletion.data.status === 'queued' ? 'cmsHistoryDeletionQueued' : deletion.data.status === 'cleaning' ? 'cmsHistoryDeletionCleaning'
        : deletion.data.status === 'deleting' ? 'cmsHistoryDeletionFinalizing' : 'cmsHistoryDeletionFailed')}
    </p>}
    {deletion.isError && <p role="alert">{t('cmsHistoryDeletionFailed')}</p>}
    {storage.data && <aside className="cms-history-storage" aria-label={t('cmsHistoryStorage')}><HardDrive aria-hidden="true" />
      <span>{t('cmsHistoryStorageSummary', { count: storage.data.releaseCount, limit: storage.data.retentionLimit,
        used: formatBytes(storage.data.storageBytes), available: formatBytes(storage.data.availableBytes) })}</span>
      {storage.data.activeRevisionNumber !== null && <span>{t('cmsHistoryActiveRelease', { number: storage.data.activeRevisionNumber })}</span>}
    </aside>}
    {storage.isError && <p role="status" className="cms-history-storage-error">{t('cmsHistoryStorageUnavailable')}</p>}
    {rollbackJobId && rollback.data && <p role="status" aria-live="polite" className="cms-history-notice">
      {rollback.data.status === 'completed' ? t('cmsHistoryRollbackComplete') : rollback.data.status === 'failed' ? t('cmsHistoryRollbackFailed') : t('cmsHistoryRollbackProgress')}</p>}
    {error && !confirmation && <p role="alert">{error}</p>}
    {history.isPending ? <p role="status">{t('cmsLoading')}</p> : history.isError ? <HistoryError error={history.error} onRetry={() => void history.refetch()} />
      : history.data.items.length === 0 ? <EmptyState title={t('cmsHistoryEmpty')} /> : <>
        <ol className="cms-history-list" aria-label={t('cmsRevisionHistory')}>{history.data.items.map(item => <li key={item.id}>
          <article className={`cms-history-row${selectedId === item.id ? ' is-selected' : ''}`}>
            <div><strong>{t('cmsHistoryRevision', { number: item.revisionNumber })}</strong><RevisionFlags revision={item} status={status.data} />
              <time dateTime={item.createdAt}>{formatDate(item.createdAt, normalizeLanguage(i18n.resolvedLanguage), 'timestamp')}</time></div>
            <div><span>{t('cmsHistoryAuthor')}: {author(item, t)}</span><span>{changeLabel(item, t)}</span></div>
            <div className="cms-history-actions"><Button aria-pressed={selectedId === item.id} onClick={() => select(item.id)}><History aria-hidden="true" />{t('cmsHistoryInspect')}</Button>
              <Button onClick={() => select(item.id, true)}>{t('cmsHistoryCompareWith')}</Button>
              {canRollback && item.hasAvailableRelease && !item.isPublished && <Button className="cms-history-rollback-button"
                disabled={Boolean(rollbackJobId)} onClick={() => { setRollbackConfirmation(item); setError(null) }}>
                <RotateCcw aria-hidden="true" />{t('cmsHistoryRollback')}</Button>}
              {canDelete && item.deletable && <Button className="cms-history-delete-button" onClick={() => { setDeleteConfirmation(item); setError(null) }}>
                <Trash2 aria-hidden="true" />{t('cmsHistoryDelete')}</Button>}
              {canDelete && item.deletionStatus && ['queued', 'cleaning', 'deleting', 'failed'].includes(item.deletionStatus) &&
                <span className={`cms-history-deletion-status cms-history-deletion-status--${item.deletionStatus}`} role="status">
                  {t(item.deletionStatus === 'failed' ? 'cmsHistoryDeletionFailed' : item.deletionStatus === 'queued' ? 'cmsHistoryDeletionQueued'
                    : item.deletionStatus === 'cleaning' ? 'cmsHistoryDeletionCleaning' : 'cmsHistoryDeletionFinalizing')}
                </span>}</div>
          </article>
        </li>)}</ol>
        <nav className="cms-history-pagination" aria-label={t('cmsRevisionHistory')}>
          <Button disabled={page === 1} onClick={() => historyPage(page - 1)}>{t('adminPrevious')}</Button>
          <span>{t('adminPageOf', { page, total: Math.max(1, Math.ceil(history.data.total / pageSize)) })}</span>
          <Button disabled={page * pageSize >= history.data.total} onClick={() => historyPage(page + 1)}>{t('adminNext')}</Button>
          <label>{t('cmsHistoryPageSize')}<select value={pageSize} onChange={event => historyPage(1, Number(event.currentTarget.value))}>{[5, 10, 25].map(size => <option key={size}>{size}</option>)}</select></label>
        </nav>
      </>}
    {selectedId && <section className="cms-history-detail" aria-label={t('cmsHistorySelected')}>
      {selected.isPending ? <p role="status">{t('cmsLoadingSection')}</p> : selected.isError ? <HistoryError error={selected.error} onRetry={() => void selected.refetch()} />
        : <>
          <div className="cms-history-detail-heading"><div><h2>{t('cmsHistoryRevision', { number: selected.data.revisionNumber })}</h2><RevisionFlags revision={selected.data} status={status.data} />
            <p>{author(selected.data, t)} · {changeLabel(selected.data, t)}</p></div>
            {canRestore && <Button variant="primary" disabled={!canReadContent || busy || preparing || selected.data.id === status.data?.draft.id} onClick={() => void prepareRestore()}><RotateCcw aria-hidden="true" />{t('cmsHistoryRestore')}</Button>}
          </div>
          {selected.data.change && <nav className="cms-history-actions" aria-label={t('cmsRevisionHistory')}>
            {selected.data.change.previousRevisionId && <Link to={`/content/revisions?revision=${encodeURIComponent(selected.data.change.previousRevisionId)}`}>{t('cmsHistoryPreviousDraft')}</Link>}
            {selected.data.change.restoredFromRevisionId && <Link to={`/content/revisions?revision=${encodeURIComponent(selected.data.change.restoredFromRevisionId)}`}>{t('cmsHistoryRestoredFrom')}</Link>}
          </nav>}
          <div className="cms-history-toolbar"><div className="cms-history-actions"><Button aria-pressed={view === 'inspect'} onClick={() => setParams(previous => { const next = new URLSearchParams(previous); next.set('view', 'inspect'); return next })}>{t('cmsHistoryInspect')}</Button>
            <Button aria-pressed={view === 'compare'} onClick={() => { setSection('all'); setParams(previous => { const next = new URLSearchParams(previous); next.set('view', 'compare'); return next }) }}>{t('cmsHistoryCompare')}</Button></div>
            <label>{t('cmsHistorySection')}<select value={section} onChange={event => setSection(event.currentTarget.value)}><option value="all">{t('cmsHistoryAllSections')}</option>{cmsSectionDefinitions.map(item => <option key={item.id} value={item.id}>{t(item.label)}</option>)}</select></label>
            <label>{t('cmsHistoryLocale')}<select value={locale} onChange={event => setLocale(event.currentTarget.value)}><option value="all">{t('cmsHistoryAllLocales')}</option><option value="shared">{t('cmsHistoryShared')}</option>{cmsLocales.map(item => <option key={item} value={item}>{t(`cmsLocale_${item}`)}</option>)}</select></label>
            {view === 'compare' && <label>{t('cmsHistoryBaseline')}<select value={comparisonId} onChange={event => select(event.currentTarget.value, true)}>{options.map(item => <option value={item.id} key={item.id}>{t('cmsHistoryRevision', { number: item.revisionNumber })}</option>)}</select></label>}
          </div>
          {view === 'compare' ? comparison.isPending ? <p role="status">{t('cmsLoading')}</p> : comparison.isError ? <HistoryError error={comparison.error} onRetry={() => void comparison.refetch()} />
            : comparison.data && <RevisionContent selected={selected.data} baseline={comparison.data} section={section} locale={locale} />
            : <RevisionContent selected={selected.data} section={section} locale={locale} />}
        </>}
    </section>}
    {confirmation && <Dialog title={t('cmsHistoryConfirmTitle', { number: confirmation.source.revisionNumber })} onClose={() => { if (!busy) { setConfirmation(null); setError(null); setConflict(false) } }} className="cms-history-confirm">
      <p>{t('cmsHistoryConfirmBody', { number: confirmation.current.draft.revisionNumber })}</p>
      {error && <p role="alert">{error}</p>}
      <div className="cms-media-dialog-actions"><Button disabled={busy} onClick={() => { setConfirmation(null); setError(null); setConflict(false) }}>{t('cancel')}</Button>
        {conflict ? <Button variant="primary" disabled={preparing} onClick={() => void reloadStatus()}>{t('cmsHistoryReload')}</Button>
          : <Button variant="primary" loading={busy} disabled={busy} onClick={() => void restore()}>{t(busy ? 'cmsHistoryRestoring' : 'cmsHistoryConfirm')}</Button>}</div>
    </Dialog>}
    {deleteConfirmation && <Dialog title={t('cmsHistoryDeleteConfirmTitle', { number: deleteConfirmation.revisionNumber })}
      onClose={() => { if (!busy) { setDeleteConfirmation(null); setError(null) } }} className="cms-history-delete-confirm">
      <p>{t('cmsHistoryDeleteConfirmBody')}</p>
      {error && <p role="alert" className="cms-history-delete-error">{error}</p>}
      <div className="cms-media-dialog-actions">
        <Button disabled={busy} onClick={() => { setDeleteConfirmation(null); setError(null) }}>{t('cancel')}</Button>
        <Button variant="danger" loading={busy} disabled={busy} onClick={() => void removeRevision()}><Trash2 aria-hidden="true" />{t(busy ? 'cmsHistoryDeleting' : 'cmsHistoryDeleteConfirm')}</Button>
      </div>
    </Dialog>}
    {rollbackConfirmation && <Dialog title={t('cmsHistoryRollbackConfirmTitle', { number: rollbackConfirmation.revisionNumber })}
      onClose={() => { if (!busy) { setRollbackConfirmation(null); setError(null) } }} className="cms-history-delete-confirm">
      <p>{t('cmsHistoryRollbackConfirmBody', { number: rollbackConfirmation.revisionNumber })}</p>
      {error && <p role="alert" className="cms-history-delete-error">{error}</p>}
      <div className="cms-media-dialog-actions"><Button disabled={busy} onClick={() => { setRollbackConfirmation(null); setError(null) }}>{t('cancel')}</Button>
        <Button variant="primary" disabled={busy} onClick={() => void rollbackToRevision()}><RotateCcw aria-hidden="true" />{t('cmsHistoryRollback')}</Button></div>
    </Dialog>}
  </div>
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let amount = value / 1024
  let unit = 0
  while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit += 1 }
  return `${amount.toFixed(1)} ${units[unit]}`
}

function HistoryError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useTranslation()
  if (error instanceof DashboardApiError && error.status === 403) return <AccessDenied />
  if (error instanceof DashboardApiError && error.code === 'CMS_NOT_INITIALIZED') return <EmptyState title={t('cmsNotInitialized')} description={t('cmsNotInitializedBody')} />
  return <ErrorState title={t('cmsHistoryLoadFailed')} description={t(error instanceof DashboardApiError && error.status === 404 ? 'cmsHistoryUnavailable' : 'cmsLoadErrorBody')} onRetry={onRetry} />
}
function author(revision: CmsRevision, t: TFunction) { return revision.createdByName ?? (revision.createdBy ? t('cmsHistoryUnknownAuthor', { id: revision.createdBy.slice(0, 8) }) : t('cmsHistorySystem')) }
function changeLabel(revision: CmsRevision, t: TFunction) {
  const source = t(revision.source === 'initial-import' ? 'cmsHistoryInitial' : revision.source === 'restore' ? 'cmsHistoryRestoreSource' : revision.source === 'editor' ? 'cmsHistoryEdit' : 'cmsHistoryUnknownSource')
  const section = revision.change?.sectionId && cmsSectionForId(revision.change.sectionId)
  return [source, section ? t(section.label) : null, revision.change?.locale ? t(`cmsLocale_${revision.change.locale}`) : null].filter(Boolean).join(' · ')
}
function RevisionFlags({ revision, status }: { revision: CmsRevision; status?: CmsStatus }) {
  const { t } = useTranslation()
  const draft = status ? status.draft.id === revision.id : revision.isDraft
  const published = status ? status.published.id === revision.id : revision.isPublished
  return <span className="cms-history-flags">{draft && <span>{t('cmsDraft')}</span>}{published && <span>{t('cmsPublished')}</span>}{!draft && !published && <span>{t('cmsHistoryHistorical')}</span>}</span>
}

function fieldLabel(field: RevisionField, t: TFunction) {
  const schema = CMS_SECTION_EDITORS[field.section]
  const labels = new Map<string, MessageKey>()
  for (const definition of Object.values(CMS_SECTION_EDITORS)) for (const item of [...definition.fields, ...definition.collections.flatMap(collection => collection.fields)]) {
    const key = item.path.at(-1); if (typeof key === 'string') labels.set(key, item.label)
  }
  schema?.collections.forEach(collection => labels.set(collection.path, collection.label))
  const extra: Record<string, MessageKey> = { desktop: 'cmsAdvancedDesktop', mobile: 'cmsAdvancedMobile', tablet: 'cmsAdvancedTablet', image: 'cmsHistoryImage', '$order': 'cmsHistoryOrder',
    object_position: 'cmsHistoryPosition', mobile_breakpoint: 'cmsHistoryResponsive', decorative: 'cmsHistoryDecorative' }
  return field.path.map(token => token.startsWith('#') ? token.slice(1).replaceAll('-', ' ') : labels.has(token) ? t(labels.get(token)!) : extra[token] ? t(extra[token]) : token.replaceAll('_', ' ')).join(' / ')
}
function RevisionContent({ selected, baseline, section, locale }: { selected: CmsRevisionDetail; baseline?: CmsRevisionDetail; section: string; locale: string }) {
  const { t } = useTranslation()
  const rows = useMemo(() => baseline ? compareRevisionFields(baseline.snapshot.sections, selected.snapshot.sections)
    : revisionFields(selected.snapshot.sections).map(after => ({ key: revisionFieldKey(after), before: undefined, after })), [selected, baseline])
  const visible = rows.filter(row => {
    const field = row.after ?? row.before!
    return (section === 'all' || field.section === section) && (locale === 'all' || (locale === 'shared' ? !field.locale : field.locale === locale))
  })
  return <div className="cms-history-content">
    {baseline && <p role="status">{t('cmsHistoryDifferenceCount', { count: visible.length })}</p>}
    {visible.length === 0 && <p>{t(baseline && rows.length === 0 ? 'cmsHistoryNoDifferences' : 'cmsHistoryNoFilteredFields')}</p>}
    {cmsSectionDefinitions.filter(definition => visible.some(row => (row.after ?? row.before!).section === definition.id)).map(definition =>
      <details key={definition.id} open className="cms-history-section"><summary>{t(definition.label)}</summary>
        {visible.filter(row => (row.after ?? row.before!).section === definition.id).map(row => {
          const field = row.after ?? row.before!
          return <article className="cms-history-field" key={row.key}><h3>{fieldLabel(field, t)} <small>{field.locale ? t(`cmsLocale_${field.locale}`) : t('cmsHistoryShared')}</small></h3>
            <div className={`cms-history-values${baseline ? ' is-comparison' : ''}`}>
              {baseline && <div><strong>{t('cmsHistoryEarlier')} · {t('cmsHistoryRevision', { number: baseline.revisionNumber })}</strong><RevisionValue field={row.before} /></div>}
              <div><strong>{t('cmsHistorySelectedValue')} · {t('cmsHistoryRevision', { number: selected.revisionNumber })}</strong><RevisionValue field={row.after} /></div>
            </div></article>
        })}
      </details>)}
  </div>
}
function RevisionValue({ field }: { field?: RevisionField }) {
  const { t } = useTranslation()
  if (!field) return <p>{t('cmsHistoryMissing')}</p>
  if (field.kind === 'image' && isRevisionRecord(field.value)) return <HistoricalMedia reference={field.value} device={field.path.at(-1)} />
  const value = field.value
  return <div lang={field.locale} dir={field.locale ? field.locale === 'ar' ? 'rtl' : 'ltr' : undefined}>
    <p className="cms-history-text">{value == null ? t('cmsHistoryNotSet') : typeof value === 'boolean' ? t(value ? 'cmsHistoryYes' : 'cmsHistoryNo') : Array.isArray(value) ? value.join(' → ') || t('cmsHistoryNotSet') : String(value)}</p>
    {field.inherited && <small>{t('cmsHistoryFallback')}</small>}
  </div>
}

function HistoricalMedia({ reference, device }: { reference: Record<string, unknown>; device?: string }) {
  const { t } = useTranslation()
  const { session } = useDemoSession()
  const container = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!container.current || typeof IntersectionObserver === 'undefined') { setVisible(true); return }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect() }
    }, { rootMargin: '160px' })
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [])
  const candidates = [reference, ...(Array.isArray(reference.srcset) ? reference.srcset.filter(isRevisionRecord) : [])]
  const images = [...new Map(candidates.filter(item => typeof item.media_id === 'string').map(item => [String(item.media_id), item])).values()]
  const [index, setIndex] = useState(0)
  const image = images[index] ?? reference
  const id = String(image.media_id)
  const canRead = session?.permissions?.includes('cms.media.read') === true
  const canPreview = session?.permissions?.includes('cms.media.preview') === true
  const detail = useQuery({ queryKey: ['cms-media-detail', session?.userId, id], queryFn: ({ signal }) => cmsApi.mediaDetail(id, signal), enabled: canRead && visible, retry: false })
  const parentId = detail.data?.sourceMediaId
  const parent = useQuery({ queryKey: ['cms-media-detail', session?.userId, parentId], queryFn: ({ signal }) => cmsApi.mediaDetail(parentId!, signal), enabled: canRead && !!parentId, retry: false })
  const variant = parent.data?.variants.find(item => item.id === id && item.type === device) ?? parent.data?.variants.find(item => item.id === id)
  const mobileId = variant?.mobileSourceMediaId
  const mobile = useQuery({ queryKey: ['cms-media-detail', session?.userId, mobileId], queryFn: ({ signal }) => cmsApi.mediaDetail(mobileId!, signal), enabled: canRead && !!mobileId, retry: false })
  const [previewOpen, setPreviewOpen] = useState(false)
  const crop = variant && isRevisionRecord(variant.crop) ? variant.crop : null
  return <div className="cms-history-image" ref={container}>
    {images.length > 1 && <label>{t('cmsHistoryResponsive')}<select value={index} onChange={event => { setIndex(Number(event.currentTarget.value)); setPreviewOpen(false) }}>{images.map((item, position) => <option value={position} key={String(item.media_id)}>{String(item.width ?? '—')} px</option>)}</select></label>}
    {canPreview ? <><HistoricalPreview key={id} src={cmsApi.mediaPreviewUrl(id)} /><Button onClick={() => setPreviewOpen(true)}>{t('cmsHistoryPreview')}</Button></> : <p>{t('cmsMediaPreviewRestricted')}</p>}
    <p>{detail.data?.originalFilename ?? String(image.src)} · {String(image.width ?? detail.data?.width ?? '—')} × {String(image.height ?? detail.data?.height ?? '—')}</p>
    <details><summary>{t('cmsHistoryImageReference')}</summary><ul>{images.map(item => <li key={String(item.media_id)}>{String(item.width ?? '—')} px · <code>{String(item.src)}</code></li>)}</ul></details>
    {!canRead ? <p>{t('cmsHistoryMediaRestricted')}</p> : detail.isPending || (parentId && parent.isPending) ? <p role="status">{t('cmsMediaLoading')}</p>
      : detail.isError || parent.isError ? <p>{t('cmsHistoryMetadataUnavailable')}</p> : <details open><summary>{t('cmsHistoryImageSettings')}</summary>
        {variant ? <dl className="cms-history-image-settings"><dt>{t('cmsMediaProfile')}</dt><dd>{variant.profile} · v{variant.profileVersion}</dd>
          <dt>{t('cmsHistoryFocal')}</dt><dd dir="ltr">{variant.focalPoint ? `${variant.focalPoint.x}, ${variant.focalPoint.y}` : '—'}</dd>
          <dt>{t('cmsHistoryCrop')}</dt><dd>{crop && typeof crop.width === 'number' ? <span dir="ltr">{t('cmsHistoryManual')} · x {String(crop.x)}, y {String(crop.y)}, w {String(crop.width)}, h {String(crop.height)}</span> : t('cmsHistoryAutomatic')}</dd>
          <dt>{t('cmsHistoryMobileOverride')}</dt><dd>{mobileId ? mobile.data?.originalFilename ?? (mobile.isPending ? t('cmsMediaLoading') : t('cmsHistoryMetadataUnavailable')) : t('cmsHistoryNoMobileOverride')}</dd></dl>
          : <p>{t('cmsHistoryImported')}</p>}
        {reference.position != null && <p>{t('cmsHistoryPosition')}: {String(reference.position)}</p>}{reference.sizes != null && <p>{t('cmsHistorySizes')}: {String(reference.sizes)}</p>}
      </details>}
    {previewOpen && (variant && parentId ? <VariantPreviewDialog mediaId={parentId} variant={variant} onClose={() => setPreviewOpen(false)} />
      : <Dialog title={t('cmsHistoryPreview')} className="cms-media-variant-dialog" onClose={() => setPreviewOpen(false)}><HistoricalPreview src={cmsApi.mediaPreviewUrl(id)} full /></Dialog>)}
  </div>
}
function HistoricalPreview({ src, full = false }: { src: string; full?: boolean }) {
  const { t } = useTranslation()
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)
  return <div>{state === 'loading' && <p role="status">{t('cmsMediaLoading')}</p>}{state === 'error' ? <><p role="alert">{t('cmsMediaNoPreview')}</p><Button onClick={() => { setAttempt(value => value + 1); setState('loading') }}>{t('retry')}</Button></>
    : <img key={attempt} className={full ? 'cms-media-variant-full-image' : 'cms-history-thumbnail'} src={src} alt={t('cmsHistoryImage')} loading="lazy" onLoad={() => setState('ready')} onError={() => setState('error')} />}</div>
}
