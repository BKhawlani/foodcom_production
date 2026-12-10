import { useTranslation } from 'react-i18next'
import type { MessageKey } from '../shared/i18n'

export function PagePlaceholder({ title, description }: { title: MessageKey; description: MessageKey }) {
  const { t } = useTranslation()
  return <div className="page-intro"><h1>{t(title)}</h1><p>{t(description)}</p></div>
}
