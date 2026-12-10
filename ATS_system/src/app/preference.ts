export type SidebarPreference = 'expanded' | 'collapsed'
const sidebarKey = 'foodcom.sidebar'

export function parseSidebarPreference(value: string | null): SidebarPreference | null {
  if (value === 'expanded' || value === 'collapsed') return value
  return null
}

export function readSidebarPreference() {
  try {
    return parseSidebarPreference(localStorage.getItem(sidebarKey))
  } catch {
    return null
  }
}

export function storeSidebarPreference(value: SidebarPreference | null) {
  try {
    if (value === null) localStorage.removeItem(sidebarKey)
    else localStorage.setItem(sidebarKey, value)
  } catch {
    // Width still changes for the current tab when storage is blocked.
  }
}

export const pageSizes = [10, 25, 50] as const
export const refreshIntervals = [0, 30, 60] as const

export interface WorkspacePreferences {
  density: 'standard' | 'compact'
  pageSize: typeof pageSizes[number]
  refreshSeconds: typeof refreshIntervals[number]
}

const workspaceKey = 'foodcom.workspacePreferences'

export function parseWorkspacePreferences(value: string | null): WorkspacePreferences {
  let saved: Partial<WorkspacePreferences> | null = null
  try { saved = JSON.parse(value ?? 'null') } catch { /* Use defaults for malformed storage. */ }
  return {
    density: saved?.density === 'compact' ? 'compact' : 'standard',
    pageSize: pageSizes.find((size) => size === saved?.pageSize) ?? 10,
    refreshSeconds: refreshIntervals.find((seconds) => seconds === saved?.refreshSeconds) ?? 0,
  }
}

export function readWorkspacePreferences() {
  try { return parseWorkspacePreferences(localStorage.getItem(workspaceKey)) }
  catch { return parseWorkspacePreferences(null) }
}

export function storeWorkspacePreferences(value: WorkspacePreferences) {
  try { localStorage.setItem(workspaceKey, JSON.stringify(value)) }
  catch { /* Keep preferences in memory when storage is blocked. */ }
}
