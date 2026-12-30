import { useId, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Plus } from 'lucide-react'
import { management } from '../../data/management-api'
import type { AdminRole, RoleInput } from '../../data/management-api'
import { usePermissions } from '../../app/permissions'
import { Button, Checkbox, Input } from '../../shared/ui/controls'
import { Dialog } from '../../shared/ui/overlays'
import { Issue, ListHeader, ListSearch, ListState, Pages, useWork } from './workspace'
import type { MessageKey } from '../../shared/i18n'

export function permissionGroup(id: string): MessageKey {
  if (id.startsWith('inquiries.')) return 'inquiryModule'
  const groups: Record<string, MessageKey> = {
    'candidate_accounts.read': 'candidateAccounts',
    'candidate_accounts.status': 'candidateAccounts',
    'candidate_accounts.sessions': 'candidateAccounts',
    'candidate_accounts.recovery': 'candidateAccounts',
    'ats.candidates': 'candidates', 'ats.applications': 'adminApplications', 'ats.jobs': 'adminJobs',
    'ats.resumes': 'resume', 'ats.ai': 'monitor', 'ats.reports': 'adminReports', 'admin.users': 'adminUsers',
    'admin.roles': 'adminRoles',
  }
  return groups[id.split('.').slice(0, 2).join('.')] ?? (id.startsWith('ats.') ? 'adminRecruitment' : 'adminSystem')
}

export default function Roles() {
  const { t } = useTranslation()
  const formId = useId()
  const [page, setPage] = useState(1)
  const [q, search] = useState('')
  const [pane, setPane] = useState<{ id?: string; editing: boolean } | null>(null)
  const can = usePermissions()
  const canRead = can('admin.roles.read')
  const canManage = can('admin.roles.manage')
  const work = useWork('roles')
  const client = useQueryClient()
  const list = useQuery({ queryKey: ['roles', 'list', page, q], enabled: canRead,
    queryFn: ({ signal }) => management.roles(page, q, signal), retry: false })
  const catalog = useQuery({ queryKey: ['roles', 'catalog'], enabled: canManage && !!pane?.editing,
    queryFn: ({ signal }) => management.catalog(signal), retry: false })
  const detail = useQuery({ queryKey: ['roles', 'detail', pane?.id], enabled: canRead && !!pane?.id, retry: false,
    queryFn: ({ signal }) => management.role(pane!.id!, signal) })
  const entries = catalog.data?.map(item => item.id) ?? []
  const current = detail.data
  function save(input: RoleInput) {
    void work.perform(() => management.saveRole(pane?.id, input, work.csrf), () => {
      setPane(null)
      void client.invalidateQueries({ queryKey: ['role-options'] })
      void client.invalidateQueries({ queryKey: ['users'] })
    })
  }

  return <section className="admin-workspace">
    <ListHeader title={t('adminRolesPermissions')} description={t('adminRolesBody')}
      action={canManage && <Button variant="primary" onClick={() => work.close(() => setPane({ editing: true }))}><Plus aria-hidden="true" />{t('adminCreateRole')}</Button>} />
    {work.success && <p role="status">{t('adminSaved')}</p>}
    {canRead && <div className="admin-panel">
      <div className="admin-toolbar"><ListSearch label={t('adminSearchRoles')} value={q} change={value => { search(value); setPage(1) }} /></div>
      <ListState pending={list.isPending} error={list.error} empty={list.data?.items.length === 0} retry={() => void list.refetch()} />
      {!!list.data?.items.length && <table className="admin-grid" aria-label={t('adminRoles')}>
        <thead><tr>{['adminName', 'adminRoleType', 'adminPermissions', 'adminActions'].map(key => <th scope="col" key={key}>{t(key as MessageKey)}</th>)}</tr></thead>
        <tbody>{list.data.items.map(role => <tr key={role.id}>
          <td data-label={t('adminName')}><bdi>{role.name}</bdi></td>
          <td data-label={t('adminRoleType')}><span>{t(role.system ? 'adminSystemRole' : 'adminCustomRole')}</span></td>
          <td data-label={t('adminPermissions')}>{role.permissionIds.length}</td>
          <td data-label={t('adminActions')}><Button variant="ghost" onClick={() => work.close(() => setPane({ id: role.id, editing: false }))}>
            {t('adminView')}</Button></td>
        </tr>)}</tbody>
      </table>}
      {list.data && <Pages page={page} total={list.data.total} go={setPage} />}
    </div>}

    <Dialog open={!!pane} title={t(!pane?.id ? 'adminCreateRole' : pane.editing ? 'adminEditRole' : 'adminRoleDetails')}
      protectChanges={!work.pending && pane?.editing}
      showCancel={pane?.editing}
      footer={pane?.editing && <Button type="submit" form={formId} variant="primary" loading={work.pending}
        disabled={!catalog.isSuccess || (!!pane.id && !current)}>{t('adminSave')}</Button>}
      onClose={() => work.close(() => setPane(null))}>
      <Issue error={work.error} />
      {pane?.id && <ListState pending={detail.isPending} error={detail.error} empty={false} retry={() => void detail.refetch()} />}
      {pane?.editing ? (!pane.id || current) && <>
        <ListState pending={catalog.isPending} error={catalog.error} empty={entries.length === 0} retry={() => void catalog.refetch()} />
        {catalog.isSuccess && <RoleForm id={formId} current={current} entries={entries} save={save} />}
      </> : current && <section className="admin-form">
        <h3><bdi>{current.name}</bdi></h3>
        {current.system && <p>{t('adminSystemRoleBody')}</p>}
        {!current.system && canManage && can(...current.permissionIds) &&
          <Button onClick={() => setPane({ id: current.id, editing: true })}>{t('adminEditRole')}</Button>}
        <h4>{t('adminPermissions')}</h4>
        {current.permissionIds.length > 0 ? <ul>{current.permissionIds.map(value => <li key={value}><bdi dir="ltr">{value}</bdi></li>)}</ul> :
          <p>{t('adminNoPermissions')}</p>}
      </section>}
    </Dialog>
  </section>
}

function RoleForm({ id, current, entries, save }: { id: string; current?: AdminRole; entries: string[];
  save: (input: RoleInput) => void }) {
  const { t } = useTranslation()
  const can = usePermissions()
  const groups = new Map<MessageKey, string[]>()
  for (const permission of entries) {
    const group = permissionGroup(permission)
    groups.set(group, [...(groups.get(group) ?? []), permission])
  }
  return <form id={id} className="admin-form" onSubmit={event => {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    save({ name: String(form.get('name')).trim(), permissionIds: form.getAll('permissions').map(String) })
  }}>
    <Input label={t('adminName')} name="name" maxLength={100} defaultValue={current?.name} required />
    {[...groups].map(([group, permissions]) => <fieldset key={group}><legend>{t(group)}</legend>
      <div className="admin-choices">
        {permissions.map(permission => <Checkbox key={permission} name="permissions" value={permission}
          disabled={!can(permission)} defaultChecked={current?.permissionIds.includes(permission)}
          label={<bdi dir="ltr">{permission}</bdi>} />)}
      </div>
    </fieldset>)}
  </form>
}
