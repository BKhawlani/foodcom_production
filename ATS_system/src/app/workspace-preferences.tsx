import { createContext, useContext, useState } from 'react'
import type { ReactNode } from 'react'
import { readSidebarPreference, readWorkspacePreferences, storeSidebarPreference, storeWorkspacePreferences } from './preference'
import type { SidebarPreference, WorkspacePreferences } from './preference'

const WorkspacePreferencesContext = createContext<{
  preferences: WorkspacePreferences
  updatePreferences: (changes: Partial<WorkspacePreferences>) => void
  sidebar: SidebarPreference | null
  updateSidebar: (value: SidebarPreference | null) => void
} | null>(null)

export function WorkspacePreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState(readWorkspacePreferences)
  const [sidebar, setSidebar] = useState(readSidebarPreference)
  return (
    <WorkspacePreferencesContext.Provider value={{
      preferences, sidebar,
      updatePreferences(changes) {
        const next = { ...preferences, ...changes }
        storeWorkspacePreferences(next)
        setPreferences(next)
      },
      updateSidebar(value) {
        storeSidebarPreference(value)
        setSidebar(value)
      },
    }}>{children}</WorkspacePreferencesContext.Provider>
  )
}

export function useWorkspacePreferences() {
  const context = useContext(WorkspacePreferencesContext)
  if (!context) throw new Error('Workspace preferences provider is missing')
  return context
}
