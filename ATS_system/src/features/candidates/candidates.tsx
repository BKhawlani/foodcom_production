import { flexRender, functionalUpdate, getCoreRowModel, getPaginationRowModel, getSortedRowModel, useReactTable } from '@tanstack/react-table'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, ArrowUpDown, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ChangeEventHandler, MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { pageSizes } from '../../app/preference'
import type { CandidateApplicationStatus } from '../../data/dashboard-dto'
import { useDashboardSnapshot } from '../../data/use-dashboard-snapshot'
import { httpDashboard, apiMode, backendMode } from '../../data/http-dashboard'
import { reportingDay } from '../../shared/reporting-date'
import { professionalFields } from '../../domain/recruitment'
import type { CandidateId } from '../../domain/recruitment'
import { fieldLabels } from '../../shared/i18n/recruitment-labels'
import { formatNumber, normalizeLanguage } from '../../shared/i18n'
import type { MessageKey } from '../../shared/i18n'
import { Button, SearchInput, Select } from '../../shared/ui/controls'
import { DataTable, Pagination, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '../../shared/ui/data-display'
import { EmptyState, ErrorState, Skeleton } from '../../shared/ui/feedback'
import { CandidateColumnControl } from './candidate-column-control'
import { createCandidateColumns, readColumnPreferences, saveColumnPreferences } from './candidate-columns'
import { ActiveCandidateFilters, CandidateFilterControl } from './candidate-filters'
import { buildCandidateRows, clearCandidateFilter, emptyFilters, filterCandidateRows } from './candidate-model'
import type { CandidateRow } from './candidate-model'
import { useCandidatesView } from './candidates-state'
import './candidates.css'

const noRows: CandidateRow[] = []
const applicationStatusOptions: Array<{ value: CandidateApplicationStatus; label: MessageKey }> = [
  { value: 'interviewRequested', label: 'applicationStatusInterviewRequested' },
  { value: 'accepted', label: 'applicationStatusAccepted' },
  { value: 'notSelected', label: 'applicationStatusRejected' },
]

function RowCheckbox({ label, checked, mixed = false, onChange }: {
  label: string; checked: boolean; mixed?: boolean; onChange: ChangeEventHandler<HTMLInputElement>
}) {
  const ref = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => { if (ref.current) ref.current.indeterminate = mixed }, [mixed])
  return (
    <label className="candidate-table-checkbox">
      <input ref={ref} type="checkbox" checked={checked} aria-label={label} onChange={onChange} />
    </label>
  )
}

export default function Candidates() {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const { view, update, scroll, navigation } = useCandidatesView()
  const navigate = useNavigate()
  const location = useLocation()
  const [deletionNotice, setDeletionNotice] = useState(false)
  const [params] = useSearchParams()
  const local = useDashboardSnapshot(params.get('demoData'), false, !apiMode)
  const [search, setSearch] = useState(view.search)
  const [field, setField] = useState('')
  const requestPage = { page: view.pagination.pageIndex + 1,
    pageSize: pageSizes.find((size) => size === view.pagination.pageSize) ?? 10, q: search.trim().slice(0, 200) || undefined,
    applicationStatus: view.applicationStatus || undefined,
    ...(backendMode && field ? { field } : {}) }
  const remote = useQuery({ queryKey: ['api', 'candidates', requestPage], enabled: apiMode, retry: false, placeholderData: keepPreviousData,
    queryFn: ({ signal }) => httpDashboard.candidates(requestPage, signal) })
  const query = apiMode ? remote : local
  const rows = useMemo(() => apiMode ? remote.data?.items.map((row): CandidateRow => ({
    candidate: { id: row.id as CandidateId, language: row.language, submitted: {
      name: row.name, email: row.email, phone: row.phone, city: row.city, country: row.country, nationality: row.nationality,
    } }, resume: row.resumeId ? { status: row.analysisStatus, language: null } : null,
    applicationId: row.latestApplicationId, appliedAt: row.appliedAt, appliedDay: row.appliedAt ? reportingDay(row.appliedAt) : null,
    applicationCount: row.applicationCount, applicationStatus: row.applicationStatus,
    preferredField: row.preferredField, title: row.currentTitle,
    experience: row.yearsOfExperience, education: row.education, specialization: row.specialization, skills: row.skills ?? [],
  })) ?? noRows : local.data ? buildCandidateRows(local.data) : noRows, [local.data, remote.data])
  const [preferences, setPreferences] = useState(readColumnPreferences)
  const tableScroll = useRef<HTMLDivElement>(null)
  const restored = useRef(false)
  const orderedIds = useRef<CandidateId[]>([])
  const hasData = Boolean(query.data) && !query.isError

  useEffect(() => {
    const state = location.state
    if (!state || typeof state !== 'object' || !('candidateDeleted' in state)) return
    setDeletionNotice(true)
    navigate(location.pathname + location.search, { replace: true, state: null })
  }, [location.key, location.pathname, location.search, location.state, navigate])

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(view.search), 180)
    return () => window.clearTimeout(timer)
  }, [view.search])

  const filtered = useMemo(() => apiMode ? rows : filterCandidateRows(rows, search, view.filters)
    .filter((row) => !view.applicationStatus || row.applicationStatus === view.applicationStatus),
  [rows, search, view.applicationStatus, view.filters])
  const storeScroll = useCallback(() => {
    scroll.current = { page: window.scrollY, table: tableScroll.current?.scrollLeft ?? 0 }
    navigation.current = orderedIds.current
  }, [navigation, scroll])

  useLayoutEffect(() => {
    if (!hasData || restored.current) return
    restored.current = true
    if (tableScroll.current) tableScroll.current.scrollLeft = scroll.current.table
    window.scrollTo({ top: scroll.current.page, behavior: 'instant' })
  }, [hasData, scroll])

  const columns = useMemo(() => createCandidateColumns(t, language, storeScroll), [t, language, storeScroll])
  const pageCount = Math.max(1, apiMode ? remote.data?.totalPages ?? 1 : Math.ceil(filtered.length / view.pagination.pageSize))
  const pageIndex = Math.min(view.pagination.pageIndex, pageCount - 1)
  useEffect(() => {
    if (apiMode && remote.data && !remote.isPlaceholderData && view.pagination.pageIndex > pageIndex) {
      update((current) => ({ ...current, pagination: { ...current.pagination, pageIndex } }))
    }
  }, [pageIndex, remote.data, remote.isPlaceholderData, update, view.pagination.pageIndex])
  const table = useReactTable({
    data: filtered,
    columns,
    state: {
      sorting: apiMode ? [] : view.sorting,
      pagination: { ...view.pagination, pageIndex },
      rowSelection: view.selection,
      columnVisibility: preferences.visibility,
      columnSizing: preferences.sizing,
    },
    getRowId: (row) => row.candidate.id,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    manualPagination: apiMode,
    pageCount,
    enableSorting: !apiMode,
    enableMultiSort: false,
    sortDescFirst: false,
    autoResetPageIndex: false,
    onSortingChange: (next) => update((current) => ({
      ...current, sorting: functionalUpdate(next, current.sorting),
      pagination: { ...current.pagination, pageIndex: 0 },
    })),
    onPaginationChange: (next) => update((current) => ({
      ...current, pagination: functionalUpdate(next, { ...current.pagination, pageIndex }),
    })),
    onRowSelectionChange: (next) => update((current) => ({
      ...current, selection: functionalUpdate(next, current.selection),
    })),
  })
  const selectedCount = apiMode ? Object.values(view.selection).filter(Boolean).length : rows.filter((row) => view.selection[row.candidate.id]).length
  useLayoutEffect(() => {
    orderedIds.current = table.getSortedRowModel().rows.map(({ original }) => original.candidate.id)
  }, [filtered, table, view.sorting])

  function resetSearchFilters() {
    setSearch('')
    setField('')
    update((current) => ({ ...current, search: '', applicationStatus: '', filters: emptyFilters,
      pagination: { ...current.pagination, pageIndex: 0 } }))
  }

  function openRow(event: MouseEvent, id: string) {
    if (!(event.target instanceof Element) || event.target.closest('a, button, label, input') ||
      event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey ||
      window.getSelection()?.toString()) return
    storeScroll()
    navigate(`/candidates/${id}`)
  }

  return (
    <div className="candidates-workspace">
      <div className="candidates-header">
        <div className="page-intro"><h1>{t('candidates')}</h1><p>{t('candidatesBody')}</p>
          {deletionNotice && <p className="admin-success" role="status">{t('candidateDeleted')}</p>}
          {apiMode && <p>{t('apiCandidatesControls')}</p>}</div>
        <div className="candidates-header-actions">
          <Button iconOnly aria-label={t('refreshCandidates')} title={t('refreshCandidates')}
            loading={query.isFetching && !query.isPending} disabled={query.isPending} onClick={() => { void query.refetch() }}>
            {!query.isFetching && <RefreshCw aria-hidden="true" />}
          </Button>
          <CandidateColumnControl preferences={preferences} onChange={(next) => {
            setPreferences(next)
            saveColumnPreferences(next)
            const hiddenSort = view.sorting.some(({ id }) => next.visibility[id] === false)
            if (hiddenSort) update((current) => ({ ...current, sorting: [] }))
          }} />
        </div>
      </div>

      {query.isError ? (
        <div className="candidate-surface candidate-state" role="alert">
          <ErrorState headingLevel={2} title={t('candidatesError')} description={t('candidatesErrorBody')}
            onRetry={() => { void query.refetch() }} />
        </div>
      ) : query.isPending ? (
        <div className="candidate-surface candidate-loading" role="status">
          <span className="sr-only">{t('candidatesLoading')}</span>
          <Skeleton /><Skeleton /><Skeleton /><Skeleton /><Skeleton /><Skeleton />
        </div>
      ) : (
        <section className="candidate-surface" aria-label={t('candidates')} aria-busy={remote.isPlaceholderData || undefined}>
          <div className="candidate-toolbar">
            <SearchInput label={t('search')} placeholder={t('candidateSearchHint')} value={view.search} onValueChange={(value) => {
              if (!value) setSearch('')
              update((current) => ({ ...current, search: value, pagination: { ...current.pagination, pageIndex: 0 } }))
            }} />
            {backendMode && <Select label={t('backendField')} value={field} onChange={event => {
              setField(event.currentTarget.value)
              update(current => ({ ...current, pagination: { ...current.pagination, pageIndex: 0 } }))
            }}><option value="">{t('allFields')}</option>{professionalFields.map(value => <option key={value} value={value}>{t(fieldLabels[value])}</option>)}</Select>}
            {backendMode && <Select label={t('applicationStatusFilter')} value={view.applicationStatus} onChange={event => {
              const value = event.currentTarget.value as CandidateApplicationStatus | ''
              update(current => ({ ...current, applicationStatus: value, pagination: { ...current.pagination, pageIndex: 0 } }))
            }}><option value="">{t('allApplicationStatuses')}</option>{applicationStatusOptions.map(option =>
              <option key={option.value} value={option.value}>{t(option.label)}</option>)}</Select>}
            {!apiMode && <CandidateFilterControl rows={rows} filters={view.filters} onApply={(filters) => {
              update((current) => ({ ...current, filters, pagination: { ...current.pagination, pageIndex: 0 } }))
            }} />}
            <span role="status" className="candidate-result-count">
              {apiMode ? t('apiCandidateTotal', { total: formatNumber(remote.data?.total ?? 0, language) })
                : t('candidateTotals', { matched: formatNumber(filtered.length, language), total: formatNumber(rows.length, language) })}
            </span>
          </div>
          <ActiveCandidateFilters filters={view.filters} onReset={filtered.length ? resetSearchFilters : undefined} onClear={(group) => update((current) => ({
            ...current, filters: clearCandidateFilter(current.filters, group), pagination: { ...current.pagination, pageIndex: 0 },
          }))} />
          {selectedCount > 0 && (
            <div className="candidate-selection">
              <span role="status">{t('selectedCount', { number: formatNumber(selectedCount, language) })}</span>
              <Button variant="ghost" onClick={() => table.resetRowSelection(true)}>{t('clearSelection')}</Button>
            </div>
          )}
          {!rows.length && (!apiMode || !(search || view.applicationStatus || field)) ? (
            <div className="candidate-state"><EmptyState headingLevel={2} title={t('candidatesEmpty')} description={t('candidatesEmptyBody')} /></div>
          ) : !filtered.length ? (
            <div className="candidate-state">
              <EmptyState headingLevel={2} title={t('noResults')} description={t('noResultsBody')}
                action={<Button onClick={resetSearchFilters}>{t('resetSearchFilters')}</Button>} />
            </div>
          ) : (
            <>
              <div className="candidate-table-area">
                <p className="candidate-scroll-hint">{t('scrollCandidates')}</p>
                <DataTable caption={t('candidates')} scrollRef={tableScroll}
                  onScrollRegion={(event) => { scroll.current.table = event.currentTarget.scrollLeft }}
                  style={{ minInlineSize: table.getTotalSize() }}>
                  <colgroup>{table.getVisibleLeafColumns().map((column) => <col key={column.id} style={{ width: column.getSize() }} />)}</colgroup>
                  <TableHeader>
                    {table.getHeaderGroups().map((group) => (
                      <TableRow key={group.id}>
                        {group.headers.map((header) => {
                          const sorted = header.column.getIsSorted()
                          const SortIcon = sorted === 'asc' ? ArrowUp : sorted === 'desc' ? ArrowDown : ArrowUpDown
                          return (
                            <TableHeading key={header.id} data-column={header.column.id}
                              aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}>
                              {header.column.id === 'selection' ? <RowCheckbox label={t('selectVisibleCandidates')}
                                checked={table.getIsAllPageRowsSelected()} mixed={table.getIsSomePageRowsSelected() && !table.getIsAllPageRowsSelected()}
                                onChange={table.getToggleAllPageRowsSelectedHandler()} />
                                : header.column.getCanSort() ? (
                                  <button type="button" className="candidate-sort" onClick={header.column.getToggleSortingHandler()}>
                                    {flexRender(header.column.columnDef.header, header.getContext())}<SortIcon aria-hidden="true" />
                                  </button>
                                ) : flexRender(header.column.columnDef.header, header.getContext())}
                            </TableHeading>
                          )
                        })}
                      </TableRow>
                    ))}
                  </TableHeader>
                  <TableBody>
                    {table.getRowModel().rows.map((row) => (
                      <TableRow key={row.id} data-selected={row.getIsSelected() || undefined}
                        onClick={(event) => openRow(event, row.id)}>
                        {row.getVisibleCells().map((cell) => (
                          <TableCell key={cell.id} data-column={cell.column.id}>
                            {cell.column.id === 'selection' ? <RowCheckbox label={t('selectCandidate', { name: row.original.candidate.submitted.name })}
                              checked={row.getIsSelected()} onChange={row.getToggleSelectedHandler()} />
                              : flexRender(cell.column.columnDef.cell, cell.getContext())}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </DataTable>
              </div>
              <div className="candidate-pagination">
                <Select label={t('pageSize')} value={view.pagination.pageSize} onChange={(event) => {
                  const size = Number(event.currentTarget.value)
                  update((current) => ({ ...current, pagination: { pageSize: size, pageIndex: 0 } }))
                }}>
                  {pageSizes.map((size) => <option key={size} value={size}>{formatNumber(size, language)}</option>)}
                </Select>
                <Pagination page={pageIndex + 1} pageCount={pageCount} onPageChange={(next) => table.setPageIndex(next - 1)} />
              </div>
            </>
          )}
        </section>
      )}
    </div>
  )
}
