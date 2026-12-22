import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { useDemoSession } from '../../app/demo-session'
import { cmsApi, type CmsImageSettings, type CmsMediaMetadata, type CmsMediaProfile, type CmsMediaUploadResult, type CmsMediaVariant } from '../../data/cms-api'
import { DashboardApiError } from '../../data/http-dashboard'
import { Button } from '../../shared/ui/controls'
import { Dialog } from './cms-media'
import { centeredAdjustment, clamp, cropRegion, panCrop, type ImageAdjustment } from './cms-image-geometry'
import './cms-image-editor.css'

async function originalFile(media: CmsMediaMetadata, signal?: AbortSignal) {
  const response = await fetch(cmsApi.mediaPreviewUrl(media.id), { credentials: 'same-origin', redirect: 'error', cache: 'no-store', signal })
  if (!response.ok) throw new DashboardApiError(response.status, 'CMS_MEDIA_UNAVAILABLE')
  const blob = await response.blob()
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
  const mime = bytes[0] === 255 && bytes[1] === 216 ? 'image/jpeg' : bytes[0] === 137 && bytes[1] === 80 ? 'image/png'
    : String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP' ? 'image/webp' : null
  if (!mime) throw new Error('UNSUPPORTED_CMS_IMAGE')
  return new File([blob], media.originalFilename, { type: mime })
}

export function CmsAdvancedImageEditor({ media, profile, onClose, onConfirm, limits, initialVariantId }: {
  media: CmsMediaMetadata; profile: CmsMediaProfile; onClose: () => void; onConfirm: (result: CmsMediaUploadResult) => void;
  limits: { maxBytes: number; maxPixels: number; maxDimension: number }
  initialVariantId?: string
}) {
  const { t, i18n } = useTranslation()
  const { session } = useDemoSession()
  const queries = useQueryClient()
  const canUpload = session?.permissions?.includes('cms.media.upload') === true
  const canGenerate = session?.permissions?.includes('cms.media.variants.generate') === true
  const [source, setSource] = useState<File | null>(null)
  const [mobile, setMobile] = useState<File | null>(null)
  const [desktopSettings, setDesktopSettings] = useState(centeredAdjustment)
  const [mobileSettings, setMobileSettings] = useState(centeredAdjustment)
  const [device, setDevice] = useState('desktop')
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 })
  const [result, setResult] = useState<CmsMediaUploadResult | null>(null)
  const [resultSource, setResultSource] = useState<CmsMediaMetadata | null>(media.assetRole === 'source' && profile.categories.includes(media.category ?? '') ? media : null)
  const [mobileSourceId, setMobileSourceId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [compare, setCompare] = useState(false)
  const [previewIndex, setPreviewIndex] = useState(0)
  const stage = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; y: number; region: { x: number; y: number; width: number; height: number } } | null>(null)
  const restored = useRef(false)
  const activeFile = device === 'mobile' ? mobile ?? source : source
  const originalUrl = useMemo(() => activeFile ? URL.createObjectURL(activeFile) : null, [activeFile])
  useEffect(() => () => { if (originalUrl) URL.revokeObjectURL(originalUrl) }, [originalUrl])
  useEffect(() => {
    const controller = new AbortController()
    void originalFile(media, controller.signal).then(file => { if (!controller.signal.aborted) setSource(file) }).catch(() => { if (!controller.signal.aborted) setError(t('cmsAdvancedLoadFailed')) })
    return () => controller.abort()
  }, [media.id])
  useEffect(() => {
    if (!source || !initialVariantId || restored.current) return
    restored.current = true
    const controller = new AbortController()
    setBusy(true)
    void (async () => {
      const detail = await cmsApi.mediaDetail(media.id, controller.signal)
      const selected = detail.variants.find(item => item.id === initialVariantId && item.profile === profile.id)
      if (!selected?.variantSetId) throw new Error('Unknown variant set')
      const sameSet = detail.variants.filter(item => item.variantSetId === selected.variantSetId)
      const desktopVariant = sameSet.find(item => item.type === 'desktop') ?? sameSet.find(item => item.type === 'tablet')
      const mobileVariant = sameSet.find(item => item.type === 'mobile')
      const mobileId = selected.mobileSourceMediaId
      let mobileOriginal: File | null = null
      if (mobileId) mobileOriginal = await originalFile(await cmsApi.mediaDetail(mobileId, controller.signal), controller.signal)
      async function adjustment(variant: CmsMediaVariant | undefined, file: File): Promise<ImageAdjustment> {
        const next = centeredAdjustment()
        if (!variant) return next
        if (variant.focalPoint) { next.focalX = variant.focalPoint.x; next.focalY = variant.focalPoint.y }
        const crop = variant.crop as { x?: number; y?: number; width?: number; height?: number } | undefined
        if (crop && typeof crop.x === 'number' && typeof crop.y === 'number' && typeof crop.width === 'number' && typeof crop.height === 'number') {
          next.mode = 'manual'
          const decoded = await createImageBitmap(file)
          const rendition = profile.variants.find(item => item.type === variant.type && item.width === variant.targetWidth)
          const ratio = rendition?.height ? rendition.width / rendition.height : decoded.width / decoded.height
          next.x = crop.x + crop.width / 2; next.y = crop.y + crop.height / 2
          next.zoom = clamp(Math.min(1, ratio * decoded.height / decoded.width) / crop.width, 1, 4)
          decoded.close()
        }
        return next
      }
      const desktop = await adjustment(desktopVariant, source)
      const mobileAdjustment = await adjustment(mobileVariant, mobileOriginal ?? source)
      if (!controller.signal.aborted) { setDesktopSettings(desktop); setMobileSettings(mobileAdjustment); setMobile(mobileOriginal); setMobileSourceId(mobileId ?? null) }
    })().catch(() => { if (!controller.signal.aborted) setError(t('cmsAdvancedLoadFailed')) })
      .finally(() => { if (!controller.signal.aborted) setBusy(false) })
    return () => controller.abort()
  }, [source, initialVariantId, media.id, profile.id])
  const library = useQuery({ queryKey: ['cms-mobile-sources', session?.userId, search, page],
    queryFn: ({ signal }) => cmsApi.mediaList({ search, page, pageSize: 12 }, signal), enabled: libraryOpen, retry: false })
  const settings = device === 'mobile' ? mobileSettings : desktopSettings
  const target = profile.variants.find(item => item.type === device && item.crop && item.height)
    ?? (device === 'desktop' ? profile.variants.find(item => item.type === 'tablet' && item.crop && item.height) : undefined)
  const automaticCrop = settings.mode === 'automatic' || !target
  const region = target?.height && dimensions.width && dimensions.height ? cropRegion(dimensions.width, dimensions.height, target.width / target.height,
    automaticCrop ? { ...settings, x: settings.focalX, y: settings.focalY } : settings) : null
  const variants = result?.variants.filter(item => item.type === device) ?? []
  const variant = variants[Math.min(previewIndex, variants.length - 1)]
  function update(change: Partial<ImageAdjustment>) {
    const setter = device === 'mobile' ? setMobileSettings : setDesktopSettings
    setter(previous => ({ ...previous, ...change })); setResult(null)
  }
  function position(event: React.PointerEvent<HTMLDivElement>) {
    if (busy || !source || !target || !region) return
    if (event.type === 'pointerdown') {
      if (event.button !== 0 || !event.isPrimary) return
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, region }
    }
    if (!drag.current || drag.current.id !== event.pointerId) return
    const box = stage.current!.getBoundingClientRect()
    const x = clamp((event.clientX - box.left) / box.width), y = clamp((event.clientY - box.top) / box.height)
    update(automaticCrop ? { focalX: x, focalY: y } : panCrop(drag.current.region,
      (event.clientX - drag.current.x) / box.width, (event.clientY - drag.current.y) / box.height))
  }
  async function selectMobile(file: File) {
    if (!canUpload || busy) return
    try {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > limits.maxBytes) throw new Error('invalid')
      const decoded = await createImageBitmap(file)
      const valid = decoded.width * decoded.height <= limits.maxPixels && Math.max(decoded.width, decoded.height) <= limits.maxDimension
      decoded.close(); if (!valid) throw new Error('invalid')
      setMobile(file); setMobileSourceId(null); setMobileSettings(centeredAdjustment()); setResult(null); setLibraryOpen(false); setError(null)
    } catch { setError(t('cmsAdvancedMobileInvalid')) }
  }
  async function generate() {
    if (!source || !canGenerate || !session?.csrfToken || busy) return
    setBusy(true); setError(null)
    try {
      const desktopImage = await createImageBitmap(source), mobileImage = await createImageBitmap(mobile ?? source)
      const forDevice = (kind: string, image: ImageBitmap, adjustment: ImageAdjustment) => {
        if (adjustment.mode === 'automatic') return null
        const rendition = profile.variants.find(item => item.type === kind && item.crop && item.height)
          ?? (kind === 'desktop' ? profile.variants.find(item => item.type === 'tablet' && item.crop && item.height) : undefined)
        return rendition?.height ? cropRegion(image.width, image.height, rendition.width / rendition.height, adjustment) : null
      }
      const options: CmsImageSettings = { focalX: desktopSettings.focalX, focalY: desktopSettings.focalY,
        crop: forDevice('desktop', desktopImage, desktopSettings), mobileFocalX: mobileSettings.focalX, mobileFocalY: mobileSettings.focalY,
        mobileCrop: forDevice('mobile', mobileImage, mobileSettings), mobileSourceMediaId: mobile ? mobileSourceId : null }
      desktopImage.close(); mobileImage.close()
      let generated: CmsMediaUploadResult
      if (resultSource && (!mobile || mobileSourceId)) generated = await cmsApi.regenerateMedia(resultSource.id, profile.id, options, session.csrfToken)
      else {
        if (!canUpload) throw new Error('upload permission')
        generated = await cmsApi.uploadMedia(source, profile.categories[0]!, profile.id, session.csrfToken, options, mobile ?? undefined)
      }
      setResultSource(generated.media); setResult(generated); setPreviewIndex(0); setCompare(false)
      if (mobile && !mobileSourceId) {
        const details = await cmsApi.mediaDetail(generated.media.id, AbortSignal.timeout(15_000))
        setMobileSourceId(details.variants.find(item => item.id === generated.variants[0]?.id)?.mobileSourceMediaId ?? null)
      }
      void queries.invalidateQueries({ queryKey: ['cms-media'] })
    } catch (cause) { setError(cause instanceof DashboardApiError && cause.status === 403 ? t('accessDenied') : t('cmsAdvancedProcessingFailed')) }
    finally { setBusy(false) }
  }
  return <Dialog title={t('cmsAdvancedTitle')} className="cms-advanced-dialog" onClose={() => { if (!busy) onClose() }}>
    <div className="cms-advanced-layout" dir={i18n.dir()}>
      <div className="cms-advanced-body">
        <p>{t('cmsAdvancedInstructions')}</p>
        <div className="cms-advanced-toolbar">{['desktop', ...(profile.variants.some(item => item.type === 'tablet') ? ['tablet'] : []), ...(profile.variants.some(item => item.type === 'mobile') ? ['mobile'] : [])].map(kind =>
          <Button key={kind} disabled={busy} aria-pressed={device === kind} onClick={() => { setDevice(kind); setPreviewIndex(0) }}>{t(kind === 'mobile' ? 'cmsAdvancedMobile' : kind === 'tablet' ? 'cmsAdvancedTablet' : 'cmsAdvancedDesktop')}</Button>)}</div>
        <fieldset disabled={busy || !source}><legend>{t('cmsAdvancedAdjustments')}</legend>
          <div className="cms-advanced-toolbar">{target && <><Button aria-pressed={automaticCrop} onClick={() => update({ mode: 'automatic' })}>{t('cmsAdvancedAutomaticMode')}</Button>
            <Button aria-pressed={!automaticCrop} onClick={() => update({ mode: 'manual' })}>{t('cmsAdvancedManualMode')}</Button></>}
            <Button onClick={() => update(centeredAdjustment())}>{t('cmsAdvancedReset')}</Button></div>
          {target && <p>{t(automaticCrop ? 'cmsAdvancedAutomaticHelp' : 'cmsAdvancedManualHelp')}</p>}
          {originalUrl && <div ref={stage} className={`cms-advanced-stage${!automaticCrop ? ' is-manual' : ''}`} style={{ maxWidth: !automaticCrop && target?.height ? Math.min(680, 400 * target.width / target.height) : dimensions.height ? Math.min(680, 400 * dimensions.width / dimensions.height) : 680,
            aspectRatio: !automaticCrop && target?.height ? `${target.width} / ${target.height}` : undefined }}
            onPointerDown={position} onPointerMove={position} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }} onLostPointerCapture={() => { drag.current = null }}>
            <img src={originalUrl} alt={t('cmsAdvancedOriginal')} draggable={false} style={!automaticCrop && region ? { position: 'absolute', width: `${100 / region.width}%`, height: `${100 / region.height}%`, maxWidth: 'none', left: `${-region.x / region.width * 100}%`, top: `${-region.y / region.height * 100}%` } : undefined} onLoad={event => setDimensions({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
            {region && automaticCrop && <span className="cms-advanced-crop" style={{ left: `${region.x * 100}%`, top: `${region.y * 100}%`, width: `${region.width * 100}%`, height: `${region.height * 100}%` }} />}
            {automaticCrop && target && <span className="cms-advanced-focal" style={{ left: `${settings.focalX * 100}%`, top: `${settings.focalY * 100}%` }} aria-hidden="true">+</span>}
          </div>}
          {!source && !error && <p role="status">{t('cmsMediaLoading')}</p>}
          <div className="cms-advanced-controls">{((!target ? [] : automaticCrop ? ['focalX', 'focalY'] : ['x', 'y', 'zoom']) as Exclude<keyof ImageAdjustment, 'mode'>[]).map(key =>
            <label key={key}><span>{t(key === 'focalX' ? 'cmsAdvancedFocalX' : key === 'focalY' ? 'cmsAdvancedFocalY' : key === 'zoom' ? 'cmsAdvancedZoom' : key === 'x' ? 'cmsAdvancedPositionX' : 'cmsAdvancedPositionY')}</span>
              <input type="range" aria-label={t(key === 'focalX' ? 'cmsAdvancedFocalX' : key === 'focalY' ? 'cmsAdvancedFocalY' : key === 'zoom' ? 'cmsAdvancedZoom' : key === 'x' ? 'cmsAdvancedPositionX' : 'cmsAdvancedPositionY')} dir="ltr" min={key === 'zoom' ? 1 : 0} max={key === 'zoom' ? 4 : 1} step="0.01" value={settings[key]} onChange={event => update({ [key]: Number(event.currentTarget.value) })} />
              <span className="cms-advanced-value" aria-hidden="true">{settings[key].toFixed(2)}</span></label>)}</div>
          <p>{target ? `${target.width} × ${target.height} · ${t('cmsAdvancedNoUpscale')}` : t('cmsAdvancedNoCrop')}</p>
        </fieldset>
        {profile.variants.some(item => item.type === 'mobile') && <fieldset disabled={busy}><legend>{t('cmsAdvancedMobileOverride')}</legend>
          <p>{mobile?.name ?? t('cmsAdvancedAutomaticMobile')}</p>
          {canUpload && <><label>{t('cmsAdvancedMobileUpload')}<input type="file" accept="image/jpeg,image/png,image/webp" onChange={event => { const file = event.currentTarget.files?.[0]; if (file) void selectMobile(file) }} /></label>
            <Button onClick={() => setLibraryOpen(value => !value)}>{t('cmsAdvancedMobileLibrary')}</Button></>}
          {mobile && <Button onClick={() => { setMobile(null); setMobileSourceId(null); setMobileSettings(centeredAdjustment()); setResult(null) }}>{t('cmsAdvancedRemoveMobile')}</Button>}
          {libraryOpen && <><label>{t('cmsMediaSearch')}<input type="search" value={search} onChange={event => { setSearch(event.currentTarget.value); setPage(1) }} /></label>
            {library.isPending ? <p role="status">{t('cmsMediaLoading')}</p> : library.isError ? <p role="alert">{t('cmsMediaLoadError')}</p>
              : <><ul className="cms-advanced-library">{library.data.items.map(item => <li key={item.id}><Button onClick={() => {
                setBusy(true); void originalFile(item).then(file => { setBusy(false); return selectMobile(file) }).catch(() => { setBusy(false); setError(t('cmsAdvancedLoadFailed')) })
              }}>{item.originalFilename}</Button></li>)}</ul><div className="cms-advanced-toolbar"><Button disabled={page === 1} onClick={() => setPage(page - 1)}>{t('adminPrevious')}</Button><Button disabled={page * 12 >= library.data.total} onClick={() => setPage(page + 1)}>{t('adminNext')}</Button></div></> }</>}
        </fieldset>}
        {busy && <p role="status">{t('cmsMediaProcessing')}</p>}
        {error && <p role="alert">{error}</p>}
        {result && <section aria-label={t('cmsAdvancedGenerated')}><h3>{t('cmsAdvancedGenerated')}</h3>
          {result.warnings.map(warning => <p key={warning}>{t('cmsMediaWarning', { warning })}</p>)}
          <label><input type="checkbox" checked={compare} onChange={event => setCompare(event.currentTarget.checked)} />{t('cmsAdvancedCompareOriginal')}</label>
          {variants.length > 0 && <label>{t('cmsAdvancedResolution')}<select value={previewIndex} onChange={event => setPreviewIndex(Number(event.currentTarget.value))}>{variants.map((item, index) => <option key={item.variantId} value={index}>{item.width} × {item.height}</option>)}</select></label>}
          {compare ? originalUrl && <img className="cms-advanced-output" src={originalUrl} alt={t('cmsAdvancedOriginal')} /> : variant ? <><GeneratedPreview key={variant.id} src={cmsApi.mediaVariantPreviewUrl(result.media.id, variant.id)} />
            <p>{variant.width} × {variant.height} · {new Intl.NumberFormat(i18n.language).format(variant.byteSize)} B · {variant.mimeType}</p></> : <p>{t('cmsAdvancedNoVariant')}</p>}
        </section>}
      </div>
      <footer className="cms-media-dialog-actions"><Button disabled={busy} onClick={onClose}>{t('cancel')}</Button>
        <Button variant="primary" disabled={busy || !source || !canGenerate || (!resultSource && !canUpload)} onClick={() => void generate()}>{t('cmsAdvancedGenerate')}</Button>
        <Button variant="primary" disabled={busy || !result} onClick={() => { if (result) onConfirm(result) }}>{t('cmsMediaUseImage')}</Button></footer>
    </div>
  </Dialog>
}

function GeneratedPreview({ src }: { src: string }) {
  const { t } = useTranslation()
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [attempt, setAttempt] = useState(0)
  return <div>
    {state === 'loading' && <p role="status">{t('cmsMediaLoading')}</p>}
    {state === 'error' ? <><p role="alert">{t('cmsMediaNoPreview')}</p><Button onClick={() => { setState('loading'); setAttempt(attempt + 1) }}>{t('retry')}</Button></>
      : <img key={attempt} className="cms-advanced-output" src={src} alt={t('cmsAdvancedGenerated')} onLoad={() => setState('ready')} onError={() => setState('error')} />}
  </div>
}
