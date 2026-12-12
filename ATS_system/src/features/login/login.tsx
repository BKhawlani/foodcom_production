import { AlertCircle, Eye, EyeOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, Navigate } from 'react-router-dom'
import { LanguageSwitch } from '../../app/shell'
import { useDemoSession } from '../../app/demo-session'
import { Button, Checkbox, Input } from '../../shared/ui/controls'
import { Divider } from '../../shared/ui/feedback'
import { authenticateDemo, demoCredentials, loginSchema } from './demo-auth'
import { DashboardApiError, httpSession, apiMode, backendMode } from '../../data/http-dashboard'
import './login.css'

const connected = backendMode

export function Login() {
  const { t } = useTranslation()
  const { session, checking, failed, start } = useDemoSession()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [visible, setVisible] = useState(false)
  const [remember, setRemember] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [rejected, setRejected] = useState(false)
  const [serverIssue, setServerIssue] = useState<'loginRateLimited' | 'loginUnavailable' | null>(null)
  const emailInput = useRef<HTMLInputElement>(null)
  const passwordInput = useRef<HTMLInputElement>(null)
  const request = useRef<AbortController | null>(null)
  const result = loginSchema.safeParse({ email, password })
  const issues = result.success ? null : result.error.flatten().fieldErrors

  useEffect(() => () => request.current?.abort(), [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (request.current) return
    setSubmitted(true)
    setRejected(false)
    setServerIssue(null)

    if (!result.success) {
      const input = issues?.email ? emailInput : passwordInput
      requestAnimationFrame(() => input.current?.focus())
      return
    }

    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    try {
      const authenticated = apiMode
        ? await httpSession.start({ ...result.data, remember }, controller.signal)
        : await authenticateDemo(result.data, remember, controller.signal)
      if (authenticated) start(authenticated, remember)
      else setRejected(true)
    } catch (error) {
      if (!controller.signal.aborted) {
        if (connected && error instanceof DashboardApiError && error.status === 429) setServerIssue('loginRateLimited')
        else if (connected && !(error instanceof DashboardApiError && error.status === 401)) setServerIssue('loginUnavailable')
        else setRejected(true)
      }
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  if (session && session.expiresAt > Date.now()) return <Navigate to={backendMode ? '/' : '/dashboard'} replace />

  return (
    <div className="login-page">
      <header className="login-header">
        <img className="foodcom-logo" src="/brand/foodcom-lockup.webp" width={432} height={159} alt="FOODCOM" />
        <LanguageSwitch />
      </header>
      <main className="login-main">
        <section className="login-panel" aria-labelledby="login-title">
          <div className="page-intro">
            <h1 id="login-title">{t('login')}</h1>
            <p>{t('loginBody')}</p>
          </div>
          <form className="login-form" noValidate onSubmit={(event) => { void submit(event) }}>
            <Input ref={emailInput} label={t('email')} required type="email" name="email" dir="ltr"
              autoComplete="username" value={email} readOnly={busy}
              error={submitted && issues?.email ? t('invalidEmail') : undefined}
              onChange={(event) => { setEmail(event.currentTarget.value); setRejected(false) }} />
            <Input ref={passwordInput} label={t('password')} required type={visible ? 'text' : 'password'}
              name="password" dir="ltr" autoComplete="current-password" value={password} readOnly={busy}
              error={submitted && issues?.password ? t('requiredPassword') : undefined}
              onChange={(event) => { setPassword(event.currentTarget.value); setRejected(false) }}
              trailing={
                <Button iconOnly variant="ghost" className="password-toggle"
                  aria-label={t(visible ? 'hidePassword' : 'showPassword')} onClick={() => setVisible(!visible)}>
                  {visible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                </Button>
              } />
            <Checkbox label={t('rememberMe')} name="remember" checked={remember} disabled={busy}
              onChange={(event) => setRemember(event.currentTarget.checked)} />
            {(rejected || failed || serverIssue) && <p className="login-error" role="alert"><AlertCircle aria-hidden="true" />{
              t(serverIssue ?? (connected ? rejected ? 'adminAuthError' : 'loginUnavailable' : 'demoAuthError'))
            }</p>}
            <Button variant="primary" type="submit" loading={busy} disabled={checking}>{t(busy ? 'signingIn' : 'login')}</Button>
            <span className="sr-only" role="status">{busy ? t('signingIn') : ''}</span>
          </form>
          {backendMode && <Link to="/reset-password">{t('adminReset')}</Link>}
          {!connected && <><Divider />
          <section className="demo-credentials" aria-labelledby="demo-title">
            <h2 id="demo-title">{t('demoAccess')}</h2>
            <p>{t('demoAccessBody')}</p>
            <dl>
              <div><dt>{t('email')}</dt><dd><bdi lang="en">{demoCredentials.email}</bdi></dd></div>
              <div><dt>{t('password')}</dt><dd><bdi lang="en">{demoCredentials.password}</bdi></dd></div>
            </dl>
          </section></>}
        </section>
      </main>
    </div>
  )
}
