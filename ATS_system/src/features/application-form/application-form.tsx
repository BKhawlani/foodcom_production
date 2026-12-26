import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlignJustify, AlignLeft, AtSign, ArrowDown, ArrowUp, CalendarDays, CheckSquare, CircleDot, Eye, FilePlus2, FileText, Flag, GripVertical, Hash, History, List, ListChecks, MapPin, Phone, Plus, Save, Send, ShieldCheck, SlidersHorizontal, Trash2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { z } from 'zod'
import { DashboardApiError, json } from '../../data/http-dashboard'
import { Button, Checkbox, Input, Select } from '../../shared/ui/controls'
import { Dialog, Drawer } from '../../shared/ui/overlays'
import { useDemoSession } from '../../app/demo-session'
import { AccessDenied } from '../../app/permissions'
import './application-form.css'

const locales = ['ar', 'en'] as const
const storedHelpTextLocales = ['ar', 'en', 'tr', 'id'] as const
const types = ['short_text', 'long_text', 'email', 'phone', 'number', 'date', 'select', 'radio', 'multi_select', 'checkbox', 'country', 'nationality', 'file'] as const
type Locale = typeof locales[number]
type StoredHelpTextLocale = typeof storedHelpTextLocales[number]
type FormField = { id: string; key: string; type: typeof types[number]; label: Record<Locale, string>; placeholder: Record<Locale, string>; helpText: Partial<Record<StoredHelpTextLocale, string>> & Record<Locale, string>; required: boolean; enabled: boolean; order: number; validation: Record<string, unknown>; options: { value: string; label: Record<Locale, string>; enabled?: boolean }[]; mapping: string | null; protected: boolean }
type Section = { id: string; title: Record<Locale, string>; description: Record<Locale, string>; enabled: boolean; order: number; fields: FormField[] }
type Configuration = { id: string; title: Record<Locale, string>; sections: Section[] }
const detailSchema = z.object({ id: z.string(), formKey: z.string(), draft: z.record(z.string(), z.unknown()), lockVersion: z.number(), updatedAt: z.string(), updatedBy: z.string().nullable(), published: z.object({ id: z.string(), version: z.number(), publishedAt: z.string(), publishedBy: z.string() }).nullable() })
const versionsSchema = z.object({ items: z.array(z.object({ id: z.string(), version: z.number(), publishedAt: z.string(), publishedBy: z.string(), publishedByName: z.string() })) })
const versionDetailSchema = z.object({ id: z.string(), version: z.number(), publishedAt: z.string(), publishedBy: z.string(), publishedByName: z.string(), configuration: z.record(z.string(), z.unknown()) })
const mutationSchema = z.object({ saved: z.boolean().optional(), lockVersion: z.number().optional(), id: z.string().optional(), version: z.number().optional(), valid: z.boolean().optional(), errors: z.array(z.string()).optional(), restoredVersion: z.number().optional() })
const localesObject = (): Record<Locale, string> => ({ ar: '', en: '' })
const helpTextLocalesObject = (): FormField['helpText'] => ({ ar: '', en: '', tr: '', id: '' })
const copy = <T,>(value: T): T => structuredClone(value)
const formTypes = (type: FormField['type']) => `formType_${type}` as const
const fieldIcons = { short_text: AlignLeft, long_text: AlignJustify, email: AtSign, phone: Phone, number: Hash, date: CalendarDays,
  select: List, radio: CircleDot, multi_select: ListChecks, checkbox: CheckSquare, country: MapPin, nationality: Flag, file: FileText }
const safeFileTypes = ['application/pdf', 'image/jpeg', 'image/png'] as const

function FormPreview({ configuration, locale, t }: { configuration: Configuration; locale: Locale; t: TFunction }) {
  const [sectionId, setSectionId] = useState(configuration.sections.find(item => item.enabled)?.id ?? '')
  const section = configuration.sections.find(item => item.id === sectionId && item.enabled) ?? configuration.sections.find(item => item.enabled)
  useEffect(() => { if (!configuration.sections.some(item => item.id === sectionId && item.enabled)) setSectionId(configuration.sections.find(item => item.enabled)?.id ?? '') }, [configuration.sections, sectionId])
  return <div className="application-form-preview" dir={locale === 'ar' ? 'rtl' : 'ltr'} lang={locale}>
    <h2>{configuration.title[locale] || configuration.title.ar}</h2>
    <nav aria-label={t('formSections')}>{configuration.sections.filter(item => item.enabled).map(item => <button type="button" key={item.id} aria-current={item.id === (section?.id) ? 'step' : undefined} onClick={() => setSectionId(item.id)}>{item.title[locale] || item.title.ar}</button>)}</nav>
      {section && <section><h3>{section.title[locale] || section.title.ar}</h3><p>{section.description[locale] || section.description.ar}</p>
      {section.fields.filter(field => field.enabled).map(field => <label className="application-form-preview-field" key={field.id}>
        <span>{field.label[locale] || field.label.ar}{field.required && <b aria-label="required"> *</b>}</span>
        {field.type === 'long_text' ? <textarea required={field.required} placeholder={field.placeholder[locale] || ''} /> :
          ['select', 'country', 'nationality'].includes(field.type) ? <select required={field.required}><option value="">—</option>{field.options.filter(option => option.enabled !== false).map(option => <option key={option.value}>{option.label[locale] || option.label.ar}</option>)}</select> :
            field.type === 'radio' ? <span className="application-form-preview-choices">{field.options.filter(option => option.enabled !== false).map(option => <label key={option.value}><input type="radio" name={`preview-${field.id}`} required={field.required} />{option.label[locale] || option.label.ar}</label>)}</span> :
              field.type === 'multi_select' ? <span className="application-form-preview-choices">{field.options.filter(option => option.enabled !== false).map(option => <label key={option.value}><input type="checkbox" />{option.label[locale] || option.label.ar}</label>)}</span> :
            field.type === 'file' ? <span className="application-form-file-hint">{field.validation.allowedTypes ? (field.validation.allowedTypes as string[]).join(', ') : 'PDF'} · {String(field.validation.maxFiles ?? 1)} file(s)</span> :
              field.type === 'checkbox' ? <input type="checkbox" required={field.required} /> : <input type={field.type === 'number' || field.type === 'date' || field.type === 'email' || field.type === 'phone' ? field.type === 'phone' ? 'tel' : field.type : 'text'} required={field.required} placeholder={field.placeholder[locale] || ''} />}
        {field.helpText[locale] && <small>{field.helpText[locale]}</small>}
      </label>)}</section>}
  </div>
}

export default function ApplicationFormManagement() {
  const { t } = useTranslation()
  const { session } = useDemoSession()
  const queryClient = useQueryClient()
  const canRead = session?.permissions?.includes('application_form.read') === true
  const canEdit = session?.permissions?.includes('application_form.edit') === true
  const canPublish = session?.permissions?.includes('application_form.publish') === true
  const query = useQuery({ queryKey: ['application-form'], queryFn: ({ signal }) => json('/api/admin/application-form', detailSchema, { signal, cache: 'no-store' }) })
  const versionsQuery = useQuery({ queryKey: ['application-form-versions'], queryFn: ({ signal }) => json('/api/admin/application-form/versions', versionsSchema, { signal, cache: 'no-store' }), enabled: canRead })
  const [historyOpen, setHistoryOpen] = useState(false)
  const [versionToView, setVersionToView] = useState<string | null>(null)
  const versionDetail = useQuery({ queryKey: ['application-form-version', versionToView], enabled: historyOpen && Boolean(versionToView),
    queryFn: ({ signal }) => json(`/api/admin/application-form/versions/${encodeURIComponent(versionToView ?? '')}`, versionDetailSchema, { signal, cache: 'no-store' }) })
  const [draft, setDraft] = useState<Configuration | null>(null)
  const [savedDraft, setSavedDraft] = useState<Configuration | null>(null)
  const [lockVersion, setLockVersion] = useState<number | null>(null)
  const [locale, setLocale] = useState<Locale>('ar')
  const [selectedSectionId, setSelectedSectionId] = useState('')
  const [selectedFieldId, setSelectedFieldId] = useState<string | null>(null)
  const [preview, setPreview] = useState(false)
  const [previewLocale, setPreviewLocale] = useState<Locale>('ar')
  const [confirmPublish, setConfirmPublish] = useState(false)
  const [typePickerOpen, setTypePickerOpen] = useState(false)
  const [confirmation, setConfirmation] = useState<{ title: string; body: string; confirm: string; danger?: boolean; action: () => void } | null>(null)
  const [dragSectionId, setDragSectionId] = useState<string | null>(null)
  const [dragFieldId, setDragFieldId] = useState<string | null>(null)
  const [dragOptionIndex, setDragOptionIndex] = useState<number | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [validationErrors, setValidationErrors] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const publishTrigger = useRef<HTMLButtonElement>(null)
  const publishDialog = useRef<HTMLElement>(null)
  const unsaved = Boolean(draft && savedDraft && JSON.stringify(draft) !== JSON.stringify(savedDraft))
  const published = query.data?.published
  const selectedSection = draft?.sections.find(section => section.id === selectedSectionId) ?? draft?.sections[0]
  const selectedField = selectedSection?.fields.find(field => field.id === selectedFieldId) ?? null
  useEffect(() => {
    if (query.data && !draft) {
      const config = query.data.draft as Configuration
      setDraft(copy(config)); setSavedDraft(copy(config)); setLockVersion(query.data.lockVersion); setSelectedSectionId(config.sections[0]?.id ?? '')
    }
  }, [query.data, draft])
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => { if (unsaved) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', beforeUnload)
    return () => window.removeEventListener('beforeunload', beforeUnload)
  }, [unsaved])
  useEffect(() => {
    if (!confirmPublish) return
    const dialog = publishDialog.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : publishTrigger.current
    const controls = () => Array.from(dialog?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])
    controls()[0]?.focus()
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setConfirmPublish(false); return }
      if (event.key !== 'Tab') return
      const items = controls()
      if (!items.length) return
      if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items.at(-1)?.focus() }
      else if (!event.shiftKey && document.activeElement === items.at(-1)) { event.preventDefault(); items[0]?.focus() }
    }
    document.addEventListener('keydown', keydown)
    return () => { document.removeEventListener('keydown', keydown); previous?.focus() }
  }, [confirmPublish])

  function mutateDraft(update: (value: Configuration) => Configuration) {
    setDraft(current => current ? update(copy(current)) : current)
    setNotice(''); setError(''); setValidationErrors([])
  }
  function updateLocalized(target: 'form' | 'section' | 'field', value: string, property: 'title' | 'description' | 'label' | 'placeholder' | 'helpText', targetLocale: Locale = locale) {
    mutateDraft(config => {
      if (target === 'form') config.title[targetLocale] = value
      else if (target === 'section') { const section = config.sections.find(item => item.id === selectedSectionId); if (section) section[property as 'title' | 'description'][targetLocale] = value }
      else { const field = config.sections.flatMap(item => item.fields).find(item => item.id === selectedFieldId); if (field) field[property as 'label' | 'placeholder' | 'helpText'][targetLocale] = value }
      return config
    })
  }
  function updateHelpText(targetLocale: Locale, value: string) {
    mutateDraft(config => {
      const field = config.sections.flatMap(item => item.fields).find(item => item.id === selectedFieldId)
      if (field) field.helpText[targetLocale] = value
      return config
    })
  }
  async function save() {
    if (!draft || lockVersion === null || busy || !canEdit) return
    setBusy(true); setError('')
    try {
      const result = await json('/api/admin/application-form/draft', mutationSchema, { method: 'PUT', headers: { 'X-CSRF-Token': session?.csrfToken ?? '' }, body: JSON.stringify({ lockVersion, configuration: draft }) })
      if (result.valid === false) { setValidationErrors(result.errors ?? []); return }
      const version = result.lockVersion ?? lockVersion + 1
      setLockVersion(version); setSavedDraft(copy(draft)); setNotice(t('formSaved')); await queryClient.invalidateQueries({ queryKey: ['application-form'] })
    } catch (cause) { setError(cause instanceof DashboardApiError && cause.status === 409 ? t('formConflict') : t('formRequestFailed')) }
    finally { setBusy(false) }
  }
  async function publish() {
    if (busy || !canPublish) return
    setBusy(true); setError(''); setValidationErrors([])
    try {
      const checked = await json('/api/admin/application-form/validate', mutationSchema, { method: 'POST', headers: { 'X-CSRF-Token': session?.csrfToken ?? '' }, body: JSON.stringify({ configuration: draft }) })
      if (!checked.valid) { setValidationErrors(checked.errors ?? []); setError(t('formValidationFailed')); return }
      const result = await json('/api/admin/application-form/publish', mutationSchema, { method: 'POST', headers: { 'X-CSRF-Token': session?.csrfToken ?? '' }, body: '{}' })
      setConfirmPublish(false); setNotice(t('formPublishSuccess', { version: result.version ?? '' })); await Promise.all([queryClient.invalidateQueries({ queryKey: ['application-form'] }), queryClient.invalidateQueries({ queryKey: ['application-form-versions'] })])
    } catch (cause) { setError(cause instanceof DashboardApiError && cause.status === 409 ? t('formConflict') : cause instanceof DashboardApiError && cause.status === 422 ? t('formValidationFailed') : t('formRequestFailed')) }
    finally { setBusy(false) }
  }
  async function restore(versionId: string, version: number) {
    if (!canEdit || lockVersion === null) return
    setBusy(true)
    try {
      const result = await json('/api/admin/application-form/versions/' + encodeURIComponent(versionId) + '/restore', mutationSchema, { method: 'POST', headers: { 'X-CSRF-Token': session?.csrfToken ?? '' }, body: JSON.stringify({ lockVersion }) })
      const current = await json('/api/admin/application-form', detailSchema, { cache: 'no-store' });
      setDraft(current.draft as Configuration); setSavedDraft(current.draft as Configuration); setLockVersion(result.lockVersion ?? current.lockVersion); setNotice(t('formRestored', { version })); await queryClient.invalidateQueries({ queryKey: ['application-form'] })
    } catch { setError(t('formRequestFailed')) } finally { setBusy(false) }
  }
  function addSection() {
    mutateDraft(config => {
      const id = `section-${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`
      config.sections.push({ id, title: localesObject(), description: localesObject(), enabled: true, order: config.sections.length + 1, fields: [] })
      setSelectedSectionId(id); setSelectedFieldId(null); return config
    })
  }
  function removeSection(section: Section) {
    if (!canEdit || section.fields.some(field => field.protected)) return
    setConfirmation({ title: t('formDeleteSection'), body: t('formDeleteSectionConfirm'), confirm: t('formDeleteSection'), danger: true, action: () => {
      mutateDraft(config => { config.sections = config.sections.filter(item => item.id !== section.id); setSelectedSectionId(config.sections[0]?.id ?? ''); setSelectedFieldId(null); return config })
    } })
  }
  function addField(type: FormField['type']) {
    if (!selectedSection) return
    mutateDraft(config => {
      const section = config.sections.find(item => item.id === selectedSection.id)!
      const token = crypto.randomUUID().replaceAll('-', '')
      const key = `custom_field_${token}`
      const id = `field_${token}`
      const validation: Record<string, unknown> = type === 'file' ? { allowedTypes: ['application/pdf'], maxBytes: 10 * 1024 * 1024, maxFiles: 1 } : {}
      const field: FormField = { id, key, type, label: localesObject(), placeholder: localesObject(), helpText: helpTextLocalesObject(), required: false, enabled: true, order: section.fields.length + 1, validation, options: [], mapping: null, protected: false }
      section.fields.push(field); setSelectedFieldId(field.id); return config
    })
    setTypePickerOpen(false)
  }
  function reorderSection(sectionId: string, delta: number) {
    mutateDraft(config => { const i = config.sections.findIndex(item => item.id === sectionId); const target = i + delta; if (target >= 0 && target < config.sections.length) { const current = config.sections[i]!; config.sections[i] = config.sections[target]!; config.sections[target] = current } config.sections.forEach((item, index) => item.order = index + 1); return config })
  }
  function moveSectionBefore(sourceId: string, targetId: string) {
    if (sourceId === targetId) return
    mutateDraft(config => {
      const from = config.sections.findIndex(item => item.id === sourceId)
      const to = config.sections.findIndex(item => item.id === targetId)
      if (from < 0 || to < 0) return config
      const [item] = config.sections.splice(from, 1)
      if (item) config.sections.splice(to, 0, item)
      config.sections.forEach((section, index) => { section.order = index + 1 })
      return config
    })
  }
  function reorderField(sectionId: string, fieldId: string, delta: number) {
    mutateDraft(config => { const section = config.sections.find(item => item.id === sectionId)!; const i = section.fields.findIndex(item => item.id === fieldId); const target = i + delta; if (target >= 0 && target < section.fields.length) { const current = section.fields[i]!; section.fields[i] = section.fields[target]!; section.fields[target] = current } section.fields.forEach((item, index) => item.order = index + 1); return config })
  }
  function moveFieldBefore(sectionId: string, sourceId: string, targetId: string) {
    if (sourceId === targetId) return
    mutateDraft(config => {
      const section = config.sections.find(item => item.id === sectionId)
      if (!section) return config
      const from = section.fields.findIndex(item => item.id === sourceId)
      const to = section.fields.findIndex(item => item.id === targetId)
      if (from < 0 || to < 0) return config
      const [item] = section.fields.splice(from, 1)
      if (item) section.fields.splice(to, 0, item)
      section.fields.forEach((field, index) => { field.order = index + 1 })
      return config
    })
  }
  function updateField(id: string, change: Partial<FormField>) {
    mutateDraft(config => { const field = config.sections.flatMap(item => item.fields).find(item => item.id === id); if (field) Object.assign(field, change); return config })
  }
  function changeFieldType(id: string, type: FormField['type']) {
    const field = draft?.sections.flatMap(item => item.fields).find(item => item.id === id)
    if (!field) return
    const validation: Record<string, unknown> = type === 'file' ? { allowedTypes: ['application/pdf'], maxBytes: 10 * 1024 * 1024, maxFiles: 1 } : {}
    updateField(id, { type, validation, options: ['select', 'radio', 'multi_select'].includes(type) ? field.options : [] })
  }
  function updateOption(fieldId: string, index: number, change: Partial<FormField['options'][number]>) {
    mutateDraft(config => { const field = config.sections.flatMap(item => item.fields).find(item => item.id === fieldId)
      if (field?.options[index]) Object.assign(field.options[index]!, change); return config })
  }
  function addOption(fieldId: string) {
    mutateDraft(config => { const field = config.sections.flatMap(item => item.fields).find(item => item.id === fieldId)
      if (field && field.options.length < 40) field.options.push({ value: `option-${crypto.randomUUID().replaceAll('-', '')}`, label: localesObject(), enabled: true })
      return config })
  }
  function removeOption(fieldId: string, index: number) {
    const field = draft?.sections.flatMap(item => item.fields).find(item => item.id === fieldId)
    const option = field?.options[index]
    if (!option) return
    setConfirmation({ title: t('formRemoveOptionTitle'), body: t('formRemoveOptionConfirm'), confirm: t('formDeleteOption'), danger: true, action: () => {
      mutateDraft(config => { const current = config.sections.flatMap(item => item.fields).find(item => item.id === fieldId)
        if (current) current.options.splice(index, 1); return config })
    } })
  }
  function reorderOption(fieldId: string, index: number, delta: number) {
    mutateDraft(config => { const field = config.sections.flatMap(item => item.fields).find(item => item.id === fieldId)
      const target = index + delta
      if (field && target >= 0 && target < field.options.length) { const option = field.options[index]!; field.options[index] = field.options[target]!; field.options[target] = option }
      return config })
  }
  function moveOptionBefore(fieldId: string, source: number, target: number) {
    if (source === target) return
    mutateDraft(config => {
      const field = config.sections.flatMap(item => item.fields).find(item => item.id === fieldId)
      if (!field || source < 0 || target < 0 || source >= field.options.length || target >= field.options.length) return config
      const [option] = field.options.splice(source, 1)
      if (option) field.options.splice(target, 0, option)
      return config
    })
  }
  function moveField(fieldId: string, targetId: string) {
    mutateDraft(config => { const source = config.sections.find(section => section.fields.some(field => field.id === fieldId)); const target = config.sections.find(section => section.id === targetId); if (source && target && source !== target) { const index = source.fields.findIndex(field => field.id === fieldId); const field = source.fields.splice(index, 1)[0]; if (field) target.fields.push(field); source.fields.forEach((item, i) => { item.order = i + 1 }); target.fields.forEach((item, i) => { item.order = i + 1 }) } return config })
  }
  function setValidation(fieldId: string, key: string, value: unknown) {
    const field = draft?.sections.flatMap(item => item.fields).find(item => item.id === fieldId)
    if (!field) return
    const validation = { ...field.validation }
    if (value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) delete validation[key]
    else validation[key] = value
    updateField(fieldId, { validation })
  }
  function setAllowedFileType(fieldId: string, type: typeof safeFileTypes[number], checked: boolean) {
    const field = draft?.sections.flatMap(item => item.fields).find(item => item.id === fieldId)
    if (!field) return
    const current = Array.isArray(field.validation.allowedTypes) ? field.validation.allowedTypes as string[] : []
    const allowedTypes = checked ? [...new Set([...current, type])] : current.filter(item => item !== type)
    setValidation(fieldId, 'allowedTypes', allowedTypes)
  }
  function removeField(field: FormField) {
    if (!canEdit || field.protected) return
    setConfirmation({ title: t('formDeleteField'), body: t('formDeleteFieldConfirm'), confirm: t('formDeleteField'), danger: true, action: () => {
      mutateDraft(config => { const selected = config.sections.find(item => item.id === selectedSectionId); if (selected) selected.fields = selected.fields.filter(item => item.id !== field.id); return config })
      if (selectedFieldId === field.id) setSelectedFieldId(null)
    } })
  }
  function requestRestore(versionId: string, version: number) {
    setConfirmation({ title: t('formRestore'), body: t(unsaved ? 'formRestoreUnsaved' : 'formRestoreConfirm'), confirm: t('formRestore'), action: () => { void restore(versionId, version) } })
  }

  if (!canRead) return <AccessDenied />
  if (query.isPending) return <p role="status">{t('formLoading')}</p>
  if (query.isError || !draft) return <section className="application-form-page"><h1>{t('applicationFormTitle')}</h1><p role="alert">{t('formLoadFailed')}</p><Button onClick={() => void query.refetch()}>{t('retry')}</Button></section>
  const localized = (value: Record<Locale, string>) => value[locale] || value.ar || ''
  const localizedPair = (label: string, value: Record<Locale, string>, disabled: boolean,
    change: (target: Locale, text: string) => void) => <div className="application-form-translation-pair">
      {locales.map(item => <Input key={item} label={`${label} · ${item.toUpperCase()}`} lang={item} dir={item === 'ar' ? 'rtl' : 'ltr'}
        value={value[item] ?? ''} disabled={disabled} onChange={event => change(item, event.currentTarget.value)} />)}
    </div>
  const localizedChange = (target: 'form' | 'section' | 'field', property: 'title' | 'description' | 'label' | 'placeholder' | 'helpText') =>
    (targetLocale: Locale, value: string) => mutateDraft(config => {
      if (target === 'form') config.title[targetLocale] = value
      else if (target === 'section') { const section = config.sections.find(item => item.id === selectedSectionId); if (section) section[property as 'title' | 'description'][targetLocale] = value }
      else { const field = config.sections.flatMap(item => item.fields).find(item => item.id === selectedFieldId); if (field) field[property as 'label' | 'placeholder' | 'helpText'][targetLocale] = value }
      return config
    })
  const fieldLabel = (field: FormField) => localized(field.label) || t('formMissingTranslation')
  const selectedOptions = selectedField?.options ?? []
  const optionProblems = new Set<string>()
  selectedOptions.forEach((option, index) => {
    if (!option.label.ar.trim() || !option.label.en.trim()) optionProblems.add(String(index))
    if (selectedOptions.some((other, otherIndex) => otherIndex !== index && other.value === option.value)) optionProblems.add(`duplicate-${index}`)
  })
  const fileValidation = selectedField?.validation ?? {}
  const fileMb = typeof fileValidation.maxBytes === 'number' ? fileValidation.maxBytes / (1024 * 1024) : 10
  const formatValidation = (raw: string) => {
    const code = raw.split(':')[0]
    if (['section_title', 'section_description', 'field_label', 'field_translation', 'option_translation', 'required_translation'].includes(code ?? '')) return t('formTranslationError')
    if (['options', 'option_shape', 'option_duplicate', 'unexpected_options'].includes(code ?? '')) return t('formOptionsError')
    if (['validation', 'validation_type', 'validation_limit', 'validation_range', 'validation_date'].includes(code ?? '')) return t('formRulesError')
    if (['file_types', 'file_limit'].includes(code ?? '')) return t('formFileRulesError')
    if (['protected', 'primary_resume_policy', 'verified_email_policy', 'full_name_policy', 'consent_policy', 'required_system_fields', 'required_ats_mappings', 'mapping'].includes(code ?? '')) return t('formProtectedError')
    return t('formValidationIssue')
  }
  const validationTarget = (raw: string) => {
    const identifier = raw.split(':').at(-1)
    if (!identifier) return null
    const section = draft.sections.find(item => item.id === identifier || item.fields.some(field => field.id === identifier))
    const field = draft.sections.flatMap(item => item.fields).find(item => item.id === identifier)
    return section ? { section, field } : null
  }
  const sectionProtected = (section: Section) => section.fields.some(field => field.protected)
  return <main className="application-form-page" dir={locale === 'ar' ? 'rtl' : 'ltr'}>
    <header className="application-form-header">
      <div><h1>{t('applicationFormTitle')}</h1><p>{t('applicationFormBody')}</p>
        <div className="application-form-header-status"><span>{t('formDraft')}</span><span className={unsaved ? 'application-form-dirty' : 'application-form-clean'} role="status">{t(unsaved ? 'formUnsaved' : 'formClean')}</span>
          <span>{published ? t('formPublished', { version: published.version }) : t('formNoPublished')}</span></div>
      </div>
      <div className="application-form-actions">
        <label className="application-form-language">{t('formLanguage')} <select value={locale} onChange={event => setLocale(event.target.value as Locale)}>{locales.map(item => <option key={item} value={item}>{item.toUpperCase()}</option>)}</select></label>
        <Button variant="secondary" onClick={() => { setPreviewLocale(locale); setPreview(true) }}><Eye aria-hidden="true" />{t('formPreview')}</Button>
        <Button variant="secondary" onClick={() => setHistoryOpen(true)}><History aria-hidden="true" />{t('formVersions')}</Button>
        {canEdit && <Button variant="secondary" disabled={!unsaved || busy} loading={busy && !confirmPublish} onClick={() => void save()}><Save aria-hidden="true" />{t('formSave')}</Button>}
        {canPublish && <Button ref={publishTrigger} variant="primary" disabled={busy || unsaved} onClick={() => setConfirmPublish(true)}><Send aria-hidden="true" />{t('formPublish')}</Button>}
      </div>
    </header>
    <section className="application-form-status"><span>{t('formLastModified', { date: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(query.data.updatedAt)) })}</span></section>
    {notice && <p className="application-form-notice" role="status">{notice}</p>}{error && <p className="application-form-error" role="alert">{error}</p>}
    {validationErrors.length > 0 && <ul className="application-form-error" role="alert">{validationErrors.map((item, index) => {
      const target = validationTarget(item)
      return <li key={`${item}-${index}`}>{target ? <button type="button" onClick={() => { setSelectedSectionId(target.section.id); setSelectedFieldId(target.field?.id ?? null) }}>{formatValidation(item)}</button> : formatValidation(item)}</li>
    })}</ul>}
    <div className="application-form-builder">
      <aside className="application-form-section-nav" aria-label={t('formSections')}>
        <div className="application-form-section-nav-head"><h2>{t('formSections')}</h2>{canEdit && <Button iconOnly aria-label={t('formAddSection')} title={t('formAddSection')} onClick={addSection}><Plus aria-hidden="true" /></Button>}</div>
        {draft.sections.length === 0 ? <p className="application-form-empty">{t('formNoSections')}</p> : <ol className="application-form-section-list">
          {draft.sections.map((section, index) => <li key={section.id} className={section.id === selectedSection?.id ? 'is-selected' : ''}
            draggable={canEdit} onDragStart={() => setDragSectionId(section.id)} onDragOver={event => event.preventDefault()}
            onDrop={event => { event.preventDefault(); if (dragSectionId) moveSectionBefore(dragSectionId, section.id); setDragSectionId(null) }} onDragEnd={() => setDragSectionId(null)}>
            <button className="application-form-section-select" type="button" aria-current={section.id === selectedSection?.id ? 'step' : undefined}
              onClick={() => { setSelectedSectionId(section.id); setSelectedFieldId(null) }}>
              {canEdit && <GripVertical aria-hidden="true" className="application-form-drag-icon" />}
              <span className="application-form-section-copy"><strong>{localized(section.title) || t('formUntitledSection')}</strong><small>{section.fields.length} {t('formFields')}</small></span>
              <span className={`application-form-state-dot${section.enabled ? ' is-enabled' : ''}`} aria-label={t(section.enabled ? 'formEnabled' : 'formDisabled')} />
            </button>
            <div className="application-form-section-nav-actions">
              <Checkbox label={t('formEnabled')} checked={section.enabled} disabled={!canEdit || sectionProtected(section)} onChange={event => { const enabled = event.currentTarget.checked; mutateDraft(config => { const item = config.sections.find(value => value.id === section.id); if (item) item.enabled = enabled; return config }) }} />
              <Button iconOnly variant="ghost" aria-label={t('formMoveUp')} disabled={!canEdit || index === 0} onClick={() => reorderSection(section.id, -1)}><ArrowUp aria-hidden="true" /></Button>
              <Button iconOnly variant="ghost" aria-label={t('formMoveDown')} disabled={!canEdit || index === draft.sections.length - 1} onClick={() => reorderSection(section.id, 1)}><ArrowDown aria-hidden="true" /></Button>
            </div>
          </li>)}
        </ol>}
        {canEdit && <Button className="application-form-add-section" variant="secondary" onClick={addSection}><Plus aria-hidden="true" />{t('formAddSection')}</Button>}
      </aside>
      <section className="application-form-editor" aria-label={t('formSections')}>
        <div className="application-form-main-heading"><div><h2>{selectedSection ? localized(selectedSection.title) || t('formUntitledSection') : t('formSections')}</h2>
          <p>{selectedSection ? t('formSectionCount', { count: selectedSection.fields.length }) : t('formNoSections')}</p></div>
          {selectedSection && canEdit && !sectionProtected(selectedSection) && <Button iconOnly variant="danger" aria-label={t('formDeleteSection')} title={t('formDeleteSection')} onClick={() => removeSection(selectedSection)}><Trash2 aria-hidden="true" /></Button>}
        </div>
        {localizedPair(t('formApplicationTitle'), draft.title, !canEdit, localizedChange('form', 'title'))}
        {selectedSection ? <>
          <div className="application-form-section-settings">
            {locales.map(item => <Input key={`title-${item}`} label={`${t('formSectionTitle')} · ${item.toUpperCase()}`} lang={item} dir={item === 'ar' ? 'rtl' : 'ltr'}
              value={selectedSection.title[item] ?? ''} disabled={!canEdit} onChange={event => mutateDraft(config => { const section = config.sections.find(row => row.id === selectedSection.id); if (section) section.title[item] = event.currentTarget.value; return config })} />)}
            <Input className="application-form-description-input" label={t('formSectionDescription')} lang={locale} dir={locale === 'ar' ? 'rtl' : 'ltr'}
              value={selectedSection.description[locale] ?? ''} disabled={!canEdit} onChange={event => updateLocalized('section', event.currentTarget.value, 'description')} />
            <Checkbox label={t('formEnabled')} checked={selectedSection.enabled} disabled={!canEdit || sectionProtected(selectedSection)} onChange={event => { const enabled = event.currentTarget.checked; mutateDraft(config => { const section = config.sections.find(row => row.id === selectedSection.id); if (section) section.enabled = enabled; return config }) }} />
            {sectionProtected(selectedSection) && <span className="application-form-protected-note"><ShieldCheck aria-hidden="true" />{t('formProtectedSectionHelp')}</span>}
          </div>
          <div className="application-form-field-list-heading"><h3>{t('formFields')}</h3>{canEdit && <Button onClick={() => setTypePickerOpen(true)}><FilePlus2 aria-hidden="true" />{t('formAddField')}</Button>}</div>
          <div className={`application-form-fields-layout${selectedField ? ' has-inspector' : ''}`}>
            <ol className="application-form-fields" aria-label={t('formFields')}>
              {selectedSection.fields.length ? selectedSection.fields.map((field, index) => {
                const Icon = fieldIcons[field.type]
                return <li key={field.id} className={field.id === selectedFieldId ? 'is-selected' : ''} draggable={canEdit}
                  onDragStart={() => setDragFieldId(field.id)} onDragOver={event => event.preventDefault()}
                  onDrop={event => { event.preventDefault(); if (dragFieldId) moveFieldBefore(selectedSection.id, dragFieldId, field.id); setDragFieldId(null) }} onDragEnd={() => setDragFieldId(null)}>
                  {canEdit && <GripVertical aria-hidden="true" className="application-form-drag-icon" />}
                  <button type="button" className="application-form-field-select" aria-expanded={field.id === selectedFieldId}
                    onClick={() => setSelectedFieldId(field.id === selectedFieldId ? null : field.id)}>
                    <Icon aria-hidden="true" /><span>{fieldLabel(field)}<small>{t(formTypes(field.type))}{field.required ? ` · ${t('formRequired')}` : ''}</small></span>
                    {field.protected && <ShieldCheck aria-label={t('formProtected')} />}
                  </button>
                  <span className={`application-form-field-state${field.enabled ? ' is-enabled' : ''}`}>{t(field.enabled ? 'formEnabled' : 'formDisabled')}</span>
                  <Button iconOnly variant="ghost" aria-label={t('formMoveUp')} disabled={!canEdit || index === 0} onClick={() => reorderField(selectedSection.id, field.id, -1)}><ArrowUp aria-hidden="true" /></Button>
                  <Button iconOnly variant="ghost" aria-label={t('formMoveDown')} disabled={!canEdit || index === selectedSection.fields.length - 1} onClick={() => reorderField(selectedSection.id, field.id, 1)}><ArrowDown aria-hidden="true" /></Button>
                  {!field.protected && canEdit && <Button iconOnly variant="danger" aria-label={t('formDeleteField')} onClick={() => removeField(field)}><Trash2 aria-hidden="true" /></Button>}
                </li>
              }) : <li className="application-form-empty">{t('formNoFields')}</li>}
            </ol>
            {selectedField && <section className="application-form-field-editor" aria-label={t('formFieldType')}>
              <header><div className="application-form-field-editor-title"><h3>{fieldLabel(selectedField)}</h3><small>{t(formTypes(selectedField.type))}</small></div>
                <Button iconOnly aria-label={t('formCloseFieldSettings')} onClick={() => setSelectedFieldId(null)}><X aria-hidden="true" /></Button></header>
              {selectedField.protected && <p className="application-form-protected"><ShieldCheck aria-hidden="true" />{t('formProtectedHelp')}</p>}
              <details className="application-form-settings-group" open><summary>{t('formBasicSettings')}</summary>
                {selectedField.type !== 'file' && localizedPair(t('formFieldLabel'), selectedField.label, !canEdit || selectedField.protected, localizedChange('field', 'label'))}
                <Select label={t('formFieldType')} value={selectedField.type} disabled={!canEdit || selectedField.protected} onChange={event => changeFieldType(selectedField.id, event.currentTarget.value as FormField['type'])}>{types.map(type => <option key={type} value={type}>{t(formTypes(type))}</option>)}</Select>
                {selectedField.type !== 'checkbox' && selectedField.type !== 'file' && <div className="application-form-translation-pair">{locales.map(item =>
                  <Input key={item} label={`${t('formPlaceholder')} · ${item.toUpperCase()}`} lang={item} dir={item === 'ar' ? 'rtl' : 'ltr'} value={selectedField.placeholder[item] ?? ''} disabled={!canEdit || selectedField.protected} onChange={event => updateLocalized('field', event.currentTarget.value, 'placeholder', item)} />)}</div>}
                {selectedField.type !== 'file' && <div className="application-form-translation-pair">{locales.map(item =>
                  <Input key={item} label={`${t('formHelpText')} · ${item.toUpperCase()}`} lang={item} dir={item === 'ar' ? 'rtl' : 'ltr'}
                    value={selectedField.helpText[item] ?? ''} disabled={!canEdit || selectedField.protected}
                    onChange={event => updateHelpText(item, event.currentTarget.value)} />)}</div>}
                <div className="application-form-field-toggles"><Checkbox label={t('formRequired')} checked={selectedField.required} disabled={!canEdit || selectedField.protected} onChange={event => updateField(selectedField.id, { required: event.currentTarget.checked })} />
                  <Checkbox label={t('formEnabled')} checked={selectedField.enabled} disabled={!canEdit || selectedField.protected} onChange={event => updateField(selectedField.id, { enabled: event.currentTarget.checked })} /></div>
              </details>
              {['select', 'radio', 'multi_select'].includes(selectedField.type) && <section className="application-form-choice-editor">
                <header><div><h4>{t('formOptions')}</h4><p>{t('formOptionsHelp')}</p></div><Button disabled={!canEdit || selectedField.options.length >= 40} onClick={() => addOption(selectedField.id)}><Plus aria-hidden="true" />{t('formAddOption')}</Button></header>
                {!selectedOptions.length && <p className="application-form-empty">{t('formNoOptions')}</p>}
                <ol className="application-form-option-list">{selectedOptions.map((option, index) => <li key={option.value} draggable={canEdit}
                  onDragStart={() => setDragOptionIndex(index)} onDragOver={event => event.preventDefault()}
                  onDrop={event => { event.preventDefault(); if (dragOptionIndex !== null) moveOptionBefore(selectedField.id, dragOptionIndex, index); setDragOptionIndex(null) }} onDragEnd={() => setDragOptionIndex(null)}>
                  <GripVertical className="application-form-drag-icon" aria-hidden="true" />
                  <div className="application-form-option-fields"><Input label={t('formOptionArabic')} lang="ar" dir="rtl" value={option.label.ar} disabled={!canEdit} onChange={event => updateOption(selectedField.id, index, { label: { ...option.label, ar: event.currentTarget.value } })} />
                    <Input label={t('formOptionEnglish')} lang="en" dir="ltr" value={option.label.en} disabled={!canEdit} onChange={event => updateOption(selectedField.id, index, { label: { ...option.label, en: event.currentTarget.value } })} /></div>
                  <div className="application-form-option-actions"><Checkbox label={t('formEnabled')} checked={option.enabled !== false} disabled={!canEdit} onChange={event => updateOption(selectedField.id, index, { enabled: event.currentTarget.checked })} />
                    <Button iconOnly variant="ghost" aria-label={t('formMoveUp')} disabled={!canEdit || index === 0} onClick={() => reorderOption(selectedField.id, index, -1)}><ArrowUp aria-hidden="true" /></Button>
                    <Button iconOnly variant="ghost" aria-label={t('formMoveDown')} disabled={!canEdit || index === selectedOptions.length - 1} onClick={() => reorderOption(selectedField.id, index, 1)}><ArrowDown aria-hidden="true" /></Button>
                    <Button iconOnly variant="danger" aria-label={t('formDeleteOption')} disabled={!canEdit} onClick={() => removeOption(selectedField.id, index)}><Trash2 aria-hidden="true" /></Button></div>
                  {optionProblems.has(String(index)) && <small className="application-form-inline-warning">{t('formOptionTranslationMissing')}</small>}
                  {optionProblems.has(`duplicate-${index}`) && <small className="application-form-inline-warning">{t('formOptionDuplicate')}</small>}
                </li>)}</ol>
              </section>}
              {selectedField.type === 'checkbox' && <section className="application-form-checkbox-preview"><h4>{t('formCandidatePreview')}</h4>
                <Checkbox label={fieldLabel(selectedField)} checked={false} disabled onChange={() => undefined} />
                <p>{t('formCheckboxHelp')}</p></section>}
              {(selectedField.type === 'short_text' || selectedField.type === 'long_text' || selectedField.type === 'email' || selectedField.type === 'phone') && <section className="application-form-type-settings"><h4>{t('formTypeSettings')}</h4>
                <div className="application-form-number-pair"><Input type="number" min="0" label={t('formMinLength')} value={String(selectedField.validation.minLength ?? '')} disabled={!canEdit || selectedField.protected} onChange={event => setValidation(selectedField.id, 'minLength', event.currentTarget.value === '' ? undefined : Number(event.currentTarget.value))} />
                  <Input type="number" min="0" max="10000" label={t('formMaxLength')} value={String(selectedField.validation.maxLength ?? '')} disabled={!canEdit || selectedField.protected} onChange={event => setValidation(selectedField.id, 'maxLength', event.currentTarget.value === '' ? undefined : Number(event.currentTarget.value))} /></div>
              </section>}
              {selectedField.type === 'number' && <section className="application-form-type-settings"><h4>{t('formTypeSettings')}</h4><div className="application-form-number-pair">
                <Input type="number" min="0" label={t('formMinimum')} value={String(selectedField.validation.min ?? '')} disabled={!canEdit || selectedField.protected} onChange={event => setValidation(selectedField.id, 'min', event.currentTarget.value === '' ? undefined : Number(event.currentTarget.value))} />
                <Input type="number" min="0" label={t('formMaximum')} value={String(selectedField.validation.max ?? '')} disabled={!canEdit || selectedField.protected} onChange={event => setValidation(selectedField.id, 'max', event.currentTarget.value === '' ? undefined : Number(event.currentTarget.value))} /></div></section>}
              {selectedField.type === 'date' && <section className="application-form-type-settings"><h4>{t('formTypeSettings')}</h4><div className="application-form-number-pair">
                <Input type="date" label={t('formMinimumDate')} value={String(selectedField.validation.minDate ?? '')} disabled={!canEdit || selectedField.protected} onChange={event => setValidation(selectedField.id, 'minDate', event.currentTarget.value)} />
                <Input type="date" label={t('formMaximumDate')} value={String(selectedField.validation.maxDate ?? '')} disabled={!canEdit || selectedField.protected} onChange={event => setValidation(selectedField.id, 'maxDate', event.currentTarget.value)} /></div></section>}
              {selectedField.type === 'file' && <section className="application-form-file-settings"><h4>{t('formDocumentRequirements')}</h4>
                <div className="application-form-translation-pair">{locales.map(item => <Input key={item} label={`${t('formDocumentLabel')} · ${item.toUpperCase()}`} lang={item} dir={item === 'ar' ? 'rtl' : 'ltr'} value={selectedField.label[item] ?? ''} disabled={!canEdit || selectedField.protected} onChange={event => updateLocalized('field', event.currentTarget.value, 'label', item)} />)}</div>
                <div className="application-form-translation-pair">{locales.map(item => <Input key={item} label={`${t('formDocumentInstructions')} · ${item.toUpperCase()}`} lang={item} dir={item === 'ar' ? 'rtl' : 'ltr'} value={selectedField.helpText[item] ?? ''} disabled={!canEdit || selectedField.protected} onChange={event => updateHelpText(item, event.currentTarget.value)} />)}</div>
                  <fieldset className="application-form-file-types"><legend>{t('formAllowedFormats')}</legend>{safeFileTypes.map(fileType => <Checkbox key={fileType} label={fileType === 'application/pdf' ? 'PDF' : fileType === 'image/jpeg' ? 'JPEG' : 'PNG'} checked={Array.isArray(fileValidation.allowedTypes) && fileValidation.allowedTypes.includes(fileType)} disabled={!canEdit || selectedField.protected || selectedField.key === 'primary_resume'} onChange={event => setAllowedFileType(selectedField.id, fileType, event.currentTarget.checked)} />)}</fieldset>
                <div className="application-form-number-pair"><Input type="number" min="0.1" max="10" step="0.1" label={t('formMaxFileSizeMb')} value={String(fileMb)} disabled={!canEdit || selectedField.protected} onChange={event => setValidation(selectedField.id, 'maxBytes', event.currentTarget.value === '' ? undefined : Math.round(Number(event.currentTarget.value) * 1024 * 1024))} />
                  <Input type="number" min="1" max="5" label={t('formMaxFileCount')} value={String(fileValidation.maxFiles ?? 1)} disabled={!canEdit || selectedField.protected || selectedField.key === 'primary_resume'} onChange={event => setValidation(selectedField.id, 'maxFiles', event.currentTarget.value === '' ? undefined : Number(event.currentTarget.value))} />
                  <Input type="number" min="0" max={Number(fileValidation.maxFiles ?? 1)} label={t('formMinFileCount')} value={String(fileValidation.minFiles ?? '')} disabled={!canEdit || selectedField.protected} onChange={event => setValidation(selectedField.id, 'minFiles', event.currentTarget.value === '' ? undefined : Number(event.currentTarget.value))} /></div>
                <div className="application-form-upload-preview"><FileText aria-hidden="true" /><span>{fieldLabel(selectedField)}<small>{Array.isArray(fileValidation.allowedTypes) ? fileValidation.allowedTypes.map(item => String(item).split('/').at(-1)?.toUpperCase()).join(', ') : 'PDF'} · {t('formMaxFileSizeMb')}: {fileMb}</small></span></div>
              </section>}
              <details className="application-form-settings-group application-form-advanced"><summary><SlidersHorizontal aria-hidden="true" />{t('formAdvancedSettings')}</summary>
                <Input label={t('formStableId')} value={selectedField.id} readOnly dir="ltr" />
                <Input label={t('formFieldKey')} value={selectedField.key} readOnly dir="ltr" />
                <Input label={t('formAtsMapping')} value={selectedField.mapping ?? t('formNoMapping')} readOnly dir="ltr" />
              </details>
              <Select label={t('formMoveField')} value={selectedSection?.id ?? ''} disabled={!canEdit} onChange={event => moveField(selectedField.id, event.currentTarget.value)}>{draft.sections.map(section => <option key={section.id} value={section.id}>{localized(section.title) || t('formUntitledSection')}</option>)}</Select>
            </section>}
          </div>
        </> : <p className="application-form-empty">{t('formNoSections')}</p>}
      </section>
    </div>
    <Dialog open={preview} title={t('formPreviewTitle')} onClose={() => setPreview(false)} size="wide" closeLabel={t('formClosePreview')}
      footer={<Button onClick={() => setPreview(false)}>{t('formClosePreview')}</Button>}>
      <div className="application-form-preview-toolbar"><label>{t('formLanguage')} <select value={previewLocale} onChange={event => setPreviewLocale(event.target.value as Locale)}>{locales.map(item => <option key={item} value={item}>{item.toUpperCase()}</option>)}</select></label></div>
      <FormPreview configuration={draft} locale={previewLocale} t={t} />
    </Dialog>
    <Drawer open={historyOpen} title={t('formVersions')} onClose={() => { setHistoryOpen(false); setVersionToView(null) }} closeLabel={t('formCloseHistory')} size="wide">
      {versionsQuery.isPending ? <p role="status">{t('loading')}</p> : versionsQuery.isError ? <p role="alert">{t('formHistoryFailed')}</p> :
        versionsQuery.data?.items.map(item => <article className={`application-form-version${item.version === published?.version ? ' is-current' : ''}`} key={item.id}>
          <div><strong>{t('formPublished', { version: item.version })}{item.version === published?.version && <span className="application-form-current-badge">{t('formCurrentVersion')}</span>}</strong>
            <small>{t('formPublishedBy', { name: item.publishedByName })}</small><time dateTime={item.publishedAt}>{new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(item.publishedAt))}</time></div>
          <div><Button variant="secondary" onClick={() => setVersionToView(item.id)}><Eye aria-hidden="true" />{t('formViewVersion')}</Button>
            <Button disabled={!canEdit || busy} onClick={() => requestRestore(item.id, item.version)}>{t('formRestore')}</Button></div>
        </article>)}
    </Drawer>
    <Dialog open={Boolean(versionToView)} title={t('formVersionPreview', { version: versionDetail.data?.version ?? '' })} onClose={() => setVersionToView(null)} size="wide" closeLabel={t('formClosePreview')}>
      {versionDetail.isPending ? <p role="status">{t('loading')}</p> : versionDetail.data && <FormPreview configuration={versionDetail.data.configuration as Configuration} locale={locale} t={t} />}
    </Dialog>
    <Dialog open={typePickerOpen} title={t('formChooseFieldType')} onClose={() => setTypePickerOpen(false)} size="wide" closeLabel={t('formCancel')}>
      <div className="application-form-type-grid">{types.map(type => { const Icon = fieldIcons[type]; return <button key={type} type="button" className="application-form-type-choice" onClick={() => addField(type)}>
        <Icon aria-hidden="true" /><span><strong>{t(formTypes(type))}</strong><small>{t(`formTypeDescription_${type}` as never)}</small></span>
      </button> })}</div>
    </Dialog>
    <Dialog open={Boolean(confirmation)} title={confirmation?.title ?? ''} onClose={() => setConfirmation(null)} closeLabel={t('formCancel')}
      footer={<><Button variant="secondary" onClick={() => setConfirmation(null)}>{t('formCancel')}</Button><Button variant={confirmation?.danger ? 'danger' : 'primary'} disabled={busy} onClick={() => { const action = confirmation?.action; setConfirmation(null); action?.() }}>{confirmation?.confirm ?? t('formConfirm')}</Button></>}>
      <p>{confirmation?.body}</p>
    </Dialog>
    {confirmPublish && <div className="application-form-modal-backdrop"><section ref={publishDialog} className="application-form-modal" role="dialog" aria-modal="true" aria-labelledby="application-form-confirm-title"><h2 id="application-form-confirm-title">{t('formPublish')}</h2><p>{t('formPublishConfirm')}</p><p>{t('formAllLanguages')}</p><div><Button variant="secondary" disabled={busy} onClick={() => setConfirmPublish(false)}>{t('formCancel')}</Button><Button variant="primary" loading={busy} onClick={() => void publish()}>{t('formConfirm')}</Button></div></section></div>}
  </main>
}
