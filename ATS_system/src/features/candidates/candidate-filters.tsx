import { SlidersHorizontal, X } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatDate, formatNumber, normalizeLanguage } from '../../shared/i18n'
import type { MessageKey } from '../../shared/i18n'
import { fieldLabels, statusLabels } from '../../shared/i18n/recruitment-labels'
import { Button, Checkbox, Input, Select } from '../../shared/ui/controls'
import { Drawer } from '../../shared/ui/overlays'
import {
  activeFilterGroups, decodeFacet, emptyFilters, facetKeys, facetOption, facetValues, missingFacet,
} from './candidate-model'
import type { CandidateFilters, CandidateRow, Facet, FilterGroup } from './candidate-model'

const filterLabels = {
  field: 'field', title: 'jobTitle', education: 'highestEducation', specialization: 'specialization',
  city: 'city', skill: 'skills', status: 'status', experience: 'yearsExperience', date: 'latestApplication',
} satisfies Record<FilterGroup, MessageKey>

function useFacetLabel() {
  const { t } = useTranslation()
  return (key: Facet, value: string) => {
    if (value === missingFacet) {
      return t(key === 'field' ? 'fieldUnspecified' : key === 'status' ? 'analysisUnavailable' : 'unavailable')
    }
    const original = decodeFacet(value)
    if (key === 'field') return t(fieldLabels[original as keyof typeof fieldLabels] ?? 'fieldOther')
    if (key === 'status') return t(statusLabels[original as keyof typeof statusLabels] ?? 'analysisUnavailable')
    return original
  }
}

export function CandidateFilterControl({ rows, filters, onApply }: {
  rows: readonly CandidateRow[]
  filters: CandidateFilters
  onApply: (filters: CandidateFilters) => void
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const formId = useId()
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(filters)
  const labelFor = useFacetLabel()
  const count = activeFilterGroups(filters).length
  const invalidOrder = Boolean(draft.minExperience && draft.maxExperience && Number(draft.minExperience) > Number(draft.maxExperience))
  const negativeExperience = [draft.minExperience, draft.maxExperience].some((value) => value !== '' && Number(value) < 0)
  const invalidDates = Boolean(draft.dateFrom && draft.dateTo && draft.dateFrom > draft.dateTo)
  const collator = new Intl.Collator(language, { numeric: true, sensitivity: 'base' })

  function change<K extends keyof CandidateFilters>(key: K, value: CandidateFilters[K]) {
    setDraft((current) => ({ ...current, [key]: value }))
  }

  return (
    <>
      <Button aria-haspopup="dialog" onClick={() => { setDraft(filters); setOpen(true) }}>
        <SlidersHorizontal aria-hidden="true" />
        {count ? t('filtersActive', { number: formatNumber(count, language) }) : t('filters')}
      </Button>
      <Drawer title={t('filters')} open={open} onClose={() => setOpen(false)} footer={(
        <div className="candidate-filter-actions">
          <Button variant="primary" type="submit" form={formId} disabled={invalidOrder || negativeExperience || invalidDates}>{t('primary')}</Button>
          <Button onClick={() => setDraft(emptyFilters)}>{t('secondary')}</Button>
        </div>
      )}>
        <form id={formId} className="candidate-filter-form" onSubmit={(event) => {
          event.preventDefault()
          if (invalidOrder || negativeExperience || invalidDates) return
          onApply(draft)
          setOpen(false)
        }}>
          {facetKeys.map((key) => {
            const values = key === 'status' ? Object.keys(statusLabels) : [...new Set(rows.flatMap((row) => facetValues(row, key)))]
            const options = [...new Set([...values.map(facetOption), ...(draft[key] ? [draft[key]] : [])])]
              .filter((value) => value !== missingFacet)
              .sort((a, b) => collator.compare(labelFor(key, a), labelFor(key, b)))
            return (
              <Select key={key} label={t(filterLabels[key])} value={draft[key]} onChange={(event) => change(key, event.currentTarget.value)}>
                <option value="">{t('anyValue')}</option>
                {options.map((value) => <option value={value} key={value} dir="auto">{labelFor(key, value)}</option>)}
                <option value={missingFacet}>{labelFor(key, missingFacet)}</option>
              </Select>
            )
          })}
          <fieldset className="candidate-filter-range">
            <legend>{t('yearsExperience')}</legend>
            <div className="candidate-filter-pair">
              <Input label={t('minExperience')} type="number" min={0} step="any" value={draft.minExperience} disabled={draft.experienceMissing}
                error={draft.minExperience && Number(draft.minExperience) < 0 ? t('invalidExperience') : undefined}
                onChange={(event) => change('minExperience', event.currentTarget.value)} />
              <Input label={t('maxExperience')} type="number" min={0} step="any" value={draft.maxExperience} disabled={draft.experienceMissing}
                error={invalidOrder ? t('invalidRange') : draft.maxExperience && Number(draft.maxExperience) < 0 ? t('invalidExperience') : undefined}
                onChange={(event) => change('maxExperience', event.currentTarget.value)} />
            </div>
            <Checkbox label={t('experienceMissing')} checked={draft.experienceMissing} onChange={(event) => {
              const checked = event.currentTarget.checked
              setDraft((current) => ({ ...current, minExperience: '', maxExperience: '', experienceMissing: checked }))
            }} />
          </fieldset>
          <fieldset className="candidate-filter-range">
            <legend>{t('latestApplication')}</legend>
            <div className="candidate-filter-pair">
              <Input label={t('dateFrom')} type="date" value={draft.dateFrom} disabled={draft.dateMissing}
                onChange={(event) => change('dateFrom', event.currentTarget.value)} />
              <Input label={t('dateTo')} type="date" value={draft.dateTo} disabled={draft.dateMissing}
                error={invalidDates ? t('invalidRange') : undefined}
                onChange={(event) => change('dateTo', event.currentTarget.value)} />
            </div>
            <Checkbox label={t('dateMissing')} checked={draft.dateMissing} onChange={(event) => {
              const checked = event.currentTarget.checked
              setDraft((current) => ({ ...current, dateFrom: '', dateTo: '', dateMissing: checked }))
            }} />
          </fieldset>
        </form>
      </Drawer>
    </>
  )
}

export function ActiveCandidateFilters({ filters, onClear, onReset }: {
  filters: CandidateFilters; onClear: (group: FilterGroup) => void; onReset?: () => void
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const labelFor = useFacetLabel()
  const groups = activeFilterGroups(filters)
  if (!groups.length) return null

  function criterion(group: FilterGroup) {
    if (group === 'experience') {
      if (filters.experienceMissing) return t('unavailable')
      const number = (value: string) => value ? formatNumber(Number(value), language) : ''
      return rangeLabel(number(filters.minExperience), number(filters.maxExperience))
    }
    if (group === 'date') {
      if (filters.dateMissing) return t('unavailable')
      const date = (value: string) => value ? formatDate(value, language) : ''
      return rangeLabel(date(filters.dateFrom), date(filters.dateTo))
    }
    return labelFor(group, filters[group])
  }

  return (
    <div className="active-candidate-filters">
      <ul aria-label={t('activeFilters')}>
        {groups.map((group) => (
          <li key={group}>
            <button type="button" aria-label={t('removeFilter', { filter: t(filterLabels[group]) })} onClick={() => onClear(group)}>
              <span><strong>{t(filterLabels[group])}</strong> <bdi>{criterion(group)}</bdi></span><X aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      {onReset && <Button variant="ghost" onClick={onReset}>{t('resetSearchFilters')}</Button>}
    </div>
  )
}

function rangeLabel(start: string, end: string) {
  if (start && start === end) return start
  if (start && end) return `${start} – ${end}`
  return start ? `≥ ${start}` : `≤ ${end}`
}
