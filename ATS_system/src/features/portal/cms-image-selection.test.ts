import { expect, it } from 'vitest'
import { canonicalImage } from './cms-media'
import type { CmsMediaVariant } from '../../data/cms-api'

it('keeps exact variant sets separate and preserves alt text and presentation settings', () => {
  const variant = (id: string, type: string, variantSetId: string): CmsMediaVariant => ({
    id, variantId: id, type, variantSetId, profile: 'services', profileVersion: 1,
    src: `/images/${id}.webp`, mimeType: 'image/webp', targetWidth: 720, width: 720, height: 480,
    byteSize: 1234, sha256: 'a'.repeat(64),
  })
  const current = { desktop: { media_id: 'old', src: '/images/old.webp', width: 720, height: 480,
    position: 'center 40%', sizes: '50vw', srcset: [] }, alt: { values: { ar: 'وصف', en: 'Description' } } }
  const selected = canonicalImage([variant('desktop-new', 'desktop', 'set-new'), variant('mobile-old', 'mobile', 'set-old'),
    variant('mobile-new', 'mobile', 'set-new')], 'services', current)
  expect(selected?.desktop).toMatchObject({ media_id: 'desktop-new', position: 'center 40%', sizes: '50vw' })
  expect(selected?.mobile?.media_id).toBe('mobile-new')
  expect(selected?.alt).toEqual(current.alt)
})
