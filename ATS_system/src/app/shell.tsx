import {
  ChevronDown, ChevronRight, House, LayoutGrid, LogOut, Menu, PanelLeftClose, PanelLeftOpen,
  ScanLine, Settings2, UsersRound, Briefcase, Files, ShieldCheck, ScrollText, ContactRound, FileSliders, UserRound,
} from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { normalizeLanguage } from '../shared/i18n'
import { useMediaQuery } from '../shared/use-media-query'
import { Button } from '../shared/ui/controls'
import { Avatar, Toast } from '../shared/ui/feedback'
import { Drawer, DropdownMenu, Tooltip } from '../shared/ui/overlays'
import { useDemoSession } from './demo-session'
import { backendMode } from '../data/http-dashboard'
import { usePageLabel } from './page-labels'
import { useWorkspacePreferences } from './workspace-preferences'
import { contentPath, portalModules, useRouteAccess, usePortalModules } from './permissions'
import { InquiryUnread } from '../features/inquiries/unread'

const navigation = [
  { to: '/dashboard', label: 'overview', icon: House },
  { to: '/candidates', label: 'candidates', icon: UsersRound },
  { to: '/ai-monitor', label: 'monitor', icon: ScanLine },
  { to: '/jobs', label: 'adminJobs', icon: Briefcase },
  { to: '/ats/users', label: 'atsUsers', icon: ContactRound },
  { to: '/application-form', label: 'applicationForm', icon: FileSliders },
  { to: '/candidate-accounts', label: 'candidateAccounts', icon: UserRound },
  { to: '/admin/users', label: 'adminUsers', icon: ContactRound },
  { to: '/admin/roles', label: 'adminRolesPermissions', icon: ShieldCheck },
  { to: '/admin/audit', label: 'adminAudit', icon: ScrollText },
  { to: contentPath, label: 'portalContent', icon: Files },
  { to: '/settings', label: 'settings', icon: Settings2 },
] as const

const mobileQuery = '(max-width: 767px)'
const compactQuery = '(max-width: 1023px)'

function FoodcomLogo({ decorative = false }: { decorative?: boolean }) {
  return <img className="foodcom-logo" src="/brand/foodcom-lockup.webp" width={432} height={159} alt={decorative ? '' : 'FOODCOM'} />
}

export function Brand({ withLogo = false }: { withLogo?: boolean }) {
  const { t } = useTranslation()
  return <span className="brand">{withLogo ? <FoodcomLogo /> : <strong lang="en" dir="ltr">FOODCOM</strong>}
    <span>{t(backendMode ? 'portalName' : 'product')}</span></span>
}

export function LanguageSwitch() {
  const { t, i18n } = useTranslation()
  const current = normalizeLanguage(i18n.resolvedLanguage)
  const next = current === 'ar' ? 'en' : 'ar'
  return (
    <Button variant="ghost" className="language-switch" onClick={() => { void i18n.changeLanguage(next) }}>
      <span className="sr-only">{t('language')} </span>
      <span lang={next} dir={next === 'ar' ? 'rtl' : 'ltr'}>{t(next === 'ar' ? 'languageAr' : 'languageEn')}</span>
    </Button>
  )
}

function AccountIdentity() {
  const { t, i18n } = useTranslation()
  const { session } = useDemoSession()
  if (backendMode) {
    const name = session?.name ?? session?.email ?? t('backendAccount')
    return <><Avatar initials={name.trim().slice(0, 2)} />
      <span className="account-text"><strong><bdi>{name}</bdi></strong><span>{t('backendAccount')}</span></span></>
  }
  return <>
    <Avatar initials={i18n.resolvedLanguage === 'ar' ? 'فت' : 'RT'} />
    <span className="account-text"><strong>{t('demoAccount')}</strong><span>{t('demoRole')}</span></span>
  </>
}

function SidebarContent({ collapsed = false, onNavigate, onSignOut }: { collapsed?: boolean; onNavigate?: () => void; onSignOut: () => void }) {
  const { t } = useTranslation()
  const canVisit = useRouteAccess()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const available = usePortalModules()
  const current = portalModules.find(module => module.pages.some(path => pathname === path || pathname.startsWith(path + '/')))
  const visible = navigation.filter(({ to }) =>
  backendMode
    ? to === '/settings' ||
      (!!current?.pages.some(path => path === to) && canVisit(to))
    : !to.startsWith('/admin/') &&
      to !== '/jobs' &&
      to !== '/ats/users' &&
      to !== '/candidate-accounts' &&
      to !== contentPath
)

  function switchTo(path: string) {
    navigate(path)
    onNavigate?.()
  }
  return (
    <>
      <Link to={backendMode ? '/' : '/dashboard'} className="sidebar-brand" data-compact={collapsed}
        onClick={onNavigate} aria-label={`FOODCOM · ${t(backendMode ? 'portalHome' : 'overview')}`}>
        <FoodcomLogo decorative />
        <img className="sidebar-brand-icon" src="/brand/favicon.png" width={28} height={28} alt="" />
      </Link>
      {backendMode && <div className="sidebar-module">
        <DropdownMenu label={t('portalSwitchModule')} trigger={<><LayoutGrid aria-hidden="true" />
          {!collapsed && <span>{t(current?.label ?? 'portalHome')}</span>}</>}
          items={[{ id: 'home', label: t('portalHome'), onSelect: () => switchTo('/') },
            ...available.map(module => ({ id: module.id, label: t(module.label), onSelect: () => switchTo(module.to) }))]} />
      </div>}
      <nav className="sidebar-nav" aria-label={t('navigation')}>
        <ul>
          {visible.map(({ to, icon: Icon, label }) => {
            const link = (
              <NavLink to={to} className="sidebar-link" onClick={onNavigate}>
                <Icon aria-hidden="true" /><span className={collapsed ? 'sr-only' : undefined}>{t(label)}</span>
              </NavLink>
            )
            return (
              <li key={to}>{collapsed ? <Tooltip position="inline" label={t(label)}>{link}</Tooltip> : link}</li>
            )
          })}
        </ul>
      </nav>
      <div className="sidebar-footer">
        {!collapsed && <div className="sidebar-account"><AccountIdentity /></div>}
        <Tooltip position={collapsed ? 'inline' : 'top'} label={t('signOut')}>
          <Button iconOnly variant="ghost" aria-label={t('signOut')} onClick={() => {
            onNavigate?.()
            onSignOut()
          }}>
            <LogOut className="directional" aria-hidden="true" />
          </Button>
        </Tooltip>
      </div>
    </>
  )
}

function Breadcrumbs() {
  const { t } = useTranslation()
  const page = usePageLabel()
  const showRoot = page !== 'overview' && page !== 'portalHome'
  return (
    <nav className="breadcrumbs" aria-label={t('breadcrumb')}>
      <ol>
        {showRoot && <li className="breadcrumb-root"><Link to={backendMode ? '/' : '/dashboard'}>{t('workspace')}</Link></li>}
        {page === 'candidate' && (
          <li><ChevronRight aria-hidden="true" className="directional breadcrumb-first-divider" /><Link to="/candidates">{t('candidates')}</Link></li>
        )}
        <li aria-current="page">
          {showRoot && <ChevronRight aria-hidden="true" className={`directional${page !== 'candidate' ? ' breadcrumb-first-divider' : ''}`} />}
          <span>{t(page)}</span>
        </li>
      </ol>
    </nav>
  )
}

export function Shell() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { end, session } = useDemoSession()
  const { pathname } = useLocation()
  const main = useRef<HTMLElement>(null)
  const priorPath = useRef(pathname)
  const { preferences, sidebar, updateSidebar } = useWorkspacePreferences()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [signOutError, setSignOutError] = useState(false)
  const mobile = useMediaQuery(mobileQuery)
  const compact = useMediaQuery(compactQuery)
  const collapsed = sidebar ? sidebar === 'collapsed' : compact

  function signOut() {
    void end().then(() => navigate('/login', { replace: true }), () => setSignOutError(true))
  }

  useLayoutEffect(() => {
    if (!mobile) setDrawerOpen(false)
  }, [mobile])

  useLayoutEffect(() => {
    if (priorPath.current !== pathname) {
      priorPath.current = pathname
      main.current?.focus({ preventScroll: true })
    }
  }, [pathname])

  function toggleNavigation() {
    if (mobile) {
      setDrawerOpen(true)
      return
    }
    updateSidebar(collapsed ? 'expanded' : 'collapsed')
  }

  const ToggleIcon = mobile ? Menu : collapsed ? PanelLeftOpen : PanelLeftClose
  return (
    <div className="app-shell" data-collapsed={collapsed} data-density={preferences.density}>
      {signOutError && <Toast message={t('apiSignOutError')} onDismiss={() => setSignOutError(false)} />}
      <a href="#workspace-main" className="skip-link">{t('skip')}</a>
      {!mobile && <aside id="desktop-sidebar" className="sidebar"><SidebarContent collapsed={collapsed} onSignOut={signOut} /></aside>}
      <div className="workspace">
        <header className="topbar">
          <div className="topbar-context">
            <Button iconOnly variant="ghost" className="sidebar-toggle"
              aria-label={t(mobile ? 'openNavigation' : collapsed ? 'expandSidebar' : 'collapseSidebar')}
              aria-controls={mobile ? 'mobile-navigation' : 'desktop-sidebar'}
              aria-haspopup={mobile ? 'dialog' : undefined}
              aria-expanded={mobile ? drawerOpen : !collapsed}
              onClick={toggleNavigation}>
              <ToggleIcon className={mobile ? undefined : 'directional'} aria-hidden="true" />
            </Button>
            <Breadcrumbs />
          </div>
          <div className="topbar-actions">
            {backendMode && <InquiryUnread />}
            <LanguageSwitch />
            <DropdownMenu label={t('account', { name: backendMode ? session?.name ?? session?.email ?? t('backendAccount') : t('demoAccount') })} trigger={<><AccountIdentity /><ChevronDown className="account-chevron" aria-hidden="true" /></>}
              items={[
                { id: 'settings', label: t('settings'), icon: <Settings2 aria-hidden="true" />, onSelect: () => navigate('/settings') },
                { id: 'sign-out', label: t('signOut'), icon: <LogOut className="directional" aria-hidden="true" />, onSelect: signOut },
              ]} />
          </div>
        </header>
        <main ref={main} tabIndex={-1} id="workspace-main" className="workspace-main"><Outlet /></main>
      </div>
      {mobile && <Drawer id="mobile-navigation" open={drawerOpen} title={t('navigation')} closeLabel={t('closeNavigation')}
        onClose={() => setDrawerOpen(false)}>
        <div className="drawer-sidebar"><SidebarContent onNavigate={() => setDrawerOpen(false)} onSignOut={signOut} /></div>
      </Drawer>}
    </div>
  )
}
