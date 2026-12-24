import { ArrowLeft, ChevronLeft, ChevronRight, Copy, Download, Eye, FileImage, FileText, GripVertical, Maximize2, Minimize2, Minus, Plus, X } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { Suspense, lazy, useEffect, useId, useMemo, useState } from 'react'
import type { CSSProperties, PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useDashboardRepository, useDashboardSnapshot } from '../../data/use-dashboard-snapshot'
import type { DashboardRepository } from '../../data/dashboard-repository'
import { DashboardApiError, fetchPrivatePdfPreview, httpDashboard, apiMode, backendMode } from '../../data/http-dashboard'
import { fieldGroup } from '../../domain/recruitment'
import type { ApplicationId, ResumeId } from '../../domain/recruitment'
import { formatDate, formatNumber, normalizeLanguage } from '../../shared/i18n'
import { fieldLabels } from '../../shared/i18n/recruitment-labels'
import { useMediaQuery } from '../../shared/use-media-query'
import { Button, buttonClass } from '../../shared/ui/controls'
import { Avatar, EmptyState, ErrorState, Skeleton, StatusIndicator } from '../../shared/ui/feedback'
import { useCandidatesView } from '../candidates/candidates-state'
import { usePermissions } from '../../app/permissions'
import { ProfileActions } from '../administration/profile-actions'
import { AiAnalysis, CandidateInformation, isDuplicatePrimaryResume } from './profile-information'
import { adaptHttpProfile, buildProfile, candidateNeighbors, displayCountryName, initials } from './profile-model'
import type { CandidateProfileData } from './profile-model'
import './candidate-profile.css'

const PdfViewer = lazy(() => import('./pdf-viewer'))
const minPane = 35
const maxPane = 65
const boundPane = (value: number) => Math.min(maxPane, Math.max(minPane, Math.round(value)))

export type ResumeReader = Pick<DashboardRepository, 'getResumeContent'> | Pick<typeof httpDashboard, 'getResumePreview' | 'pdfDownloadUrl'>

export default function CandidateProfile() {
  const { id = '' } = useParams()
  const { t } = useTranslation()
  const [params, setParams] = useSearchParams()
  const { navigation } = useCandidatesView()
  const scenario = params.get('demoData')
  const local = useDashboardSnapshot(scenario, false, !apiMode)
  const applicationId = params.get('application')
  const remote = useQuery({ queryKey: ['api', 'candidate', id, applicationId], enabled: apiMode, retry: false,
    queryFn: async ({ signal }) => {
      try { return await httpDashboard.candidate(id, applicationId, signal) }
      catch (error) { if (error instanceof DashboardApiError && error.status === 404) return null; throw error }
    } })
  const query = apiMode ? remote : local
  const { getRepository } = useDashboardRepository(scenario)
  const listUrl = scenario ? `/candidates?${new URLSearchParams({ demoData: scenario })}` : '/candidates'
  const back = <Link className={`${buttonClass('ghost')} profile-back`} to={listUrl}><ArrowLeft className="directional" aria-hidden="true" />{t('backToCandidates')}</Link>
  const profile = apiMode ? remote.data && adaptHttpProfile(remote.data) : local.data && buildProfile(local.data, id, applicationId)

  const stateHeading = <div className="page-intro"><h1>{t('candidate')}</h1></div>
  if (query.isPending) return <div className="candidate-profile">{back}{stateHeading}<div className="profile-state profile-skeleton" role="status">
    <span className="sr-only">{t('candidateLoading')}</span><Skeleton /><Skeleton /><Skeleton />
  </div></div>
  if (query.isError) return <div className="candidate-profile">{back}{stateHeading}<div className="profile-state" role="alert">
    <ErrorState headingLevel={2} title={t('profileError')} description={t('profileErrorBody')} onRetry={() => { void query.refetch() }} />
  </div></div>
  if (!profile || !query.data) return <div className="candidate-profile">{back}{stateHeading}<div className="profile-state">
    <EmptyState headingLevel={2} title={t('candidateNotFound')} description={t('candidateNotFoundBody')} />
  </div></div>

  const neighbors = apiMode
    ? { previous: remote.data?.navigation?.previousId, next: remote.data?.navigation?.nextId }
    : local.data && candidateNeighbors(local.data, profile.candidate.id, navigation.current)
  const { previous, next } = neighbors ?? {}
  function selectApplication(applicationId: ApplicationId) {
    if (applicationId === profile?.selected?.application.id) return
    const nextParams = new URLSearchParams(params)
    nextParams.set('application', applicationId)
    setParams(nextParams, { preventScrollReset: true })
  }

  function urlFor(candidateId: string) {
    return `/candidates/${encodeURIComponent(candidateId)}${scenario ? `?${new URLSearchParams({ demoData: scenario })}` : ''}`
  }

  return (
    <div className="candidate-profile">
      <div className="profile-navigation">
        {back}
        <div className="profile-neighbors">
          {previous ? <Link className={buttonClass('secondary', true)} to={urlFor(previous)} aria-label={t('previousCandidate')} title={t('previousCandidate')}>
            <ChevronLeft className="directional" aria-hidden="true" />
          </Link> : <Button iconOnly disabled aria-label={t('previousCandidate')}><ChevronLeft className="directional" aria-hidden="true" /></Button>}
          {next ? <Link className={buttonClass('secondary', true)} to={urlFor(next)} aria-label={t('nextCandidate')} title={t('nextCandidate')}>
            <ChevronRight className="directional" aria-hidden="true" />
          </Link> : <Button iconOnly disabled aria-label={t('nextCandidate')}><ChevronRight className="directional" aria-hidden="true" /></Button>}
        </div>
      </div>
      <ProfileHeader profile={profile} />
      <ProfileWorkspace key={profile.candidate.id} profile={profile} selectApplication={selectApplication} repository={apiMode ? httpDashboard : getRepository()} />
    </div>
  )
}

function ProfileHeader({ profile }: { profile: CandidateProfileData }) {
  const { t, i18n } = useTranslation()
  const [referenceCopied, setReferenceCopied] = useState(false)
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const { candidate, selected, latest, resume } = profile
  const location = [candidate.submitted.city, displayCountryName(candidate.submitted.country, language)].filter(Boolean).join(language === 'ar' ? '، ' : ', ')
  const field = selected ? t(fieldLabels[fieldGroup(selected.application.preferredField)]) : t('unavailable')
  return (
    <header className="profile-heading">
      <div className="profile-identity">
        <Avatar initials={initials(candidate.submitted.name)} size="normal" lang={candidate.language ?? undefined} />
        <div><h1><bdi lang={candidate.language ?? undefined}>{candidate.submitted.name}</bdi></h1>
          <p>{candidate.submitted.email ? <bdi dir="ltr">{candidate.submitted.email}</bdi> : t('unavailable')}</p></div>
      </div>
      <dl className="profile-header-facts">
        <div><dt>{t('field')}</dt><dd>{field}</dd></div>
        <div><dt>{t('city')} / {t('country')}</dt><dd>{location ? <bdi lang={candidate.language ?? undefined}>{location}</bdi> : t('unavailable')}</dd></div>
        <div><dt>{t('latestApplication')}</dt><dd>{latest?.application.submittedAt ? <time dateTime={latest.application.submittedAt}>{formatDate(latest.application.submittedAt, language)}</time> : t('unavailable')}</dd></div>
        <div><dt>{t('status')}</dt><dd>{resume?.status ? <StatusIndicator status={resume.status} /> : t('analysisUnavailable')}</dd></div>
        {selected?.application.dynamicResponse?.reference && <div><dt>{t('applicationReference')}</dt><dd className="profile-application-reference">
          <bdi dir="ltr">{selected.application.dynamicResponse.reference}</bdi>
          <Button iconOnly type="button" variant="ghost" aria-label={t('copyApplicationReference')} title={t('copyApplicationReference')}
            onClick={() => { void navigator.clipboard.writeText(selected.application.dynamicResponse!.reference).then(() => {
              setReferenceCopied(true); window.setTimeout(() => setReferenceCopied(false), 1800)
            }).catch(() => setReferenceCopied(false)) }}><Copy size={15} aria-hidden="true" /></Button>
          {referenceCopied && <span className="sr-only" role="status">{t('applicationReferenceCopied')}</span>}
        </dd></div>}
      </dl>
    </header>
  )
}

function ProfileWorkspace({ profile, selectApplication, repository }: {
  profile: CandidateProfileData
  selectApplication: (id: ApplicationId) => void
  repository: ResumeReader
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const can = usePermissions()
  const canViewPdf = !backendMode || can('ats.resumes.view')
  const canDownload = !backendMode || can('ats.resumes.download')
  const desktop = useMediaQuery('(min-width: 1120px) and (min-height: 520px)')
  const [pane, setPane] = useState(53)
  const [expanded, setExpanded] = useState(false)
  const [openDocumentId, setOpenDocumentId] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<'information' | 'analysis' | 'documents'>('information')
  const tabsId = useId()
  const activeExpansion = desktop && expanded
  const id = profile.selected?.application.id
  const resume = profile.resume
  const changePane = (value: number) => setPane(boundPane(value))
  function drag(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const area = event.currentTarget.parentElement?.getBoundingClientRect()
    if (!area?.width) return
    const ratio = (event.clientX - area.left) / area.width * 100
    changePane(language === 'ar' ? 100 - ratio : ratio)
  }
  const documents = useMemo(() => {
    const result: Array<{ id: string; label: string; fileName: string; mediaType: string; size: number | null; url: string | null; canPreview: boolean; canDownload: boolean }> = []
    const response = profile.selected?.application.dynamicResponse
    const labels = new Map<string, string>()
    if (response) for (const section of response.configuration.sections ?? []) {
      const fields = Array.isArray(section.fields) ? section.fields : []
      for (const field of fields) {
        if (!field || typeof field !== 'object' || Array.isArray(field)) continue
        const item = field as Record<string, unknown>
        const localized = item.label && typeof item.label === 'object' ? item.label as Record<string, unknown> : {}
        const text = localized[language] ?? localized.en ?? localized.ar
        if (typeof item.key === 'string' && typeof text === 'string') labels.set(item.key, text)
      }
    }
    if (resume && (canViewPdf || canDownload)) result.push({
      id: `resume:${resume.id}`, label: labels.get('primary_resume') ?? t('originalResume'),
      fileName: resume.fileName ?? t('originalResume'), mediaType: 'application/pdf', size: null,
      url: httpDashboard.pdfDownloadUrl(resume.id), canPreview: canViewPdf, canDownload,
    })
    if (response && can('ats.applications.documents.read')) for (const document of response.documents) {
      // Phase 4B associates primary_resume to the same storage object as the ATS resume.
      // Other files are never deduplicated by filename or label.
      if (isDuplicatePrimaryResume(document.fieldKey, resume?.id, profile.selected?.application.resumeId)) continue
      result.push({
        id: `attachment:${document.id}`, label: labels.get(document.fieldKey) ?? t('otherDocument'),
        fileName: document.filename, mediaType: document.mediaType, size: document.size,
        url: document.downloadUrl ? safePrivateDocumentUrl(document.downloadUrl) : null,
        canPreview: Boolean(document.downloadUrl && safePrivateDocumentUrl(document.downloadUrl)), canDownload: Boolean(document.downloadUrl),
      })
    }
    return result
  }, [can, canDownload, canViewPdf, language, profile.selected, resume, t])
  const openDocument = documents.find(item => item.id === openDocumentId) ?? null
  const pdfDocument = openDocument?.mediaType === 'application/pdf'
  const imageDocument = openDocument?.mediaType === 'image/jpeg' || openDocument?.mediaType === 'image/png'
  const pdfReader = useMemo(() => openDocument?.id.startsWith('attachment:') ? ({
    getResumePreview: async (_id: string, signal: AbortSignal) => {
      const url = safePrivateDocumentUrl(openDocument.url ?? '')
      if (!url) throw new DashboardApiError(404, 'DOCUMENT_UNAVAILABLE')
      return fetchPrivatePdfPreview(url, signal, 10_000_000, ['application/pdf'])
    },
    pdfDownloadUrl: () => safePrivateDocumentUrl(openDocument.url ?? '') ?? '#',
  }) : repository, [openDocument, repository])
  const pdfResume = openDocument ? { id: (openDocument.id.split(':')[1] ?? openDocument.id) as ResumeId,
    fileName: openDocument.fileName, language: resume?.language ?? null, status: null, provider: null, analyzedAt: null, extracted: null } : null
  const adjuster = desktop && openDocumentId ? <div className="profile-pane-buttons">
    <Button iconOnly variant="ghost" aria-label={t('paneNarrow')} title={t('paneNarrow')} disabled={pane <= minPane} onClick={() => changePane(pane - 5)}><Minus aria-hidden="true" /></Button>
    <Button iconOnly variant="ghost" aria-label={t('paneWiden')} title={t('paneWiden')} disabled={pane >= maxPane} onClick={() => changePane(pane + 5)}><Plus aria-hidden="true" /></Button>
  </div> : null
  const tabNames = ['information', 'analysis', 'documents'] as const
  const selectedTab = <div className="profile-tab-content" role="tabpanel" id={`${tabsId}-panel-${activeTab}`}
    aria-labelledby={`${tabsId}-${activeTab}`} tabIndex={0}>
    {activeTab === 'information' ? <CandidateInformation profile={profile} selectApplication={selectApplication} /> :
      activeTab === 'analysis' ? <AiAnalysis profile={profile} /> :
        <DocumentsList documents={documents} openDocumentId={openDocumentId} onOpen={(documentId) => { setOpenDocumentId(documentId); setExpanded(false) }} />}
  </div>
  const tabs = <div className="profile-main-pane" hidden={activeExpansion}>
    <div className="profile-tablist" role="tablist" aria-label={t('candidateProfileSections')}>
      {([['information', t('candidateInformation')], ['analysis', t('aiAnalysis')], ['documents', t('profileDocuments')]] as const)
        .map(([tab, label]) => <button key={tab} id={`${tabsId}-${tab}`} type="button" role="tab"
          aria-controls={`${tabsId}-panel-${tab}`} aria-selected={activeTab === tab} tabIndex={activeTab === tab ? 0 : -1}
          onClick={() => setActiveTab(tab)} onKeyDown={(event) => {
            const current = tabNames.indexOf(tab)
            const rtl = language === 'ar'
            const next = event.key === 'ArrowRight' ? (current + (rtl ? -1 : 1) + tabNames.length) % tabNames.length :
              event.key === 'ArrowLeft' ? (current + (rtl ? 1 : -1) + tabNames.length) % tabNames.length :
                event.key === 'Home' ? 0 : event.key === 'End' ? tabNames.length - 1 : -1
            const target = tabNames[next]
            if (target) { event.preventDefault(); setActiveTab(target); document.getElementById(`${tabsId}-${target}`)?.focus() }
          }}>{label}</button>)}
    </div>
    <section className="profile-pane profile-tab-pane">
      {activeTab === 'information' && <header className="profile-pane-head"><h2>{t('candidateInformation')}</h2>{adjuster}</header>}
      {selectedTab}
    </section>
  </div>
  const viewer = openDocument ? <section className="profile-pane profile-document-viewer" aria-labelledby="profile-viewer-title">
    <header className="profile-pane-head">
      <div><h2 id="profile-viewer-title"><bdi>{openDocument.label}</bdi></h2><p><bdi>{openDocument.fileName}</bdi></p></div>
      <div className="profile-viewer-actions">
        {desktop && <Button iconOnly variant="ghost" aria-label={t(activeExpansion ? 'pdfRestore' : 'pdfExpand')}
          title={t(activeExpansion ? 'pdfRestore' : 'pdfExpand')} aria-pressed={activeExpansion} onClick={() => setExpanded(!expanded)}>
          {activeExpansion ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
        </Button>}
        {openDocument.url && openDocument.canDownload && <a className={buttonClass('ghost', true)} href={privateDocumentDownloadUrl(openDocument.url) ?? undefined} download
          aria-label={`${t('documentDownload')}: ${openDocument.fileName}`} title={t('documentDownload')}><Download aria-hidden="true" /></a>}
        <Button iconOnly variant="ghost" aria-label={t('closeDocumentPreview')} title={t('closeDocumentPreview')}
          onClick={() => { setOpenDocumentId(null); setExpanded(false) }}><X aria-hidden="true" /></Button>
      </div>
    </header>
    {!openDocument.canPreview ? <div className="pdf-message"><EmptyState title={t('accessDenied')} description={t('accessDeniedBody')} /></div> :
      pdfDocument && pdfResume ? <div className="profile-document-preview"><Suspense fallback={<p className="pdf-message" role="status">{t('pdfLoading')}</p>}>
        <PdfViewer key={openDocument.id} resume={pdfResume} repository={pdfReader} canDownload={false} />
      </Suspense></div> : imageDocument && openDocument.url ?
        <PrivateImagePreview key={openDocument.id} document={{ ...openDocument, url: openDocument.url }} /> :
        <div className="pdf-message"><p>{t('documentPreviewUnsupported')}</p><a className={buttonClass('secondary')} href={privateDocumentDownloadUrl(openDocument.url) ?? undefined} download>{t('documentDownload')}</a></div>}
  </section> : null
  return <>
    {backendMode && <ProfileActions candidateId={profile.candidate.id} applicationId={id} />}
    {profile.applications.length > 1 && !profile.selected && <p className="profile-pending" role="status">{t('selectHistoricalApplication')}</p>}
    {viewer && desktop ? <div className="profile-grid" data-expanded={activeExpansion}
      style={{ '--profile-columns': `minmax(0, ${pane}fr) 24px minmax(0, ${100 - pane}fr)` } as CSSProperties}>
      {tabs}
      <div className="profile-separator" hidden={activeExpansion} role="separator" tabIndex={activeExpansion ? -1 : 0}
        aria-orientation="vertical" aria-label={t('paneResize')} aria-controls="profile-information-pane"
        aria-valuemin={minPane} aria-valuemax={maxPane} aria-valuenow={pane}
        aria-valuetext={t('percentValue', { number: formatNumber(pane, language) })}
        onPointerDown={(event) => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId) }}
        onPointerMove={drag} onKeyDown={(event) => {
          const direction = language === 'ar' ? -1 : 1
          const values = { ArrowLeft: pane - 3 * direction, ArrowRight: pane + 3 * direction, Home: minPane, End: maxPane }
          if (event.key in values) { event.preventDefault(); changePane(values[event.key as keyof typeof values]) }
        }}><GripVertical aria-hidden="true" /></div>
      {viewer}
    </div> : <div className="profile-mobile-layout">{tabs}{viewer}</div>}
  </>
}

function DocumentsList({ documents, openDocumentId, onOpen }: {
  documents: Array<{ id: string; label: string; fileName: string; mediaType: string; size: number | null; url: string | null; canPreview: boolean; canDownload: boolean }>
  openDocumentId: string | null
  onOpen: (id: string) => void
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  return <section className="profile-section profile-documents-list" aria-label={t('profileDocuments')}>
    {documents.length ? documents.map(document => <div className="profile-document-row" key={document.id}>
      <div className="profile-document-meta">{document.mediaType.startsWith('image/') ? <FileImage aria-hidden="true" /> : <FileText aria-hidden="true" />}
        <span><bdi>{document.label}</bdi><small><bdi>{document.fileName}</bdi></small>
          <small>{documentTypeLabel(document.mediaType)}{document.size != null && ` · ${formatFileSize(document.size, language)}`}</small></span></div>
      <div className="profile-document-actions">
        <Button variant="ghost" disabled={!document.url} aria-pressed={openDocumentId === document.id}
          onClick={() => onOpen(document.id)}><Eye aria-hidden="true" />{t('viewDocument')}</Button>
        {document.url && document.canDownload && <a className={buttonClass('ghost', true)} href={privateDocumentDownloadUrl(document.url) ?? undefined} download
          aria-label={`${t('documentDownload')}: ${document.fileName}`} title={t('documentDownload')}><Download aria-hidden="true" /></a>}
      </div>
    </div>) : <p className="profile-document-empty">{t('noCandidateDocuments')}</p>}
  </section>
}

function safePrivateDocumentUrl(value: string) {
  try {
    const url = new URL(value, window.location.origin)
    if (url.origin !== window.location.origin || !/^\/api\/dashboard\/applications\/[A-Za-z0-9_-]+\/documents\/[A-Za-z0-9_-]+\/content$/u.test(url.pathname)) return null
    return url.pathname
  } catch {
    return null
  }
}

function privateDocumentDownloadUrl(value: string | null) {
  const url = value ? safePrivateDocumentUrl(value) : null
  return url ? `${url}?disposition=attachment` : null
}

function formatFileSize(size: number, language: 'ar' | 'en') {
  if (size < 1_000_000) return `${formatNumber(Math.max(1, Math.round(size / 1_000)), language)} KB`
  return `${formatNumber(size / 1_000_000, language)} MB`
}

function documentTypeLabel(mediaType: string) {
  return ({ 'application/pdf': 'PDF', 'image/jpeg': 'JPEG', 'image/png': 'PNG' } as Record<string, string>)[mediaType] ?? mediaType
}

function PrivateImagePreview({ document }: { document: { url: string; mediaType: string; fileName: string } }) {
  const { t } = useTranslation()
  const [source, setSource] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    let objectUrl: string | null = null
    async function load() {
      const url = safePrivateDocumentUrl(document.url ?? '')
      if (!url) { setFailed(true); return }
      try {
        const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
          headers: { Accept: document.mediaType } })
        if (!response.ok || response.headers.get('content-type')?.split(';')[0]?.trim() !== document.mediaType) throw new Error()
        const blob = await response.blob()
        if (!blob.size || blob.size > 10_000_000) throw new Error()
        objectUrl = URL.createObjectURL(blob)
        if (!controller.signal.aborted) setSource(objectUrl)
      } catch {
        if (!controller.signal.aborted) setFailed(true)
      }
    }
    void load()
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [document.mediaType, document.url])
  if (failed) return <div className="pdf-message" role="alert"><p>{t('documentPreviewError')}</p></div>
  if (!source) return <p className="pdf-message" role="status">{t('pdfLoading')}</p>
  return <div className="profile-image-preview"><img src={source} alt={document.fileName} /></div>
}
