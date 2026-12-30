import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { backendMode } from '../data/http-dashboard'
import { ErrorState } from '../shared/ui/feedback'
import { useDemoSession } from './demo-session'
import { cmsPermissionForPath } from '../features/portal/cms-content'

export const contentPath = '/content'
export const inquiriesPath = '/inquiries'

export const routePermissions: Record<string, readonly string[]> = {
  '/dashboard': ['ats.reports.read'],
  '/candidates': ['ats.candidates.read', 'ats.applications.read'],
  '/ai-monitor': ['ats.ai.read'],
  '/jobs': ['ats.jobs.read'],
  '/ats/users': ['ats.users.manage'],
  '/admin/users': ['admin.users.read'],
  '/admin/roles': ['admin.roles.manage'],
  '/admin/audit': ['admin.audit.read'],
  '/application-form': ['application_form.read'],
  '/candidate-accounts': ['candidate_accounts.read'],
  [inquiriesPath]: ['inquiries.read'],
}

export function usePermissions() {
  const { session } = useDemoSession()
  return (...keys: string[]) => keys.every(key => session?.permissions?.includes(key))
}

export function useInquiryTrashAccess() {
  const { session } = useDemoSession()
  return session?.roleIds?.includes('super-admin') === true && session.permissions?.includes('inquiries.delete') === true
}

export function useRouteAccess() {
  const can = usePermissions()
  return (path: string) => {
    const cmsPermission = cmsPermissionForPath(path)
    if (cmsPermission) return backendMode && can(cmsPermission)
    return (path === '/admin/roles' && can('admin.roles.read')) || can(...(routePermissions[path] ?? []))
  }
}

export function AccessDenied() {
  const { t } = useTranslation()
  return <ErrorState title={t('accessDenied')} description={t('accessDeniedBody')} />
}

export function Restricted({ path, connected = false, children }: { path: string; connected?: boolean; children: ReactNode }) {
  const canVisit = useRouteAccess()
  const denied = (!backendMode && (connected || path === contentPath)) || (backendMode && !canVisit(path))
  return denied ? <AccessDenied /> : children
}

export const portalModules = [
  { id: 'ats', label: 'portalAts', description: 'portalRecruitment',
    pages: ['/dashboard', '/candidates', '/ai-monitor', '/jobs', '/ats/users', '/application-form', '/candidate-accounts'] },
  { id: 'admin', label: 'portalAdministration', description: 'portalSystem',
    pages: ['/admin/users', '/admin/roles', '/admin/audit'] },
  { id: 'content', label: 'portalContent', description: 'portalContentStatus', pages: [contentPath] },
  { id: 'inquiries', label: 'inquiryModule', description: 'inquiryModuleBody', pages: [inquiriesPath] },
] as const

export function usePortalModules() {
  const canVisit = useRouteAccess()
  return portalModules.flatMap(module => {
    const to = module.pages.find(canVisit)
    return to ? [{ ...module, to }] : []
  })
}
