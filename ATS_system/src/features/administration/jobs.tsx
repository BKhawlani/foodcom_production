import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Briefcase, Ellipsis } from 'lucide-react'
import { usePermissions } from '../../app/permissions'
import { management } from '../../data/management-api'
import type { Job, JobInput } from '../../data/management-api'
import { Button, Input } from '../../shared/ui/controls'
import { Dialog, DropdownMenu } from '../../shared/ui/overlays'
import { Confirm, Issue, ListHeader, ListState, useWork } from './workspace'
import type { MessageKey } from '../../shared/i18n'

export default function Jobs() {
  const { t } = useTranslation()
  const formId = useId()
  const can = usePermissions()
  const work = useWork('jobs')
  const query = useQuery({ queryKey: ['jobs'], queryFn: ({ signal }) => management.jobs(signal), retry: false })
  const [pane, setPane] = useState<{ job?: Job; editing: boolean } | null>(null)
  const active = pane?.job

  function state(job: Job, action: 'activate' | 'close' | 'delete') {
    work.close(() => work.setConfirm({
      label: t(action === 'activate' ? 'jobOpen' : action === 'close' ? 'jobClose' : 'jobDelete'),
      description: t('jobConfirm', { name: job.title }), danger: action !== 'activate',
      run: () => management.jobState(job.id, action, work.csrf),
    }))
  }

  const labels = ['jobTitle', 'jobDepartment', 'jobLocation', 'adminStatus', 'adminActions'] as const
  return <section className="admin-workspace">
    <ListHeader title={t('adminJobs')} description={t('jobBody')} action={can('ats.jobs.create') &&
      <Button variant="primary" onClick={() => work.close(() => setPane({ editing: true }))}><Briefcase aria-hidden="true" />{t('jobCreate')}</Button>} />
    {work.success && <p role="status">{t('adminSaved')}</p>}
    <div className="admin-panel">
      <ListState pending={query.isPending} error={query.error} empty={query.data?.length === 0} retry={() => void query.refetch()} />
      {!!query.data?.length && <table className="admin-grid" aria-label={t('adminJobs')}>
        <thead><tr>{labels.map(key => <th key={key} scope="col">{t(key)}</th>)}</tr></thead>
        <tbody>{query.data.map(job => <tr key={job.id}>
          <td data-label={t('jobTitle')}><bdi>{job.title}</bdi></td>
          <td data-label={t('jobDepartment')}><bdi>{job.department ?? t('unavailable')}</bdi></td>
          <td data-label={t('jobLocation')}><bdi>{job.location ?? t('unavailable')}</bdi></td>
          <td data-label={t('adminStatus')}><span>{job.status === 'OPEN' ? t('jobOpened') : job.status === 'CLOSED' ? t('jobClosed') : job.status}</span></td>
          <td data-label={t('adminActions')}><DropdownMenu label={t('adminActionsFor', { name: job.title })}
            trigger={<><Ellipsis aria-hidden="true" /><span>{t('adminActions')}</span></>}
            items={[
              { id: 'view', label: t('adminView'), onSelect: () => work.close(() => setPane({ job, editing: false })) },
              ...(can('ats.jobs.update') ? [
                { id: 'edit', label: t('adminEdit'), onSelect: () => work.close(() => setPane({ job, editing: true })) },
                { id: 'status', label: t(job.status === 'OPEN' ? 'jobClose' : 'jobOpen'),
                  onSelect: () => state(job, job.status === 'OPEN' ? 'close' : 'activate') },
              ] : []),
              ...(can('ats.jobs.delete') ? [{ id: 'delete', label: t('jobDelete'), onSelect: () => state(job, 'delete') }] : []),
            ]} /></td>
        </tr>)}</tbody>
      </table>}
    </div>
    <Dialog open={!!pane} size="wide" title={t(!active ? 'jobCreate' : pane?.editing ? 'jobEdit' : 'jobDetails')}
      showCancel={pane?.editing} protectChanges={pane?.editing && !work.pending}
      footer={pane?.editing && <Button variant="primary" type="submit" form={formId} loading={work.pending}>{t('adminSave')}</Button>}
      onClose={() => work.close(() => setPane(null))}>
      <Issue error={work.error} />
      {pane?.editing ? <JobForm key={active?.id ?? 'new'} id={formId} job={active}
        save={body => void work.perform(() => management.saveJob(active?.id, body, work.csrf), () => setPane(null))} /> :
        active && <dl className="admin-details">
          {jobFields.map(([name, label]) => <div key={name}><dt>{t(label)}</dt><dd><bdi>{active[name] ?? t('unavailable')}</bdi></dd></div>)}
        </dl>}
    </Dialog>
    <Confirm work={work} />
  </section>
}

const jobFields: [keyof JobInput, MessageKey, number][] = [
  ['title', 'jobTitle', 200], ['department', 'jobDepartment', 150], ['location', 'jobLocation', 150],
  ['employment_type', 'jobEmployment', 100], ['description', 'jobDescription', 12000], ['requirements', 'jobRequirements', 12000],
]

function JobForm({ id, job, save }: { id: string; job?: Job; save: (body: JobInput) => void }) {
  const { t } = useTranslation()
  return <form id={id} className="admin-form" onSubmit={event => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const value = (name: keyof JobInput) => String(form.get(name) ?? '').trim() || null
    const title = value('title')
    if (!title) return
    save({ title, department: value('department'), location: value('location'), employment_type: value('employment_type'),
      description: value('description'), requirements: value('requirements') })
  }}>
    {jobFields.map(([name, label, limit]) => limit > 1000 ?
      <label key={name}>{t(label)}<textarea name={name} maxLength={limit} defaultValue={job?.[name] ?? ''} /></label> :
      <Input key={name} label={t(label)} name={name} maxLength={limit} required={name === 'title'} defaultValue={job?.[name] ?? ''} />)}
  </form>
}
