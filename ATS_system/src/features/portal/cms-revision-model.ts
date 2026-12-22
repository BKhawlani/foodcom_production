import { cmsLocales, type CmsLocale } from './cms-content'

export type RevisionField = { section: string; path: string[]; locale?: CmsLocale; inherited?: boolean; value: unknown; raw?: unknown; kind: 'value' | 'image' | 'order' }
export type RevisionDifference = { key: string; before?: RevisionField; after?: RevisionField }
export const isRevisionRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)
export function stableValue(value: unknown): string {
  if (value === undefined) return 'undefined'
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`
  if (isRevisionRecord(value)) return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stableValue(value[key])}`).join(',')}}`
  return JSON.stringify(value)
}
export const revisionFieldKey = (field: RevisionField) => JSON.stringify([field.section, field.path, field.locale ?? null])

export function revisionFields(sections: Record<string, unknown>): RevisionField[] {
  const fields: RevisionField[] = []
  function walk(value: unknown, section: string, path: string[], locale?: CmsLocale, inherited?: boolean) {
    if (isRevisionRecord(value)) {
      if (typeof value.media_id === 'string' && typeof value.src === 'string') {
        fields.push({ section, path, locale, value, kind: 'image' }); return
      }
      if (isRevisionRecord(value.values) && typeof value.values.ar === 'string') {
        for (const selected of cmsLocales) {
          const raw = value.values[selected]
          const fallback = typeof raw !== 'string' || !raw.trim()
          fields.push({ section, path, locale: selected, inherited: fallback && selected !== 'ar', raw,
            value: fallback ? value.values.ar : raw, kind: 'value' })
        }
        return
      }
      for (const [key, child] of Object.entries(value)) {
        if (key === 'translations' && isRevisionRecord(child) && isRevisionRecord(child.ar)) {
          for (const selected of cmsLocales) walk(child[selected] ?? child.ar, section, path, selected, !child[selected])
        } else if (key !== 'id') walk(child, section, [...path, key], locale, inherited)
      }
    } else if (Array.isArray(value)) {
      const keyed = value.length > 0 && value.every(item => isRevisionRecord(item) && typeof item.id === 'string')
      fields.push({ section, path: [...path, '$order'], locale, value: keyed ? value.map(item => (item as Record<string, unknown>).id) : value.map((_, index) => index + 1), kind: 'order' })
      value.forEach((item, index) => walk(item, section, [...path, keyed ? `#${(item as Record<string, unknown>).id}` : `#${index + 1}`], locale, inherited))
    } else fields.push({ section, path, locale, inherited, value, kind: 'value' })
  }
  for (const [section, value] of Object.entries(sections)) walk(value, section, [])
  return fields
}

export function compareRevisionFields(before: Record<string, unknown>, after: Record<string, unknown>): RevisionDifference[] {
  const left = new Map(revisionFields(before).map(field => [revisionFieldKey(field), field]))
  const right = new Map(revisionFields(after).map(field => [revisionFieldKey(field), field]))
  return [...new Set([...left.keys(), ...right.keys()])].flatMap(key => {
    const previous = left.get(key), next = right.get(key)
    return stableValue(previous && { value: previous.value, raw: previous.raw, inherited: !!previous.inherited }) ===
      stableValue(next && { value: next.value, raw: next.raw, inherited: !!next.inherited }) ? [] : [{ key, before: previous, after: next }]
  })
}
