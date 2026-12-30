import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  candidateAccountKeys, candidateAccountsApi,
  type CandidateAccount, type CandidateAccountFilters, type CandidateAccountQuery,
  type CandidateAccountSort, type CandidateAccountStats,
} from '../../data/candidate-accounts-api'
import { DashboardApiError } from '../../data/http-dashboard'
import { formatNumber, normalizeLanguage, type MessageKey } from '../../shared/i18n'
import { Button, Input, SearchInput, Select } from '../../shared/ui/controls'
import { DataTable, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '../../shared/ui/data-display'
import { EmptyState } from '../../shared/ui/feedback'
import { Dialog } from '../../shared/ui/overlays'
import { Confirm, ListHeader, ListState, Pages, useWork } from '../administration/workspace'
import { usePermissions } from '../../app/permissions'
import '../administration/workspace.css'
import '../overview/overview.css'
import './candidate-accounts.css'

const emptyFilters: CandidateAccountFilters = {
  q: '', verification: '', status: '', registeredFrom: '', registeredTo: '',
}
const statusLabels = {
  active: 'accountActive', suspended: 'accountSuspended',
  verified: 'accountVerified', unverified: 'accountUnverified',
} as const
const metrics = {
  total: 'accountRegistered', verified: 'accountVerified', unverified: 'accountUnverified',
  active: 'accountActive', suspended: 'accountSuspended',
} as const satisfies Record<keyof CandidateAccountStats, MessageKey>
const localeLabels = {
  ar: 'accountLocaleAr', en: 'accountLocaleEn', tr: 'accountLocaleTr', id: 'accountLocaleId',
} as const

function AccountDate({ value, fallback = 'unavailable' }: { value: string | null; fallback?: MessageKey }) {
  const { t, i18n } = useTranslation()
  if (!value) return <>{t(fallback)}</>
  return <time dateTime={value}>{new Intl.DateTimeFormat(normalizeLanguage(i18n.resolvedLanguage),
    { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(value))}</time>
}

function AccountDetails({ id, work }: { id: string; work: ReturnType<typeof useWork> }) {
  const { t, i18n } = useTranslation()
  const detail = useQuery({
    queryKey: candidateAccountKeys.detail(id), retry: false, gcTime: 0,
    queryFn: ({ signal }) => candidateAccountsApi.detail(id, signal),
  })
  const account = detail.data
  const can = usePermissions()
  const [notice, setNotice] = useState<MessageKey | null>(null)
  const [deliveryFailed, setDeliveryFailed] = useState(false)
  const busy = work.pending || detail.isFetching
  const confirm = (label: MessageKey, description: MessageKey, run: () => Promise<void>, danger = false) => {
    setNotice(null)
    setDeliveryFailed(false)
    work.setConfirm({ label: t(label), description: t(description), run, danger })
  }
  return <>
    {detail.error instanceof DashboardApiError && detail.error.status === 404
      ? <EmptyState title={t('accountMissing')} />
      : <ListState pending={detail.isPending} error={detail.error} empty={false} retry={() => void detail.refetch()} />}
    {account && !detail.isError && <>
      <dl className="admin-details">
        <dt>{t('accountId')}</dt><dd><bdi>{account.id}</bdi></dd>
        <dt>{t('accountEmail')}</dt><dd><bdi>{account.email}</bdi></dd>
        <dt>{t('accountVerification')}</dt><dd>{t(statusLabels[account.verification])}</dd>
        <dt>{t('accountVerifiedAt')}</dt><dd><AccountDate value={account.verifiedAt} /></dd>
        <dt>{t('accountStatus')}</dt><dd>{t(statusLabels[account.status])}</dd>
        <dt>{t('accountRegisteredAt')}</dt><dd><AccountDate value={account.registeredAt} /></dd>
        <dt>{t('accountLastLogin')}</dt><dd><AccountDate value={account.lastLoginAt} fallback="accountNeverLoggedIn" /></dd>
        <dt>{t('accountLocale')}</dt><dd>{t(localeLabels[account.preferredLocale])}</dd>
        <dt>{t('accountValidSessions')}</dt><dd>{formatNumber(account.validSessions, normalizeLanguage(i18n.resolvedLanguage))}</dd>
      </dl>
      {(account.verification === 'unverified' || account.status === 'suspended') && <p>{t('accountSignInBlocked')}</p>}
      {notice && <p role={deliveryFailed ? 'alert' : 'status'} className={deliveryFailed ? 'admin-error' : undefined}>{t(notice)}</p>}
      <div className="admin-actions">
        {can('candidate_accounts.status.manage') && (account.status === 'active'
          ? <Button variant="danger" disabled={busy} onClick={() => confirm('accountSuspend', 'accountSuspendConfirm', async () => {
            await candidateAccountsApi.setStatus(id, 'suspended', work.csrf)
            setNotice('accountSuspendedNotice')
          }, true)}>{t('accountSuspend')}</Button>
          : <Button disabled={busy} onClick={() => confirm('accountReactivate', 'accountReactivateConfirm', async () => {
            await candidateAccountsApi.setStatus(id, 'active', work.csrf)
            setNotice('accountReactivatedNotice')
          })}>{t('accountReactivate')}</Button>)}
        {can('candidate_accounts.sessions.revoke') &&
          <Button disabled={busy} onClick={() => confirm('accountRevoke', 'accountRevokeConfirm', async () => {
            await candidateAccountsApi.revokeSessions(id, work.csrf)
            setNotice('accountRevokedNotice')
          })}>{t('accountRevoke')}</Button>}
        {can('candidate_accounts.recovery.initiate') && account.status === 'active' && account.verification === 'verified' &&
          <Button disabled={busy} onClick={() => confirm('accountRecovery', 'accountRecoveryConfirm', async () => {
            const result = await candidateAccountsApi.requestRecovery(id, work.csrf)
            setDeliveryFailed(result.delivery === 'failed')
            setNotice(result.delivery === 'failed' ? 'accountRecoveryFailed'
              : result.delivery === 'simulated' ? 'accountRecoverySimulated' : 'accountRecoveryAccepted')
          })}>{t('accountRecovery')}</Button>}
      </div>
    </>}
  </>
}

export default function CandidateAccounts() {
  const { t, i18n } = useTranslation()
  const work = useWork('candidate-accounts')
  const [filters, setFilters] = useState(emptyFilters)
  const [query, setQuery] = useState<CandidateAccountQuery>({
    ...emptyFilters, page: 1, sort: 'registeredAt', direction: 'desc',
  })
  const [selected, setSelected] = useState<string | null>(null)
  const list = useQuery({
    queryKey: candidateAccountKeys.list(query), retry: false, gcTime: 0,
    queryFn: ({ signal }) => candidateAccountsApi.list(query, signal),
  })
  const data = list.isError ? undefined : list.data
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const badDates = Boolean(filters.registeredFrom && filters.registeredTo && filters.registeredFrom > filters.registeredTo)
  const apply = (values: CandidateAccountFilters) => setQuery(current => ({ ...current, ...values, q: values.q.trim(), page: 1 }))
  const sortState = (key: CandidateAccountSort) => query.sort !== key ? undefined
    : query.direction === 'asc' ? 'ascending' as const : 'descending' as const

  function accountRow(account: CandidateAccount) {
    return <TableRow key={account.id}>
      <TableCell data-label={t('accountEmail')}><bdi>{account.email}</bdi></TableCell>
      <TableCell data-label={t('accountVerification')}><span className="admin-tag">{t(statusLabels[account.verification])}</span></TableCell>
      <TableCell data-label={t('accountStatus')}>
        <span className="admin-tag">{t(statusLabels[account.status])}</span>
        {account.status === 'active' && account.verification === 'unverified' &&
          <small className="admin-subtext">{t('accountSignInBlocked')}</small>}
      </TableCell>
      <TableCell data-label={t('accountRegisteredAt')}><AccountDate value={account.registeredAt} /></TableCell>
      <TableCell data-label={t('accountLastLogin')}><AccountDate value={account.lastLoginAt} fallback="accountNeverLoggedIn" /></TableCell>
      <TableCell><Button onClick={() => setSelected(account.id)} aria-label={`${t('accountViewDetails')} · ${account.email}`}>
        {t('accountViewDetails')}</Button></TableCell>
    </TableRow>
  }

  return <section className="admin-workspace candidate-accounts">
    <ListHeader title={t('candidateAccounts')} description={t('candidateAccountsDescription')} />
    {data && <section aria-labelledby="account-stats-heading">
      <h2 id="account-stats-heading">{t('accountGlobalStats')}</h2>
      <dl className="overview-metrics candidate-account-metrics">
        {(Object.entries(metrics) as [keyof CandidateAccountStats, MessageKey][]).map(([key, label]) =>
          <div className="overview-metric" key={key}>
            <dt>{t(label)}</dt><dd className="metric-value">{formatNumber(data.globalStats[key], language)}</dd>
          </div>)}
      </dl>
    </section>}
    <div className="admin-panel">
      <form className="admin-toolbar candidate-account-filters" onSubmit={event => {
        event.preventDefault()
        if (!badDates) apply(filters)
      }}>
        <SearchInput label={t('accountSearch')} value={filters.q} maxLength={254}
          onValueChange={q => setFilters({ ...filters, q })} />
        <Select label={t('accountVerification')} value={filters.verification}
          onChange={event => setFilters({ ...filters, verification: event.currentTarget.value as CandidateAccountFilters['verification'] })}>
          <option value="">{t('accountAll')}</option><option value="verified">{t('accountVerified')}</option>
          <option value="unverified">{t('accountUnverified')}</option>
        </Select>
        <Select label={t('accountStatus')} value={filters.status}
          onChange={event => setFilters({ ...filters, status: event.currentTarget.value as CandidateAccountFilters['status'] })}>
          <option value="">{t('accountAll')}</option><option value="active">{t('accountActive')}</option>
          <option value="suspended">{t('accountSuspended')}</option>
        </Select>
        <Input type="date" label={t('accountFrom')} value={filters.registeredFrom}
          onChange={event => setFilters({ ...filters, registeredFrom: event.currentTarget.value })} />
        <Input type="date" label={t('accountTo')} value={filters.registeredTo} error={badDates ? t('accountDateOrder') : undefined}
          onChange={event => setFilters({ ...filters, registeredTo: event.currentTarget.value })} />
        <div className="admin-actions">
          <Button type="submit" variant="primary" disabled={badDates}>{t('accountApplyFilters')}</Button>
          <Button onClick={() => { setFilters(emptyFilters); apply(emptyFilters) }}>{t('accountClearFilters')}</Button>
        </div>
      </form>
      <div className="admin-toolbar candidate-account-sort">
        <Select label={t('accountSort')} value={query.sort} onChange={event => {
          const sort = event.currentTarget.value as CandidateAccountSort
          setQuery(current => ({ ...current, sort, page: 1 }))
        }}>
          <option value="registeredAt">{t('accountRegisteredAt')}</option><option value="email">{t('accountEmail')}</option>
          <option value="lastLoginAt">{t('accountLastLogin')}</option>
        </Select>
        <Select label={t('accountDirection')} value={query.direction} onChange={event => {
          const direction = event.currentTarget.value as CandidateAccountQuery['direction']
          setQuery(current => ({ ...current, direction, page: 1 }))
        }}>
          <option value="desc">{t('accountDescending')}</option><option value="asc">{t('accountAscending')}</option>
        </Select>
      </div>
      <ListState pending={list.isPending} error={list.error} empty={data?.items.length === 0} retry={() => void list.refetch()} />
      {data && <p className="candidate-account-total" role="status">
        {t('accountFilteredTotal', { countLabel: formatNumber(data.total, language) })}
      </p>}
      {!!data?.items.length && <DataTable className="admin-grid" caption={t('candidateAccounts')}>
        <TableHeader><TableRow>
          <TableHeading scope="col" aria-sort={sortState('email')}>{t('accountEmail')}</TableHeading>
          <TableHeading scope="col">{t('accountVerification')}</TableHeading>
          <TableHeading scope="col">{t('accountStatus')}</TableHeading>
          <TableHeading scope="col" aria-sort={sortState('registeredAt')}>{t('accountRegisteredAt')}</TableHeading>
          <TableHeading scope="col" aria-sort={sortState('lastLoginAt')}>{t('accountLastLogin')}</TableHeading>
          <TableHeading scope="col"><span className="sr-only">{t('accountViewDetails')}</span></TableHeading>
        </TableRow></TableHeader>
        <TableBody>{data.items.map(accountRow)}</TableBody>
      </DataTable>}
      {data && (data.total > data.pageSize || data.page > 1) &&
        <Pages page={data.page} total={data.total} size={data.pageSize}
          go={page => setQuery(current => ({ ...current, page }))} />}
    </div>
    <Dialog open={selected !== null} title={t('accountDetails')} onClose={() => work.close(() => setSelected(null))}>
      {selected && <AccountDetails key={selected} id={selected} work={work} />}
    </Dialog>
    <Confirm work={work} />
  </section>
}
