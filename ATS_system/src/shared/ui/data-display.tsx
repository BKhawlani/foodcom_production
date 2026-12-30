import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useId, useState } from 'react'
import type { ComponentProps, ReactNode, Ref, UIEventHandler } from 'react'
import { useTranslation } from 'react-i18next'
import { formatNumber, normalizeLanguage } from '../i18n'
import { Button } from './controls'

export function DataTable({ caption, children, scrollRef, onScrollRegion, className, ...props }: ComponentProps<'table'> & {
  caption: string
  scrollRef?: Ref<HTMLDivElement>
  onScrollRegion?: UIEventHandler<HTMLDivElement>
}) {
  return (
    <div className="table-scroll" ref={scrollRef} onScroll={onScrollRegion} tabIndex={0} role="region" aria-label={caption}>
      <table {...props} className={className ? `data-table ${className}` : 'data-table'}>
        <caption className="sr-only">{caption}</caption>
        {children}
      </table>
    </div>
  )
}

export function TableHeader(props: ComponentProps<'thead'>) {
  return <thead {...props} />
}

export function TableBody(props: ComponentProps<'tbody'>) {
  return <tbody {...props} />
}

export function TableRow(props: ComponentProps<'tr'>) {
  return <tr {...props} />
}

export function TableHeading(props: ComponentProps<'th'>) {
  return <th scope="col" {...props} />
}

export function TableCell(props: ComponentProps<'td'>) {
  return <td {...props} />
}

export function Pagination({ page, pageCount, onPageChange }: {
  page: number
  pageCount: number
  onPageChange: (page: number) => void
}) {
  const { t, i18n } = useTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage)
  const total = Math.max(1, pageCount)
  return (
    <nav className="pagination" aria-label={t('pagination')}>
      <span role="status">{t('pageCount', { current: formatNumber(page, language), total: formatNumber(total, language) })}</span>
      <div className="pagination-actions">
        <Button iconOnly aria-label={t('previousPage')} disabled={page <= 1} onClick={() => onPageChange(page - 1)}>
          <ChevronLeft className="directional" aria-hidden="true" />
        </Button>
        <Button iconOnly aria-label={t('nextPage')} disabled={page >= total} onClick={() => onPageChange(page + 1)}>
          <ChevronRight className="directional" aria-hidden="true" />
        </Button>
      </div>
    </nav>
  )
}

type Tab = { id: string; label: string; content: ReactNode }

export function Tabs({ label, tabs, mountActiveOnly = false }: { label: string; tabs: readonly [Tab, ...Tab[]]; mountActiveOnly?: boolean }) {
  const id = useId()
  const [selected, setSelected] = useState(tabs[0].id)
  const active = tabs.some((tab) => tab.id === selected) ? selected : tabs[0].id

  function activate(tab: Tab) {
    setSelected(tab.id)
  }

  return (
    <div className="tabs">
      <div className="tablist" role="tablist" aria-label={label}
        onKeyDown={(event) => {
          const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
          const index = tabs.findIndex((tab) => event.target instanceof HTMLElement && event.target.id === `${id}-${tab.id}`)
          const step = rtl ? -1 : 1
          const next = {
            ArrowLeft: (index - step + tabs.length) % tabs.length,
            ArrowRight: (index + step + tabs.length) % tabs.length,
            Home: 0,
            End: tabs.length - 1,
          }[event.key]
          const tab = typeof next === 'number' ? tabs[next] : undefined
          if (tab) {
            event.preventDefault()
            activate(tab)
            document.getElementById(`${id}-${tab.id}`)?.focus()
          }
        }}>
        {tabs.map((tab) => (
          <button key={tab.id} id={`${id}-${tab.id}`} type="button" role="tab"
            aria-controls={`${id}-panel-${tab.id}`} aria-selected={active === tab.id}
            tabIndex={active === tab.id ? 0 : -1} onClick={() => activate(tab)}>{tab.label}</button>
        ))}
      </div>
      {tabs.map((tab) => (
        <div key={tab.id} id={`${id}-panel-${tab.id}`} role="tabpanel" tabIndex={0}
          aria-labelledby={`${id}-${tab.id}`} hidden={active !== tab.id}>
          {(!mountActiveOnly || active === tab.id) && tab.content}
        </div>
      ))}
    </div>
  )
}
