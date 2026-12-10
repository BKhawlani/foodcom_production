import { ChevronDown, LoaderCircle, Search, X } from 'lucide-react'
import { useId } from 'react'
import type { ComponentPropsWithRef, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'

export function buttonClass(variant: ButtonVariant, iconOnly = false) {
  return `button button--${variant}${iconOnly ? ' button--icon' : ''}`
}

type ButtonProps = ComponentPropsWithRef<'button'> & {
  variant?: ButtonVariant
  iconOnly?: boolean
  loading?: boolean
}

export function Button({
  variant = 'secondary', iconOnly = false, loading = false, type = 'button',
  className = '', children, disabled, ...props
}: ButtonProps) {
  return (
    <button
      {...props} type={type} className={`${buttonClass(variant, iconOnly)} ${className}`}
      disabled={disabled || loading} aria-busy={loading || undefined}
    >
      {loading && <LoaderCircle className="spinner" aria-hidden="true" />}
      {children}
    </button>
  )
}

type FieldProps = { label: string; error?: string; hint?: string }

function Field({ label, error, hint, id, children }: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {error ? <p id={`${id}-note`} className="field-error">{error}</p>
        : hint && <p id={`${id}-note`} className="field-hint">{hint}</p>}
    </div>
  )
}

export function Input({
  label, hint, error, trailing, id: suppliedId, className = '', 'aria-describedby': describedBy, ...props
}: FieldProps & ComponentPropsWithRef<'input'> & { trailing?: ReactNode }) {
  const generatedId = useId()
  const id = suppliedId ?? generatedId
  const control = (
    <input {...props} id={id} className={`control ${className}`} aria-invalid={error ? true : props['aria-invalid']}
      aria-describedby={[describedBy, (error || hint) && `${id}-note`].filter(Boolean).join(' ') || undefined} />
  )
  return (
    <Field label={label} id={id} hint={hint} error={error}>
      {trailing ? <div className="input-with-trailing">{control}<div className="input-trailing">{trailing}</div></div> : control}
    </Field>
  )
}

type SearchProps = FieldProps & Omit<ComponentPropsWithRef<'input'>, 'value' | 'type' | 'onChange' | 'ref'> & {
  value: string
  onValueChange: (value: string) => void
}

export function SearchInput({
  id: suppliedId, label, hint, error, value, onValueChange, className = '',
  'aria-describedby': describedBy, ...props
}: SearchProps) {
  const { t } = useTranslation()
  const generatedId = useId()
  const id = suppliedId ?? generatedId
  return (
    <Field label={label} id={id} hint={hint} error={error}>
      <div className="search-field">
        <Search className="search-icon" aria-hidden="true" />
        <input {...props} id={id} type="search" className={`control ${className}`} value={value}
          aria-invalid={error ? true : props['aria-invalid']}
          aria-describedby={[describedBy, (error || hint) && `${id}-note`].filter(Boolean).join(' ') || undefined}
          onChange={(event) => onValueChange(event.currentTarget.value)} />
        {value && !props.disabled && !props.readOnly && (
          <Button variant="ghost" iconOnly className="search-clear" aria-label={t('clearSearch')}
            onClick={(event) => {
              event.currentTarget.parentElement?.querySelector('input')?.focus()
              onValueChange('')
            }}>
            <X aria-hidden="true" />
          </Button>
        )}
      </div>
    </Field>
  )
}

export function Select({
  label, hint, error, id: suppliedId, className = '', children, 'aria-describedby': describedBy, ...props
}: FieldProps & ComponentPropsWithRef<'select'>) {
  const generatedId = useId()
  const id = suppliedId ?? generatedId
  return (
    <Field label={label} id={id} hint={hint} error={error}>
      <div className="select-field">
        <select {...props} id={id} className={`control ${className}`} aria-invalid={error ? true : props['aria-invalid']}
          aria-describedby={[describedBy, (error || hint) && `${id}-note`].filter(Boolean).join(' ') || undefined}>
          {children}
        </select>
        <ChevronDown aria-hidden="true" />
      </div>
    </Field>
  )
}

type ChoiceProps = Omit<ComponentPropsWithRef<'input'>, 'type' | 'children'> & { label: ReactNode }

function Choice({ label, type, ...props }: ChoiceProps & { type: 'checkbox' | 'radio' }) {
  return (
    <label className="choice">
      <input {...props} type={type} />
      <span>{label}</span>
    </label>
  )
}

export function Checkbox(props: ChoiceProps) {
  return <Choice {...props} type="checkbox" />
}

export function Radio(props: ChoiceProps) {
  return <Choice {...props} type="radio" />
}
