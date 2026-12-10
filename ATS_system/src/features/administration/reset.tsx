import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { management } from '../../data/management-api'
import { Button, Input } from '../../shared/ui/controls'
import { Brand, LanguageSwitch } from '../../app/shell'
import { Issue } from './workspace'

export default function ResetAccount() {
  const { t } = useTranslation()
  const [state, setState] = useState<'ready' | 'pending' | 'success'>('ready')
  const [error, setError] = useState<unknown>()
  return <main className="admin-section"><div className="admin-intro"><Brand /><LanguageSwitch /></div>
    <section className="admin-panel admin-section">
      <h1>{t('adminReset')}</h1>
      {state === 'success' ? <p role="status">{t('adminSaved')}</p> :
        <form className="admin-form" onSubmit={event => {
          event.preventDefault()
          if (state === 'pending') return
          const form = new FormData(event.currentTarget)
          setError(undefined); setState('pending')
          void management.redeem(String(form.get('token')).trim(), String(form.get('password'))).then(
            () => setState('success'), error => { setError(error); setState('ready') },
          )
        }}>
          <Input label={t('adminResetCode')} name="token" type="password" autoComplete="off" required minLength={64} maxLength={64} />
          <Input label={t('password')} name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={256} />
          <Issue error={error} />
          <Button variant="primary" type="submit" loading={state === 'pending'}>{t('adminSave')}</Button>
        </form>}
      <Link to="/login">{t('login')}</Link>
    </section>
  </main>
}
