import { AlertCircle, Check, Circle, Clock, RotateCw, SearchX, Timer, X } from 'lucide-react'
import type { ComponentProps, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ResumeStatus } from '../../domain/recruitment'
import type { MessageKey } from '../i18n'
import { statusLabels } from '../i18n/recruitment-labels'
import { Button } from './controls'

const statuses = {
  pending: { label: statusLabels.pending, icon: Circle },
  processing: { label: statusLabels.processing, icon: Clock },
  completed: { label: statusLabels.completed, icon: Check },
  failed: { label: statusLabels.failed, icon: AlertCircle },
  retrying: { label: statusLabels.retrying, icon: Timer },
} satisfies Record<ResumeStatus, { label: MessageKey; icon: typeof Circle }>

export function StatusIndicator({ status }: { status: ResumeStatus }) {
  const { t } = useTranslation()
  const { label, icon: Icon } = statuses[status]
  return <span className={`status status--${status}`}><Icon aria-hidden="true" />{t(label)}</span>
}

export function Skeleton({ className = '', ...props }: ComponentProps<'span'>) {
  return <span {...props} className={`skeleton ${className}`} aria-hidden="true" />
}

type StateProps = { title: string; description?: string; action?: ReactNode; headingLevel?: 2 | 3 }

function FeedbackState({ title, description, action, headingLevel = 3, icon: Icon }: StateProps & { icon: typeof Circle }) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3'
  return (
    <div className="feedback-state">
      <Icon aria-hidden="true" />
      <div><Heading>{title}</Heading>{description && <p>{description}</p>}</div>
      {action}
    </div>
  )
}

export function EmptyState(props: StateProps) {
  return <FeedbackState {...props} icon={SearchX} />
}

export function ErrorState({ onRetry, ...props }: Omit<StateProps, 'action'> & { onRetry?: () => void }) {
  const { t } = useTranslation()
  return <FeedbackState {...props} icon={AlertCircle}
    action={onRetry && <Button onClick={onRetry}><RotateCw aria-hidden="true" />{t('retry')}</Button>} />
}

export function Toast({ message, onDismiss }: { message: string | null; onDismiss: () => void }) {
  const { t } = useTranslation()
  return (
    <div className={message ? 'toast' : undefined}>
      <div role="status" className={message ? 'toast-message' : 'sr-only'}>
        {message && <><Check aria-hidden="true" />{message}</>}
      </div>
      {message && <Button iconOnly variant="ghost" aria-label={t('close')} onClick={onDismiss}><X aria-hidden="true" /></Button>}
    </div>
  )
}

export function Avatar({ initials, size = 'small', lang }: { initials: string; size?: 'small' | 'normal'; lang?: string }) {
  return <span className={`avatar avatar--${size}`} aria-hidden="true" dir="auto" lang={lang}>{initials}</span>
}

export function Divider() {
  return <hr className="divider" />
}
