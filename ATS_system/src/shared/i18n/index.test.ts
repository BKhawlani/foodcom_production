import { describe, expect, it } from 'vitest'
import { formatDate, formatNumber, normalizeLanguage } from './index'
import { ar, en } from './messages'

describe('localization', () => {
  it('falls back to Arabic for missing or unknown preferences', () => {
    expect(normalizeLanguage(null)).toBe('ar')
    expect(normalizeLanguage('xx')).toBe('ar')
    expect(normalizeLanguage('en')).toBe('en')
  })

  it('provides a nonempty translation with matching interpolations for each key', () => {
    expect(Object.keys(ar)).toEqual(Object.keys(en))
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect(ar[key].trim()).not.toBe('')
      expect(ar[key].match(/{{\w+}}/g)?.sort(), `interpolation placeholders for ${key}`).toEqual(en[key].match(/{{\w+}}/g)?.sort())
    }
  })

  it('formats numbers and dates according to language and the Aden time zone', () => {
    expect(formatNumber(1234, 'ar')).toBe('١٬٢٣٤')
    expect(formatNumber(1234, 'en')).toBe('1,234')
    expect(formatDate('2026-11-10T22:00:00Z', 'en')).toBe('11 Nov 2026')
    expect(formatDate('2026-11-10T22:00:00Z', 'ar')).toContain('١١')
  })
})
