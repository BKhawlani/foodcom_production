import { CircleHelp, Ellipsis, RotateCw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ResumeStatus } from '../domain/recruitment'
import { formatDate, normalizeLanguage } from '../shared/i18n'
import { Button, Checkbox, Input, Radio, SearchInput, Select } from '../shared/ui/controls'
import { DataTable, Pagination, TableBody, TableCell, TableHeader, TableHeading, TableRow, Tabs } from '../shared/ui/data-display'
import { Avatar, Divider, EmptyState, ErrorState, Skeleton, StatusIndicator, Toast } from '../shared/ui/feedback'
import { Dialog, Drawer, DropdownMenu, Tooltip } from '../shared/ui/overlays'
import './showcase.css'

const rows = [
  { name: 'سلمى الحارثي', lang: 'ar', initials: 'سح', date: '2026-11-10T12:00:00Z', status: 'completed', field: 'quality', archived: false },
  { name: 'Nadia Karim', lang: 'en', initials: 'NK', date: '2026-11-08T12:00:00Z', status: 'processing', field: 'operations', archived: false },
  { name: 'عمر السقاف', lang: 'ar', initials: 'عس', date: '2026-11-06T12:00:00Z', status: 'retrying', field: 'operations', archived: false },
  { name: 'Maya Hassan', lang: 'en', initials: 'MH', date: '2026-11-05T12:00:00Z', status: 'failed', field: 'quality', archived: false },
  { name: 'Sami Nasser', lang: 'en', initials: 'SN', date: '2026-10-18T12:00:00Z', status: 'completed', field: 'quality', archived: true },
] as const satisfies readonly {
  name: string; lang: 'ar' | 'en'; initials: string; date: string; status: ResumeStatus; field: string; archived: boolean
}[]

const defaultFilters = { field: '', archived: false }

export default function Showcase() {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const [search, setSearch] = useState('')
  const [email, setEmail] = useState('sample@')
  const [field, setField] = useState('')
  const [archived, setArchived] = useState(false)
  const [filters, setFilters] = useState(defaultFilters)
  const [density, setDensity] = useState('compact')
  const [page, setPage] = useState(1)
  const [overlay, setOverlay] = useState<'dialog' | 'drawer' | null>(null)
  const [toast, setToast] = useState(false)
  const term = search.trim().toLocaleLowerCase(language)
  const visibleRows = rows.filter((row) =>
    (!row.archived || filters.archived) &&
    (!filters.field || filters.field === row.field) &&
    row.name.toLocaleLowerCase(language).includes(term),
  )
  const pageCount = Math.max(1, Math.ceil(visibleRows.length / 2))
  const currentPage = Math.min(page, pageCount)
  const emailError = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? undefined : t('invalidEmail')

  function reset() {
    setSearch('')
    setEmail('sample@')
    setField('')
    setArchived(false)
    setFilters(defaultFilters)
    setDensity('compact')
    setPage(1)
  }

  return (
    <div className="showcase">
      <div className="page-intro"><h1>{t('showcase')}</h1></div>
      <div className="showcase-columns">
        <section className="showcase-section" aria-labelledby="showcase-forms">
          <h2 id="showcase-forms">{t('forms')}</h2>
          <div className="showcase-actions">
            <Button variant="primary" onClick={() => { setFilters({ field, archived }); setPage(1) }}>{t('primary')}</Button>
            <Button onClick={reset}>{t('secondary')}</Button>
            <Button variant="danger" onClick={() => setOverlay('dialog')}>{t('danger')}</Button>
            <Button loading>{t('loading')}</Button>
          </div>
          <div className="showcase-fields">
            <SearchInput label={t('search')} placeholder={t('searchHint')} value={search}
              onValueChange={(value) => { setSearch(value); setPage(1) }} />
            <Select label={t('field')} value={field} onChange={(event) => setField(event.currentTarget.value)}>
              <option value="">{t('allFields')}</option>
              <option value="operations">{t('operations')}</option>
              <option value="quality">{t('quality')}</option>
            </Select>
            <Input label={t('email')} type="email" dir="ltr" value={email} error={emailError}
              onChange={(event) => setEmail(event.currentTarget.value)} />
            <Checkbox label={t('includeArchived')} checked={archived} onChange={(event) => setArchived(event.currentTarget.checked)} />
            <fieldset className="choice-group">
              <legend>{t('view')}</legend>
              <Radio label={t('compact')} name="density" checked={density === 'compact'} onChange={() => setDensity('compact')} />
              <Radio label={t('comfortable')} name="density" checked={density === 'comfortable'} onChange={() => setDensity('comfortable')} />
            </fieldset>
          </div>
        </section>
        <section className="showcase-section" aria-labelledby="showcase-feedback">
          <h2 id="showcase-feedback">{t('interaction')}</h2>
          <div className="showcase-actions">
            <DropdownMenu label={t('actions')} trigger={<><Ellipsis aria-hidden="true" />{t('actions')}</>}
              items={[
                { id: 'reset', label: t('secondary'), icon: <RotateCw aria-hidden="true" />, onSelect: reset },
                { id: 'notice', label: t('showToast'), onSelect: () => setToast(true) },
              ]} />
            <Button onClick={() => setOverlay('dialog')}>{t('showDialog')}</Button>
            <Button onClick={() => setOverlay('drawer')}>{t('showDrawer')}</Button>
            <Button onClick={() => setToast(true)}>{t('showToast')}</Button>
            <Tooltip label={t('tooltipExample')} descriptive>
              {(id) => <Button iconOnly aria-label={t('moreInfo')} aria-describedby={id}><CircleHelp aria-hidden="true" /></Button>}
            </Tooltip>
          </div>
          <Divider />
          <h2>{t('states')}</h2>
          <EmptyState title={t('noResults')} description={t('noResultsBody')} />
          <ErrorState title={t('loadError')} description={t('loadErrorBody')} onRetry={() => setToast(true)} />
          <div className="showcase-skeleton" role="status">
            <span className="sr-only">{t('loading')}</span>
            <Skeleton /><Skeleton />
          </div>
        </section>
      </div>
      <section className="showcase-section showcase-table" aria-labelledby="showcase-table">
        <h2 id="showcase-table">{t('table')}</h2>
        <Tabs label={t('view')} tabs={[
          { id: 'activity', label: t('activity'), content: (
            <>
              <div data-density={density}>
                <DataTable caption={t('candidates')}>
                  <TableHeader><TableRow><TableHeading>{t('candidateName')}</TableHeading><TableHeading>{t('applicationDate')}</TableHeading><TableHeading>{t('status')}</TableHeading></TableRow></TableHeader>
                  <TableBody>
                    {visibleRows.slice((currentPage - 1) * 2, currentPage * 2).map((row) => (
                      <TableRow key={row.name}>
                        <TableCell><span className="showcase-person"><Avatar initials={row.initials} lang={row.lang} /><bdi lang={row.lang}>{row.name}</bdi></span></TableCell>
                        <TableCell><time dateTime={row.date}>{formatDate(row.date, language)}</time></TableCell>
                        <TableCell><StatusIndicator status={row.status} /></TableCell>
                      </TableRow>
                    ))}
                    {!visibleRows.length && <TableRow><TableCell colSpan={3}>{t('noResults')}</TableCell></TableRow>}
                  </TableBody>
                </DataTable>
              </div>
              <Pagination page={currentPage} pageCount={pageCount} onPageChange={setPage} />
            </>
          ) },
          { id: 'details', label: t('details'), content: <div className="showcase-actions">
            {(['pending', 'processing', 'completed', 'failed', 'retrying'] as const).map((status) => <StatusIndicator key={status} status={status} />)}
          </div> },
        ]} />
      </section>
      <Dialog title={t('showDialog')} open={overlay === 'dialog'} onClose={() => setOverlay(null)}><p>{t('overlayBody')}</p></Dialog>
      <Drawer title={t('showDrawer')} open={overlay === 'drawer'} onClose={() => setOverlay(null)}><p>{t('overlayBody')}</p></Drawer>
      <Toast message={toast ? t('notice') : null} onDismiss={() => setToast(false)} />
    </div>
  )
}
