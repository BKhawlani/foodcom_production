import { useMatches } from 'react-router-dom'
import type { MessageKey } from '../shared/i18n'
import { cmsGroups } from '../features/portal/cms-content'

const pageLabels: Partial<Record<string, MessageKey>> = {
  portal: 'portalHome', content: 'portalContent', 'content-overview': 'cmsOverviewTitle',
  'content-home': 'cmsHome', 'content-careers': 'cmsCareers', 'content-contact': 'cmsContact',
  'content-branding-footer': 'cmsBrandingFooter', 'content-media': 'cmsMediaLibrary',
  'content-revisions': 'cmsRevisionHistory', 'ats-users': 'atsUsers',
  inquiries: 'inquiryModule',
  'application-form': 'applicationFormTitle',
  'candidate-accounts': 'candidateAccounts',
  dashboard: 'overview',
  candidates: 'candidates',
  candidate: 'candidate',
  'ai-monitor': 'monitor',
  settings: 'settings',
  login: 'login',
  showcase: 'showcase',
  jobs: 'adminJobs', users: 'adminUsers', roles: 'adminRolesPermissions', audit: 'adminAudit', reset: 'adminReset',
  'not-found': 'notFound',
}

export function usePageLabel(): MessageKey {
  const matches = useMatches()
  const current = matches.at(-1)
  if (current?.id.endsWith('-section')) {
    const groupPath = current.pathname.split('/').slice(0, 3).join('/')
    const group = cmsGroups.find(item => item.path === groupPath)
    const definition = group?.sections.find(item => item.path === current.params.sectionPath)
    return definition?.label ?? 'workspace'
  }
  return pageLabels[current?.id ?? ''] ?? 'workspace'
}
