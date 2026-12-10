import { ChevronLeft, ChevronRight, Download, Minus, Plus } from 'lucide-react'
import { AnnotationMode, GlobalWorkerOptions, TextLayer, getDocument } from 'pdfjs-dist'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { useEffect, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { DashboardApiError } from '../../data/http-dashboard'
import type { ResumeReader } from './candidate-profile'
import type { ProfileResume } from './profile-model'
import { formatNumber, normalizeLanguage } from '../../shared/i18n'
import { Button, buttonClass } from '../../shared/ui/controls'
import { EmptyState, ErrorState } from '../../shared/ui/feedback'
import './pdf-viewer.css'

GlobalWorkerOptions.workerSrc = workerUrl

type PdfState =
  | { kind: 'loading'; progress: number | null }
  | { kind: 'ready'; document: PDFDocumentProxy; url: string }
  | { kind: 'missing' }
  | { kind: 'error' }

type Fit = 'width' | 'page' | 'manual'
const minimumZoom = 0.25
const maximumZoom = 3

export default function PdfViewer({ resume, repository, canDownload = true }: { resume: ProfileResume; repository: ResumeReader; canDownload?: boolean }) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const [state, setState] = useState<PdfState>({ kind: 'loading', progress: null })
  const [attempt, setAttempt] = useState(0)
  const [number, setNumber] = useState(1)
  const [fit, setFit] = useState<Fit>('width')
  const [manualScale, setManualScale] = useState(1)
  const [page, setPage] = useState<PDFPageProxy | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const scrolling = useRef<HTMLDivElement>(null)
  const failedToDisplay = state.kind === 'error'

  useEffect(() => {
    if (failedToDisplay) return
    const controller = new AbortController()
    let loading: PDFDocumentLoadingTask | undefined
    let url: string | undefined
    async function open() {
      try {
        if ('getResumePreview' in repository) {
          const data = await repository.getResumePreview(resume.id, controller.signal)
          if (controller.signal.aborted) return
          loading = getDocument({ data, enableXfa: false })
        } else {
          const blob = await repository.getResumeContent(resume.id, controller.signal)
          if (controller.signal.aborted) return
          if (!blob) { setState({ kind: 'missing' }); return }
          const bytes = new Uint8Array(await blob.arrayBuffer())
          if (controller.signal.aborted) return
          loading = getDocument({ data: bytes, enableXfa: false })
          url = URL.createObjectURL(blob)
        }
        loading.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
          if (controller.signal.aborted || !total) return
          setState((current) => current.kind === 'loading' ? { kind: 'loading', progress: Math.min(100, Math.round(loaded / total * 100)) } : current)
        }
        const document = await loading.promise
        if (controller.signal.aborted) return
        setState({ kind: 'ready', document, url: 'pdfDownloadUrl' in repository ? repository.pdfDownloadUrl(resume.id) : url! })
      } catch (error) {
        if (controller.signal.aborted) return
        const status = error instanceof DashboardApiError ? error.status : null
        setState({ kind: status === 404 ? 'missing' : 'error' })
      }
    }
    void open()
    return () => {
      controller.abort()
      void loading?.destroy().catch(() => {})
      if (url) URL.revokeObjectURL(url)
    }
  }, [attempt, failedToDisplay, repository, resume.id])

  useEffect(() => {
    if (state.kind !== 'ready') return
    let current = true
    void state.document.getPage(number).then((result) => {
      if (current) setPage(result)
    }).catch(() => {
      if (current) setState({ kind: 'error' })
    })
    return () => { current = false }
  }, [number, state])

  useEffect(() => {
    if (state.kind !== 'ready') return
    const element = scrolling.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      const width = Math.max(0, element.clientWidth - 24)
      const height = Math.max(0, element.clientHeight - 24)
      setSize((previous) => previous.width === width && previous.height === height ? previous : { width, height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [state.kind])

  function retry() {
    setState({ kind: 'loading', progress: null })
    setPage(null)
    setNumber(1)
    setAttempt((index) => index + 1)
  }

  if (state.kind === 'loading') {
    return <div className="pdf-message" role="status">
      <p>{t('pdfLoading')}{state.progress != null && <> <bdi>{t('percentValue', { number: formatNumber(state.progress, language) })}</bdi></>}</p>
      <progress max={100} value={state.progress ?? undefined} aria-label={t('pdfLoading')} />
    </div>
  }
  if (state.kind === 'missing') return <div className="pdf-message"><EmptyState title={t('pdfMissing')} description={t('pdfMissingBody')} /></div>
  if (state.kind === 'error') return <div className="pdf-message">
    <div role="alert"><ErrorState title={t('pdfError')} description={t('pdfErrorBody')} /></div>
    <Button onClick={retry}>{t('pdfRetry')}</Button>
  </div>

  const currentPage = page?.pageNumber === number ? page : null
  const viewport = currentPage?.getViewport({ scale: 1 })
  const widthScale = viewport && size.width ? size.width / viewport.width : 0
  const fitScale = fit === 'page' && viewport && size.height ? Math.min(widthScale, size.height / viewport.height) : widthScale
  const scale = fit === 'manual' ? manualScale : Math.min(2, fitScale)
  const pageLabel = t('pageCount', { current: formatNumber(number, language), total: formatNumber(state.document.numPages, language) })

  function goTo(next: number) {
    setNumber(next)
    setPage(null)
    scrolling.current?.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }

  function zoomBy(factor: number) {
    setManualScale(Math.max(minimumZoom, Math.min(maximumZoom, Number((scale * factor).toFixed(2)))))
    setFit('manual')
  }

  return (
    <div className="pdf-viewer">
      <div className="pdf-toolbar">
        <div className="pdf-tools">
          <Button iconOnly variant="ghost" aria-label={t('previousPage')} title={t('previousPage')} disabled={number <= 1} onClick={() => goTo(number - 1)}>
            <ChevronLeft className="directional" aria-hidden="true" />
          </Button>
          <span role="status" className="pdf-page-count">{pageLabel}</span>
          <Button iconOnly variant="ghost" aria-label={t('nextPage')} title={t('nextPage')} disabled={number >= state.document.numPages} onClick={() => goTo(number + 1)}>
            <ChevronRight className="directional" aria-hidden="true" />
          </Button>
        </div>
        <div className="pdf-tools">
          <Button iconOnly variant="ghost" aria-label={t('pdfZoomOut')} title={t('pdfZoomOut')} disabled={!scale || scale <= minimumZoom} onClick={() => zoomBy(1 / 1.25)}><Minus aria-hidden="true" /></Button>
          <output className="pdf-zoom" aria-live="polite">{scale ? t('percentValue', { number: formatNumber(Math.round(scale * 100), language) }) : t('unavailable')}</output>
          <Button iconOnly variant="ghost" aria-label={t('pdfZoomIn')} title={t('pdfZoomIn')} disabled={!scale || scale >= maximumZoom} onClick={() => zoomBy(1.25)}><Plus aria-hidden="true" /></Button>
        </div>
        <div className="pdf-tools pdf-fit-tools">
          <Button variant="ghost" aria-pressed={fit === 'width'} onClick={() => setFit('width')}>{t('pdfFitWidth')}</Button>
          <Button variant="ghost" aria-pressed={fit === 'page'} onClick={() => setFit('page')}>{t('pdfFitPage')}</Button>
          {canDownload && <a className={buttonClass('ghost', true)} href={state.url} download={'pdfDownloadUrl' in repository ? undefined : resume.fileName ?? undefined} aria-label={t('pdfDownload')} title={t('pdfDownload')}><Download aria-hidden="true" /></a>}
        </div>
      </div>
      <div className="pdf-scroll" dir="ltr" ref={scrolling} tabIndex={0} role="region" aria-label={t('originalResume')}>
        {currentPage && scale > 0 ?
          <PdfPage page={currentPage} scale={scale} label={pageLabel} language={resume.language}
            onError={() => setState({ kind: 'error' })} /> :
          <p className="pdf-page-message" role="status" dir="auto">{t('pdfRendering')}</p>}
      </div>
    </div>
  )
}

function PdfPage({ page, scale, label, language, onError }: {
  page: PDFPageProxy; scale: number; label: string; language: ProfileResume['language']; onError: () => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)
  const failed = useRef(onError)
  useEffect(() => { failed.current = onError }, [onError])

  useEffect(() => {
    const canvas = canvasRef.current
    const container = textRef.current
    if (!canvas || !container) return
    setReady(false)
    const viewport = page.getViewport({ scale })
    const density = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(6_000_000 / (viewport.width * viewport.height)))
    canvas.width = Math.ceil(viewport.width * density)
    canvas.height = Math.ceil(viewport.height * density)
    const task = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE,
      transform: [density, 0, 0, density, 0, 0] })
    const textLayer = new TextLayer({ container, viewport, textContentSource: page.streamTextContent() })
    let current = true
    void task.promise.then(() => {
      if (current) setReady(true)
    }).catch(() => {
      if (current) failed.current()
    })
    void textLayer.render().catch(() => {})
    return () => {
      current = false
      task.cancel()
      textLayer.cancel()
      container.replaceChildren()
      canvas.width = 0
      canvas.height = 0
    }
  }, [page, scale])

  const { width, height, userUnit } = page.getViewport({ scale })
  const style = { width, height, '--scale-factor': scale, '--total-scale-factor': scale * userUnit } as CSSProperties
  return (
    <div className="pdf-paper" data-rendered={ready} style={style} role="group" aria-label={label}>
      <canvas ref={canvasRef} aria-hidden="true" />
      <div ref={textRef} className="textLayer" lang={language ?? undefined} />
    </div>
  )
}
