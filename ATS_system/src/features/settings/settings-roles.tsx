import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { useDemoSession } from '../../app/demo-session'
import { usePermissions } from '../../app/permissions'
import { management } from '../../data/management-api'
import { normalizeLanguage } from '../../shared/i18n'
import { buttonClass } from '../../shared/ui/controls'

const builtInRoles = [
  { id: 'super-admin', name: 'Super Admin' },
  { id: 'hr-manager', name: 'HR Manager' },
  { id: 'recruiter', name: 'Recruiter' },
  { id: 'interviewer', name: 'Interviewer' },
  { id: 'viewer', name: 'Viewer' },
]

export function SettingsRoles() {
  const { t, i18n } = useTranslation()
  const { session } = useDemoSession()
  const can = usePermissions()
  const canOpenRoles = can('admin.roles.manage') || can('admin.roles.read')
  const assignedOnly = !can('admin.roles.read') && !can('admin.users.read')
  const assigned = new Set(session?.roleIds)
  const options = useQuery({
    queryKey: ['role-options', 'settings', session?.userId, assignedOnly],
    queryFn: ({ signal }) => management.roleOptions(signal, assignedOnly),
    retry: false,
  })
  const builtInIds = new Set(builtInRoles.map(role => role.id))
  const customRoles = (options.data ?? []).filter(role => !builtInIds.has(role.id))
  const locale = normalizeLanguage(i18n.resolvedLanguage)
  customRoles.sort((a, b) => a.name.localeCompare(b.name, locale) || a.id.localeCompare(b.id))

  return <section className="settings-panel" aria-labelledby="settings-permissions-title">
    <header className="settings-panel-heading settings-roles-heading">
      <h2 id="settings-permissions-title">{t('adminRoles')}</h2>
      {canOpenRoles && <Link to="/admin/roles" className={buttonClass('secondary')}>{t('settingsManageRoles')}</Link>}
    </header>
    <ul className="settings-role-list">
      {[...builtInRoles, ...customRoles].map(role => <li key={role.id}>
        <bdi>{role.name}</bdi>
        <span className="settings-role-state" data-assigned={assigned.has(role.id)}>
          {t(assigned.has(role.id) ? 'settingsRoleAssigned' : 'settingsRoleUnassigned')}
        </span>
      </li>)}
    </ul>
    {options.isPending && <p className="settings-role-notice" role="status">{t('loading')}</p>}
    {options.isError && <p className="settings-role-notice" role="status">{t('adminLoadFailed')}</p>}
    <details className="settings-permissions">
      <summary>{t('adminEffective')}</summary>
      {session?.permissions?.length
        ? <ul>{session.permissions.map(permission => <li key={permission}><bdi dir="ltr">{permission}</bdi></li>)}</ul>
        : <p>{t('adminNoPermissions')}</p>}
    </details>
  </section>
}
