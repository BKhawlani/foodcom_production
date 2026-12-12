import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { MockDataScenario } from '../../data/mock-dashboard-repository'
import { syntheticProviders } from '../../data/synthetic-ai-config'
import { canRetryTask } from '../../domain/recruitment'
import { formatDate, formatNumber, normalizeLanguage } from '../../shared/i18n'
import type { AppLanguage, MessageKey } from '../../shared/i18n'
import { Button } from '../../shared/ui/controls'
import { ErrorState, StatusIndicator } from '../../shared/ui/feedback'
import { Dialog } from '../../shared/ui/overlays'
import type { QueueDisplayRow } from './queue-model'

export function candidateTaskUrl(owner: NonNullable<QueueDisplayRow['owner']>, scenario: MockDataScenario) {
  const params = new URLSearchParams()
  if (owner.applicationId) params.set('application', owner.applicationId)
  if (scenario !== 'default') params.set('demoData', scenario)
  return `/candidates/${encodeURIComponent(owner.candidate.id)}${params.size ? `?${params}` : ''}`
}

export function QueueTimestamp({ date, language, unavailable }: { date: string | null; language: AppLanguage; unavailable: string }) {
  return date ? <time dateTime={date}>{formatDate(date, language, 'timestamp')}</time> : <span className="queue-muted">{unavailable}</span>
}

export function QueueDetails({ row, scenario, admin, candidateLink = true, retrying, feedback, onRetry, onClose, loading, failed, reload }: {
  row: QueueDisplayRow | undefined
  loading?: boolean
  failed?: boolean
  reload?: () => void
  scenario: MockDataScenario
  admin: boolean
  candidateLink?: boolean
  retrying: boolean
  feedback: 'success' | 'error' | null
  onRetry: () => void
  onClose: () => void
}) {
  const { t, i18n } = useTranslation()
  const retryHelp = useId()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const unavailable = t('unavailable')
  const timestamp = (date: string | null) => <QueueTimestamp date={date} language={language} unavailable={unavailable} />
  const task = row?.task
  const canRetry = admin && task?.status && canRetryTask(task.status)
  const owner = row?.owner
  const facts: [MessageKey, ReactNode][] = task ? [
    ['queueId', <bdi dir="ltr">{task.id}</bdi>],
    ['candidateName', owner?.candidate.submitted.name ? !candidateLink ? <bdi>{owner.candidate.submitted.name}</bdi> : <Link className="queue-candidate-link" to={candidateTaskUrl(owner, scenario)}><bdi lang={owner.candidate.language ?? undefined}>{owner.candidate.submitted.name}</bdi></Link> : unavailable],
    ['queueResumeId', task.resumeId ? <bdi dir="ltr">{task.resumeId}</bdi> : unavailable],
    ['queueStatus', task.status ? <StatusIndicator status={task.status} /> : unavailable],
    ['analysisProvider', task.provider ? <bdi>{syntheticProviders[task.provider].name}</bdi> : t('queueUnassigned')],
    ['analysisModel', task.model ? <bdi dir="ltr">{task.model}</bdi> : unavailable],
    ['analysisAttempts', task.attempts === null ? unavailable : formatNumber(task.attempts, language)],
    ['queueQueued', timestamp(task.queuedAt)],
    ['queueStarted', timestamp(task.startedAt)],
    ['queueFinished', timestamp(task.finishedAt)],
    ['queueRetryAt', timestamp(task.retryAt)],
    ['analysisIssue', task.lastErrorCode === 'PROVIDER_TIMEOUT' ? t('analysisTimeout')
      : task.lastErrorCode ? t('queueUnknownIssue') : unavailable],
  ] : []

  return (
    <Dialog open={Boolean(task || loading || failed)} title={t('analysisDetails')} onClose={onClose}
      footer={canRetry && <Button variant="primary" loading={retrying} aria-describedby={retryHelp}
        onClick={onRetry}>{t('queueRetryAction')}</Button>}>
      {loading && <p role="status">{t('loading')}</p>}
      {failed && <div role="alert"><ErrorState title={t('queueError')} description={t('queueErrorBody')} onRetry={reload} /></div>}
      {task && <dl className="queue-detail-facts">
        {facts.map(([label, value]) => <div key={label}><dt>{t(label)}</dt><dd>{value}</dd></div>)}
      </dl>}
      {feedback && <p className="queue-retry-feedback" role={feedback === 'error' ? 'alert' : 'status'}>
        {t(feedback === 'error' ? 'queueRetryError' : 'queueRetrySuccess')}
      </p>}
      {canRetry && <p id={retryHelp} className="queue-retry-help">{t('queueRetryHelp')}</p>}
    </Dialog>
  )
}
