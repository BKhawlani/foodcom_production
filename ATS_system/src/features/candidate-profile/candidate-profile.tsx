import { ArrowLeft, ChevronLeft, ChevronRight, GripVertical, Maximize2, Minimize2, Minus, Plus } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { Suspense, lazy, useState } from 'react'
import type { CSSProperties, PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { useDashboardRepository, useDashboardSnapshot } from '../../data/use-dashboard-snapshot'
import type { DashboardRepository } from '../../data/dashboard-repository'
import { DashboardApiError, httpDashboard, apiMode, backendMode } from '../../data/http-dashboard'
import { fieldGroup } from '../../domain/recruitment'
import type { ApplicationId } from '../../domain/recruitment'
import { formatDate, formatNumber, normalizeLanguage } from '../../shared/i18n'
import { fieldLabels } from '../../shared/i18n/recruitment-labels'
import { useMediaQuery } from '../../shared/use-media-query'
import { Button, Select, buttonClass } from '../../shared/ui/controls'
import { Tabs } from '../../shared/ui/data-display'
import { Avatar, EmptyState, ErrorState, Skeleton, StatusIndicator } from '../../shared/ui/feedback'
import { useCandidatesView } from '../candidates/candidates-state'
import { usePermissions } from '../../app/permissions'
import { ProfileActions } from '../administration/profile-actions'
import { ProfileInformation } from './profile-information'
import { adaptHttpProfile, buildProfile, candidateNeighbors, initials } from './profile-model'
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
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const { candidate, selected, latest, resume } = profile
  const title = resume?.extracted?.currentTitle
  const location = [candidate.submitted.city, candidate.submitted.country].filter(Boolean).join(language === 'ar' ? '، ' : ', ')
  const field = selected ? t(fieldLabels[fieldGroup(selected.application.preferredField)]) : t('unavailable')
  return (
    <header className="profile-heading">
      <div className="profile-identity">
        <Avatar initials={initials(candidate.submitted.name)} size="normal" lang={candidate.language ?? undefined} />
        <div><h1><bdi lang={candidate.language ?? undefined}>{candidate.submitted.name}</bdi></h1>
          <p>{title ? <bdi lang={resume?.language ?? undefined}>{title}</bdi> : t('unavailable')}</p></div>
      </div>
      <dl className="profile-header-facts">
        <div><dt>{t('field')}</dt><dd>{field}</dd></div>
        <div><dt>{t('city')} / {t('country')}</dt><dd>{location ? <bdi lang={candidate.language ?? undefined}>{location}</bdi> : t('unavailable')}</dd></div>
        <div><dt>{t('latestApplication')}</dt><dd>{latest?.application.submittedAt ? <time dateTime={latest.application.submittedAt}>{formatDate(latest.application.submittedAt, language)}</time> : t('unavailable')}</dd></div>
        <div><dt>{t('status')}</dt><dd>{resume?.status ? <StatusIndicator status={resume.status} /> : t('analysisUnavailable')}</dd></div>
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

  const adjuster = desktop ? (
    <div className="profile-pane-buttons">
      <Button iconOnly variant="ghost" aria-label={t('paneNarrow')} title={t('paneNarrow')} disabled={pane <= minPane} onClick={() => changePane(pane - 5)}><Minus aria-hidden="true" /></Button>
      <Button iconOnly variant="ghost" aria-label={t('paneWiden')} title={t('paneWiden')} disabled={pane >= maxPane} onClick={() => changePane(pane + 5)}><Plus aria-hidden="true" /></Button>
    </div>
  ) : null
  const information = (
    <section className="profile-pane profile-info" id="profile-information-pane" hidden={activeExpansion} aria-labelledby="profile-information-title">
      <header className="profile-pane-head"><h2 id="profile-information-title">{t('candidateInformation')}</h2>{adjuster}</header>
      <div className="profile-info-scroll" role="region" aria-label={t('candidateInformation')} tabIndex={0}>
        <ProfileInformation profile={profile} selectApplication={selectApplication} />
      </div>
    </section>
  )
  const pdf = (
    <section className="profile-pane profile-pdf" aria-labelledby="profile-pdf-title">
      <header className="profile-pane-head">
        <div><h2 id="profile-pdf-title">{t('originalResume')}</h2>
          {resume && <p><bdi>{resume.fileName}</bdi></p>}</div>
        {desktop && <Button iconOnly variant="ghost" aria-label={t(activeExpansion ? 'pdfRestore' : 'pdfExpand')}
          title={t(activeExpansion ? 'pdfRestore' : 'pdfExpand')} aria-pressed={activeExpansion} onClick={() => setExpanded(!expanded)}>
          {activeExpansion ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
        </Button>}
      </header>
      {!canViewPdf ? <div className="pdf-message"><EmptyState title={t('accessDenied')} description={t('accessDeniedBody')} />
        {resume && canDownload && <a className={buttonClass('secondary')} href={httpDashboard.pdfDownloadUrl(resume.id)}>{t('pdfDownload')}</a>}</div> : resume ? <Suspense fallback={<p className="pdf-message" role="status">{t('pdfLoading')}</p>}>
        <PdfViewer key={resume.id} resume={resume} repository={repository} canDownload={canDownload} />
      </Suspense> : <div className="pdf-message"><EmptyState title={t('pdfMissing')} description={t('pdfMissingBody')} /></div>}
    </section>
  )
  return (
    <>
      {backendMode && <ProfileActions candidateId={profile.candidate.id} applicationId={id} />}
      {id && <div className="profile-application-picker">
        <Select label={t('selectedApplication')} value={id} onChange={(event) => {
          const entry = profile.applications.find(({ application }) => application.id === event.currentTarget.value)
          if (entry) selectApplication(entry.application.id)
        }}>
          {profile.applications.map(({ application }) => (
            <option key={application.id} value={application.id}>
              {application.submittedAt ? formatDate(application.submittedAt, language) : t('unavailable')} · {application.id}{profile.latest?.application.id === application.id ? ` · ${t('latest')}` : ''}
            </option>
          ))}
        </Select>
      </div>}
      {desktop ? (
        <div className="profile-grid" data-expanded={activeExpansion} style={{ '--profile-columns': `minmax(0, ${pane}fr) 24px minmax(0, ${100 - pane}fr)` } as CSSProperties}>
          {information}
          <div className="profile-separator" hidden={activeExpansion} role="separator" tabIndex={activeExpansion ? -1 : 0}
            aria-orientation="vertical" aria-label={t('paneResize')} aria-controls="profile-information-pane"
            aria-valuemin={minPane} aria-valuemax={maxPane} aria-valuenow={pane}
            aria-valuetext={t('percentValue', { number: formatNumber(pane, language) })}
            onPointerDown={(event) => { if (event.button === 0) event.currentTarget.setPointerCapture(event.pointerId) }}
            onPointerMove={drag}
            onKeyDown={(event) => {
              const direction = language === 'ar' ? -1 : 1
              const values = { ArrowLeft: pane - 3 * direction, ArrowRight: pane + 3 * direction, Home: minPane, End: maxPane }
              if (event.key in values) {
                event.preventDefault()
                changePane(values[event.key as keyof typeof values])
              }
            }}>
            <GripVertical aria-hidden="true" />
          </div>
          {pdf}
        </div>
      ) : (
        <div className="profile-mobile-layout">
          <Tabs label={t('candidate')} mountActiveOnly tabs={[
            { id: 'information', label: t('candidateInformation'), content: information },
            { id: 'resume', label: t('originalResume'), content: pdf },
          ]} />
        </div>
      )}
    </>
  )
}
