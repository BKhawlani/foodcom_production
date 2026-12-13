import { Suspense, lazy, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Navigate, Outlet, createBrowserRouter } from 'react-router-dom'
import { Login } from '../features/login/login'
import { CandidatesState } from '../features/candidates/candidates-state'
import { PagePlaceholder } from '../features/placeholders'
import { RequireDemoSession } from './demo-session'
import { usePageLabel } from './page-labels'
import { Shell } from './shell'
import { contentPath, inquiriesPath, Restricted } from './permissions'
import { PortalHome } from '../features/portal/home'
import { backendMode } from '../data/http-dashboard'

const Showcase = import.meta.env.DEV ? lazy(() => import('../features/showcase')) : null
const Overview = lazy(() => import('../features/overview/overview'))
const Candidates = lazy(() => import('../features/candidates/candidates'))
const CandidateProfile = lazy(() => import('../features/candidate-profile/candidate-profile'))
const AIMonitor = lazy(() => import('../features/ai-monitor/ai-monitor'))
const Users = lazy(() => import('../features/administration/users'))
const Roles = lazy(() => import('../features/administration/roles'))
const Audit = lazy(() => import('../features/administration/audit'))
const Jobs = lazy(() => import('../features/administration/jobs'))
const Reset = lazy(() => import('../features/administration/reset'))
const Settings = lazy(() => import('../features/settings/settings'))
const ContentManagement = lazy(() => import('../features/portal/content'))
const Inquiries = lazy(() => import('../features/inquiries/inquiries'))

function DocumentTitle() {
  const { t } = useTranslation()
  const page = usePageLabel()
  const title = t(page)
  const product = backendMode ? `FOODCOM ${t('portalName')}` : 'FOODCOM ATS'
  useEffect(() => { document.title = `${title} | ${product}` }, [title, product])
  return <Outlet />
}

function RouteLoading() {
  const { t } = useTranslation()
  return <p role="status">{t('loading')}</p>
}

export const router = createBrowserRouter([
  {
    Component: DocumentTitle,
    children: [
      ...(!backendMode ? [{ index: true, element: <Navigate to="/dashboard" replace /> }] : []),
      ...(backendMode ? [{ path: 'reset-password', id: 'reset', element: <Suspense fallback={<RouteLoading />}><Reset /></Suspense> }] : []),
      { path: 'login', id: 'login', Component: Login },
      {
        Component: RequireDemoSession,
        children: [{
          Component: Shell,
          children: [
            ...(backendMode ? [{ index: true, id: 'portal', Component: PortalHome }] : []),
            { path: 'dashboard', id: 'dashboard', element: <Suspense fallback={<RouteLoading />}><Restricted path="/dashboard"><Overview /></Restricted></Suspense> },
            { path: 'candidates', Component: CandidatesState, children: [
              { index: true, id: 'candidates', element: <Suspense fallback={<RouteLoading />}><Restricted path="/candidates"><Candidates /></Restricted></Suspense> },
              { path: ':id', id: 'candidate', element: <Suspense fallback={<RouteLoading />}><Restricted path="/candidates"><CandidateProfile /></Restricted></Suspense> },
            ] },
            { path: 'ai-monitor', id: 'ai-monitor', element: <Suspense fallback={<RouteLoading />}><Restricted path="/ai-monitor"><AIMonitor /></Restricted></Suspense> },
            { path: 'settings', id: 'settings', element: <Suspense fallback={<RouteLoading />}><Settings /></Suspense> },
            { path: 'jobs', id: 'jobs', element: <Suspense fallback={<RouteLoading />}><Restricted path="/jobs" connected><Jobs /></Restricted></Suspense> },
            { path: 'ats/users', id: 'ats-users', element: <Suspense fallback={<RouteLoading />}><Restricted path="/ats/users" connected><Users key="ats" scope="ats" /></Restricted></Suspense> },
            { path: 'admin/users', id: 'users', element: <Suspense fallback={<RouteLoading />}><Restricted path="/admin/users" connected><Users key="global" /></Restricted></Suspense> },
            { path: 'admin/roles', id: 'roles', element: <Suspense fallback={<RouteLoading />}><Restricted path="/admin/roles" connected><Roles /></Restricted></Suspense> },
            { path: 'admin/audit', id: 'audit', element: <Suspense fallback={<RouteLoading />}><Restricted path="/admin/audit" connected><Audit /></Restricted></Suspense> },
            { path: contentPath, id: 'content', element: <Suspense fallback={<RouteLoading />}><Restricted path={contentPath} connected><ContentManagement /></Restricted></Suspense> },
            { path: inquiriesPath, id: 'inquiries', element: <Suspense fallback={<RouteLoading />}><Restricted path={inquiriesPath} connected><Inquiries /></Restricted></Suspense> },
            ...(Showcase && !backendMode ? [{
              path: '__showcase', id: 'showcase',
              element: <Suspense fallback={<RouteLoading />}><Showcase /></Suspense>,
            }] : []),
            { path: '*', id: 'not-found', element: <PagePlaceholder title="notFound" description="notFoundBody" /> },
          ],
        }],
      },
    ],
  },
])
