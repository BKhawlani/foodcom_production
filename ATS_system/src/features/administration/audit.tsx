import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { management } from '../../data/management-api'
import { DateText, ListHeader, ListState, Pages } from './workspace'

const identifier = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const safeFields = new Set(['name', 'email', 'phone', 'nationality', 'country', 'city'])
const statuses = new Set(['NEW', 'RECEIVED', 'UNDER_REVIEW', 'CLOSED'])
export function safeMetadata(input: Record<string, unknown>) {
  const output: Record<string, unknown> = {}
  for (const field of ['roleId', 'priorTask'] as const) {
    const value = input[field]
    if (typeof value === 'string' && identifier.test(value)) output[field] = value
  }
  for (const field of ['oldStatus', 'newStatus'] as const) {
    const value = input[field]
    if (typeof value === 'string' && statuses.has(value)) output[field] = value
  }
  if (input.imported === true) output.imported = true
  if (Array.isArray(input.fields)) output.fields = input.fields.filter(field => typeof field === 'string' && safeFields.has(field))
  return output
}

export default function Audit() {
  const { t } = useTranslation()
  const [page, setPage] = useState(1)
  const query = useQuery({ queryKey: ['audit', page], queryFn: ({ signal }) => management.audit(page, signal), retry: false })
  const headings = ['adminTimestamp', 'adminActor', 'adminAction', 'adminEntity', 'adminMetadata'] as const
  return <section className="admin-workspace">
    <ListHeader title={t('adminAudit')} description={t('adminAuditBody')} />
    <div className="admin-panel">
      <ListState pending={query.isPending} error={query.error} empty={query.data?.items.length === 0} retry={() => void query.refetch()} />
      {!!query.data?.items.length && <table className="admin-grid" aria-label={t('adminAudit')}>
        <thead><tr>{headings.map(key => <th key={key} scope="col">{t(key)}</th>)}</tr></thead>
        <tbody>{query.data.items.map(event => {
          const details = safeMetadata(event.details)
          return <tr key={event.id}>
            <td data-label={t('adminTimestamp')}><DateText value={event.created_at} /></td>
            <td data-label={t('adminActor')}><bdi dir="ltr">{event.actor_id ?? t('unavailable')}</bdi></td>
            <td data-label={t('adminAction')}><bdi dir="ltr">{event.action}</bdi></td>
            <td data-label={t('adminEntity')}><div><bdi dir="ltr">{event.entity_type}</bdi>
              {event.entity_id && <bdi className="admin-subtext" dir="ltr">{event.entity_id}</bdi>}</div></td>
            <td data-label={t('adminMetadata')}><bdi className="admin-metadata" dir="ltr">{Object.keys(details).length ?
              JSON.stringify(details) : t('unavailable')}</bdi></td>
          </tr>
        })}</tbody>
      </table>}
      {query.data && <Pages page={page} total={query.data.total} go={setPage} />}
    </div>
  </section>
}
