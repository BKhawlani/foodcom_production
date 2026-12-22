import { describe, expect, it } from 'vitest'
import { canonicalImage } from './cms-media'
import type { CmsMediaVariant } from '../../data/cms-api'

const variant = (id: string, type: string, width: number, profile = 'home-hero-slide-01'): CmsMediaVariant => ({
  id, variantId: `link-${id}`, type, profile, profileVersion: 2, src: `cms-media/${id}.webp`, mimeType: 'image/webp',
  targetWidth: width, width, height: 500, byteSize: 1000, sha256: 'a'.repeat(64),
})

describe('immutable CMS image selection', () => {
  it('builds exact desktop and mobile variant references for the selected versioned profile', () => {
    const image = canonicalImage([
      variant('desktop-small', 'desktop', 800), variant('desktop-large', 'desktop', 1600),
      variant('tablet', 'tablet', 1000), variant('mobile', 'mobile', 560), variant('wrong-profile', 'desktop', 1900, 'services'),
    ], 'home-hero-slide-01', { alt: { values: { ar: 'صورة', en: 'Hero image' } }, decorative: true, object_position: '40% 20%' })

    expect(image).toMatchObject({
      desktop: { media_id: 'desktop-large', width: 1600, srcset: [
        { media_id: 'desktop-small', width: 800 }, { media_id: 'tablet', width: 1000 }, { media_id: 'desktop-large', width: 1600 },
      ] },
      mobile: { media_id: 'mobile', srcset: [{ media_id: 'mobile', width: 560 }] },
      alt: { values: { ar: 'صورة', en: 'Hero image' } }, decorative: true, object_position: '40% 20%',
    })
    expect(image?.desktop?.src).toBe('cms-media/desktop-large.webp')
    expect(image?.desktop?.srcset.some(item => item.media_id === 'wrong-profile')).toBe(false)
  })

  it('does not create an assignable reference if no exact-profile responsive assets exist', () => {
    expect(canonicalImage([variant('unrelated', 'desktop', 700, 'another-profile')], 'home-hero-slide-01')).toBeNull()
  })
})
