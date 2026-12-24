import { describe, expect, it } from 'vitest'
import { editorSchema, CMS_SECTION_EDITORS } from './cms-editor-schema'
import { fieldPath, makeLocalePatch, readField, readPath, setField, validateField } from './cms-editor-model'
import { cmsLocales } from './cms-content'

describe('schema-driven CMS editors', () => {
  it('defines an editor for each of the thirteen stable CMS sections', () => {
    expect(Object.keys(CMS_SECTION_EDITORS)).toHaveLength(13)
    expect(editorSchema('home.hero')?.collections[0]?.id).toBe('slides')
    expect(editorSchema('careers.editorial')?.collections[0]?.id).toBe('workplace_paragraphs')
    expect(editorSchema('careers.editorial')?.fields.map(field => field.id)).toEqual(expect.arrayContaining([
      'portal_hero_cta_label', 'portal_cta_heading', 'portal_cta_description', 'portal_cta_button_label',
    ]))
    expect(editorSchema('contact.information')?.fields.map(field => field.id)).toContain('map_link')
  })

  it('exposes localized alternative text for every image collection', () => {
    for (const schema of Object.values(CMS_SECTION_EDITORS)) {
      for (const collection of schema.collections.filter(item => item.imagePath)) {
        expect(collection.fields.some(field => field.mode === 'localized-values'
          && JSON.stringify(field.path) === JSON.stringify([...collection.imagePath!, 'alt']))).toBe(true)
      }
    }
  })

  it('supports all four independent locales and preserves Arabic fallback without creating an explicit value', () => {
    expect(cmsLocales).toEqual(['ar', 'en', 'tr', 'id'])
    const field = editorSchema('home.about')!.fields.find(item => item.id === 'heading')!
    const value = { heading: { values: { ar: 'الرئيسية', en: 'Home' } } }
    expect(readField(value, field, 'tr')).toEqual({ value: 'الرئيسية', inherited: true })
    setField(value, field, 'tr', 'Ana Sayfa')
    expect(readPath(value, fieldPath(field, 'ar'))).toBe('الرئيسية')
    expect(readPath(value, fieldPath(field, 'en'))).toBe('Home')
    expect(readPath(value, fieldPath(field, 'tr'))).toBe('Ana Sayfa')
  })

  it('edits localized slide copy by stable ID while keeping other locales and shared slide values intact', () => {
    const schema = editorSchema('home.hero')!
    const slide = { id: 'slide-a', enabled: true, surface: 'dark', translations: { ar: { heading: 'عنوان' }, en: { heading: 'Heading' } }, image: { desktop: { src: '/hero.webp' } } }
    const content = { slides: [slide] }
    const field = schema.collections[0]!.fields.find(item => item.id === 'heading')!
    const fullPath = ['slides', { id: slide.id }, ...field.path]
    const scoped = { ...field, path: fullPath }
    expect(setField(content, scoped, 'tr', 'Başlık')).toBe(true)
    expect(readPath(content, ['slides', { id: 'slide-a' }, 'translations', 'tr', 'heading'])).toBe('Başlık')
    expect(readPath(content, ['slides', { id: 'slide-a' }, 'translations', 'en', 'heading'])).toBe('Heading')
    expect(readPath(content, ['slides', { id: 'slide-a' }, 'enabled'])).toBe(true)
    expect(readPath(content, ['slides', { id: 'slide-a' }, 'image', 'desktop', 'src'])).toBe('/hero.webp')
    const patch = makeLocalePatch(content, [{ ...field, path: fullPath, id: 'heading:slide-a' }], 'tr', new Set(['heading:slide-a']))
    expect(patch).toEqual({ slides: [{ id: 'slide-a', translations: { heading: 'Başlık' } }] })
  })

  it('builds the backend locale PATCH shape for LocalizedText fields', () => {
    const field = editorSchema('home.about')!.fields.find(item => item.id === 'heading')!
    const content = { heading: { values: { ar: 'عنوان', en: 'Home', tr: 'Ana Sayfa' } } }
    expect(makeLocalePatch(content, [field], 'tr', new Set([field.id]))).toEqual({ heading: 'Ana Sayfa' })
  })

  it('keeps shared fields separate from locale-aware copy and validates schema constraints', () => {
    const fields = editorSchema('contact.information')!.fields
    const phone = fields.find(field => field.id === 'phone')!
    const email = fields.find(field => field.id === 'email')!
    const link = fields.find(field => field.id === 'map_link')!
    expect(phone.mode).toBe('shared')
    expect(validateField(phone, '+967123456789')).toBeUndefined()
    expect(validateField(phone, '123')).toBe('phone')
    expect(validateField(email, 'bad')).toBe('email')
    expect(validateField(link, 'http://example.com')).toBe('url')
    expect(validateField(link, 'https://maps.example.com')).toBeUndefined()
  })

  it('updates shared contact fields once without disturbing localized contact values', () => {
    const fields = editorSchema('contact.information')!.fields
    const email = fields.find(field => field.id === 'email')!
    const content = { email: 'hello@example.com', address: { values: { ar: 'عنوان', en: 'Address' } }, phone: '+967123456789' }
    expect(setField(content, email, 'tr', 'team@example.com')).toBe(true)
    expect(content).toEqual({ email: 'team@example.com', address: { values: { ar: 'عنوان', en: 'Address' } }, phone: '+967123456789' })
  })

  it('marks the careers paragraph list as full-section-save only because it has no stable item IDs', () => {
    const paragraphs = editorSchema('careers.editorial')!.collections[0]!
    expect(paragraphs.idKey).toBeUndefined()
    expect(paragraphs.fields[0]?.patchUnsupported).toBe(true)
  })
})
