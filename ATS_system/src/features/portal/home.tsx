import { Briefcase, Files, Inbox, ShieldCheck } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'
import { usePortalModules } from '../../app/permissions'
import { buttonClass } from '../../shared/ui/controls'
import { EmptyState } from '../../shared/ui/feedback'

const moduleIcons = { ats: Briefcase, admin: ShieldCheck, content: Files, inquiries: Inbox }

export function PortalHome() {
  const { t } = useTranslation()
  const modules = usePortalModules()
  return <section className="portal-home">
    <div className="page-intro"><h1><bdi lang="en">FOODCOM</bdi> {t('portalName')}</h1></div>
    {modules.length ? <div className="portal-modules">
      {modules.map(module => {
        const Icon = moduleIcons[module.id]
        return <section className="portal-module" key={module.id}>
          <Icon aria-hidden="true" />
          <h2>{t(module.label)}</h2>
          <p>{t(module.description)}</p>
          <Link to={module.to} className={buttonClass('secondary')}>{t('portalOpenModule', { name: t(module.label) })}</Link>
        </section>
      })}
    </div> : <EmptyState title={t('portalNoModules')} description={t('accessDeniedBody')} />}
  </section>
}
