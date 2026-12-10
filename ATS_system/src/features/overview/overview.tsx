import { ArrowRight } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router-dom'
import { useDashboardSnapshot } from '../../data/use-dashboard-snapshot'
import { httpDashboard, apiMode } from '../../data/http-dashboard'
import type { Overview as OverviewData } from '../../data/dashboard-dto'
import type { ResumeStatus } from '../../domain/recruitment'
import { fieldGroup } from '../../domain/recruitment'
import { formatDate, formatNumber, normalizeLanguage } from '../../shared/i18n'
import type { AppLanguage } from '../../shared/i18n'
import { fieldLabels } from '../../shared/i18n/recruitment-labels'
import { Select } from '../../shared/ui/controls'
import { DataTable, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '../../shared/ui/data-display'
import { EmptyState, ErrorState, Skeleton, StatusIndicator } from '../../shared/ui/feedback'
import { ApplicationActivity } from './application-activity'
import { overviewProjection, dateRanges } from './overview-model'
import type { DateRange } from './overview-model'
import './overview.css'

const rangeLabels = { '7': 'range7', '30': 'range30', '90': 'range90', all: 'rangeAll' } as const
const metricLabels = [
  { key: 'totalCandidates', scope: 'totalCandidatesScope' },
  { key: 'newApplications', scope: 'selectedPeriod' },
  { key: 'analyzedResumes', scope: 'selectedPeriod' },
  { key: 'awaitingResumes', scope: 'waitingScope' },
] as const
const queueStatuses = ['pending', 'processing', 'completed', 'retrying', 'failed'] as const satisfies readonly ResumeStatus[]

function Metrics({ model, language }: { model?: OverviewData; language: AppLanguage }) {
  const { t } = useTranslation()
  return (
    <dl className="overview-metrics">
      {metricLabels.map(({ key, scope }) => (
        <div className="overview-metric" key={key}>
          <dt>{t(key)}</dt>
          <dd className="metric-value">{model ? model[key] === null ? t('unavailable') : formatNumber(model[key], language) : <Skeleton />}</dd>
          <dd className="metric-scope">{t(scope)}</dd>
        </div>
      ))}
    </dl>
  )
}

function FieldDistribution({ fields, language }: { fields: OverviewData['fields']; language: AppLanguage }) {
  const { t } = useTranslation()
  const maximum = Math.max(1, ...(fields?.map(({ count }) => count) ?? []))
  return (
    <section className="overview-panel fields-panel" aria-labelledby="fields-title">
      <div className="overview-panel-heading">
        <h2 id="fields-title">{t('professionalFields')}</h2>
        <p>{t('fieldScope')}</p>
      </div>
      {fields?.length ? (
        <ol className="field-distribution">
          {fields.map(({ field, count }) => (
            <li key={field}>
              <div><span>{t(field === 'unspecified' ? 'fieldUnspecified' : fieldLabels[fieldGroup(field)])}</span><span>{formatNumber(count, language)}</span></div>
              <span className="field-bar" aria-hidden="true"><span style={{ inlineSize: `${count / maximum * 100}%` }} /></span>
            </li>
          ))}
        </ol>
      ) : <EmptyState title={t(fields ? 'periodEmpty' : 'unavailable')} />}
    </section>
  )
}

function ProcessingSummary({ model, language }: { model: OverviewData; language: AppLanguage }) {
  const { t } = useTranslation()
  return (
    <section className="overview-panel processing-panel" aria-labelledby="queue-title">
      <div className="overview-panel-heading">
        <h2 id="queue-title">{t('processingHeading')}</h2>
        <p>{t('processingScope')}</p>
      </div>
      {model.statusCounts && Object.values(model.statusCounts).some((count) => count !== 0) ? (
        <dl className="queue-summary">
          {queueStatuses.map((status) => (
            <div key={status}><dt><StatusIndicator status={status} /></dt><dd>{model.statusCounts?.[status] == null ? t('unavailable') : formatNumber(model.statusCounts[status], language)}</dd></div>
          ))}
        </dl>
      ) : <EmptyState title={t(model.statusCounts ? 'queueEmpty' : 'unavailable')} />}
      <Link className="overview-link queue-link" to="/ai-monitor">{t('viewMonitor')}<ArrowRight className="directional" aria-hidden="true" /></Link>
    </section>
  )
}

function RecentApplications({ recent, language }: { recent: OverviewData['recent']; language: AppLanguage }) {
  const { t } = useTranslation()
  return (
    <section className="overview-panel recent-panel" aria-labelledby="recent-title">
      <div className="overview-panel-heading overview-panel-heading--with-action">
        <h2 id="recent-title">{t('recentApplications')}</h2>
        <Link className="overview-link" to="/candidates">{t('viewCandidates')}<ArrowRight className="directional" aria-hidden="true" /></Link>
      </div>
      {recent?.length ? (
        <DataTable caption={t('recentApplications')}>
          <TableHeader>
            <TableRow>
              {(['candidateName', 'jobTitle', 'field', 'applicationDate', 'status'] as const).map((key) => (
                <TableHeading key={key}>{t(key)}</TableHeading>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {recent.map(({ applicationId, candidateId, candidateName, candidateLanguage, currentTitle, resumeLanguage, preferredField, submittedAt, analysisStatus }) => {
              const field = fieldLabels[fieldGroup(preferredField)]
              return (
                <TableRow key={applicationId}>
                  <TableCell><Link className="recent-candidate" to={`/candidates/${encodeURIComponent(candidateId)}`}><bdi lang={candidateLanguage ?? undefined}>{candidateName}</bdi></Link></TableCell>
                  <TableCell>{currentTitle ? <bdi lang={resumeLanguage ?? undefined}>{currentTitle}</bdi> : <span className="overview-muted">{t('unavailable')}</span>}</TableCell>
                  <TableCell>{t(field)}</TableCell>
                  <TableCell><time dateTime={submittedAt}>{formatDate(submittedAt, language)}</time></TableCell>
                  <TableCell>{analysisStatus ? <StatusIndicator status={analysisStatus} /> : t('unavailable')}</TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </DataTable>
      ) : <EmptyState title={t(recent ? 'periodEmpty' : 'unavailable')} description={recent ? t('periodEmptyBody') : undefined} />}
    </section>
  )
}

export default function Overview() {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const [range, setRange] = useState<DateRange>('30')
  const [searchParams] = useSearchParams()
  const local = useDashboardSnapshot(searchParams.get('demoData'), false, !apiMode)
  const remote = useQuery({ queryKey: ['api', 'overview', range], enabled: apiMode, retry: false,
    queryFn: ({ signal }) => httpDashboard.overview(range, signal) })
  const query = apiMode ? remote : local
  const model = useMemo(() => apiMode ? remote.data : local.data ? overviewProjection(local.data, range) : undefined, [remote.data, local.data, range])

  return (
    <div className="overview">
      <div className="overview-header">
        <div className="page-intro"><h1>{t('overview')}</h1><p>{t('overviewBody')}</p></div>
        <Select label={t('dateRange')} value={range} onChange={(event) => {
          const selected = dateRanges.find((option) => option === event.currentTarget.value)
          if (selected) setRange(selected)
        }}>
          {dateRanges.map((option) => <option key={option} value={option}>{t(rangeLabels[option])}</option>)}
        </Select>
      </div>

      {query.isError ? (
        <div className="overview-panel overview-state" role="alert">
          <ErrorState headingLevel={2} title={t('dashboardError')} description={t('dashboardErrorBody')} onRetry={() => { void query.refetch() }} />
        </div>
      ) : model ? (
        <>
          <Metrics model={model} language={language} />
          {model.totalCandidates !== 0 || model.statusCounts && Object.values(model.statusCounts).some((count) => count !== 0) ? (
            <>
              <div className="overview-grid">
                {model.activity && model.bucketDays !== null ? <ApplicationActivity activity={model.activity} bucketDays={model.bucketDays} language={language} />
                  : <div className="overview-panel overview-state"><EmptyState title={t('unavailable')} /></div>}
                <FieldDistribution fields={model.fields} language={language} />
              </div>
              <div className="overview-grid">
                <RecentApplications recent={model.recent} language={language} />
                <ProcessingSummary model={model} language={language} />
              </div>
            </>
          ) : <div className="overview-panel overview-state"><EmptyState headingLevel={2} title={t('dashboardEmpty')} description={t('dashboardEmptyBody')} /></div>}
        </>
      ) : (
        <div role="status" className="overview-loading">
          <span className="sr-only">{t('dashboardLoading')}</span>
          <div aria-hidden="true">
            <Metrics language={language} />
            <div className="overview-grid">
              <div className="overview-panel"><Skeleton /><Skeleton /><Skeleton className="chart-skeleton" /></div>
              <div className="overview-panel"><Skeleton /><Skeleton /><Skeleton /><Skeleton /></div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
