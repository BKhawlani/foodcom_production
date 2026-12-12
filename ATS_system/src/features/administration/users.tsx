import { useId, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Ellipsis, UserPlus } from 'lucide-react'
import { usePermissions } from '../../app/permissions'
import { useDemoSession } from '../../app/demo-session'
import { atsManagement, management } from '../../data/management-api'
import type { AdminUser, UserInput } from '../../data/management-api'
import { Button, Checkbox, Input } from '../../shared/ui/controls'
import { Dialog, DropdownMenu } from '../../shared/ui/overlays'
import { Confirm, DateText, Issue, ListHeader, ListSearch, ListState, NewPasswordInput, Pages, useWork } from './workspace'
import type { MessageKey } from '../../shared/i18n'

type Pane = { kind: 'create' | 'link' } | { kind: 'view' | 'edit' | 'roles' | 'sessions'; id: string }
type Reset = { token: string; expiry: string; userId: string }

export default function Users({ scope = 'global' }: { scope?: 'ats' | 'global' }) {
  const { t } = useTranslation()
  const formId = useId()
  const [page, setPage] = useState(1)
  const [q, search] = useState('')
  const [pane, setPane] = useState<Pane | null>(null)
  const [reset, setReset] = useState<Reset | null>(null)
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null)
  const can = usePermissions()
  const { session } = useDemoSession()
  const scoped = scope === 'ats'
  const api = scoped ? atsManagement : management
  const title = scoped ? 'atsUsers' : 'adminUsers'
  const canLink = scoped && can('admin.users.read')
  const canCreate = scoped ? canLink : can('admin.users.create')
  const canAssign = scoped || can('admin.roles.manage')
  const work = useWork('users')
  const optionQuery = useQuery({ queryKey: ['role-options', scope], queryFn: ({ signal }) => api.roleOptions(signal), retry: false })
  const list = useQuery({ queryKey: ['users', scope, 'list', page, q], queryFn: ({ signal }) => api.users(page, q, signal), retry: false })
  const selectedId = pane && 'id' in pane ? pane.id : undefined
  const selected = useQuery({ queryKey: ['users', 'detail', selectedId], enabled: !scoped && !!selectedId, retry: false,
    queryFn: ({ signal }) => management.user(selectedId!, signal) })
  const sessions = useQuery({ queryKey: ['users', 'sessions', selectedId], enabled: !scoped && pane?.kind === 'sessions' && can('admin.sessions.manage'),
    queryFn: ({ signal }) => management.sessions(selectedId!, signal), retry: false })
  const roles = optionQuery.data ?? []
  const labelRole = (id: string) => roles.find(role => role.id === id)?.name ?? id
  const canManage = (target: AdminUser) => scoped ? target.canManageAts === true : session?.roleIds?.includes('super-admin') ||
    (!target.roleIds.includes('super-admin') && can(...target.permissions))
  const canEdit = (target: AdminUser) => scoped ? target.canEdit === true : !!canManage(target) && can('admin.users.update')
  const canReset = (target: AdminUser) => target.active && can('admin.users.update') &&
    (scoped ? target.canReset === true : canEdit(target))

  function open(next: Pane) {
    work.close(() => { setPane(next); setReset(null) })
  }

  function confirm(label: MessageKey, target: AdminUser, run: () => Promise<unknown>, danger = false) {
    work.close(() => work.setConfirm({ label: t(label), description: t('adminConfirmAccount', { name: target.name }), danger, run }))
  }

  function issueReset(target: AdminUser) {
    confirm('adminReset', target, async () => {
      const result = await management.reset(target.id, work.csrf)
      setCopied(null)
      setReset({ token: result.resetToken, expiry: result.expiresAt, userId: target.id })
    })
  }

  function menu(target: AdminUser) {
    const options: { id: string; label: string; onSelect: () => void }[] = [{ id: 'view', label: t('adminView'), onSelect: () => open({ kind: 'view', id: target.id }) }]
    if (canEdit(target)) options.push({ id: 'edit', label: t('adminEdit'), onSelect: () => open({ kind: 'edit', id: target.id }) })
    if (canReset(target)) options.push({ id: 'reset', label: t('adminReset'), onSelect: () => issueReset(target) })
    if (canManage(target)) {
      if (canAssign) options.push({ id: 'roles', label: t('adminAssignRoles'), onSelect: () => open({ kind: 'roles', id: target.id }) })
      if (scoped && target.active) options.push({
        id: 'ats-access', label: t(target.atsAccess ? 'atsRevoke' : 'atsGrant'),
        onSelect: () => work.close(() => work.setConfirm({
          label: t(target.atsAccess ? 'atsRevoke' : 'atsGrant'),
          description: t(target.atsAccess ? 'atsRevokeDescription' : 'adminConfirmAccount', { name: target.name }),
          danger: target.atsAccess,
          run: () => atsManagement.access(target.id, !target.atsAccess, work.csrf),
        })),
      })
      if (!scoped && can('admin.sessions.manage')) options.push({ id: 'sessions', label: t('adminSessions'), onSelect: () => open({ kind: 'sessions', id: target.id }) })
      if (!scoped && can('admin.users.disable')) options.push(
        { id: 'state', label: t(target.active ? 'adminDeactivate' : 'adminActivate'), onSelect: () => confirm(
          target.active ? 'adminDeactivate' : 'adminActivate', target,
          () => management.userState(target.id, target.active ? 'deactivate' : 'activate', work.csrf), target.active) },
        { id: 'delete', label: t('adminDelete'), onSelect: () => confirm('adminDelete', target,
          () => management.userState(target.id, 'delete', work.csrf), true) },
      )
    }
    return options
  }

  const users: AdminUser[] = list.data?.items ?? []
  const target = scoped ? users.find(item => item.id === selectedId) : selected.data
  const headings: MessageKey[] = ['adminName', 'email', 'adminRoles', scoped ? 'atsAccess' : 'adminStatus', 'adminLastLogin', 'adminActions']

  return <section className="admin-workspace">
    <ListHeader title={t(title)} description={t(scoped ? 'atsUsersBody' : 'adminUsersBody')} action={canCreate &&
      <div className="admin-actions">
        {canLink && <Button onClick={() => open({ kind: 'link' })}>{t('atsLinkAccount')}</Button>}
        <Button variant="primary" onClick={() => open({ kind: 'create' })}><UserPlus aria-hidden="true" />{t('adminCreateUser')}</Button>
      </div>} />
    {work.success && <p role="status">{t('adminSaved')}</p>}
    <div className="admin-panel">
      <div className="admin-toolbar"><ListSearch label={t('adminSearchUsers')} value={q} change={value => { search(value); setPage(1) }} /></div>
      <ListState pending={list.isPending} error={list.error} empty={list.data?.items.length === 0} retry={() => void list.refetch()} />
      {!!users.length && <table className="admin-grid" aria-label={t(title)}>
        <thead><tr>{headings.map(key => <th key={key} scope="col">{t(key)}</th>)}</tr></thead>
        <tbody>{users.map(item => <tr key={item.id}>
          <td data-label={t('adminName')}><bdi>{item.name}</bdi></td>
          <td data-label={t('email')}><bdi dir="ltr">{item.email}</bdi></td>
          <td data-label={t('adminRoles')}><div>{item.roleIds.map(id => <span key={id} className="admin-tag">{labelRole(id)}</span>)}
            {!item.roleIds.length && t('adminNoRoles')}</div></td>
          <td data-label={t(scoped ? 'atsAccess' : 'adminStatus')}><span>
            {t(scoped ? item.atsAccess ? 'atsGranted' : 'atsRevoked' : item.active ? 'adminActive' : 'adminInactive')}</span></td>
          <td data-label={t('adminLastLogin')}><DateText value={item.lastLoginAt} /></td>
          <td data-label={t('adminActions')}><DropdownMenu label={t('adminActionsFor', { name: item.name })}
            trigger={<><Ellipsis aria-hidden="true" /><span>{t('adminActions')}</span></>} items={menu(item)} /></td>
        </tr>)}</tbody>
      </table>}
      {list.data && <Pages page={page} total={list.data.total} go={setPage} />}
    </div>

    <Dialog open={!!pane} title={t(pane?.kind === 'link' ? 'atsLinkAccount' : pane?.kind === 'create' ? 'adminCreateUser' : pane?.kind === 'edit' ? 'adminEditUser' :
      pane?.kind === 'roles' ? 'adminAssignRoles' : pane?.kind === 'sessions' ? 'adminSessions' : 'adminView')}
      protectChanges={!work.pending && (pane?.kind === 'create' || pane?.kind === 'edit' || pane?.kind === 'link')}
      showCancel={pane?.kind === 'create' || pane?.kind === 'edit' || pane?.kind === 'link'}
      footer={(pane?.kind === 'create' || pane?.kind === 'edit' || pane?.kind === 'link') &&
        <Button type="submit" form={formId} variant="primary" loading={work.pending}
          disabled={pane.kind === 'link' ? !roles.length : pane.kind === 'edit' && (!target || !canEdit(target))}>{t('adminSave')}</Button>}
      onClose={() => work.close(() => setPane(null))}>
      <Issue error={work.confirm ? undefined : work.error} />
      {pane?.kind === 'create' && <UserForm key="create" id={formId} roles={canAssign ? roles.filter(role =>
        session?.roleIds?.includes('super-admin') || role.id !== 'super-admin') : []}
        onSubmit={form => void work.perform(() => api.createUser(form, work.csrf), () => setPane(null))} />}
      {pane?.kind === 'link' && canLink && <form id={formId} className="admin-form" onSubmit={event => {
        event.preventDefault()
        const fields = new FormData(event.currentTarget)
        const email = String(fields.get('email')).trim()
        const roleId = String(fields.get('roleId'))
        void work.perform(() => atsManagement.link({ email, roleId }, work.csrf), () => { search(email); setPage(1); setPane(null) })
      }}>
        <Input name="email" type="email" label={t('email')} required maxLength={254} />
        <fieldset><legend>{t('adminRoles')}</legend><div className="admin-choices">
          {roles.map(role => <label key={role.id}><input type="radio" required name="roleId" value={role.id} /> {role.name}</label>)}
        </div></fieldset>
      </form>}
      {!scoped && selectedId && <ListState pending={selected.isPending} error={selected.error} empty={false} retry={() => void selected.refetch()} />}
      {target && pane?.kind === 'view' && <dl className="admin-details">
        <dt>{t('adminName')}</dt><dd><bdi>{target.name}</bdi></dd><dt>{t('email')}</dt><dd><bdi dir="ltr">{target.email}</bdi></dd>
        <dt>{t('adminStatus')}</dt><dd>{t(target.active ? 'adminActive' : 'adminInactive')}</dd>
        <dt>{t('adminLastLogin')}</dt><dd><DateText value={target.lastLoginAt} /></dd>
        <dt>{t('adminRoles')}</dt><dd>{target.roleIds.map(labelRole).join(', ') || t('adminNoRoles')}</dd>
        <dt>{t('adminEffective')}</dt><dd>{target.permissions.length ?
          <ul>{target.permissions.map(permission => <li key={permission}><bdi dir="ltr">{permission}</bdi></li>)}</ul> : t('adminNoPermissions')}</dd>
      </dl>}
      {target && pane?.kind === 'edit' && canEdit(target) && <UserForm key={target.id} id={formId} user={target} roles={[]}
        canChangeEmail={!scoped || canLink}
        onSubmit={({ name, email }) => void work.perform(() => api.updateUser(target.id, { name, email }, work.csrf), () => setPane(null))} />}
      {target && pane?.kind === 'roles' && canManage(target) && <div className="admin-form">
        <p><bdi>{target.name}</bdi></p>
        <ListState pending={optionQuery.isPending} error={optionQuery.error} empty={!roles.length} retry={() => void optionQuery.refetch()} />
        {roles.filter(role => session?.roleIds?.includes('super-admin') || role.id !== 'super-admin').map(role => {
          const assigned = target.roleIds.includes(role.id)
          return <div className="admin-actions" key={role.id}><span>{role.name}</span>
            <Button variant={assigned ? 'ghost' : 'secondary'} disabled={work.pending}
              onClick={() => confirm(assigned ? 'adminRemoveRole' : 'adminAddRole', target,
                () => api.assign(target.id, role.id, !assigned, work.csrf), assigned)}>
              {t(assigned ? 'adminRemoveRole' : 'adminAddRole')}
            </Button></div>
        })}
      </div>}
      {target && pane?.kind === 'sessions' && canManage(target) && <div className="admin-form">
        {!!sessions.data?.length && <Button variant="danger" onClick={() => confirm('adminRevokeAll', target,
          () => management.revoke(target.id, undefined, work.csrf), true)}>{t('adminRevokeAll')}</Button>}
        <ListState pending={sessions.isPending} error={sessions.error} empty={sessions.data?.length === 0} retry={() => void sessions.refetch()} />
        {sessions.data?.map(entry => <section key={entry.id} className="admin-panel admin-section">
          <dl className="admin-details"><dt>{t('adminCreated')}</dt><dd><DateText value={entry.createdAt} /></dd>
            <dt>{t('adminExpires')}</dt><dd><DateText value={entry.expiresAt} /></dd></dl>
          <Button variant="danger" onClick={() => confirm('adminRevoke', target, () => management.revoke(target.id, entry.id, work.csrf), true)}>
            {t('adminRevoke')}</Button>
        </section>)}
      </div>}
    </Dialog>

    <Confirm work={work} />
    <Dialog open={!!reset} title={t('adminReset')} onClose={() => work.close(() => setReset(null))}>
      <div className="admin-form"><p>{t('adminResetDelivery')}</p>
        {reset && <><DateText value={reset.expiry} /><Button variant="primary" onClick={() => {
          const clipboard = navigator.clipboard
          if (!clipboard) { setCopied('failed'); return }
          void clipboard.writeText(reset.token).then(() => {
            setCopied('ok')
          }, () => setCopied('failed'))
        }}>{t('adminCopyReset')}</Button>
        <Button variant="danger" loading={work.pending} onClick={() => void work.perform(
          () => management.revokeReset(reset.userId, work.csrf), () => setReset(null))}>{t('adminRevokeReset')}</Button></>}
        {copied && <p role="status">{t(copied === 'ok' ? 'adminCopied' : 'adminCopyFailed')}</p>}
        <Issue error={work.error} />
      </div>
    </Dialog>
  </section>
}

function UserForm({ id, user, roles, onSubmit, canChangeEmail = true }: { id: string; user?: AdminUser;
  roles: { id: string; name: string }[]; canChangeEmail?: boolean;
  onSubmit: (value: UserInput) => void }) {
  const { t } = useTranslation()
  return <form id={id} className="admin-form" onSubmit={event => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    onSubmit({ name: String(data.get('name')).trim(), email: String(data.get('email')).trim(),
      password: String(data.get('password') ?? ''), roleIds: data.getAll('roles').map(String) })
  }}>
    <Input name="name" label={t('adminName')} required maxLength={150} defaultValue={user?.name} />
    <Input name="email" type="email" label={t('email')} required maxLength={254} defaultValue={user?.email} readOnly={!canChangeEmail} />
    {!user && <NewPasswordInput />}
    {!!roles.length && <fieldset><legend>{t('adminRoles')}</legend>
      <div className="admin-choices">
        {roles.map(role => <Checkbox name="roles" label={role.name} key={role.id} value={role.id} />)}
      </div>
    </fieldset>}
  </form>
}
