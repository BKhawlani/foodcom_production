import { Columns3 } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { formatNumber, normalizeLanguage } from '../../shared/i18n'
import { Button, Checkbox, Select } from '../../shared/ui/controls'
import { Dialog } from '../../shared/ui/overlays'
import {
  candidateColumns, columnDefinitions, defaultColumnPreferences, maximumWidth, minimumWidth, resizableColumns,
} from './candidate-columns'
import type { ColumnPreferences, ResizableColumn } from './candidate-columns'

export function CandidateColumnControl({ preferences, onChange }: {
  preferences: ColumnPreferences
  onChange: (preferences: ColumnPreferences) => void
}) {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  const [resize, setResize] = useState<ResizableColumn>('name')
  const sizeId = useId()
  const width = preferences.sizing[resize] ?? columnDefinitions[resize].size

  return (
    <>
      <Button aria-haspopup="dialog" onClick={() => setOpen(true)}><Columns3 aria-hidden="true" />{t('columns')}</Button>
      <Dialog title={t('columns')} open={open} onClose={() => setOpen(false)}>
        <div className="candidate-column-panel">
          <fieldset className="candidate-visibility">
            <legend>{t('visibleColumns')}</legend>
            {candidateColumns.map((id) => (
              <Checkbox key={id} label={t(columnDefinitions[id].label)} checked={preferences.visibility[id] !== false} disabled={id === 'name'}
                onChange={(event) => onChange({ ...preferences, visibility: { ...preferences.visibility, [id]: event.currentTarget.checked } })} />
            ))}
          </fieldset>
          <Select label={t('resizeColumn')} value={resize} onChange={(event) => {
            const column = resizableColumns.find((id) => id === event.currentTarget.value)
            if (column) setResize(column)
          }}>
            {resizableColumns.map((id) => <option value={id} key={id}>{t(columnDefinitions[id].label)}</option>)}
          </Select>
          <div className="candidate-width">
            <label htmlFor={sizeId}>{t('columnWidth')}</label>
            <output htmlFor={sizeId}>{t('columnWidthValue', { width: formatNumber(width, normalizeLanguage(i18n.resolvedLanguage)) })}</output>
            <input id={sizeId} type="range" min={minimumWidth} max={maximumWidth} value={width}
              onChange={(event) => onChange({ ...preferences, sizing: { ...preferences.sizing, [resize]: event.currentTarget.valueAsNumber } })} />
          </div>
          <Button className="candidate-columns-reset" onClick={() => onChange(defaultColumnPreferences())}>{t('resetColumns')}</Button>
        </div>
      </Dialog>
    </>
  )
}
