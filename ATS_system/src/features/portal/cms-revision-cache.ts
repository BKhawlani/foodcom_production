import { useEffect } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'

const restorationKey = 'foodcom.cms-restored'
const cmsKeys = ['cms-status', 'cms-sections', 'cms-section', 'cms-content', 'cms-revisions', 'cms-revision']
export async function refreshCmsAfterRestore(client: QueryClient) {
  await Promise.all(cmsKeys.map(key => client.invalidateQueries({ queryKey: [key] })))
}
export function notifyCmsRestore(revisionId: string) {
  try { localStorage.setItem(restorationKey, JSON.stringify({ revisionId, at: Date.now() })) } catch { /* Cache invalidation in this tab still succeeds. */ }
}
export function useCmsRestorationSync() {
  const client = useQueryClient()
  useEffect(() => {
    const receive = (event: StorageEvent) => { if (event.key === restorationKey && event.newValue) void refreshCmsAfterRestore(client) }
    window.addEventListener('storage', receive)
    return () => window.removeEventListener('storage', receive)
  }, [client])
}
