import { useQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useInquiryTrashAccess } from '../../app/permissions'
import { useWorkspacePreferences } from '../../app/workspace-preferences'
import { inquiriesApi, inquiryCategories, inquiryStatuses } from '../../data/inquiries-api'
import type { InquiryEmployee, InquiryFolder, InquirySort } from '../../data/inquiries-api'
import { formatDate, formatNumber, normalizeLanguage } from '../../shared/i18n'
import type { MessageKey } from '../../shared/i18n'
import { Button, Checkbox, Input, SearchInput, Select } from '../../shared/ui/controls'
import { DataTable, Pagination, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '../../shared/ui/data-display'
import { EmptyState, Toast } from '../../shared/ui/feedback'
import { Confirm, ListHeader, ListState, useWork } from '../administration/workspace'
import { InquiryDialog } from './inquiry-dialog'
import { categories, folders, statuses } from './inquiry-labels'
import { useInquiryUnread } from './unread'
import './inquiries.css'

const columns: { sort: InquirySort; label: MessageKey }[] = [
  { sort: 'reference', label: 'inquiryReference' }, { sort: 'sender', label: 'inquirySender' },
  { sort: 'company', label: 'inquiryCompany' }, { sort: 'category', label: 'inquiryCategory' },
  { sort: 'status', label: 'adminStatus' }, { sort: 'assignee', label: 'inquiryAssignee' },
  { sort: 'date', label: 'inquiryDate' }, { sort: 'read', label: 'inquiryReadStatus' },
]
const initialFilters = { folder: 'inbox' as InquiryFolder, status: '', category: '', assignee: '', fromDate: '', toDate: '', read: '' }
type Filters = typeof initialFilters

export default function Inquiries() {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const canDelete = useInquiryTrashAccess()
  const unread = useInquiryUnread()
  const work = useWork('inquiries')
  const { preferences } = useWorkspacePreferences()
  const pageSize = preferences.pageSize
  const [page, setPage] = useState(1)
  const [search, setSearch] = useState('')
  const [q, setQuery] = useState('')
  const [filters, setFilters] = useState(initialFilters)
  const [order, setOrder] = useState<{ sort: InquirySort; direction: 'asc' | 'desc' }>({ sort: 'date', direction: 'desc' })
  const [selected, setSelected] = useState<string[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const folder = filters.folder === 'trash' && !canDelete ? 'inbox' : filters.folder
  const dateError = !!(filters.fromDate && filters.toDate && filters.fromDate > filters.toDate)

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setQuery(search.trim())
      setPage(1)
      setSelected([])
    }, 300)
    return () => window.clearTimeout(handle)
  }, [search])

  const parameters = new URLSearchParams({ page: String(page), pageSize: String(pageSize), q, ...filters, folder, ...order })
  for (const [key, value] of Object.entries({ ...filters, q })) if (!value) parameters.delete(key)
  const listing = useQuery({
    queryKey: ['inquiries', 'list', parameters.toString()], enabled: !dateError, retry: false,
    queryFn: ({ signal }) => inquiriesApi.list(parameters, signal),
  })
  const stats = useQuery({ queryKey: ['inquiries', 'stats'], queryFn: ({ signal }) => inquiriesApi.stats(signal), retry: false })
  const employees = useQuery({
    queryKey: ['inquiries', 'assignees'], queryFn: ({ signal }) => inquiriesApi.assignees(signal), retry: false,
  })
  const rows = listing.data?.items ?? []
  const lastPage = Math.max(1, Math.ceil((listing.data?.total ?? 0) / pageSize))
  const canSelect = folder !== 'trash' && canDelete
  const visibleSelection = rows.filter(row => selected.includes(row.id)).map(row => row.id)
  const allSelected = rows.length > 0 && visibleSelection.length === rows.length

  useEffect(() => {
    if (listing.data && page > lastPage) {
      setPage(lastPage)
      setSelected([])
    }
  }, [lastPage, listing.data, page])

  function changeFilters(next: Filters) {
    setFilters(next)
    setPage(1)
    setSelected([])
  }

  function sort(column: InquirySort) {
    setOrder({ sort: column, direction: order.sort === column && order.direction === 'asc' ? 'desc' : 'asc' })
    setPage(1)
    setSelected([])
  }

  function bulkTrash() {
    setDismissed(false)
    work.close(() => work.setConfirm({
      label: t('inquiryMoveToTrash'), description: t('inquiryTrashConfirm'), danger: true,
      run: async () => {
        await inquiriesApi.bulkTrash(visibleSelection, work.csrf)
        setSelected([])
      },
    }))
  }

  function closeDetail() {
    work.close(() => setOpenId(null))
  }

  return <section className="admin-workspace inquiries">
    <ListHeader title={t('inquiryModule')} description={t('inquiryModuleBody')} />
    {stats.data ? <dl className="admin-panel inquiry-stats">
      {(['total', ...inquiryStatuses] as const).map(key => <div key={key}>
        <dt>{t(key === 'total' ? 'inquiryTotal' : statuses[key])}</dt>
        <dd>{formatNumber(stats.data![key], language)}</dd>
      </div>)}
      <div><dt>{t('inquiryUnread')}</dt><dd>{unread.data ? formatNumber(unread.data.count, language) : '—'}</dd></div>
    </dl> : <ListState pending={stats.isPending} error={stats.error} empty={false} retry={() => void stats.refetch()} />}

    <div className="admin-panel inquiry-panel">
      <InquiryFilters filters={{ ...filters, folder }} change={changeFilters} search={search} setSearch={setSearch}
        employees={employees.data ?? []} canDelete={canDelete} dateError={dateError} />
      {employees.isError && <div className="inquiry-filter-error">
        <p role="alert">{t('adminLoadFailed')}</p><Button onClick={() => void employees.refetch()}>{t('retry')}</Button>
      </div>}
      {canSelect && visibleSelection.length > 0 && <div className="inquiry-selection">
        <Button variant="danger" onClick={bulkTrash}>{t('inquiryBulkTrash', { count: formatNumber(visibleSelection.length, language) })}</Button>
      </div>}
      {!dateError && <ListState pending={listing.isPending} error={listing.error} empty={false} retry={() => void listing.refetch()} />}
      {!dateError && listing.isSuccess && rows.length === 0 && <EmptyState title={t('inquiryEmpty')} />}
      {!dateError && rows.length > 0 && <DataTable caption={t(folders[folder])}>
        <TableHeader><TableRow>
          {canSelect && <TableHeading><Checkbox label={<span className="sr-only">{t('inquirySelectPage')}</span>}
            checked={allSelected} onChange={event => setSelected(event.currentTarget.checked ? rows.map(row => row.id) : [])}
            ref={input => { if (input) input.indeterminate = !allSelected && visibleSelection.length > 0 }} /></TableHeading>}
          {columns.map(column => {
            const ordered = column.sort === order.sort
            const SortIcon = order.direction === 'asc' ? ArrowUp : ArrowDown
            return <TableHeading key={column.sort} data-inquiry-column={column.sort}
              aria-sort={ordered ? (order.direction === 'asc' ? 'ascending' : 'descending') : undefined}>
              <Button variant="ghost" className="inquiry-sort" onClick={() => sort(column.sort)}>
                {t(column.label)}{ordered && <SortIcon aria-hidden="true" />}
              </Button>
            </TableHeading>
          })}
        </TableRow></TableHeader>
        <TableBody>{rows.map(row => <TableRow key={row.id} data-unread={!row.read}>
          {canSelect && <TableCell><Checkbox
            label={<span className="sr-only">{t('inquirySelect', { reference: row.reference })}</span>}
            checked={selected.includes(row.id)} onChange={event => {
              const checked = event.currentTarget.checked
              setSelected(current => checked ? [...current, row.id] : current.filter(id => id !== row.id))
            }} /></TableCell>}
          <TableCell><Button variant="ghost" className="inquiry-reference" onClick={() => {
            setDismissed(false)
            work.close(() => setOpenId(row.id))
          }}><bdi dir="ltr">{row.reference}</bdi></Button></TableCell>
          <TableCell><bdi>{row.full_name}</bdi></TableCell>
          <TableCell><bdi>{row.company ?? t('unavailable')}</bdi></TableCell>
          <TableCell>{t(categories[row.category])}</TableCell>
          <TableCell><span className="inquiry-status" data-status={row.status}>{t(statuses[row.status])}</span></TableCell>
          <TableCell><bdi>{row.assignee ?? t('inquiryUnassigned')}</bdi></TableCell>
          <TableCell><time dateTime={row.created_at}>{formatDate(row.created_at, language, 'timestamp')}</time></TableCell>
          <TableCell><span className="inquiry-read">{t(row.read ? 'inquiryRead' : 'inquiryUnread')}</span></TableCell>
        </TableRow>)}</TableBody>
      </DataTable>}
      {!dateError && listing.data && lastPage > 1 && <Pagination page={page} pageCount={lastPage}
        onPageChange={value => { setPage(value); setSelected([]) }} />}
    </div>
    {openId && <InquiryDialog key={openId} id={openId} employees={employees.data ?? []}
      work={work} close={closeDetail} done={() => setOpenId(null)} />}
    <Confirm work={work} />
    <Toast message={work.success && !dismissed ? t('adminSaved') : null} onDismiss={() => setDismissed(true)} />
  </section>
}

function InquiryFilters({ filters, change, search, setSearch, employees, canDelete, dateError }: {
  filters: Filters; change: (next: Filters) => void; search: string; setSearch: (value: string) => void
  employees: InquiryEmployee[]; canDelete: boolean; dateError: boolean
}) {
  const { t } = useTranslation()
  const edit = <K extends keyof Filters>(key: K, value: Filters[K]) => change({ ...filters, [key]: value })
  return <div className="inquiry-filters">
    <SearchInput label={t('inquirySearch')} value={search} onValueChange={setSearch} maxLength={160} />
    <Select label={t('inquiryFolder')} value={filters.folder} onChange={event => edit('folder', event.currentTarget.value as InquiryFolder)}>
      <option value="inbox">{t(folders.inbox)}</option><option value="archive">{t(folders.archive)}</option>
      {canDelete && <option value="trash">{t(folders.trash)}</option>}
    </Select>
    <Select label={t('adminStatus')} value={filters.status} onChange={event => edit('status', event.currentTarget.value)}>
      <option value="">{t('inquiryAny')}</option>
      {inquiryStatuses.map(value => <option key={value} value={value}>{t(statuses[value])}</option>)}
    </Select>
    <Select label={t('inquiryCategory')} value={filters.category} onChange={event => edit('category', event.currentTarget.value)}>
      <option value="">{t('inquiryAny')}</option>
      {inquiryCategories.map(value => <option key={value} value={value}>{t(categories[value])}</option>)}
    </Select>
    <Select label={t('inquiryAssignee')} value={filters.assignee} onChange={event => edit('assignee', event.currentTarget.value)}>
      <option value="">{t('inquiryAny')}</option><option value="unassigned">{t('inquiryUnassigned')}</option>
      {employees.map(employee => <option key={employee.id} value={employee.id}>{employee.name}</option>)}
    </Select>
    <Select label={t('inquiryReadStatus')} value={filters.read} onChange={event => edit('read', event.currentTarget.value)}>
      <option value="">{t('inquiryAny')}</option><option value="true">{t('inquiryRead')}</option>
      <option value="false">{t('inquiryUnread')}</option>
    </Select>
    <Input type="date" min="1900-01-01" max="9998-12-31" label={t('inquiryDateFrom')} value={filters.fromDate}
      onChange={event => edit('fromDate', event.currentTarget.value)} />
    <Input type="date" min="1900-01-01" max="9998-12-31" label={t('inquiryDateTo')} value={filters.toDate}
      error={dateError ? t('inquiryDateRange') : undefined} onChange={event => edit('toDate', event.currentTarget.value)} />
  </div>
}
