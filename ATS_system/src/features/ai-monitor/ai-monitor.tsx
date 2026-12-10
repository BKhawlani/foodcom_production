import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { flexRender, getCoreRowModel, getPaginationRowModel, getSortedRowModel, useReactTable } from '@tanstack/react-table'
import type { ColumnDef, SortingState, VisibilityState } from '@tanstack/react-table'
import { ArrowDown, ArrowUp, ArrowUpDown, Columns3, RefreshCw } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useSearchParams } from 'react-router-dom'
import { management } from '../../data/management-api'
import { usePermissions } from '../../app/permissions'
import { useDemoRole, useDemoSession } from '../../app/demo-session'
import { pageSizes } from '../../app/preference'
import { useWorkspacePreferences } from '../../app/workspace-preferences'
import { syntheticProviders } from '../../data/synthetic-ai-config'
import { dashboardSnapshotKey, useDashboardRepository, useDashboardSnapshot } from '../../data/use-dashboard-snapshot'
import type { AIQueueTaskId } from '../../domain/recruitment'
import type { ProviderCounts, StatusCounts, TaskQuery } from '../../data/dashboard-dto'
import { httpDashboard, apiMode, backendMode } from '../../data/http-dashboard'
import { formatDate, formatNumber, normalizeLanguage } from '../../shared/i18n'
import { statusLabels } from '../../shared/i18n/recruitment-labels'
import { Button, Checkbox, SearchInput, Select } from '../../shared/ui/controls'
import { DataTable, Pagination, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '../../shared/ui/data-display'
import { EmptyState, ErrorState, Skeleton, StatusIndicator } from '../../shared/ui/feedback'
import { Dialog } from '../../shared/ui/overlays'
import { candidateTaskUrl, QueueDetails, QueueTimestamp } from './queue-details'
import { adaptHttpTask, buildQueue, filterQueue, queueProviders, queueStatuses } from './queue-model'
import type { QueueDisplayRow } from './queue-model'
import './ai-monitor.css'

const noRows: QueueDisplayRow[] = []
const optionalColumns: VisibilityState = { started: false, finished: false, retryAt: false }

export default function AIMonitor() {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const { preferences } = useWorkspacePreferences()
  const { role } = useDemoRole()
  const { session } = useDemoSession()
  const can = usePermissions()
  const canReadCandidate = !backendMode || can('ats.candidates.read', 'ats.applications.read')
  const [confirmRetry, setConfirmRetry] = useState(false)
  const [params] = useSearchParams()
  const requested = params.get('demoData')
  const { getRepository, scenario } = useDashboardRepository(requested)
  const interval = preferences.refreshSeconds * 1000 || false
  const local = useDashboardSnapshot(requested, interval, !apiMode)
  const client = useQueryClient()
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [status, setStatus] = useState('')
  const [provider, setProvider] = useState('')
  const [visibility, setVisibility] = useState(optionalColumns)
  const [columnDialog, setColumnDialog] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const [sorting, setSorting] = useState<SortingState>([{ id: 'queued', desc: true }])
  const [pagination, setPagination] = useState({ pageIndex: 0, pageSize: preferences.pageSize as number })
  const request: TaskQuery = {
    page: pagination.pageIndex + 1, pageSize: pageSizes.find((size) => size === pagination.pageSize) ?? 10,
    q: debouncedSearch.trim().slice(0, 200) || undefined,
    status: queueStatuses.find((item) => item === status),
    provider: provider === 'unassigned' ? provider : queueProviders.find((item) => item === provider),
  }
  useEffect(() => {
    if (!apiMode) return
    const timer = window.setTimeout(() => setDebouncedSearch(search), 180)
    return () => window.clearTimeout(timer)
  }, [search])
  const remote = useQuery({ queryKey: ['api', 'ai-tasks', request], enabled: apiMode, retry: false, placeholderData: keepPreviousData,
    refetchInterval: interval, queryFn: ({ signal }) => httpDashboard.tasks(request, signal) })
  const detailQuery = useQuery({ queryKey: ['api', 'ai-task', selected], enabled: apiMode && Boolean(selected), retry: false,
    queryFn: ({ signal }) => httpDashboard.task(selected!, signal) })
  const query = apiMode ? remote : local
  const localQueue = useMemo(() => local.data ? buildQueue(local.data) : null, [local.data])
  const queue = apiMode ? remote.data && {
    statuses: remote.data.statusCounts, providers: remote.data.providerCounts, total: remote.data.total,
  } : localQueue && { ...localQueue, total: localQueue.rows.length }
  const rows = useMemo(() => apiMode ? remote.data?.items.map(adaptHttpTask) ?? noRows
    : localQueue ? filterQueue(localQueue.rows, search, status, provider) : noRows, [remote.data, localQueue, search, status, provider])
  const detail = apiMode ? detailQuery.data && adaptHttpTask(detailQuery.data) : localQueue?.rows.find(({ task }) => task.id === selected)
  const mutation = useMutation({
    mutationFn: async (id: AIQueueTaskId) => {
      if (backendMode) await management.retry(id, session?.csrfToken)
      else await getRepository().retryTask(id, role)
    },
    onSuccess: () => backendMode ? client.invalidateQueries({ queryKey: ['api'] }) :
      client.invalidateQueries({ queryKey: dashboardSnapshotKey(scenario), exact: true }),
  })

  const columns = useMemo<ColumnDef<QueueDisplayRow>[]>(() => {
    const unavailable = t('unavailable')
    return [
      { id: 'id', header: t('queueId'), accessorFn: ({ task }) => task.id, enableHiding: false,
        cell: ({ row }) => <button className="queue-task-link" type="button" aria-haspopup="dialog"
          aria-label={t('queueDetails', { id: row.original.task.id })}
          onClick={() => setSelected(row.original.task.id)}><bdi dir="ltr">{row.original.task.id}</bdi></button> },
      { id: 'candidate', header: t('candidateName'), accessorFn: ({ owner }) => owner?.candidate.submitted.name, sortUndefined: 'last',
        cell: ({ row: { original: { owner } } }) => owner
          ? !canReadCandidate ? <bdi>{owner.candidate.submitted.name}</bdi> : <Link className="queue-candidate-link" to={candidateTaskUrl(owner, scenario)}><bdi lang={owner.candidate.language ?? undefined}>{owner.candidate.submitted.name ?? unavailable}</bdi></Link>
          : <span className="queue-muted">{unavailable}</span> },
      { id: 'status', header: t('queueStatus'), accessorFn: ({ task }) => task.status ? t(statusLabels[task.status]) : undefined,
        cell: ({ row }) => row.original.task.status ? <StatusIndicator status={row.original.task.status} /> : unavailable },
      { id: 'provider', header: t('analysisProvider'), accessorFn: ({ task }) => task.provider ? syntheticProviders[task.provider].name : t('queueUnassigned'),
        cell: ({ getValue }) => <bdi>{getValue<string>()}</bdi> },
      { id: 'attempts', header: t('analysisAttempts'), accessorFn: ({ task }) => task.attempts,
        cell: ({ getValue }) => { const value = getValue<number | null>(); return value === null ? unavailable : formatNumber(value, language) } },
      ...([
        ['queued', 'queueQueued', 'queuedAt'], ['started', 'queueStarted', 'startedAt'],
        ['finished', 'queueFinished', 'finishedAt'], ['retryAt', 'queueRetryAt', 'retryAt'],
      ] as const).map(([id, label, field]): ColumnDef<QueueDisplayRow> => ({
        id, header: t(label), sortUndefined: 'last',
        accessorFn: ({ task }) => task[field] ? Date.parse(task[field]) : undefined,
        cell: ({ row }) => <QueueTimestamp date={row.original.task[field]} language={language} unavailable={unavailable} />,
      })),
    ]
  }, [t, language, scenario, canReadCandidate])

  const pageCount = Math.max(1, apiMode ? remote.data?.totalPages ?? 1 : Math.ceil(rows.length / pagination.pageSize))
  const pageIndex = Math.min(pagination.pageIndex, pageCount - 1)
  useEffect(() => {
    if (apiMode && remote.data && !remote.isPlaceholderData && pagination.pageIndex > pageIndex) {
      setPagination((current) => ({ ...current, pageIndex }))
    }
  }, [pageIndex, pagination.pageIndex, remote.data, remote.isPlaceholderData])
  const table = useReactTable({
    data: rows, columns, getRowId: ({ task }) => task.id,
    state: { sorting: apiMode ? [] : sorting, columnVisibility: visibility, pagination: { ...pagination, pageIndex } },
    onSortingChange: (change) => { setSorting(change); resetPage() },
    onPaginationChange: setPagination, autoResetPageIndex: false, enableMultiSort: false,
    getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel(), getPaginationRowModel: getPaginationRowModel(),
    manualPagination: apiMode, pageCount, enableSorting: !apiMode,
  })

  function resetPage() { setPagination((current) => ({ ...current, pageIndex: 0 })) }
  function resetFilters() { setSearch(''); setStatus(''); setProvider(''); resetPage() }
  function closeDetails() {
    setSelected(null)
    mutation.reset()
    if (!table.getRowModel().rows.some((row) => row.id === selected)) {
      requestAnimationFrame(() => document.getElementById('queue-search')?.focus())
    }
  }

  return (
    <div className="queue-workspace">
      <header className="queue-header">
        <div className="page-intro"><h1>{t('monitor')}</h1><p>{t('monitorBody')}</p>{apiMode && <p>{t('apiTaskControls')}</p>}</div>
        <Button aria-label={t('queueRefresh')} loading={query.isFetching && !query.isPending} disabled={query.isPending}
          onClick={() => { void query.refetch() }}>
          <RefreshCw aria-hidden="true" />{t('queueRefresh')}
        </Button>
      </header>

      {query.isError && <div className="queue-surface queue-state" role="alert">
        <ErrorState title={t('queueError')} description={t('queueErrorBody')} headingLevel={2} onRetry={() => { void query.refetch() }} />
      </div>}
      {query.isPending && <div className="queue-surface queue-state queue-loading" role="status">
        <span className="sr-only">{t('loading')}</span><Skeleton /><Skeleton /><Skeleton /><Skeleton />
      </div>}

      {queue && <>
        <QueueSummary queue={queue} />
        <section className="queue-surface queue-list" aria-labelledby="queue-tasks-title">
          <div className="queue-list-heading">
            <div>
              <h2 id="queue-tasks-title">{t('queueTasks')}</h2>
              <p className="queue-muted">{t('queueLastChecked', { time: formatDate(new Date(query.dataUpdatedAt), language, 'timestamp') })}</p>
            </div>
            {queue.total > 0 && <Button aria-haspopup="dialog" onClick={() => setColumnDialog(true)}>
              <Columns3 aria-hidden="true" />{t('columns')}
            </Button>}
          </div>
          {queue.total === 0 && !(search || status || provider) ? <div className="queue-state"><EmptyState headingLevel={3} title={t('queueEmpty')} description={t('queueEmptyBody')} /></div> : <>
            <div className="queue-filters">
              <SearchInput id="queue-search" label={t('queueSearchLabel')} placeholder={t('queueSearch')} value={search}
                onValueChange={(value) => { setSearch(value); resetPage() }} />
              <Select label={t('queueStatus')} value={status} onChange={(event) => { setStatus(event.currentTarget.value); resetPage() }}>
                <option value="">{t('queueAllStatuses')}</option>
                {queueStatuses.map((item) => <option key={item} value={item}>{t(statusLabels[item])}</option>)}
              </Select>
              <Select label={t('analysisProvider')} value={provider} onChange={(event) => { setProvider(event.currentTarget.value); resetPage() }}>
                <option value="">{t('queueAllProviders')}</option>
                {queueProviders.map((item) => <option key={item} value={item}>{syntheticProviders[item].name}</option>)}
                <option value="unassigned">{t('queueUnassigned')}</option>
              </Select>
            </div>
            <div className="queue-result">
              <span role="status">{apiMode ? t('apiTaskTotal', { total: formatNumber(queue.total, language) })
                : t('queueTotals', { matched: formatNumber(rows.length, language), total: formatNumber(queue.total, language) })}</span>
              {(search || status || provider) && <Button variant="ghost" onClick={resetFilters}>{t('resetSearchFilters')}</Button>}
            </div>
            {rows.length === 0 ? <div className="queue-state"><EmptyState headingLevel={3} title={t('queueNoResults')} description={t('noResultsBody')} /></div> : <>
              <div className="queue-table-area">
                <p className="queue-scroll-hint">{t('scrollCandidates')}</p>
                <DataTable caption={t('queueTasks')}>
                  <TableHeader>{table.getHeaderGroups().map((group) => <TableRow key={group.id}>
                    {group.headers.map((header) => {
                      const sorted = header.column.getIsSorted()
                      const SortIcon = sorted === 'asc' ? ArrowUp : sorted === 'desc' ? ArrowDown : ArrowUpDown
                      return <TableHeading key={header.id}
                        aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}>
                        {header.column.getCanSort() ? <button className="queue-sort" type="button" onClick={header.column.getToggleSortingHandler()}>
                          {flexRender(header.column.columnDef.header, header.getContext())}<SortIcon aria-hidden="true" />
                        </button> : flexRender(header.column.columnDef.header, header.getContext())}
                      </TableHeading>
                    })}
                  </TableRow>)}</TableHeader>
                  <TableBody>{table.getRowModel().rows.map((row) => <TableRow key={row.id}>
                    {row.getVisibleCells().map((cell) => <TableCell key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</TableCell>)}
                  </TableRow>)}</TableBody>
                </DataTable>
              </div>
              <div className="queue-pagination">
                <Select label={t('pageSize')} value={pagination.pageSize}
                  onChange={(event) => setPagination({ pageIndex: 0, pageSize: Number(event.currentTarget.value) })}>
                  {pageSizes.map((size) => <option key={size} value={size}>{formatNumber(size, language)}</option>)}
                </Select>
                <Pagination page={pageIndex + 1} pageCount={pageCount} onPageChange={(page) => table.setPageIndex(page - 1)} />
              </div>
            </>}
          </>}
        </section>
      </>}

      <Dialog open={columnDialog} title={t('columns')} onClose={() => setColumnDialog(false)}>
        <div className="queue-columns">{table.getAllLeafColumns().filter((column) => column.getCanHide()).map((column) => (
          <Checkbox key={column.id} label={String(column.columnDef.header)} checked={column.getIsVisible()}
            onChange={(event) => {
              const visible = event.currentTarget.checked
              setVisibility((current) => ({ ...current, [column.id]: visible }))
              if (!visible && column.getIsSorted()) setSorting([])
            }} />
        ))}</div>
      </Dialog>
      <QueueDetails row={detail} scenario={scenario} admin={backendMode ? can('ats.ai.retry') && detail?.task.status === 'failed' : !apiMode && role === 'admin'}
        candidateLink={canReadCandidate} retrying={mutation.isPending}
        loading={apiMode && Boolean(selected) && detailQuery.isPending}
        failed={apiMode && Boolean(selected) && detailQuery.isError} reload={() => { void detailQuery.refetch() }}
        feedback={mutation.variables === selected ? mutation.isSuccess ? 'success' : mutation.isError ? 'error' : null : null}
        onRetry={() => { if (selected && !mutation.isPending) { if (backendMode) setConfirmRetry(true); else if (!apiMode) mutation.mutate(selected as AIQueueTaskId) } }} onClose={closeDetails} />
      <Dialog open={confirmRetry} title={t('queueRetryAction')} onClose={() => setConfirmRetry(false)} footer={<>
        <Button onClick={() => setConfirmRetry(false)}>{t('cancel')}</Button>
        <Button variant="primary" onClick={() => { setConfirmRetry(false); if (selected) mutation.mutate(selected as AIQueueTaskId) }}>{t('queueRetryAction')}</Button>
      </>}><p>{t('queueRetryHelp')}</p></Dialog>
    </div>
  )
}

function QueueSummary({ queue }: { queue: { statuses: StatusCounts | null; providers: ProviderCounts | null } }) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const providers = [...queueProviders, 'unassigned'] as const
  const max = Math.max(1, ...providers.map((provider) => queue.providers?.[provider] ?? 0))
  return (
    <div className="queue-summary">
      <section className="queue-surface" aria-labelledby="queue-overview-title">
        <div className="queue-panel-heading"><h2 id="queue-overview-title">{t('queueOverview')}</h2><p>{t('processingScope')}</p></div>
        <dl className="queue-counts">
          {queueStatuses.map((status) => <div key={status}>
            <dt><StatusIndicator status={status} /></dt>
            <dd>{queue.statuses?.[status] == null ? t('unavailable') : formatNumber(queue.statuses[status], language)}</dd>
          </div>)}
        </dl>
      </section>
      <section className="queue-surface" aria-labelledby="queue-providers-title">
        <div className="queue-panel-heading"><h2 id="queue-providers-title">{t('queueProviderDistribution')}</h2><p>{t('queueProviderScope')}</p></div>
        <dl className="queue-providers">
          {providers.map((provider) => <div key={provider} data-provider={provider}>
            <dt><bdi>{provider === 'unassigned' ? t('queueUnassigned') : syntheticProviders[provider].name}</bdi></dt>
            <dd><span aria-hidden="true" className="queue-provider-track"><span style={{ inlineSize: `${(queue.providers?.[provider] ?? 0) / max * 100}%` }} /></span>
              <span>{queue.providers?.[provider] == null ? t('unavailable') : formatNumber(queue.providers[provider], language)}</span></dd>
          </div>)}
        </dl>
      </section>
    </div>
  )
}
