import { useId, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { management } from '../../data/management-api'
import type { ManagedApplication, OperationalCandidate } from '../../data/management-api'
import { usePermissions } from '../../app/permissions'
import { Button, Input, Select } from '../../shared/ui/controls'
import { Dialog } from '../../shared/ui/overlays'
import type { MessageKey } from '../../shared/i18n'
import { DateText, Issue, ListState, useWork } from './workspace'

export const transitions: Record<string, readonly string[]> = {
  NEW: ['RECEIVED', 'UNDER_REVIEW', 'CLOSED'], RECEIVED: ['UNDER_REVIEW', 'CLOSED'],
  UNDER_REVIEW: ['CLOSED'], CLOSED: [],
}

function statusLabel(status: string): MessageKey {
  return status === 'UNDER_REVIEW' ? 'workflowReview' : status === 'CLOSED' ? 'workflowClosed' :
    status === 'NEW' || status === 'RECEIVED' ? 'workflowReceived' : 'unavailable'
}

export function ProfileActions({ candidateId, applicationId }: { candidateId: string; applicationId?: string }) {
  const { t } = useTranslation()
  const formId = useId()
  const can = usePermissions()
  const work = useWork('api')
  const client = useQueryClient()
  const [pane, setPane] = useState<'candidate' | 'application' | null>(null)
  const candidate = useQuery({ queryKey: ['management-profile', candidateId], enabled: pane === 'candidate', retry: false,
    queryFn: ({ signal }) => management.candidate(candidateId, signal) })
  const application = useQuery({ queryKey: ['management-profile', applicationId], enabled: pane === 'application' && !!applicationId, retry: false,
    queryFn: ({ signal }) => management.application(applicationId!, signal) })
  const history = useQuery({ queryKey: ['management-profile', 'history', applicationId], enabled: pane === 'application' && !!applicationId,
    queryFn: ({ signal }) => management.history(applicationId!, signal), retry: false })
  const canEditApplication = can('ats.applications.update')
  const hasForm = pane === 'candidate' ? !!candidate.data : pane === 'application' && !!application.data && canEditApplication
  function saved(close = false) {
    void client.invalidateQueries({ queryKey: ['management-profile'] })
    if (close) setPane(null)
  }
  return <>
    <div className="admin-actions">
      {can('ats.candidates.update') && <Button onClick={() => work.close(() => setPane('candidate'))}>{t('candidateCorrect')}</Button>}
      {applicationId && can('ats.applications.read') && <Button onClick={() => work.close(() => setPane('application'))}>
        {t('applicationManage')}</Button>}
      {work.success && <span role="status">{t('adminSaved')}</span>}
    </div>
    <Dialog open={!!pane} title={t(pane === 'candidate' ? 'candidateCorrect' : 'applicationManage')}
      showCancel={hasForm}
      footer={hasForm && <Button type="submit" variant="primary" form={formId} loading={work.pending}>{t('adminSave')}</Button>}
      protectChanges={pane === 'candidate' && !work.pending} onClose={() => work.close(() => setPane(null))}>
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
          <ApplicationForm key={application.data.id + application.data.status} id={formId} item={application.data}
            save={values => void work.perform(() => management.updateApplication(application.data!.id, values, work.csrf), saved)} /> :
          <dl className="admin-details"><dt>{t('adminStatus')}</dt><dd>{t(statusLabel(application.data.status))}</dd>
            <dt>{t('applicationNotes')}</dt><dd><bdi>{application.data.notes ?? t('unavailable')}</bdi></dd></dl>)}
        <h3>{t('workflowHistory')}</h3>
        <ListState pending={history.isPending} error={history.error} empty={history.data?.length === 0} retry={() => void history.refetch()} />
        {history.data?.map(entry => <div key={entry.id} className="admin-panel admin-section">
          <div>{entry.new_status ? t(statusLabel(entry.new_status)) : t('workflowNoteUpdate')}</div>
          <DateText value={entry.created_at} />
        </div>)}
      </div>}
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

function ApplicationForm({ id, item, save }: { id: string; item: ManagedApplication;
  save: (values: { status?: string; notes?: string | null }) => void }) {
  const { t } = useTranslation()
  return <form id={id} className="admin-form" onSubmit={event => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const status = String(form.get('status') ?? '')
    const notes = String(form.get('notes') ?? '').trim() || null
    const values = { ...(status && status !== item.status ? { status } : {}), ...(notes !== item.notes ? { notes } : {}) }
    if (Object.keys(values).length) save(values)
  }}>
    <Select label={t('adminStatus')} name="status" defaultValue="">
      <option value="">{t(statusLabel(item.status))}</option>
      {(transitions[item.status] ?? []).map(value => <option value={value} key={value}>{t(statusLabel(value))}</option>)}
    </Select>
    <label>{t('applicationNotes')}<textarea name="notes" maxLength={10000} defaultValue={item.notes ?? ''} /></label>
  </form>
}
