import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Inbox } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { inquiriesPath, usePermissions } from '../../app/permissions'
import { inquiriesApi } from '../../data/inquiries-api'
import { formatNumber, normalizeLanguage } from '../../shared/i18n'
import { buttonClass } from '../../shared/ui/controls'
import { Toast } from '../../shared/ui/feedback'

export function useInquiryUnread(poll = false) {
  const canRead = usePermissions()('inquiries.read')
  return useQuery({
    queryKey: ['inquiries', 'unread'], enabled: canRead, retry: false,
    refetchInterval: poll ? 30_000 : false,
    refetchOnWindowFocus: poll ? 'always' : false,
    queryFn: ({ signal }) => inquiriesApi.unread(signal),
  })
}

export function InquiryUnread() {
  const { t, i18n } = useTranslation()
  const canRead = usePermissions()('inquiries.read')
  const unread = useInquiryUnread(true)
  const cache = useQueryClient()
  const previous = useRef<number | undefined>(undefined)
  const [notified, setNotified] = useState(false)
  const latest = unread.data?.latestReceivedAt
  useEffect(() => {
    if (!canRead || latest === undefined) return
    const current = latest ? Date.parse(latest) : 0
    if (previous.current !== undefined && current > previous.current) {
      setNotified(true)
      void cache.invalidateQueries({ queryKey: ['inquiries', 'list'] })
      void cache.invalidateQueries({ queryKey: ['inquiries', 'stats'] })
    }
    previous.current = Math.max(previous.current ?? 0, current)
  }, [cache, canRead, latest])
  if (!canRead) return null
  const count = unread.data?.count ?? 0
  const formatted = formatNumber(count, normalizeLanguage(i18n.resolvedLanguage))
  return <>
    {count > 0 && <Link to={inquiriesPath} className={buttonClass('ghost')} aria-label={t('inquiryUnreadCount', { count: formatted })}>
      <Inbox aria-hidden="true" />
      <span aria-hidden="true">{formatted}</span>
    </Link>}
    <Toast message={notified ? t('inquiryReceivedNotification') : null} onDismiss={() => setNotified(false)} />
  </>
}
