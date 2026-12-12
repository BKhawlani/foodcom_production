import { X } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from './controls'

type OverlayProps = {
  id?: string
  open: boolean
  onClose: () => void
  title: string
  closeLabel?: string
  children: ReactNode
  footer?: ReactNode
  size?: 'wide'
}

function Modal({ open, onClose, title, closeLabel, children, footer, id, size, drawer, onChange }: OverlayProps & {
  drawer?: boolean
  onChange?: () => void
}) {
  const { t } = useTranslation()
  const titleId = useId()
  const ref = useRef<HTMLDialogElement>(null)
  const backdropPress = useRef(false)

  useLayoutEffect(() => {
    const dialog = ref.current
    if (open && dialog && !dialog.open) dialog.showModal()
    if (!open && dialog?.open) dialog.close()
  }, [open])

  return (
    <dialog ref={ref} id={id} className={drawer ? 'modal drawer' : 'modal'}
      data-size={size}
      aria-labelledby={titleId}
      onChange={onChange}
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onPointerDown={(event) => { backdropPress.current = event.target === event.currentTarget }}
      onClick={(event) => {
        if (backdropPress.current && event.target === event.currentTarget) onClose()
        backdropPress.current = false
      }}>
      <div className="modal-frame">
        <div className="modal-header">
          <h2 id={titleId}>{title}</h2>
          <Button iconOnly variant="ghost" aria-label={closeLabel ?? t('close')} onClick={onClose}><X aria-hidden="true" /></Button>
        </div>
        <div className="modal-content">{children}</div>
        {footer && <div className="modal-footer">{footer}</div>}
      </div>
    </dialog>
  )
}

export function Dialog({ protectChanges, showCancel, onClose, footer, ...props }: OverlayProps & {
  protectChanges?: boolean
  showCancel?: boolean
}) {
  const { t } = useTranslation()
  const changed = useRef(false)
  const [discard, setDiscard] = useState(false)
  useLayoutEffect(() => {
    if (!props.open) {
      changed.current = false
      setDiscard(false)
    }
  }, [props.open])

  function requestClose() {
    if (protectChanges && changed.current) setDiscard(true)
    else onClose()
  }

  return <>
    <Modal {...props} onClose={requestClose} onChange={protectChanges ? () => { changed.current = true } : undefined}
      footer={showCancel ? <><Button onClick={requestClose}>{t('cancel')}</Button>{footer}</> : footer} />
    {discard && props.open && <Modal open title={t('adminDiscardChanges')} onClose={() => setDiscard(false)} footer={<>
      <Button onClick={() => setDiscard(false)}>{t('adminKeepEditing')}</Button>
      <Button variant="danger" onClick={() => {
        changed.current = false
        setDiscard(false)
        onClose()
      }}>{t('adminDiscardChanges')}</Button>
    </>}><p>{t('adminDiscardBody')}</p></Modal>}
  </>
}

export function Drawer(props: OverlayProps) {
  return <Modal {...props} drawer />
}

export function Tooltip({
  children, label, descriptive = false, position = 'top',
}: { children: ReactElement | ((descriptionId: string) => ReactElement); label: string; descriptive?: boolean; position?: 'top' | 'inline' }) {
  const id = useId()
  const [hovered, setHovered] = useState(false)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    if (!hovered) return
    function dismiss(event: KeyboardEvent) {
      if (event.key === 'Escape') setDismissed(true)
    }
    document.addEventListener('keydown', dismiss)
    return () => document.removeEventListener('keydown', dismiss)
  }, [hovered])

  return (
    <span className={`tooltip tooltip--${position}`} data-dismissed={dismissed || undefined}
      onPointerEnter={() => { setHovered(true); setDismissed(false) }}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setDismissed(false)}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setDismissed(true)
      }}>
      {typeof children === 'function' ? children(id) : children}
      <span className="tooltip-content" id={id} role={descriptive ? 'tooltip' : undefined}
        aria-hidden={descriptive ? undefined : true}>{label}</span>
    </span>
  )
}

type MenuEntry = { id: string; label: string; icon?: ReactNode; onSelect: () => void }

export function DropdownMenu({ label, trigger, items }: {
  label: string
  trigger: ReactNode
  items: readonly MenuEntry[]
}) {
  const [open, setOpen] = useState(false)
  const menuId = useId()
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const initialIndex = useRef(0)

  useLayoutEffect(() => {
    if (!open) return
    menu.current?.querySelectorAll<HTMLButtonElement>('button')[initialIndex.current]?.focus()

    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', dismissOutside)
    return () => document.removeEventListener('pointerdown', dismissOutside)
  }, [open])

  function closeAndFocus() {
    setOpen(false)
    button.current?.focus()
  }

  return (
    <div className="dropdown" ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}>
      <Button ref={button} variant="ghost" aria-label={label} aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => { initialIndex.current = 0; setOpen(!open) }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            initialIndex.current = event.key === 'ArrowDown' ? 0 : items.length - 1
            setOpen(true)
          }
        }}>{trigger}</Button>
      {open && (
        <div className="dropdown-menu" ref={menu} id={menuId} role="menu" aria-label={label}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation()
              closeAndFocus()
              return
            }
            const controls = Array.from(event.currentTarget.querySelectorAll('button'))
            const index = controls.indexOf(document.activeElement as HTMLButtonElement)
            const count = controls.length
            const next = {
              ArrowDown: (index + 1) % count, ArrowUp: (index + count - 1) % count,
              Home: 0, End: count - 1,
            }[event.key]
            if (typeof next === 'number') {
              event.preventDefault()
              controls[next]?.focus()
            }
          }}>
          {items.map((item) => (
            <button key={item.id} type="button" role="menuitem" tabIndex={-1}
              onClick={() => { closeAndFocus(); item.onSelect() }}>
              {item.icon}{item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
