import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { z } from 'zod'
import { useDemoSession } from '../../app/demo-session'
import { AccessDenied } from '../../app/permissions'
import { DashboardApiError, json } from '../../data/http-dashboard'
import { ErrorState } from '../../shared/ui/feedback'

export default function ContentManagement() {
  const { t } = useTranslation()
  const { session } = useDemoSession()
  const access = useQuery({
    queryKey: ['content-access', session?.userId],
    queryFn: async ({ signal }) => {
      await json('/api/admin/content', z.undefined(), { signal, cache: 'no-store' })
      return true
    },
    staleTime: 0,
    retry: false,
  })

  if (access.isPending || access.isFetching) return <p role="status">{t('loading')}</p>
  if (access.error instanceof DashboardApiError && access.error.status === 403) return <AccessDenied />
  if (access.isError) return <ErrorState title={t('adminFailure')} description={t('adminLoadFailed')} onRetry={() => void access.refetch()} />

  return <section className="page-intro">
    <h1>{t('portalContent')}</h1>
    <p>{t('portalContentStatus')}</p>
  </section>
}
