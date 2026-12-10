import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { backendMode } from '../data/http-dashboard'
import { ErrorState } from '../shared/ui/feedback'
import { useDemoSession } from './demo-session'

export const routePermissions: Record<string, readonly string[]> = {
  '/dashboard': ['ats.reports.read'],
  '/candidates': ['ats.candidates.read', 'ats.applications.read'],
  '/ai-monitor': ['ats.ai.read'],
  '/jobs': ['ats.jobs.read'],
  '/ats/users': ['ats.users.manage'],
  '/admin/users': ['admin.users.read'],
  '/admin/roles': ['admin.roles.manage'],
  '/admin/audit': ['admin.audit.read'],
}

export function usePermissions() {
  const { session } = useDemoSession()
  return (...keys: string[]) => keys.every(key => session?.permissions?.includes(key))
}

export function AccessDenied() {
  const { t } = useTranslation()
  return <ErrorState title={t('accessDenied')} description={t('accessDeniedBody')} />
}

export function Restricted({ path, connected = false, children }: { path: string; connected?: boolean; children: ReactNode }) {
  const can = usePermissions()
  const denied = (!backendMode && connected) || (backendMode && !can(...(routePermissions[path] ?? [])))
  return denied ? <AccessDenied /> : children
}

export const portalModules = [
  { id: 'ats', label: 'portalAts', description: 'portalRecruitment',
    pages: ['/dashboard', '/candidates', '/ai-monitor', '/jobs', '/ats/users'] },
  { id: 'admin', label: 'portalAdministration', description: 'portalSystem',
    pages: ['/admin/users', '/admin/roles', '/admin/audit'] },
] as const

export function usePortalModules() {
  const can = usePermissions()
  return portalModules.flatMap(module => {
    const to = module.pages.find(path => can(...routePermissions[path]!))
    return to ? [{ ...module, to }] : []
  })
}
