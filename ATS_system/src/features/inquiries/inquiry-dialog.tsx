import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useInquiryTrashAccess, usePermissions } from '../../app/permissions'
import { inquiriesApi, inquiryStatuses } from '../../data/inquiries-api'
import type { InquiryDetail, InquiryEmployee } from '../../data/inquiries-api'
import { formatDate, normalizeLanguage } from '../../shared/i18n'
import { Button, Select } from '../../shared/ui/controls'
import { Pagination, Tabs } from '../../shared/ui/data-display'
import { Dialog } from '../../shared/ui/overlays'
import { Issue, ListState, type useWork } from '../administration/workspace'
import { categories, historyActions, languages, statuses } from './inquiry-labels'

type Work = ReturnType<typeof useWork>

export function InquiryDialog({ id, employees, work, close, done }: {
  id: string; employees: InquiryEmployee[]; work: Work; close: () => void; done: () => void
}) {
  const { t } = useTranslation()
  const can = usePermissions()
  const cache = useQueryClient()
  const key = ['inquiries', 'detail', id]
  const detail = useQuery({ queryKey: key, queryFn: ({ signal }) => inquiriesApi.detail(id, signal), retry: false })
  const opened = useRef(false)
  const autoRead = useMutation({
    mutationFn: () => inquiriesApi.read(id, true, work.csrf),
    onSuccess: () => {
      cache.setQueryData<InquiryDetail>(key, current => current && { ...current, read: true })
      void cache.invalidateQueries({ queryKey: ['inquiries', 'unread'] })
      void cache.invalidateQueries({ queryKey: ['inquiries', 'list'] })
    },
  })
  const item = detail.data

  useEffect(() => {
    if (!item || opened.current) return
    opened.current = true
    if (!item.read && !item.deleted_at) autoRead.mutate()
  }, [autoRead, item])

  function confirm(action: 'trash' | 'purge') {
    if (!item) return
    work.close(() => work.setConfirm({
      label: t(action === 'trash' ? 'inquiryMoveToTrash' : 'inquiryPurge'),
      description: t(action === 'trash' ? 'inquiryTrashConfirm' : 'inquiryPurgeConfirm'), danger: true,
      run: async () => {
        await inquiriesApi[action](item.id, work.csrf)
        done()
      },
    }))
  }

  const archived = Boolean(item?.archived_at)
  const deleted = Boolean(item?.deleted_at)
  const canManage = !deleted && can('inquiries.manage')
  const canDelete = useInquiryTrashAccess()
  return <Dialog open title={t('inquiryDetails')} closeLabel={t('inquiryDismiss')} size="wide" onClose={close}>
    <ListState pending={detail.isPending} error={detail.error} empty={false} retry={() => void detail.refetch()} />
    <Issue error={work.error} />
    {item && !detail.isError && <>
      <InquiryMessage inquiry={item} />
      <div className="inquiry-actions">
        {!deleted && <Button disabled={work.pending || autoRead.isPending}
          onClick={() => void work.perform(() => inquiriesApi.read(id, !item.read, work.csrf))}>
          {t(item.read ? 'inquiryMarkUnread' : 'inquiryMarkRead')}
        </Button>}
        {canManage && <Button disabled={work.pending} onClick={() => void work.perform(
          () => inquiriesApi.archive(id, !archived, work.csrf), done)}>
          {t(archived ? 'inquiryUnarchive' : 'inquiryMoveToArchive')}
        </Button>}
        {canDelete && (deleted
          ? <Button disabled={work.pending} onClick={() => void work.perform(() => inquiriesApi.restore(id, work.csrf), done)}>
            {t('inquiryRestore')}</Button>
          : <Button disabled={work.pending} onClick={() => confirm('trash')}>{t('inquiryMoveToTrash')}</Button>)}
        {deleted && canDelete && can('inquiries.purge') &&
          <Button variant="danger" disabled={work.pending} onClick={() => confirm('purge')}>{t('inquiryPurge')}</Button>}
      </div>
      {canManage && <InquiryWorkflow key={`${item.status}:${item.assigned_to}`} inquiry={item} employees={employees} work={work} />}
      <Tabs label={t('inquiryActivity')} tabs={[
        { id: 'notes', label: t('inquiryNotes'), content: <InquiryNotes inquiry={item} canManage={canManage} work={work} /> },
        { id: 'history', label: t('inquiryHistory'), content: <InquiryHistory id={id} /> },
      ]} />
    </>}
  </Dialog>
}

function InquiryMessage({ inquiry }: { inquiry: InquiryDetail }) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  return <>
    <header className="inquiry-message-heading">
      <h3><bdi lang={inquiry.language}>{inquiry.full_name}</bdi></h3>
      <bdi dir="ltr">{inquiry.reference}</bdi>
    </header>
    <dl className="admin-details">
      <div><dt>{t('inquiryCompany')}</dt><dd><bdi>{inquiry.company ?? t('unavailable')}</bdi></dd></div>
      <div><dt>{t('email')}</dt><dd><a href={`mailto:${encodeURIComponent(inquiry.email)}`}><bdi dir="ltr">{inquiry.email}</bdi></a></dd></div>
      <div><dt>{t('inquiryPhone')}</dt><dd><a href={`tel:${inquiry.phone}`}><bdi dir="ltr">{inquiry.phone}</bdi></a></dd></div>
      <div><dt>{t('inquiryCategory')}</dt><dd>{t(categories[inquiry.category])}</dd></div>
      <div><dt>{t('adminStatus')}</dt><dd>{t(statuses[inquiry.status])}</dd></div>
      <div><dt>{t('inquiryAssignee')}</dt><dd><bdi>{inquiry.assignee ?? t('inquiryUnassigned')}</bdi></dd></div>
      <div><dt>{t('inquiryLanguage')}</dt><dd>{t(languages[inquiry.language])}</dd></div>
      <div><dt>{t('inquirySource')}</dt><dd>{inquiry.source === 'website' ? t('inquiryWebsite') : <bdi>{inquiry.source}</bdi>}</dd></div>
      <div><dt>{t('inquiryDate')}</dt><dd><time dateTime={inquiry.created_at}>{formatDate(inquiry.created_at, language, 'timestamp')}</time></dd></div>
      {inquiry.consent_at && <div><dt>{t('inquiryConsent')}</dt><dd><time dateTime={inquiry.consent_at}>{formatDate(inquiry.consent_at, language, 'timestamp')}</time></dd></div>}
      {inquiry.privacy_notice_version && <div><dt>{t('inquiryNoticeVersion')}</dt><dd><bdi>{inquiry.privacy_notice_version}</bdi></dd></div>}
      <div><dt>{t('inquiryFolder')}</dt><dd>{t(inquiry.deleted_at ? 'inquiryTrash' : inquiry.archived_at ? 'inquiryArchive' : 'inquiryInbox')}</dd></div>
    </dl>
    <section className="inquiry-message">
      <h3>{t('inquiryMessage')}</h3>
      <p dir="auto" lang={inquiry.language}>{inquiry.message}</p>
    </section>
  </>
}

function InquiryWorkflow({ inquiry, employees, work }: { inquiry: InquiryDetail; employees: InquiryEmployee[]; work: Work }) {
  const { t } = useTranslation()
  const [status, setStatus] = useState(inquiry.status)
  const [assignment, setAssignment] = useState(inquiry.assigned_to ?? '')
  const eligible = employees.filter(employee => employee.eligible)
  return <div className="inquiry-workflow">
    <form onSubmit={event => {
      event.preventDefault()
      if (status !== inquiry.status) void work.perform(() => inquiriesApi.status(inquiry.id, status, work.csrf))
    }}>
      <Select label={t('adminStatus')} value={status} onChange={event => setStatus(event.currentTarget.value as InquiryDetail['status'])}>
        {inquiryStatuses.map(value => <option key={value} value={value}>{t(statuses[value])}</option>)}
      </Select>
      <Button type="submit" disabled={work.pending || status === inquiry.status}>{t('inquiryUpdateStatus')}</Button>
    </form>
    <form onSubmit={event => {
      event.preventDefault()
      if (assignment !== (inquiry.assigned_to ?? '')) void work.perform(() => inquiriesApi.assign(inquiry.id, assignment || null, work.csrf))
    }}>
      <Select label={t('inquiryAssignee')} value={assignment} onChange={event => setAssignment(event.currentTarget.value)}>
        <option value="">{t('inquiryUnassigned')}</option>
        {inquiry.assigned_to && !eligible.some(employee => employee.id === inquiry.assigned_to) &&
          <option value={inquiry.assigned_to} disabled>{inquiry.assignee}</option>}
        {eligible.map(employee => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
      </Select>
      <Button type="submit" disabled={work.pending || assignment === (inquiry.assigned_to ?? '')}>{t('inquiryUpdateAssignee')}</Button>
    </form>
  </div>
}

function InquiryNotes({ inquiry, canManage, work }: { inquiry: InquiryDetail; canManage: boolean; work: Work }) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const [page, setPage] = useState(1)
  const [draft, setDraft] = useState('')
  const notes = useQuery({ queryKey: ['inquiries', 'notes', inquiry.id, page],
    queryFn: ({ signal }) => inquiriesApi.notes(inquiry.id, page, signal), retry: false })
  const pages = Math.ceil((notes.data?.total ?? 0) / (notes.data?.pageSize ?? 25))
  return <section className="inquiry-notes">
    {canManage && <form onSubmit={event => {
      event.preventDefault()
      if (!draft.trim()) return
      void work.perform(() => inquiriesApi.note(inquiry.id, draft.trim(), work.csrf), () => { setDraft(''); setPage(1) })
    }}>
      <label className="field">{t('inquiryNoteText')}
        <textarea className="control" rows={3} maxLength={4000} required value={draft}
          onChange={event => setDraft(event.currentTarget.value)} />
      </label>
      <Button type="submit" variant="primary" disabled={work.pending || !draft.trim()}>{t('inquiryAddNote')}</Button>
    </form>}
    <ListState pending={notes.isPending} error={notes.error} empty={false} retry={() => void notes.refetch()} />
    {notes.isSuccess && !notes.data.items.length && <p>{t('inquiryNoNotes')}</p>}
    {notes.data && notes.data.items.length > 0 && <ul>{notes.data.items.map(note => <li key={note.id}>
      <div><strong><bdi>{note.author}</bdi></strong><time dateTime={note.created_at}>{formatDate(note.created_at, language, 'timestamp')}</time></div>
      <p dir="auto">{note.content}</p>
    </li>)}</ul>}
    {pages > 1 && <Pagination page={page} pageCount={pages} onPageChange={setPage} />}
  </section>
}

function InquiryHistory({ id }: { id: string }) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const [page, setPage] = useState(1)
  const history = useQuery({ queryKey: ['inquiries', 'history', id, page],
    queryFn: ({ signal }) => inquiriesApi.history(id, page, signal), retry: false })
  const pages = Math.ceil((history.data?.total ?? 0) / (history.data?.pageSize ?? 15))
  return <section className="inquiry-notes" aria-label={t('inquiryHistory')}>
    <ListState pending={history.isPending} error={history.error} empty={false} retry={() => void history.refetch()} />
    {history.isSuccess && !history.data.items.length && <p>{t('inquiryHistoryEmpty')}</p>}
    {history.data && history.data.items.length > 0 && <ol>{history.data.items.map(event => <li key={event.id}>
      <div>
        <strong>{t(historyActions[event.action])}</strong>
        <time dateTime={event.created_at}>{formatDate(event.created_at, language, 'timestamp')}</time>
      </div>
      <p><bdi>{event.actor ?? t('inquiryWebsite')}</bdi></p>
    </li>)}</ol>}
    {pages > 1 && <Pagination page={page} pageCount={pages} onPageChange={setPage} />}
  </section>
}
