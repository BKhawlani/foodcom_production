import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { fieldGroup } from '../../domain/recruitment'
import type { ApplicationId } from '../../domain/recruitment'
import { formatDate, formatNumber, normalizeLanguage } from '../../shared/i18n'
import type { MessageKey } from '../../shared/i18n'
import { fieldLabels } from '../../shared/i18n/recruitment-labels'
import { Button } from '../../shared/ui/controls'
import { DataTable, TableBody, TableCell, TableHeader, TableHeading, TableRow } from '../../shared/ui/data-display'
import { StatusIndicator } from '../../shared/ui/feedback'
import { applicationStatusLabels } from './profile-model'
import type { CandidateProfileData } from './profile-model'

export function ProfileInformation({ profile, selectApplication }: {
  profile: CandidateProfileData
  selectApplication: (id: ApplicationId) => void
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const { candidate, selected, latest, applications, resume, task } = profile
  const { submitted } = candidate
  const extracted = resume?.extracted
  const unavailable = <span className="profile-missing">{t('unavailable')}</span>
  const value = (text: string | null | undefined, lang?: string | null) => text?.trim() ? <bdi lang={lang ?? undefined}>{text}</bdi> : unavailable
  const source = (text: string | null | undefined) => value(text, resume?.language)
  const submittedValue = (text: string | null | undefined) => value(text, candidate.language)
  const rows = (items: Array<[MessageKey, ReactNode]>) => (
    <dl className="profile-facts">
      {items.map(([label, content]) => <div key={label}><dt>{t(label)}</dt><dd>{content}</dd></div>)}
    </dl>
  )
  const heading = (label: MessageKey, provenance: MessageKey) => <header className="profile-section-head"><h3>{t(label)}</h3><span>{t(provenance)}</span></header>
  const extractedList = <T,>(label: MessageKey, entries: T[] | null | undefined, render: (item: T) => ReactNode) => (
    <section className="profile-section">
      {heading(label, 'aiExtracted')}
      {entries?.length ? <ul className="profile-entries">{entries.map((item, index) => <li key={index}>{render(item)}</li>)}</ul> : unavailable}
    </section>
  )
  const analyzed = resume?.analyzedAt
  const provider = (task?.provider ?? resume?.provider)
  const selectedId = selected?.application.id
  const field = selected ? t(fieldLabels[fieldGroup(selected.application.preferredField)]) : unavailable
  return (
    <>
      <section className="profile-section">
        {heading('personalInformation', 'applicantSubmitted')}
        {rows([
          ['candidateFullName', submittedValue(submitted.name)], ['email', value(submitted.email)], ['phone', value(submitted.phone)],
          ['nationality', submittedValue(submitted.nationality)], ['country', submittedValue(submitted.country)], ['city', submittedValue(submitted.city)],
        ])}
      </section>
      <section className="profile-section">
        {heading('professionalInformation', 'aiExtracted')}
        {extracted?.requiresReview && <p className="profile-pending">{t('reviewRequired')}</p>}
        {extracted?.provider && <p><bdi dir="ltr">{extracted.provider}{extracted.model ? ` · ${extracted.model}` : ''}</bdi></p>}
        {!extracted && <p className="profile-pending">{t('analysisPendingBody')}</p>}
        {rows([
          ['jobTitle', source(extracted?.currentTitle)],
          ['yearsExperience', extracted?.yearsOfExperience == null ? unavailable : t('yearsUnit', { years: formatNumber(extracted.yearsOfExperience, language) })],
          ['field', <>{field} <small className="profile-inline-source">{t('applicantSubmitted')}</small></>],
        ])}
        <div className="profile-summary"><h4>{t('professionalSummary')}</h4><p>{source(extracted?.summary)}</p></div>
      </section>
      {extractedList('workExperience', extracted?.experience, (item) => (
        <>
          <h4>{source(item.title)}</h4>
          {rows([['company', source(item.employer)], ['startDate', source(item.start)], ['endDate', source(item.end)]])}
          <div className="profile-summary"><h5>{t('responsibilities')}</h5><p>{source(item.description)}</p></div>
        </>
      ))}
      {extractedList('qualifications', extracted?.education, (item) => rows([
        ['degree', source(item.qualification)], ['major', source(item.specialization)],
        ['institution', source(item.institution)], ['graduationYear', item.completionYear == null ? unavailable : formatNumber(item.completionYear, language)],
      ]))}
      <section className="profile-section">
        {heading('skills', 'aiExtracted')}
        {extracted?.skills?.length ? <ul className="profile-skills">{extracted.skills.map(({ name }, index) => <li key={index}>{source(name)}</li>)}</ul> : unavailable}
      </section>
      {extractedList('certifications', extracted?.certifications, (item) => (
        <><h4>{source(item.name)}</h4>{rows([['issuer', source(item.issuer)], ['issuedOn', source(item.issuedOn)]])}</>
      ))}
      {extractedList('languages', extracted?.languages, (item) => (
        <><h4>{source(item.name)}</h4>{rows([['proficiency', source(item.proficiency)]])}</>
      ))}
      <section className="profile-section" id="profile-history">
        <header className="profile-section-head"><h3>{t('applicationHistory')}</h3></header>
        {applications.length ? (
          <DataTable caption={t('applicationHistory')} style={{ minInlineSize: '41rem' }}>
            <TableHeader><TableRow>
              <TableHeading>{t('applicationDate')}</TableHeading><TableHeading>{t('applicationId')}</TableHeading>
              <TableHeading>{t('field')}</TableHeading><TableHeading>{t('applicationStatus')}</TableHeading>
              <TableHeading>{t('originalResume')}</TableHeading><TableHeading>{t('status')}</TableHeading>
            </TableRow></TableHeader>
            <TableBody>{applications.map(({ application, resume: document }) => (
              <TableRow key={application.id} data-current={application.id === selectedId || undefined}>
                <TableCell>{application.submittedAt ? <time dateTime={application.submittedAt}>{formatDate(application.submittedAt, language)}</time> : unavailable}
                  {application.id === latest?.application.id && <small className="profile-latest">{t('latest')}</small>}</TableCell>
                <TableCell><Button variant="ghost" aria-pressed={application.id === selectedId} aria-label={t('viewApplication', { id: application.id })}
                  onClick={() => selectApplication(application.id)}><bdi>{application.id}</bdi></Button></TableCell>
                <TableCell>{t(fieldLabels[fieldGroup(application.preferredField)])}</TableCell>
                <TableCell>{application.status ? t(applicationStatusLabels[application.status]) : unavailable}</TableCell>
                <TableCell>{document?.id === application.resumeId ? value(document?.fileName) : unavailable}</TableCell>
                <TableCell>{document?.id === application.resumeId && document?.status ? <StatusIndicator status={document.status} /> : unavailable}</TableCell>
              </TableRow>
            ))}</TableBody>
          </DataTable>
        ) : <p className="profile-missing">{t('noApplications')}</p>}
      </section>
      <section className="profile-section">
        {heading('analysisDetails', 'processingMetadata')}
        {rows([
          ['status', resume?.status ? <StatusIndicator status={resume.status} /> : unavailable],
          ['analysisProvider', provider ? value(provider === 'gemini' ? 'Gemini' : 'NVIDIA') : unavailable],
          ['analysisModel', value(task?.model)],
          ['analyzedOn', analyzed ? <time dateTime={analyzed}>{formatDate(analyzed, language)} <bdi>{new Intl.DateTimeFormat(
            language === 'ar' ? 'ar-YE-u-nu-arab' : 'en-GB', { timeStyle: 'short', timeZone: 'Asia/Aden' },
          ).format(new Date(analyzed))}</bdi></time> : unavailable],
          ['analysisAttempts', task?.attempts != null ? formatNumber(task.attempts, language) : unavailable],
          ['analysisIssue', task?.lastErrorCode === 'PROVIDER_TIMEOUT' ? t('analysisTimeout') : unavailable],
        ])}
      </section>
    </>
  )
}
