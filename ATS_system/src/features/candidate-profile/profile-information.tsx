import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { fieldGroup } from '../../domain/recruitment'
import type { ApplicationId } from '../../domain/recruitment'
import { formatDate, formatNumber, normalizeLanguage } from '../../shared/i18n'
import type { MessageKey } from '../../shared/i18n'
import { applicationFieldIdentifiers } from '../../domain/application-field-identifiers'
import { fieldLabels } from '../../shared/i18n/recruitment-labels'
import { Button } from '../../shared/ui/controls'
import { DataTable, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '../../shared/ui/data-display'
import { StatusIndicator } from '../../shared/ui/feedback'
import { applicationStatusLabels, displayCountryName } from './profile-model'
import type { CandidateProfileData } from './profile-model'

type DynamicResponse = NonNullable<NonNullable<CandidateProfileData['selected']>['application']['dynamicResponse']>

export function CandidateInformation({ profile, selectApplication }: {
  profile: CandidateProfileData
  selectApplication: (id: ApplicationId) => void
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const { candidate, selected, latest, applications } = profile
  const submitted = candidate.submitted
  const unavailable = <span className="profile-missing">{t('unavailable')}</span>
  const value = (text: string | null | undefined, lang?: string | null) => text?.trim()
    ? <bdi lang={lang ?? undefined}>{text}</bdi> : unavailable
  const rows = (items: Array<[MessageKey, ReactNode]>) => <dl className="profile-facts">
    {items.map(([label, content]) => <div key={label}><dt>{t(label)}</dt><dd>{content}</dd></div>)}
  </dl>
  const currentResponse = selected?.application.dynamicResponse

  return <>
    {currentResponse ? <SubmittedResponse response={currentResponse} locale={language} email={submitted.email}
      application={selected!.application} unavailable={unavailable} /> :
      <section className="profile-section">
        <header className="profile-section-head"><h3>{t('personalInformation')}</h3><span>{t('applicantSubmitted')}</span></header>
        {rows([
          ['candidateFullName', value(submitted.name, candidate.language)], ['email', value(submitted.email)],
          ['phone', submitted.phone ? <bdi dir="ltr">{submitted.phone}</bdi> : unavailable],
          ['nationality', countryValue(submitted.nationality, language, unavailable)],
          ['country', countryValue(submitted.country, language, unavailable)], ['city', value(submitted.city, candidate.language)],
        ])}
      </section>}
    <section className="profile-section" id="profile-history">
      <header className="profile-section-head"><h3>{t('applicationHistory')}</h3></header>
      {applications.length ? <DataTable caption={t('applicationHistory')} style={{ minInlineSize: '41rem' }}>
        <TableHeader><TableRow>
          <TableHeading>{t('applicationDate')}</TableHeading><TableHeading>{t('applicationId')}</TableHeading>
          <TableHeading>{t('field')}</TableHeading><TableHeading>{t('applicationStatus')}</TableHeading>
          <TableHeading>{t('originalResume')}</TableHeading><TableHeading>{t('status')}</TableHeading>
        </TableRow></TableHeader>
        <TableBody>{applications.map(({ application, resume }) => <TableRow key={application.id}
          data-current={application.id === selected?.application.id || undefined}>
          <TableCell>{application.submittedAt ? <time dateTime={application.submittedAt}>{formatDate(application.submittedAt, language)}</time> : unavailable}
            {application.id === latest?.application.id && <small className="profile-latest">{t('latest')}</small>}</TableCell>
          <TableCell>{applications.length > 1 ? <Button variant="ghost" aria-pressed={application.id === selected?.application.id}
            aria-label={t('viewApplication', { id: application.id })} onClick={() => selectApplication(application.id)}>
            <bdi>{application.id}</bdi></Button> : <bdi>{application.id}</bdi>}</TableCell>
          <TableCell>{applicationPreferredFieldLabel(application, language) ??
            (application.preferredField ? t(fieldLabels[fieldGroup(application.preferredField)]) : t('unavailable'))}</TableCell>
          <TableCell>{application.status ? t(applicationStatusLabels[application.status]) : unavailable}</TableCell>
          <TableCell>{resume?.id === application.resumeId ? value(resume.fileName) : unavailable}</TableCell>
          <TableCell>{resume?.id === application.resumeId && resume.status ? <StatusIndicator status={resume.status} /> : unavailable}</TableCell>
        </TableRow>)}</TableBody>
      </DataTable> : <p className="profile-missing">{t('noApplications')}</p>}
    </section>
  </>
}

export function AiAnalysis({ profile }: { profile: CandidateProfileData }) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const { resume, task } = profile
  const extracted = resume?.extracted
  const unavailable = <span className="profile-missing">{t('unavailable')}</span>
  const source = (text: string | null | undefined) => text?.trim() ? <bdi lang={resume?.language ?? undefined}>{text}</bdi> : unavailable
  const rows = (items: Array<[MessageKey, ReactNode]>) => <dl className="profile-facts">
    {items.map(([label, content]) => <div key={label}><dt>{t(label)}</dt><dd>{content}</dd></div>)}
  </dl>
  const heading = (label: MessageKey) => <header className="profile-section-head"><h3>{t(label)}</h3><span>{t('aiExtracted')}</span></header>
  const extractedList = <T,>(label: MessageKey, entries: T[] | null | undefined, render: (item: T) => ReactNode) => entries?.length ?
    <section className="profile-section">{heading(label)}<ul className="profile-entries">{entries.map((item, index) => <li key={index}>{render(item)}</li>)}</ul></section> : null
  const analyzed = resume?.analyzedAt
  const provider = task?.provider ?? resume?.provider

  return <>
    <section className="profile-section">
      <header className="profile-section-head"><h3>{t('analysisDetails')}</h3>
        {resume?.status && <StatusIndicator status={resume.status} />}</header>
      {!extracted && <p className="profile-pending">{resume?.status === 'failed' ? t('analysisIssue') : t('analysisPendingBody')}</p>}
      {extracted?.requiresReview && <p className="profile-pending">{t('reviewRequired')}</p>}
      {rows([
        ['analysisProvider', provider ? source(provider === 'gemini' ? 'Gemini' : 'NVIDIA') : unavailable],
        ['analysisModel', source(task?.model ?? extracted?.model)],
        ['analyzedOn', analyzed ? <time dateTime={analyzed}>{formatDate(analyzed, language)} <bdi>{new Intl.DateTimeFormat(
          language === 'ar' ? 'ar-YE-u-nu-arab' : 'en-GB', { timeStyle: 'short', timeZone: 'Asia/Aden' },
        ).format(new Date(analyzed))}</bdi></time> : unavailable],
        ['analysisAttempts', task?.attempts != null ? formatNumber(task.attempts, language) : unavailable],
        ['analysisIssue', task?.lastErrorCode === 'PROVIDER_TIMEOUT' ? t('analysisTimeout') : unavailable],
      ])}
    </section>
    {extracted && <>
      <section className="profile-section">{heading('professionalInformation')}
        {rows([
          ['jobTitle', source(extracted.currentTitle)],
          ['yearsExperience', extracted.yearsOfExperience == null ? unavailable : t('yearsUnit', { years: formatNumber(extracted.yearsOfExperience, language) })],
        ])}
        {extracted.summary && <div className="profile-summary"><h4>{t('professionalSummary')}</h4><p>{source(extracted.summary)}</p></div>}
      </section>
      {extractedList('workExperience', extracted.experience, (item) => <>
        <h4>{source(item.title)}</h4>{rows([['company', source(item.employer)], ['startDate', source(item.start)], ['endDate', source(item.end)]])}
        {item.description && <div className="profile-summary"><h5>{t('responsibilities')}</h5><p>{source(item.description)}</p></div>}
      </>)}
      {extractedList('qualifications', extracted.education, (item) => rows([
        ['degree', source(item.qualification)], ['major', source(item.specialization)], ['institution', source(item.institution)],
        ['graduationYear', item.completionYear == null ? unavailable : formatNumber(item.completionYear, language)],
      ]))}
      {extracted?.skills?.length ? <section className="profile-section">{heading('skills')}
        <ul className="profile-skills">{extracted.skills.map(({ name }, index) => <li key={index}>{source(name)}</li>)}</ul>
      </section> : null}
      {extractedList('certifications', extracted.certifications, (item) => <>
        <h4>{source(item.name)}</h4>{rows([['issuer', source(item.issuer)], ['issuedOn', source(item.issuedOn)]])}
      </>)}
      {extractedList('languages', extracted.languages, (item) => <>
        <h4>{source(item.name)}</h4>{rows([['proficiency', source(item.proficiency)]])}
      </>)}
    </>}
  </>
}

export function isDuplicatePrimaryResume(fieldKey: string, resumeId: string | null | undefined, applicationResumeId: string | null | undefined) {
  return fieldKey === 'primary_resume' && Boolean(resumeId && applicationResumeId && resumeId === applicationResumeId)
}

export function claimMappedField(mapping: string | null, seen: Set<string>) {
  if (!mapping) return true
  if (seen.has(mapping)) return false
  seen.add(mapping)
  return true
}

function countryValue(text: string | null | undefined, language: 'ar' | 'en', unavailable: ReactNode) {
  const name = displayCountryName(text, language)
  return name ? <bdi>{name}</bdi> : unavailable
}

function SubmittedResponse({ response, locale, email, unavailable, application }: {
  response: DynamicResponse; locale: 'ar' | 'en'; email: string | null; unavailable: ReactNode
  application: NonNullable<CandidateProfileData['selected']>['application']
}) {
  const { t } = useTranslation()
  const sections = Array.isArray(response.configuration.sections) ? response.configuration.sections : []
  const label = (value: unknown): string => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return ''
    const map = value as Record<string, unknown>
    return typeof map[locale] === 'string' ? map[locale] as string : typeof map.en === 'string' ? map.en as string : typeof map.ar === 'string' ? map.ar as string : ''
  }
  const fieldValue = (field: Record<string, unknown>): ReactNode => {
    if (field.key === 'verified_email') return email ? <bdi dir="ltr">{email}</bdi> : ''
    const fieldId = String(field.id)
    const isPreferredField = fieldId === applicationFieldIdentifiers.preferredProfessionalField ||
      field.mapping === applicationFieldIdentifiers.preferredProfessionalFieldMapping
    const isJobSelection = fieldId === applicationFieldIdentifiers.selectedJobVacancy
    const value = response.answers[fieldId] ?? (isPreferredField ? application.preferredField : undefined)
    if (fieldId === applicationFieldIdentifiers.totalProfessionalExperience && application.yearsOfExperience !== undefined) {
      const experience = application.yearsOfExperience
      return typeof experience === 'number'
        ? t('yearsUnit', { years: formatNumber(experience, locale) })
        : typeof experience === 'string' && experience.trim() ? <bdi>{experience}</bdi> : ''
    }
    if (field.type === 'file') return ''
    const countryField = field.type === 'country' || field.type === 'nationality' || field.mapping === 'candidate.country' || field.mapping === 'candidate.nationality'
    if (['select', 'radio', 'multi_select'].includes(String(field.type))) {
      const options = Array.isArray(field.options) ? field.options : []
      const values = isJobSelection && application.jobTitle ? [value ?? application.jobId] : Array.isArray(value) ? value : [value]
      const rendered = values.filter((item) => item != null && item !== '').map((item) => {
        const option = options.find(candidate => candidate && typeof candidate === 'object' && (candidate as Record<string, unknown>).value === item) as Record<string, unknown> | undefined
        return option ? label(option.label) : isJobSelection && application.jobTitle ? application.jobTitle : t('unavailable')
      }).filter(Boolean)
      return rendered.length ? <bdi>{rendered.join(', ')}</bdi> : ''
    }
    if (isJobSelection && application.jobTitle) return <bdi>{application.jobTitle}</bdi>
    if (countryField) {
      if (typeof value !== 'string') return ''
      const country = displayCountryName(value, locale)
      return country ? <bdi>{country}</bdi> : ''
    }
    if (typeof value === 'boolean') return value ? t('yes') : t('no')
    if (Array.isArray(value)) return value.length ? <bdi>{value.map(String).join(', ')}</bdi> : ''
    if (fieldId === applicationFieldIdentifiers.totalProfessionalExperience) {
      const years = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN
      return Number.isFinite(years) && years >= 0
        ? t('yearsUnit', { years: formatNumber(years, locale) })
        : typeof value === 'string' && value.trim() ? <bdi>{value}</bdi> : ''
    }
    if (typeof value === 'number') return formatNumber(value, locale)
    if (typeof value !== 'string' || !value.trim()) return ''
    if (field.type === 'date' && /^\d{4}-\d{2}-\d{2}$/u.test(value)) {
      const date = new Date(`${value}T12:00:00`)
      return Number.isNaN(date.getTime()) ? value : <time dateTime={value}>{formatDate(value, locale)}</time>
    }
    if (field.type === 'phone') return <bdi dir="ltr">{value}</bdi>
    return <bdi dir={field.type === 'email' ? 'ltr' : undefined}>{value}</bdi>
  }
  const mappings = new Set<string>()

  return <>
    {sections.map((section, sectionIndex) => {
      if (!section || typeof section !== 'object' || Array.isArray(section)) return null
      const block = section as Record<string, unknown>
      const fields = Array.isArray(block.fields) ? block.fields : []
      const visible: Array<{ item: Record<string, unknown>; value: ReactNode }> = fields.flatMap((field) => {
        if (!field || typeof field !== 'object' || Array.isArray(field)) return []
        const item = field as Record<string, unknown>
        if (!item.id || item.enabled === false || item.type === 'file') return []
        const mapping = typeof item.mapping === 'string' ? item.mapping : null
        if (!claimMappedField(mapping, mappings)) return []
        const value = fieldValue(item)
        if (value === '') return []
        return [{ item, value }]
      })
      if (!visible.length) return null
      return <section className="profile-section" key={String(block.id ?? sectionIndex)}>
        <header className="profile-section-head"><h3>{label(block.title)}</h3><span>{t('applicantSubmitted')}</span></header>
        {label(block.description) && <p className="profile-section-description">{label(block.description)}</p>}
        <dl className="profile-facts">
          {visible.map(({ item, value }, fieldIndex) => <div key={String(item.id ?? fieldIndex)}>
            <dt>{label(item.label) || t('unavailable')}</dt><dd>{value || unavailable}</dd>
          </div>)}
        </dl>
      </section>
    })}
  </>
}

function applicationPreferredFieldLabel(application: NonNullable<CandidateProfileData['applications'][number]['application']>, locale: 'ar' | 'en') {
  const response = application.dynamicResponse
  const configured = response?.configuration.sections?.flatMap((section) => Array.isArray(section.fields) ? section.fields : [])
    .find((field) => field && typeof field === 'object' &&
      (String((field as Record<string, unknown>).id) === applicationFieldIdentifiers.preferredProfessionalField ||
       (field as Record<string, unknown>).mapping === applicationFieldIdentifiers.preferredProfessionalFieldMapping)) as Record<string, unknown> | undefined
  if (!configured) return null
  const value = response?.answers[String(configured.id)] ?? application.preferredField
  if (typeof value !== 'string' || !value) return null
  const options = Array.isArray(configured.options) ? configured.options : []
  const option = options.find((candidate) => candidate && typeof candidate === 'object' &&
    (candidate as Record<string, unknown>).value === value) as Record<string, unknown> | undefined
  if (!option) return null
  const localized = option.label && typeof option.label === 'object' ? option.label as Record<string, unknown> : {}
  return typeof localized[locale] === 'string' ? localized[locale] as string :
    typeof localized.en === 'string' ? localized.en as string : typeof localized.ar === 'string' ? localized.ar as string : null
}
