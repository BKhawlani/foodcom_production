import { useEffect, useId, useState } from 'react'
import { Check, Clock3, MessageSquareText, MoreHorizontal, Trash2, XCircle } from 'lucide-react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { management } from '../../data/management-api'
import type { InterviewInput, ManagedApplication, OperationalCandidate } from '../../data/management-api'
import { usePermissions } from '../../app/permissions'
import { Button, Input } from '../../shared/ui/controls'
import { Dialog, DropdownMenu } from '../../shared/ui/overlays'
import type { MessageKey } from '../../shared/i18n'
import { DateText, Issue, ListState, useWork } from './workspace'

export const transitions: Record<string, readonly string[]> = {
  NEW: ['RECEIVED', 'UNDER_REVIEW', 'INTERVIEW_REQUESTED', 'INTERVIEW_SCHEDULED', 'ACCEPTED', 'NOT_SELECTED', 'CLOSED'],
  RECEIVED: ['UNDER_REVIEW', 'INTERVIEW_REQUESTED', 'INTERVIEW_SCHEDULED', 'ACCEPTED', 'NOT_SELECTED', 'CLOSED'],
  UNDER_REVIEW: ['INTERVIEW_REQUESTED', 'INTERVIEW_SCHEDULED', 'ACCEPTED', 'NOT_SELECTED', 'CLOSED'],
  INTERVIEW_REQUESTED: ['INTERVIEW_SCHEDULED', 'UNDER_REVIEW', 'ACCEPTED', 'NOT_SELECTED', 'CLOSED'],
  INTERVIEW_SCHEDULED: ['INTERVIEW_REQUESTED', 'UNDER_REVIEW', 'ACCEPTED', 'NOT_SELECTED', 'CLOSED'],
  ACCEPTED: [], NOT_SELECTED: [], CLOSED: [],
}

function statusLabel(status: string): MessageKey {
  return status === 'UNDER_REVIEW' ? 'workflowReview' : status === 'CLOSED' ? 'workflowClosed' :
    status === 'INTERVIEW_REQUESTED' ? 'workflowInterviewRequested' : status === 'INTERVIEW_SCHEDULED' ? 'workflowInterviewScheduled' :
      status === 'ACCEPTED' ? 'workflowAccepted' : status === 'NOT_SELECTED' ? 'workflowNotSelected' :
        status === 'NEW' || status === 'RECEIVED' ? 'workflowReceived' : 'unavailable'
}

export function ProfileActions({ candidateId, applicationId }: { candidateId: string; applicationId?: string }) {
  const { t } = useTranslation()
  const formId = useId()
  const can = usePermissions()
  const work = useWork('api')
  const client = useQueryClient()
  const navigate = useNavigate()
  const [pane, setPane] = useState<'candidate' | 'application' | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [workflowCanSave, setWorkflowCanSave] = useState(false)
  const candidate = useQuery({ queryKey: ['management-profile', candidateId], enabled: pane === 'candidate', retry: false,
    queryFn: ({ signal }) => management.candidate(candidateId, signal) })
  const application = useQuery({ queryKey: ['management-profile', applicationId], enabled: pane === 'application' && !!applicationId, retry: false,
    queryFn: ({ signal }) => management.application(applicationId!, signal) })
  const history = useQuery({ queryKey: ['management-profile', 'history', applicationId], enabled: pane === 'application' && !!applicationId,
    queryFn: ({ signal }) => management.history(applicationId!, signal), retry: false })
  const interview = useQuery({ queryKey: ['management-profile', 'interview', applicationId], enabled: pane === 'application' && !!applicationId,
    queryFn: ({ signal }) => management.interview(applicationId!, signal), retry: false })
  const canEditApplication = can('ats.applications.update')
  const hasForm = pane === 'candidate' ? !!candidate.data : pane === 'application' && !!application.data && canEditApplication
  function saved(close = false) {
    void client.invalidateQueries({ queryKey: ['management-profile'] })
    void client.invalidateQueries({ queryKey: ['api', 'candidates'] })
    if (close) setPane(null)
  }
  return <>
    <div className="admin-actions">
      {can('ats.candidates.update') && <Button onClick={() => work.close(() => setPane('candidate'))}>{t('candidateCorrect')}</Button>}
      {applicationId && can('ats.applications.read') && <Button onClick={() => { setWorkflowCanSave(false); work.close(() => setPane('application')) }}>
        {t('applicationManage')}</Button>}
      {can('ats.candidates.delete') && <DropdownMenu label={t('candidateActions')} trigger={<MoreHorizontal aria-hidden="true" />} items={[
        { id: 'delete-candidate', label: t('deleteCandidate'), icon: <Trash2 size={16} aria-hidden="true" />,
          onSelect: () => { work.close(); setPane(null); setDeleteOpen(true) } },
      ]} />}
      {work.success && <span role="status">{t('adminSaved')}</span>}
    </div>
    <Dialog open={!!pane} title={t(pane === 'candidate' ? 'candidateCorrect' : 'applicationManage')}
      showCancel={hasForm}
      footer={hasForm && (pane === 'candidate' ? <Button type="submit" variant="primary" form={formId} loading={work.pending}>{t('adminSave')}</Button> :
        <Button type="submit" variant="primary" form={formId} loading={work.pending} disabled={!workflowCanSave || work.pending}>{t('applicationSaveChanges')}</Button>)}
      protectChanges={hasForm && !work.pending} onClose={() => work.close(() => setPane(null))}>
      <Issue error={work.error} />
      {pane === 'candidate' && <>
        <p>{t('candidateCorrectBody')}</p>
        <ListState pending={candidate.isPending} error={candidate.error} empty={false} retry={() => void candidate.refetch()} />
        {candidate.data && <Correction key={candidate.data.id} id={formId} item={candidate.data}
          save={body => void work.perform(() => management.correctCandidate(body, work.csrf), () => saved(true))} />}
      </>}
      {pane === 'application' && <div className="admin-form">
        <ListState pending={application.isPending} error={application.error} empty={false} retry={() => void application.refetch()} />
          {application.data && (canEditApplication ?
          <ApplicationForm key={`${application.data.id}:${application.data.status}:${interview.data?.updated_at ?? ''}`} id={formId} item={application.data}
            interview={interview.data} pending={work.pending} onCanSave={setWorkflowCanSave}
            save={body => void work.perform(() => management.updateWorkflow(application.data!.id, body, work.csrf), () => saved(true))} /> :
          <dl className="admin-details"><dt>{t('adminStatus')}</dt><dd>{t(statusLabel(application.data.status))}</dd>
            <dt>{t('applicationNotes')}</dt><dd><bdi>{application.data.notes ?? t('unavailable')}</bdi></dd></dl>)}
        {canEditApplication && applicationId && <ListState pending={interview.isPending} error={interview.error} empty={false} retry={() => void interview.refetch()} />}
        <h3>{t('workflowHistory')}</h3>
        <ListState pending={history.isPending} error={history.error} empty={history.data?.length === 0} retry={() => void history.refetch()} />
        {history.data?.map(entry => <div key={entry.id} className="admin-panel admin-section">
          <div>{entry.new_status ? t(statusLabel(entry.new_status)) : t('workflowNoteUpdate')}</div>
          <DateText value={entry.created_at} />
        </div>)}
      </div>}
    </Dialog>
    <Dialog open={deleteOpen} title={t('deleteCandidateConfirmTitle')} onClose={() => { if (!work.pending) { setDeleteOpen(false); work.close() } }}
      footer={<>
        <Button onClick={() => { setDeleteOpen(false); work.close() }} disabled={work.pending}>{t('cancel')}</Button>
        <Button variant="danger" loading={work.pending} disabled={work.pending} onClick={() => void work.perform(
          () => management.deleteCandidate(candidateId, work.csrf), () => {
            setDeleteOpen(false)
            void client.invalidateQueries({ queryKey: ['api'] })
            navigate('/candidates', { state: { candidateDeleted: true } })
          })}>{t('deleteCandidateConfirmAction')}</Button>
      </>}
    >
      <p>{t('deleteCandidateConfirmBody')}</p>
      <Issue error={work.error} />
    </Dialog>
  </>
}

function Correction({ id, item, save }: { id: string; item: OperationalCandidate; save: (item: OperationalCandidate) => void }) {
  const { t } = useTranslation()
  const fields = [
    ['name', 'adminName', 150], ['email', 'email', 254], ['phone', 'phone', 16],
    ['nationality', 'nationality', 120], ['country', 'country', 120], ['city', 'city', 120],
  ] as const
  return <form id={id} className="admin-form" onSubmit={event => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const value = (key: string) => String(data.get(key) ?? '').trim() || null
    const name = value('name')
    if (!name) return
    save({ id: item.id, name, email: value('email'), phone: value('phone'),
      nationality: value('nationality'), country: value('country'), city: value('city') })
  }}>
    {fields.map(([key, label, length]) => <Input key={key} name={key} label={t(label)} defaultValue={item[key] ?? ''}
      maxLength={length} required={key === 'name'} type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'}
      pattern={key === 'phone' ? '[+][1-9][0-9]{6,14}' : undefined} />)}
  </form>
}

type WorkflowStatus = 'UNDER_REVIEW' | 'INTERVIEW_REQUESTED' | 'INTERVIEW_SCHEDULED' | 'ACCEPTED' | 'NOT_SELECTED'
const actionStatuses: Array<{ status: WorkflowStatus; label: MessageKey; icon: typeof Clock3 }> = [
  { status: 'UNDER_REVIEW', label: 'applicationActionReview', icon: Clock3 },
  { status: 'INTERVIEW_SCHEDULED', label: 'applicationActionInterview', icon: MessageSquareText },
  { status: 'ACCEPTED', label: 'applicationActionAccept', icon: Check },
  { status: 'NOT_SELECTED', label: 'applicationActionReject', icon: XCircle },
]

function dateTimeInZone(value: string | null | undefined, zone: string) {
  if (!value) return ''
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value))
      .filter(part => part.type !== 'literal').map(part => [part.type, part.value]))
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`
  } catch { return '' }
}

function dateTimeToIso(value: string, zone: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/u.exec(value)
  if (!match) return null
  try {
    const desired = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]))
    let instant = desired
    for (let index = 0; index < 3; index += 1) {
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit',
        day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date(instant)).filter(part => part.type !== 'literal').map(part => [part.type, part.value]))
      instant += desired - Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second))
    }
    const result = new Date(instant).toISOString()
    return dateTimeInZone(result, zone) === value ? result : null
  } catch { return null }
}

function ApplicationForm({ id, item, interview, pending, onCanSave, save }: { id: string; item: ManagedApplication;
  interview: Awaited<ReturnType<typeof management.interview>> | undefined; pending: boolean;
  onCanSave: (canSave: boolean) => void; save: (body: { status: string; notes: string | null; interview?: InterviewInput }) => void }) {
  const { t } = useTranslation()
  const [status, setStatus] = useState(item.status)
  const [notes, setNotes] = useState(item.notes ?? '')
  const originalMethod = interview?.interview_type || 'online'
  const originalZone = interview?.timezone ?? 'Asia/Riyadh'
  const originalDateTime = dateTimeInZone(interview?.scheduled_at, originalZone)
  const [method, setMethod] = useState(originalMethod)
  const [scheduledAt, setScheduledAt] = useState(originalDateTime)
  const [timeZone, setTimeZone] = useState(originalZone)
  const [location, setLocation] = useState(interview?.location ?? '')
  const [meetingLink, setMeetingLink] = useState(interview?.meeting_link ?? '')
  const [instructions, setInstructions] = useState(interview?.instructions ?? '')
  const [cancelInterview, setCancelInterview] = useState(false)
  const [confirmStatus, setConfirmStatus] = useState<WorkflowStatus | null>(null)
  const [validation, setValidation] = useState('')
  const originalStatus = item.status
  const originalNotes = item.notes ?? ''
  const interviewActive = Boolean(interview && interview.status !== 'cancelled')
  const currentInterviewInput = Boolean(interviewActive) && (
    method !== originalMethod || scheduledAt !== originalDateTime ||
    timeZone !== originalZone || location !== (interview?.location ?? '') || meetingLink !== (interview?.meeting_link ?? '') ||
    instructions !== (interview?.instructions ?? ''))
  const requestingInterview = status === 'INTERVIEW_SCHEDULED'
  const showInterview = requestingInterview || interviewActive
  const scheduleIso = dateTimeToIso(scheduledAt, timeZone)
  let onlineLinkValid = false
  try { const url = new URL(meetingLink); onlineLinkValid = url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password } catch { /* field is incomplete */ }
  const methodValid = method === 'in_person' ? Boolean(location.trim()) : method === 'online' ? onlineLinkValid :
    method === 'telephone' ? Boolean(location.trim()) : Boolean(location.trim() || onlineLinkValid)
  const interviewValid = Boolean(scheduleIso && timeZone.trim() && methodValid)
  const needsInterviewDetails = requestingInterview || (currentInterviewInput && showInterview)
  const dirty = status !== originalStatus || notes !== originalNotes || cancelInterview ||
    (currentInterviewInput && showInterview)
  const valid = !needsInterviewDetails || interviewValid
  useEffect(() => { onCanSave(dirty && valid && !pending) }, [dirty, valid, pending, onCanSave])

  function commit(finalStatus: WorkflowStatus) {
    const wantsInterview = finalStatus === 'INTERVIEW_SCHEDULED'
    if ((wantsInterview || currentInterviewInput) && !interviewValid) { setValidation(t('interviewCompleteDetailsRequired')); return }
    if (cancelInterview && !interviewActive) { setValidation(t('interviewNothingToCancel')); return }
    const committedStatus = finalStatus === 'INTERVIEW_REQUESTED' && currentInterviewInput ? 'INTERVIEW_SCHEDULED' : finalStatus
    const body: { status: string; notes: string | null; interview?: InterviewInput } = {
      status: cancelInterview ? 'UNDER_REVIEW' : committedStatus, notes: notes.trim() || null,
    }
    if (cancelInterview && interview) body.interview = { status: 'cancelled', interviewType: method,
      scheduledAt: interview.scheduled_at, timeZone: interview.timezone, location: interview.location, meetingLink: interview.meeting_link,
      instructions: instructions.trim() || null }
    else if (wantsInterview || currentInterviewInput) body.interview = { status: 'scheduled', interviewType: method,
      scheduledAt: scheduleIso, timeZone, location: location.trim() || null, meetingLink: meetingLink.trim() || null,
      instructions: instructions.trim() || null }
    setValidation('')
    setConfirmStatus(null)
    save(body)
  }

  const allowed = transitions[item.status] ?? []
  return <>
    <form id={id} className="admin-form application-workflow-form" onSubmit={event => {
      event.preventDefault()
      if (!dirty || !valid) { if (!valid) setValidation(t('interviewCompleteDetailsRequired')); return }
      if (status === 'ACCEPTED' || status === 'NOT_SELECTED') setConfirmStatus(status)
      else commit(status as WorkflowStatus)
    }}>
      <section className="application-workflow-current"><h3>{t('applicationCurrentStatus')}</h3><p className="admin-status-current"><strong>{t('adminStatus')}:</strong> {t(statusLabel(item.status))}</p></section>
      <section className="application-workflow-status"><h3>{t('applicationUpdateStatus')}</h3>
        <div className="application-workflow-actions" role="radiogroup" aria-label={t('applicationUpdateStatus')}>
          {actionStatuses.map(option => {
            const Icon = option.icon
            const permitted = allowed.includes(option.status) || item.status === option.status
            return <label className={`application-workflow-choice${status === option.status ? ' is-selected' : ''}`} key={option.status}>
              <input type="radio" name="application-workflow-status" value={option.status} checked={status === option.status}
                disabled={!permitted || pending} onChange={() => { setStatus(option.status); setCancelInterview(false); setValidation('') }} />
              <Icon aria-hidden="true" /><span>{t(option.label)}</span>
            </label>
          })}
        </div>
      </section>
      {showInterview && <section className="application-workflow-interview"><header><div><h3>{t('interviewManage')}</h3>
        {interview && <p>{t('interviewStatus')}: {t(interview.status === 'cancelled' ? 'interviewCancel' : interview.status === 'scheduled' ? 'workflowInterviewScheduled' : 'workflowInterviewRequested')}</p>}</div>
        {interviewActive && <label className="application-workflow-cancel"><input type="checkbox" checked={cancelInterview}
          onChange={event => { const checked = event.currentTarget.checked; setCancelInterview(checked); if (checked) setStatus('UNDER_REVIEW') }} />{t('interviewCancel')}</label>}
      </header>
        {!cancelInterview && <div className="application-workflow-interview-grid">
          <label><span>{t('interviewMethod')}</span><select value={method} onChange={event => setMethod(event.currentTarget.value)} disabled={pending}>
            <option value="in_person">{t('interviewMethodInPerson')}</option><option value="online">{t('interviewMethodOnline')}</option>
            <option value="telephone">{t('interviewMethodTelephone')}</option>
            {interview?.interview_type && !['in_person', 'online', 'telephone'].includes(interview.interview_type) && <option value={interview.interview_type}>{interview.interview_type}</option>}
          </select></label>
          <Input label={t('interviewTime')} type="datetime-local" value={scheduledAt} disabled={pending} onChange={event => setScheduledAt(event.currentTarget.value)} />
          <Input label={t('interviewTimeZone')} hint={timeZone === 'Asia/Riyadh' ? t('interviewRiyadhTime') : undefined}
            value={timeZone} maxLength={64} disabled={pending} onChange={event => setTimeZone(event.currentTarget.value)} />
          {method !== 'online' && <Input label={t(method === 'telephone' ? 'interviewPhoneDetails' : 'interviewLocation')} value={location}
            maxLength={500} disabled={pending} onChange={event => setLocation(event.currentTarget.value)} />}
          {method === 'online' && <Input label={t('interviewLink')} type="url" value={meetingLink} maxLength={1000} disabled={pending} onChange={event => setMeetingLink(event.currentTarget.value)} />}
          <label className="application-workflow-instructions">{t('interviewInstructions')}<textarea value={instructions} maxLength={2000} disabled={pending}
            onChange={event => setInstructions(event.currentTarget.value)} /></label>
        </div>}
        {!cancelInterview && requestingInterview && <p className="application-workflow-notice" role="note">{t('applicationCandidateNotifiedAfterSave')}</p>}
        {!cancelInterview && needsInterviewDetails && !interviewValid && <p className="admin-error" role="status">{t('interviewCompleteDetailsRequired')}</p>}
      </section>}
      <section className="application-workflow-notes"><h3>{t('applicationNotes')}</h3><p>{t('applicationNotesPrivate')}</p>
        <textarea value={notes} maxLength={10000} disabled={pending} onChange={event => setNotes(event.currentTarget.value)} />
      </section>
      {validation && <p className="admin-error" role="alert">{validation}</p>}
    </form>
    <Dialog open={Boolean(confirmStatus)} title={t(confirmStatus === 'ACCEPTED' ? 'applicationActionAccept' : 'applicationActionReject')}
      onClose={() => setConfirmStatus(null)} footer={<><Button variant="secondary" disabled={pending} onClick={() => setConfirmStatus(null)}>{t('cancel')}</Button>
        <Button variant="primary" loading={pending} disabled={pending} onClick={() => confirmStatus && commit(confirmStatus)}>{t('applicationSaveChanges')}</Button></>}>
      <p>{t(confirmStatus === 'ACCEPTED' ? 'applicationAcceptConfirm' : 'applicationRejectConfirm')}</p>
    </Dialog>
  </>
}
