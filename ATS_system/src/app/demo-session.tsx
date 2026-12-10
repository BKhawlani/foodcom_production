import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createContext, useContext, useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { Navigate, Outlet } from 'react-router-dom'
import {
  clearDemoSession, DEMO_SESSION_KEY, persistDemoSession, readDemoSession,
} from '../features/login/demo-auth'
import type { User } from '../domain/recruitment'
import { WorkspacePreferencesProvider } from './workspace-preferences'
import { apiSessionExpired, DashboardApiError, httpSession, apiMode, backendMode } from '../data/http-dashboard'
import type { ConnectedSession } from '../data/http-dashboard'

const DemoSessionContext = createContext<{
  session: ConnectedSession | null
  checking: boolean
  failed: boolean
  start: (session: ConnectedSession, remember: boolean) => void
  end: () => Promise<void>
  refresh: () => Promise<void>
} | null>(null)

export function DemoSessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<ConnectedSession | null>(() => apiMode ? null : readDemoSession())
  const [checking, setChecking] = useState(apiMode)
  const [failed, setFailed] = useState(false)
  const authenticated = !!session

  async function refresh(signal = AbortSignal.timeout(8_000)) {
    if (!backendMode) return
    try {
      const value = await httpSession.read(signal)
      if (!signal.aborted) setSession(current => current?.csrfToken === value.csrfToken ? value : current)
    } catch (error) {
      if (!signal.aborted && error instanceof DashboardApiError && error.status === 401) setSession(null)
    }
  }

  useEffect(() => {
    if (!backendMode || !authenticated) return
    const controller = new AbortController()
    const sync = () => { if (!document.hidden) void refresh(controller.signal) }
    const interval = window.setInterval(sync, 30_000)
    window.addEventListener('focus', sync)
    return () => { controller.abort(); window.clearInterval(interval); window.removeEventListener('focus', sync) }
  }, [authenticated])

  useEffect(() => {
    if (!apiMode) return
    const controller = new AbortController()
    const expire = () => setSession(null)
    window.addEventListener(apiSessionExpired, expire)
    void httpSession.read(controller.signal).then((value) => {
      if (!controller.signal.aborted) setSession(value)
    }, (error: unknown) => {
      if (!controller.signal.aborted && !(error instanceof DashboardApiError && error.status === 401)) setFailed(true)
    }).finally(() => { if (!controller.signal.aborted) setChecking(false) })
    return () => { controller.abort(); window.removeEventListener(apiSessionExpired, expire) }
  }, [])

  useEffect(() => {
    if (!session) return
    const timer = setTimeout(() => {
      clearDemoSession()
      setSession(null)
    }, Math.min(Math.max(0, session.expiresAt - Date.now()), 2_147_483_647))
    return () => clearTimeout(timer)
  }, [session])

  useEffect(() => {
    if (apiMode) return
    function syncRememberedSession(event: StorageEvent) {
      if (event.key === DEMO_SESSION_KEY || event.key === null) setSession(readDemoSession())
    }
    window.addEventListener('storage', syncRememberedSession)
    return () => window.removeEventListener('storage', syncRememberedSession)
  }, [])

  return (
    <DemoSessionContext.Provider value={{
      session, checking, failed, refresh,
      start(value, remember) {
        if (!apiMode) persistDemoSession(value, remember)
        setFailed(false)
        setSession(value)
      },
      async end() {
        if (apiMode) await httpSession.end(session?.csrfToken)
        clearDemoSession()
        setSession(null)
      },
    }}>
      {children}
    </DemoSessionContext.Provider>
  )
}

export function useDemoSession() {
  const session = useContext(DemoSessionContext)
  if (!session) throw new Error('Demo session provider is missing')
  return session
}

export function RequireDemoSession() {
  const { session, checking } = useDemoSession()
  if (checking) return null
  if (!session || session.expiresAt <= Date.now()) return <Navigate to="/login" replace />
  return <WorkspaceData />
}

const DemoRoleContext = createContext<{ role: User['role']; setRole: (role: User['role']) => void } | null>(null)

export function useDemoRole() {
  const context = useContext(DemoRoleContext)
  if (!context) throw new Error('Demo role provider is missing')
  return context
}

function WorkspaceData() {
  const [role, setRole] = useState<User['role']>('hr')
  const [client] = useState(() => new QueryClient({
    defaultOptions: { queries: { staleTime: 60_000, refetchOnWindowFocus: false } },
  }))
  return (
    <QueryClientProvider client={client}>
      <WorkspacePreferencesProvider><DemoRoleContext.Provider value={{ role, setRole }}><Outlet /></DemoRoleContext.Provider></WorkspacePreferencesProvider>
    </QueryClientProvider>
  )
}
