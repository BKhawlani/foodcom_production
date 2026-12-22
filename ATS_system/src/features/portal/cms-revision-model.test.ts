import { expect, it } from 'vitest'
import { compareRevisionFields, revisionFields } from './cms-revision-model'

it('compares four locale values, explicit translations, and Arabic fallback independently', () => {
  const before = { 'home.about': { heading: { values: { ar: 'عربي', en: 'English' } } } }
  const after = { 'home.about': { heading: { values: { ar: 'عربي جديد', en: 'English', tr: 'عربي' } } } }
  expect(revisionFields(before)).toHaveLength(4)
  const differences = compareRevisionFields(before, after)
  expect(differences.map(row => row.after?.locale)).toEqual(['ar', 'tr', 'id'])
  expect(differences.find(row => row.after?.locale === 'tr')).toMatchObject({ before: { inherited: true }, after: { inherited: false } })
})
it('matches stable collection IDs and reports ordering separately from field changes', () => {
  const a = { id: 'first', title: { values: { ar: 'أ' } } }, b = { id: 'second', title: { values: { ar: 'ب' } } }
  const changes = compareRevisionFields({ section: { items: [a, b] } }, { section: { items: [b, a] } })
  expect(changes).toHaveLength(1)
  expect(changes[0]?.after?.kind).toBe('order')
})
it('keeps exact immutable image and responsive references and detects shared fields', () => {
  const image = { media_id: 'old', src: '/images/old.webp', width: 720, height: 480, srcset: [] }
  const changes = compareRevisionFields({ 'home.services': { image: { desktop: image }, enabled: true } },
    { 'home.services': { image: { desktop: { ...image, media_id: 'new', src: '/images/new.webp' } }, enabled: false } })
  expect(changes).toHaveLength(2)
  expect(changes[0]?.after).toMatchObject({ kind: 'image', value: { media_id: 'new' } })
  expect(changes[1]?.after).toMatchObject({ value: false })
  expect(compareRevisionFields({ x: { a: 1, b: 2 } }, { x: { b: 2, a: 1 } })).toEqual([])
})
it('handles hero translation fallback and removal without losing fields', () => {
  const before = { 'home.hero': { slides: [{ id: 'hero', translations: { ar: { heading: 'أ' }, en: { heading: 'English' } } }] } }
  const after = { 'home.hero': { slides: [{ id: 'hero', translations: { ar: { heading: 'أ' } } }] } }
  const changes = compareRevisionFields(before, after)
  expect(changes).toHaveLength(1)
  expect(changes[0]?.after).toMatchObject({ locale: 'en', value: 'أ', inherited: true })
})
