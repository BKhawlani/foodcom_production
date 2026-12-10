import { useQuery } from '@tanstack/react-query'
import { usePermissions } from '../../app/permissions'
import { useTranslation } from 'react-i18next'
import { useDemoRole, useDemoSession } from '../../app/demo-session'
import { backendMode, httpDashboard } from '../../data/http-dashboard'
import { pageSizes, refreshIntervals } from '../../app/preference'
import { useWorkspacePreferences } from '../../app/workspace-preferences'
import { syntheticProviders } from '../../data/synthetic-ai-config'
import { demoCredentials } from '../login/demo-auth'
import { formatNumber, normalizeLanguage } from '../../shared/i18n'
import { Select } from '../../shared/ui/controls'
import './settings.css'

export default function Settings() {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const { preferences, sidebar, updatePreferences, updateSidebar } = useWorkspacePreferences()
  const { role, setRole } = useDemoRole()
  const { session } = useDemoSession()
  const can = usePermissions()
  const integration = useQuery({ queryKey: ['api', 'integration'], enabled: backendMode && can('ats.reports.read'),
    retry: false, queryFn: ({ signal }) => httpDashboard.integration(signal) })
  return (
    <div className="settings-workspace">
      <header className="page-intro"><h1>{t('settings')}</h1><p>{t('settingsBody')}</p></header>
      <div className="settings-grid">
        <section className="settings-panel" aria-labelledby="settings-workspace-title">
          <header className="settings-panel-heading"><h2 id="settings-workspace-title">{t('settingsWorkspace')}</h2></header>
          <Select label={t('settingsLanguage')} value={language} onChange={(event) => {
            void i18n.changeLanguage(normalizeLanguage(event.currentTarget.value))
          }}>
            <option value="ar" lang="ar">{t('languageAr')}</option><option value="en" lang="en">{t('languageEn')}</option>
          </Select>
          <Select label={t('settingsDensity')} hint={t('settingsTableHelp')} value={preferences.density}
            onChange={(event) => updatePreferences({ density: event.currentTarget.value === 'compact' ? 'compact' : 'standard' })}>
            <option value="standard">{t('settingsStandard')}</option><option value="compact">{t('compact')}</option>
          </Select>
          <Select label={t('settingsPageSize')} value={preferences.pageSize}
            onChange={(event) => {
              const pageSize = pageSizes.find((size) => String(size) === event.currentTarget.value)
              if (pageSize) updatePreferences({ pageSize })
            }}>
            {pageSizes.map((size) => <option key={size} value={size}>{formatNumber(size, language)}</option>)}
          </Select>
          <Select label={t('settingsSidebar')} value={sidebar ?? 'auto'} onChange={(event) => {
            const value = event.currentTarget.value
            updateSidebar(value === 'collapsed' || value === 'expanded' ? value : null)
          }}>
            <option value="auto">{t('settingsSidebarAuto')}</option>
            <option value="expanded">{t('settingsSidebarExpanded')}</option>
            <option value="collapsed">{t('settingsSidebarCollapsed')}</option>
          </Select>
          <Select label={t('settingsRefresh')} hint={t('settingsRefreshHelp')} value={preferences.refreshSeconds}
            onChange={(event) => {
              const refreshSeconds = refreshIntervals.find((value) => String(value) === event.currentTarget.value)
              if (refreshSeconds !== undefined) updatePreferences({ refreshSeconds })
            }}>
            {refreshIntervals.map((seconds) => <option key={seconds} value={seconds}>{seconds === 0
              ? t('settingsRefreshOff') : t('settingsRefreshInterval', { number: formatNumber(seconds, language) })}</option>)}
          </Select>
        </section>

        <div className="settings-side">
          <section className="settings-panel" aria-labelledby="settings-account-title">
            <header className="settings-panel-heading"><h2 id="settings-account-title">{t('settingsAccount')}</h2></header>
            <dl className="settings-facts">
              <div><dt>{t('settingsAccountName')}</dt><dd><bdi>{backendMode ? session?.name ?? t('backendAccount') : t('demoAccount')}</bdi></dd></div>
              <div><dt>{t('email')}</dt><dd><bdi dir="ltr">{backendMode ? session?.email ?? t('unavailable') : demoCredentials.email}</bdi></dd></div>
            </dl>
          </section>

          <section className="settings-panel" aria-labelledby="settings-permissions-title">
            <header className="settings-panel-heading"><h2 id="settings-permissions-title">{t('settingsPermissions')}</h2></header>
            {backendMode ? <><p>{session?.roleIds?.join(', ') || t('adminNoRoles')}</p>
              {session?.permissions?.length ? <ul>{session.permissions.map(permission => <li key={permission}><bdi dir="ltr">{permission}</bdi></li>)}</ul> : <p>{t('adminNoPermissions')}</p>}</> : <>
            <Select label={t('settingsRole')} hint={t('settingsRoleHelp')} value={role}
              onChange={(event) => setRole(event.currentTarget.value === 'admin' ? 'admin' : 'hr')}>
              <option value="hr">{t('settingsRoleHr')}</option><option value="admin">{t('settingsRoleAdmin')}</option>
            </Select>
            <dl className="settings-facts">
              <div><dt>{t('settingsRoleHr')}</dt><dd>{t('settingsPermissionHr')}</dd></div>
              <div><dt>{t('settingsRoleAdmin')}</dt><dd>{t('settingsPermissionAdmin')}</dd></div>
            </dl></>}
          </section>
        </div>

        <section className="settings-panel" aria-labelledby="settings-system-title">
          <header className="settings-panel-heading"><h2 id="settings-system-title">{t('settingsSystem')}</h2></header>
          <dl className="settings-facts">
            <div><dt>{t('settingsEnvironment')}</dt><dd>{t(backendMode ? 'backendConnection' : 'settingsEnvironmentValue')}</dd></div>
            {backendMode && <>
              <div><dt>{t('backendDatabase')}</dt><dd>{integration.data ? t('backendConnected') : t('unavailable')}</dd></div>
              <div><dt>{t('backendStorage')}</dt><dd>{integration.data ? t('backendPrivate') : t('unavailable')}</dd></div>
              <div><dt>{t('backendAI')}</dt><dd>{integration.data?.aiProcessing ? t(integration.data.aiProcessing === 'off' ? 'backendAiOff' : 'backendAIEnabled') : t('unavailable')}</dd></div>
            </>}
            {!backendMode && <div><dt>{t('settingsTimezone')}</dt><dd><bdi dir="ltr">Asia/Aden</bdi></dd></div>}
          </dl>
        </section>

        {!backendMode && <section className="settings-panel" aria-labelledby="settings-ai-title">
          <header className="settings-panel-heading"><h2 id="settings-ai-title">{t('settingsAIConfig')}</h2><p>{t('settingsAIReadOnly')}</p></header>
          <dl className="settings-facts">
            {Object.values(syntheticProviders).map(({ name, model }) => (
              <div key={name}><dt><bdi>{name}</bdi></dt><dd><bdi>{model}</bdi></dd></div>
            ))}
          </dl>
        </section>}
      </div>
    </div>
  )
}
