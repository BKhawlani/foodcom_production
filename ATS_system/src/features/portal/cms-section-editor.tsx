import { useEffect, useMemo, useState } from 'react'
import type { ChangeEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useBlocker } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { useDemoSession } from '../../app/demo-session'
import { DashboardApiError } from '../../data/http-dashboard'
import { cmsApi } from '../../data/cms-api'
import type { CmsLocale } from './cms-content'
import { cmsLocales } from './cms-content'
import { editorSchema, type CmsFieldSpec } from './cms-editor-schema'
import { cloneContent, fieldPath, makeLocalePatch, readField, readPath, setField, validateField, writePath } from './cms-editor-model'
import { Button } from '../../shared/ui/controls'
import { CmsMediaImageSlot, type CmsImageReference } from './cms-media'
import './cms-section-editor.css'

type Props = { sectionId: string; content: unknown; lockVersion: number; onReload: () => void }
type FieldChange = { field: CmsFieldSpec; path: (string | number | { id: string })[]; locale?: CmsLocale }

export function CmsSectionEditor({ sectionId, content: serverContent, lockVersion, onReload }: Props) {
  const { t } = useTranslation()
  const { session } = useDemoSession()
  const queryClient = useQueryClient()
  const schema = editorSchema(sectionId)
  const [base, setBase] = useState(() => cloneContent(serverContent))
  const [draft, setDraft] = useState(() => cloneContent(serverContent))
  const [version, setVersion] = useState(lockVersion)
  const [locale, setLocale] = useState<CmsLocale>('en')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const canEdit = Boolean(session?.permissions?.includes('cms.drafts.edit'))
  const canSelectMedia = canEdit && Boolean(session?.permissions?.includes('cms.media.read'))
  const canUploadMedia = canSelectMedia && Boolean(session?.permissions?.includes('cms.media.upload'))
  const canPreviewMedia = Boolean(session?.permissions?.includes('cms.media.preview'))

  const changes = useMemo(() => collectChanges(schema, base, draft), [schema, base, draft])
  const imageChanged = schema ? schema.images.some(image =>
    JSON.stringify(image.path.length ? readPath(base, image.path) : base) !== JSON.stringify(image.path.length ? readPath(draft, image.path) : draft),
  ) || schema.collections.some(collection => {
    if (!collection.imagePath) return false
    const before = readPath(base, [collection.path]); const after = readPath(draft, [collection.path])
    if (!Array.isArray(before) || !Array.isArray(after)) return false
    return after.some((item, index) => {
      const itemId = isRecord(item) && typeof item.id === 'string' ? item.id : undefined
      const oldItem = itemId ? before.find(candidate => isRecord(candidate) && candidate.id === itemId) : before[index]
      return JSON.stringify(oldItem && readPath(oldItem, collection.imagePath!)) !== JSON.stringify(readPath(item, collection.imagePath!))
    })
  }) : false
  const dirty = changes.length > 0 || imageChanged
  useEffect(() => {
    if (!dirty && lockVersion > version) {
      setBase(cloneContent(serverContent)); setDraft(cloneContent(serverContent)); setVersion(lockVersion); setSaved(false)
    }
  }, [dirty, lockVersion, version, serverContent])
  const blocker = useBlocker(dirty && canEdit)
  useEffect(() => {
    if (!dirty || !canEdit) return
    const prevent = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', prevent)
    return () => window.removeEventListener('beforeunload', prevent)
  }, [dirty, canEdit])

  if (!schema) return <p role="alert">{t('cmsEditorUnavailable')}</p>
  const validation = new Map(changes.map(change => [changeKey(change), validateField(change.field, valueAt(draft, change))]))
  const invalid = [...validation.values()].some(Boolean)

  async function save() {
    if (!schema || !dirty || invalid || !canEdit || busy || !session?.csrfToken) return
    setBusy(true); setSaved(false); setError(null); setConflict(false)
    let latestContent = cloneContent(base)
    let latestVersion = version
    try {
      const sharedChanges = changes.filter(change => change.field.mode === 'shared')
      const unkeyed = changes.some(change => change.field.patchUnsupported)
      if (sharedChanges.length || unkeyed || imageChanged) {
        const result = await cmsApi.replaceSection(sectionId, version, draft, session.csrfToken)
        latestContent = cloneContent(result.section); latestVersion = result.status.lockVersion
        setBase(latestContent); setDraft(latestContent); setVersion(latestVersion)
        void refreshAfterSave(queryClient, sectionId, session.userId)
      } else {
        let current = cloneContent(base)
        let currentVersion = version
        for (const selectedLocale of cmsLocales) {
          const localeChanges = changes.filter(change => change.locale === selectedLocale)
          if (!localeChanges.length) continue
          const fields = localeChanges.map(change => change.field)
          const dirtyIds = new Set(localeChanges.map(change => change.field.id))
          const patch = makeLocalePatch(draft, fields, selectedLocale, dirtyIds)
          const result = await cmsApi.patchSectionLocale(sectionId, selectedLocale, currentVersion, patch, session.csrfToken)
          current = cloneContent(result.section); currentVersion = result.status.lockVersion
          latestContent = cloneContent(current); latestVersion = currentVersion
          setBase(latestContent); setVersion(latestVersion)
        }
        setBase(cloneContent(current)); setDraft(cloneContent(current)); setVersion(currentVersion)
        void refreshAfterSave(queryClient, sectionId, session.userId)
      }
      setSaved(true)
    } catch (cause) {
      setBase(latestContent); setVersion(latestVersion)
      if (cause instanceof DashboardApiError && cause.status === 409 && cause.code === 'CMS_REVISION_CONFLICT') {
        setConflict(true); setError(t('cmsEditorConflict'))
      } else if (cause instanceof DashboardApiError && cause.status === 403) setError(t('cmsEditorForbidden'))
      else setError(t('cmsEditorSaveError'))
    } finally { setBusy(false) }
  }

  function discard() { setDraft(cloneContent(base)); setSaved(false); setError(null); setConflict(false) }
  function change(field: CmsFieldSpec, value: unknown, collectionPath?: string, itemId?: string, itemIndex?: number) {
    const fullField = collectionPath ? { ...field, path: [collectionPath, ...(itemId ? [{ id: itemId }] : [itemIndex!]), ...field.path], patchUnsupported: field.patchUnsupported || itemIndex !== undefined } : field
    setDraft((previous: unknown) => { const next = cloneContent(previous); setField(next, fullField, locale, value); return next })
    setSaved(false); setError(null)
  }

  function replaceImage(path: (string | number | { id: string })[], currentImage: unknown, replacement: CmsImageReference) {
    const original = isRecord(currentImage) ? currentImage : {}
    const merged = { ...replacement, alt: original.alt ?? replacement.alt,
      decorative: typeof original.decorative === 'boolean' ? original.decorative : replacement.decorative,
      object_position: original.object_position ?? replacement.object_position,
      mobile_breakpoint: original.mobile_breakpoint ?? replacement.mobile_breakpoint }
    setDraft((previous: unknown) => {
      const next = cloneContent(previous)
      if (!path.length) return merged
      writePath(next, path, merged)
      return next
    })
    setSaved(false); setError(null)
  }

  return <section className="cms-editor" aria-label={t('cmsEditorTitle')}>
    <div className="cms-editor-toolbar">
      <div><p className="cms-editor-subtitle">{t('cmsDraftOnly')}</p>{dirty && <span className="cms-unsaved-indicator" role="status">{t('cmsUnsavedChanges')}</span>}</div>
      <label className="cms-locale-select"><span>{t('cmsEditorLocale')}</span><select value={locale} onChange={event => setLocale(event.target.value as CmsLocale)}>
        {cmsLocales.map(item => <option key={item} value={item}>{t(`cmsLocale_${item}`)}</option>)}
      </select></label>
    </div>

    {dirty && lockVersion > version && <p role="status">{t('cmsHistoryDraftChanged')}</p>}
    <div className="cms-editor-locale" lang={locale} dir={locale === 'ar' ? 'rtl' : 'ltr'}>
      {schema.fields.map(field => <EditorField key={field.id} field={field} content={draft} locale={locale} canEdit={canEdit}
        onChange={value => change(field, value)} error={validation.get(changeKey({ field, path: field.mode === 'shared' ? field.path : fieldPath(field, locale), locale: field.mode === 'shared' ? undefined : locale }))} />)}
      {schema.collections.map(collection => {
        const items = readPath(draft, [collection.path])
        if (!Array.isArray(items)) return null
        return <fieldset className="cms-editor-collection" key={collection.id}><legend>{t(collection.label)}</legend>
          <p className="cms-editor-collection-note">{t('cmsFixedCollection')}</p>
          {items.map((item, index) => {
            const itemId = isRecord(item) && typeof item.id === 'string' ? item.id : undefined
            return <article className="cms-editor-item" key={itemId ?? `${collection.id}-${index}`}>
              <h3>{collection.itemLabel ? t(collection.itemLabel) : ''}{itemId ? ` · ${itemId}` : ` ${index + 1}`}</h3>
              {collection.imagePath && <CmsMediaImageSlot sectionId={sectionId} slotId={imageSlotId(sectionId, collection.id, itemId)}
                title={itemId ? `${collection.itemLabel ? t(collection.itemLabel) : t('cmsImage')} · ${itemId}` : t('cmsImage')}
                value={readPath(item, collection.imagePath) as CmsImageReference} canSelect={canSelectMedia} canPreview={canPreviewMedia}
                canUpload={canUploadMedia} onSelect={replacement => replaceImage([collection.path, ...(itemId ? [{ id: itemId }] : [index]), ...collection.imagePath!],
                  readPath(item, collection.imagePath!), replacement)} />}
              {collection.fields.map(field => {
                const scoped = { ...field, id: `${field.id}:${itemId ?? index}`, path: [collection.path, ...(itemId ? [{ id: itemId } as const] : [index]), ...field.path], patchUnsupported: field.patchUnsupported || !itemId }
                const key = changeKey({ field: scoped, path: scoped.mode === 'shared' ? scoped.path : fieldPath(scoped, locale), locale: scoped.mode === 'shared' ? undefined : locale })
                return <EditorField key={field.id} field={scoped} content={draft} locale={locale} canEdit={canEdit}
                  value={field.mode === 'shared' ? readPath(item, field.path) : readField(item, field, locale).value}
                  onChange={value => change(field, value, collection.path, itemId, itemId ? undefined : index)} error={validation.get(key)} />
              })}
            </article>
          })}
        </fieldset>
      })}
      {schema.images.map(image => <div key={image.id} className="cms-editor-image-group"><h3>{t(image.label)}</h3>
        <CmsMediaImageSlot sectionId={sectionId} slotId={imageSlotId(sectionId, image.id)} title={t(image.label)}
          value={(image.path.length ? readPath(draft, image.path) : draft) as CmsImageReference} canSelect={canSelectMedia}
          canPreview={canPreviewMedia} canUpload={canUploadMedia} onSelect={replacement => replaceImage(image.path, image.path.length ? readPath(draft, image.path) : draft, replacement)} />
      </div>)}
    </div>

    <div className="cms-editor-actions">
      {error && <p className="cms-editor-alert" role="alert">{error}</p>}
      {conflict && <Button onClick={onReload}>{t('cmsEditorReload')}</Button>}
      {saved && <p className="cms-editor-success" role="status">{t('cmsEditorSaved')}</p>}
      {canEdit && <><Button variant="secondary" disabled={!dirty || busy} onClick={discard}>{t('cmsEditorDiscard')}</Button>
        <Button variant="primary" loading={busy} disabled={!dirty || invalid || busy} onClick={() => void save()}>{t('cmsEditorSaveDraft')}</Button></>}
    </div>
    {blocker.state === 'blocked' && <div className="cms-editor-dialog-backdrop"><section className="cms-editor-dialog" role="alertdialog" aria-modal="true" aria-labelledby="cms-unsaved-title">
      <h2 id="cms-unsaved-title">{t('cmsEditorLeaveTitle')}</h2><p>{t('cmsEditorLeaveBody')}</p>
      <div><Button onClick={() => blocker.reset()}>{t('cmsEditorKeepEditing')}</Button><Button variant="danger" onClick={() => blocker.proceed()}>{t('cmsEditorLeave')}</Button></div>
    </section></div>}
  </section>
}

function EditorField({ field, content, locale, canEdit, value: supplied, onChange, error }: {
  field: CmsFieldSpec; content: unknown; locale: CmsLocale; canEdit: boolean; value?: unknown; onChange: (value: unknown) => void; error?: string
}) {
  const { t } = useTranslation()
  const fieldValue = supplied !== undefined ? { value: supplied, inherited: false } : readField(content, field, locale)
  const value = fieldValue.value
  const controlId = `cms-field-${field.id}-${field.path.join('-').replaceAll('.', '-')}`
  const errorText = error ? t(`cmsValidation_${error as 'required' | 'maxLength' | 'email' | 'phone' | 'url' | 'number'}`) : undefined
  const hint = field.mode === 'shared' ? t('cmsSharedField') : fieldValue.inherited ? t('cmsInheritedFallback') : undefined
  const common = { id: controlId, disabled: !canEdit, required: field.required, maxLength: field.maxLength, min: field.min, value: typeof value === 'boolean' ? undefined : value === null || value === undefined ? '' : String(value), onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const raw = event.currentTarget.value
    if (field.input === 'number' || field.input === 'numberOrText') onChange(raw === '' ? '' : Number.isNaN(Number(raw)) ? raw : Number(raw))
    else onChange(raw)
  } }
  return <div className="cms-editor-field">
    <label htmlFor={controlId}>{t(field.label)}{hint && <small> · {hint}</small>}</label>
    {field.input === 'checkbox' ? <input id={controlId} type="checkbox" checked={Boolean(value)} disabled={!canEdit} onChange={event => onChange(event.currentTarget.checked)} />
      : field.input === 'textarea' ? <textarea {...common} rows={3} dir={field.mode === 'shared' ? undefined : locale === 'ar' ? 'rtl' : 'ltr'} aria-invalid={Boolean(errorText)} />
      : field.input === 'select' ? <select {...common} aria-invalid={Boolean(errorText)}>{field.options?.map(option => <option key={option.value} value={option.value}>{t(option.label)}</option>)}</select>
      : <input {...common} type={field.input === 'numberOrText' ? 'text' : field.input} dir={field.mode === 'shared' ? undefined : locale === 'ar' ? 'rtl' : 'ltr'} aria-invalid={Boolean(errorText)} />}
    {field.maxLength && <small className="cms-field-limit">{String(value ?? '').length} / {field.maxLength}</small>}
    {errorText && <p className="cms-field-error">{errorText}</p>}
  </div>
}

function collectChanges(schema: ReturnType<typeof editorSchema>, base: unknown, draft: unknown): FieldChange[] {
  if (!schema) return []
  const changes: FieldChange[] = []
  const add = (field: CmsFieldSpec) => {
    const locales: readonly (CmsLocale | undefined)[] = field.mode === 'shared' ? [undefined] : cmsLocales
    for (const fieldLocale of locales) {
      const path = fieldLocale ? fieldPath(field, fieldLocale) : field.path
      if (JSON.stringify(readPath(base, path)) !== JSON.stringify(readPath(draft, path))) changes.push({ field, path, locale: fieldLocale })
    }
  }
  schema.fields.forEach(add)
  for (const collection of schema.collections) {
    const before = readPath(base, [collection.path]); const after = readPath(draft, [collection.path])
    if (!Array.isArray(after)) continue
    after.forEach((item, index) => {
      const id = isRecord(item) && typeof item.id === 'string' ? item.id : undefined
      const beforeItem = Array.isArray(before) ? id ? before.find(entry => isRecord(entry) && entry.id === id) : before[index] : undefined
      for (const spec of collection.fields) {
        const field = { ...spec, id: `${spec.id}:${id ?? index}`, path: [collection.path, ...(id ? [{ id } as const] : [index]), ...spec.path], patchUnsupported: spec.patchUnsupported || !id }
        const locales: readonly (CmsLocale | undefined)[] = field.mode === 'shared' ? [undefined] : cmsLocales
        for (const fieldLocale of locales) {
          const path = fieldLocale ? fieldPath(field, fieldLocale) : field.path
          const beforePath = beforeItem === undefined ? undefined : readPath(beforeItem, fieldLocale ? fieldPath(spec, fieldLocale) : spec.path)
          const afterPath = fieldLocale ? readPath(item, fieldPath(spec, fieldLocale)) : readPath(item, spec.path)
          if (JSON.stringify(beforePath) !== JSON.stringify(afterPath)) changes.push({ field, path, locale: fieldLocale })
        }
      }
    })
  }
  return changes
}

function valueAt(content: unknown, change: FieldChange) { return change.locale ? readField(content, change.field, change.locale).value : readPath(content, change.path) }
function changeKey(change: FieldChange) { return `${change.locale ?? 'shared'}:${change.field.id}:${change.path.map(part => typeof part === 'object' ? part.id : part).join('.')}` }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null && !Array.isArray(value) }
async function refreshAfterSave(client: ReturnType<typeof useQueryClient>, sectionId: string, userId?: string) {
  await Promise.all([
    client.invalidateQueries({ queryKey: ['cms-section', userId, sectionId] }),
    client.invalidateQueries({ queryKey: ['cms-status'] }),
    client.invalidateQueries({ queryKey: ['cms-sections'] }),
  ])
}

function imageSlotId(sectionId: string, collectionId?: string, itemId?: string) {
  const collections: Record<string, string> = { slides: 'slides', images: 'images', items: 'items' }
  return collectionId && itemId ? `${sectionId}.${collections[collectionId] ?? collectionId}.${itemId}` : sectionId
}
