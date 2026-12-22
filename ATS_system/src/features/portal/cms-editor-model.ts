import type { CmsFieldSpec } from './cms-editor-schema'
import type { CmsLocale } from './cms-content'

export function cloneContent<T>(value: T): T { return structuredClone(value) }

export function readPath(root: unknown, path: readonly (string | number | { id: string })[]): unknown {
  return path.reduce<unknown>((value, token) => {
    if (typeof token === 'object') return Array.isArray(value) ? value.find(item => isRecord(item) && item.id === token.id) : undefined
    if (typeof token === 'number') return Array.isArray(value) ? value[token] : undefined
    return isRecord(value) ? value[token] : undefined
  }, root)
}

export function writePath(root: unknown, path: readonly (string | number | { id: string })[], value: unknown): boolean {
  if (!path.length) return false
  let current = root
  for (const token of path.slice(0, -1)) {
    if (typeof token === 'object') {
      if (!Array.isArray(current)) return false
      current = current.find(item => isRecord(item) && item.id === token.id)
    } else if (typeof token === 'number') current = Array.isArray(current) ? current[token] : undefined
    else current = isRecord(current) ? current[token] : undefined
    if (!current) return false
  }
  const final = path.at(-1)!
  if (typeof final === 'object') {
    if (!Array.isArray(current)) return false
    const item = current.find(candidate => isRecord(candidate) && candidate.id === final.id)
    if (!isRecord(item)) return false
    item[typeof path.at(-2) === 'string' ? path.at(-2) as string : 'value'] = value
    return true
  }
  if (typeof final === 'number') { if (!Array.isArray(current)) return false; current[final] = value; return true }
  if (!isRecord(current)) return false
  current[final] = value
  return true
}

export function fieldPath(field: CmsFieldSpec, locale?: CmsLocale): (string | number | { id: string })[] {
  if (field.mode === 'shared') return field.path
  if (field.mode === 'localized-translations') return [...field.path.slice(0, -1), locale ?? 'ar', field.path.at(-1)!]
  return [...field.path, 'values', locale ?? 'ar']
}

export function readField(root: unknown, field: CmsFieldSpec, locale: CmsLocale): { value: unknown; inherited: boolean } {
  if (field.mode === 'shared') return { value: readPath(root, field.path), inherited: false }
  const path = fieldPath(field, locale)
  const own = readPath(root, path)
  if (typeof own === 'string' && own.trim()) return { value: own, inherited: false }
  const fallback = readPath(root, fieldPath(field, 'ar'))
  return { value: typeof fallback === 'string' ? fallback : '', inherited: locale !== 'ar' && typeof fallback === 'string' && Boolean(fallback) }
}

export function setField(root: unknown, field: CmsFieldSpec, locale: CmsLocale, value: unknown): boolean {
  if (field.mode === 'shared') return writePath(root, field.path, value)
  if (field.mode === 'localized-translations') {
    const object = readPath(root, field.path.slice(0, -1))
    if (!isRecord(object)) return false
    const translations = object
    if (!isRecord(translations[locale])) translations[locale] = isRecord(translations.ar) ? { ...translations.ar } : {}
    const target = translations[locale] as Record<string, unknown>
    target[field.path.at(-1)! as string] = value
    return true
  }
  const object = readPath(root, field.path)
  if (!isRecord(object)) return false
  if (!isRecord(object.values)) object.values = {}
  ;(object.values as Record<string, unknown>)[locale] = value
  return true
}

export function validateField(field: CmsFieldSpec, value: unknown): string | undefined {
  if (field.input === 'checkbox') return undefined
  const text = value === null || value === undefined ? '' : String(value)
  if (field.required && !text.trim()) return 'required'
  if (field.maxLength && text.length > field.maxLength) return 'maxLength'
  if (!text.trim()) return undefined
  if (field.input === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return 'email'
  if (field.input === 'tel' && !/^\+[0-9]{7,15}$/.test(text)) return 'phone'
  if (field.input === 'url' && !/^https:\/\//i.test(text)) return 'url'
  if ((field.input === 'number' || field.input === 'numberOrText') && field.input === 'number') {
    const number = Number(text)
    if (!Number.isInteger(number) || (field.min !== undefined && number < field.min)) return 'number'
  }
  if (field.input === 'numberOrText' && /^-?\d+(?:\.\d+)?$/.test(text)) {
    const number = Number(text)
    if (!Number.isInteger(number) || (field.min !== undefined && number < field.min)) return 'number'
  }
  return undefined
}

export function makeLocalePatch(content: unknown, fields: readonly CmsFieldSpec[], locale: CmsLocale, dirty: ReadonlySet<string>): Record<string, unknown> {
  const patch: Record<string, unknown> = {}
  for (const field of fields) {
    if (!dirty.has(field.id) || field.mode === 'shared' || field.patchUnsupported) continue
    // The endpoint already identifies the locale. Hero translations use the
    // same field-only patch shape as values-based text, without a locale key.
    const tokens = field.path
    const valuePath = fieldPath(field, locale)
    if (!assignPatch(patch, tokens, readPath(content, valuePath))) return patch
  }
  return patch
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assignPatch(root: Record<string, unknown>, tokens: readonly (string | number | { id: string })[], value: unknown): boolean {
  let cursor: unknown = root
  for (let index = 0; index < tokens.length - 1; index++) {
    const token = tokens[index]
    const nextToken = tokens[index + 1]
    if (token === undefined) return false
    if (typeof token === 'object') {
      if (!Array.isArray(cursor)) return false
      let item = cursor.find(entry => isRecord(entry) && entry.id === token.id)
      if (!item) { item = { id: token.id }; cursor.push(item) }
      cursor = item
    } else if (typeof token === 'number') {
      if (!Array.isArray(cursor)) return false
      if (!cursor[token]) cursor[token] = typeof nextToken === 'object' ? [] : {}
      cursor = cursor[token]
    } else {
      if (!isRecord(cursor)) return false
      if (cursor[token] === undefined) cursor[token] = typeof nextToken === 'object' ? [] : {}
      cursor = cursor[token]
    }
  }
  const last = tokens.at(-1)
  if (last === undefined) return false
  if (typeof last === 'object') {
    if (!Array.isArray(cursor)) return false
    cursor.push({ id: last.id, value })
  } else if (typeof last === 'number') {
    if (!Array.isArray(cursor)) return false
    cursor[last] = value
  } else {
    if (!isRecord(cursor)) return false
    cursor[last] = value
  }
  return true
}
