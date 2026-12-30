import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { DashboardApiError } from '../../data/http-dashboard'
import { useDemoSession } from '../../app/demo-session'
import { Button, Input, SearchInput } from '../../shared/ui/controls'
import { EmptyState, ErrorState, Skeleton } from '../../shared/ui/feedback'
import { Dialog } from '../../shared/ui/overlays'
import { formatNumber, normalizeLanguage } from '../../shared/i18n'
import './workspace.css'

export type Confirmation = { label: string; description: string; danger?: boolean; run: () => Promise<unknown> }

export function NewPasswordInput() {
  const { t } = useTranslation()
  return <Input name="password" type="password" autoComplete="new-password" label={t('password')}
    hint={t('adminPasswordHint')} required minLength={8} maxLength={256} />
}

export function useWork(group: string) {
  const [pending, setPending] = useState(false)
  const busy = useRef(false)
  const [error, setError] = useState<unknown>()
  const [success, setSuccess] = useState(false)
  const [confirm, setConfirm] = useState<Confirmation | null>(null)
  const client = useQueryClient()
  const { session, refresh } = useDemoSession()
  async function perform(run: () => Promise<unknown>, after?: () => void) {
    if (busy.current) return
    busy.current = true
    setPending(true); setError(undefined); setSuccess(false)
    try {
      await run()
      after?.()
      void client.invalidateQueries({ queryKey: [group] })
      void refresh()
      setSuccess(true)
    } catch (error) {
      setError(error)
    } finally { setPending(false); busy.current = false }
  }
  function close(closePane?: () => void) {
    if (!busy.current) { setConfirm(null); setError(undefined); closePane?.() }
  }
  return { pending, error, success, confirm, setConfirm, close, perform, csrf: session?.csrfToken }
}

export function Issue({ error }: { error: unknown }) {
  const { t } = useTranslation()
  if (!error) return null
  const code = error instanceof DashboardApiError ? error.code : null
  const message = code === 'ATS_ROLE_REQUIRED' ? 'atsRoleRequired' : code === 'LAST_ADMINISTRATOR' ? 'adminLast' :
    code === 'INELIGIBLE_ASSIGNEE' ? 'inquiryAssigneeUnavailable' :
    code === 'RECOVERY_INELIGIBLE' ? 'accountRecoveryIneligible' :
    code === 'RATE_LIMITED' ? 'accountActionRateLimited' :
    code === 'INQUIRY_IN_TRASH' || code === 'INQUIRY_NOT_IN_TRASH' ? 'inquiryStateChanged' :
    code === 'EMAIL_IN_USE' ? 'adminEmailInUse' :
    code === 'ROLE_NAME_IN_USE' ? 'adminRoleInUse' : code === 'INVALID_STATUS_TRANSITION' ? 'statusTransition' :
    error instanceof DashboardApiError && error.status === 403 ? 'accessDeniedBody' :
    error instanceof DashboardApiError && error.status === 422 ? 'adminInvalid' : 'adminFailure'
  return <p className="admin-error" role="alert">{t(message)}</p>
}

export function Confirm({ work }: { work: ReturnType<typeof useWork> }) {
  const { t } = useTranslation()
  const item = work.confirm
  return <Dialog open={!!item} title={item?.label ?? ''} onClose={() => work.close()} footer={<>
    <Button onClick={() => work.close()} disabled={work.pending}>{t('cancel')}</Button>
    {item && <Button variant={item.danger ? 'danger' : 'primary'} loading={work.pending}
      onClick={() => void work.perform(item.run, () => work.setConfirm(null))}>{item.label}</Button>}
  </>}><p>{item?.description}</p><Issue error={work.error} /></Dialog>
}

export function ListState({ pending, error, empty, retry }: { pending: boolean; error: unknown; empty: boolean; retry: () => void }) {
  const { t } = useTranslation()
  if (pending) return <div className="admin-loading" role="status"><span className="sr-only">{t('loading')}</span><Skeleton /><Skeleton /></div>
  if (error) return <ErrorState title={t('adminFailure')} description={t(error instanceof DashboardApiError && error.status === 403
    ? 'accessDeniedBody' : 'adminLoadFailed')} onRetry={retry} />
  if (empty) return <EmptyState title={t('adminEmpty')} />
  return null
}

export function ListHeader({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <div className="page-intro admin-intro"><div><h1>{title}</h1><p>{description}</p></div>{action}</div>
}

export function ListSearch({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  return <SearchInput label={label} value={value} onValueChange={change} />
}

export function Pages({ page, total, size = 25, go }: { page: number; total: number; size?: number; go: (page: number) => void }) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const last = Math.max(1, Math.ceil(total / size))
  return <nav className="admin-pages" aria-label={t('adminPagination')}>
    <span role="status">{t('adminPageOf', { page: formatNumber(page, language), total: formatNumber(last, language) })}</span>
    <Button onClick={() => go(page - 1)} disabled={page <= 1}>{t('adminPrevious')}</Button>
    <Button onClick={() => go(Math.min(last, page + 1))} disabled={page >= last}>{t('adminNext')}</Button>
  </nav>
}

export function DateText({ value }: { value: string | null }) {
  const { t, i18n } = useTranslation()
  if (!value) return <span>{t('unavailable')}</span>
  return <time dateTime={value}>{new Intl.DateTimeFormat(normalizeLanguage(i18n.resolvedLanguage),
    { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))}</time>
}
