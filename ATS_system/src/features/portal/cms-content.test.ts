import { createInstance } from 'i18next'
import { createElement } from 'react'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { beforeAll, describe, expect, it } from 'vitest'
import { ar, en } from '../../shared/i18n/messages'
import { CmsContentTree, CmsOverviewView, CmsSectionGroupView } from './content'
import { cmsGroups, cmsPermissionForPath, cmsSectionDefinitions, cmsSectionForId } from './cms-content'
import type { CmsStatus } from '../../data/cms-api'

const localization = createInstance()

beforeAll(async () => {
  await localization.init({
    lng: 'en', fallbackLng: 'ar', initAsync: false,
    resources: { en: { translation: en }, ar: { translation: ar } },
    interpolation: { escapeValue: false },
  })
})

function markup(view: ReactNode) {
  return renderToStaticMarkup(createElement(I18nextProvider, { i18n: localization },
    createElement(MemoryRouter, null, view)))
}

const status: CmsStatus = {
  contentKey: 'foodcom-site', schemaVersion: 1, lockVersion: 2,
  draft: { id: 'draft-2', revisionNumber: 2, source: 'edit', createdAt: '2026-12-16T08:00:00Z', createdBy: null, isDraft: true, isPublished: false },
  published: { id: 'published-1', revisionNumber: 1, source: 'initial', createdAt: '2026-12-15T08:00:00Z', createdBy: null, isDraft: false, isPublished: true },
}

describe('CMS navigation and overview', () => {
  it('defines all thirteen stable sections in the approved page groups and routes', () => {
    expect(cmsGroups.flatMap(group => group.sections.map(section => section.id))).toEqual([
      'home.hero', 'home.about', 'home.capabilities', 'home.services', 'home.why_choose_us', 'home.partners',
      'careers.hero', 'careers.editorial', 'contact.hero', 'contact.editorial', 'contact.information',
      'site.branding', 'footer.editorial',
    ])
    expect(cmsSectionDefinitions).toHaveLength(13)
    expect(cmsGroups.flatMap(group => group.sections).every(section => cmsSectionForId(section.id) === section)).toBe(true)
  })

  it('renders actual revision numbers and the content inventory without inventing media statistics', () => {
    const html = markup(createElement(CmsOverviewView, { status, current: false, canReadMedia: true, canReadRevisions: true }))
    expect(html).toContain('Revision 2')
    expect(html).toContain('Revision 1')
    expect(html).toContain('Unpublished changes')
    expect(html).toContain('Current website version')
    expect(html).toContain('Home')
    expect(html).toContain('Careers')
    expect(html).toContain('Contact')
    expect(html).toContain('Branding and footer')
    expect(html).toContain('/content/media')
    expect(html).toContain('/content/revisions')
    expect(html).not.toMatch(/\b(?:files|images|uploads)\s*\d+/i)
  })

  it('renders only permission-authorized utility navigation entries', () => {
    const html = markup(createElement(CmsOverviewView, { status, current: false, canReadMedia: false, canReadRevisions: false }))
    expect(html).not.toContain('/content/media')
    expect(html).not.toContain('/content/revisions')
  })

  it('renders available sections as stable, keyboard-usable links for each page group', () => {
    const html = markup(createElement(CmsSectionGroupView, { groupId: 'home', availableSectionIds: ['home.hero', 'home.about', 'home.services'] }))
    expect(html).toContain('aria-label="Home sections"')
    expect(html).toContain('href="/content/home/hero"')
    expect(html).toContain('href="/content/home/about"')
    expect(html).toContain('href="/content/home/services"')
    expect(html).not.toContain('/content/home/partners')
  })

  it('maps overview, media, and revision routes to the relevant CMS permissions', () => {
    expect(cmsPermissionForPath('/content')).toBe('cms.content.read')
    expect(cmsPermissionForPath('/content/home/hero')).toBe('cms.content.read')
    expect(cmsPermissionForPath('/content/media')).toBe('cms.media.read')
    expect(cmsPermissionForPath('/content/revisions')).toBe('cms.revisions.read')
  })

  it('renders website translations with language and direction metadata for RTL and LTR', () => {
    const html = markup(createElement(CmsContentTree, { value: {
      heading: { values: { ar: 'الرئيسية', en: 'Home', tr: 'Ana Sayfa', id: 'Beranda' } },
    } }))
    expect(html).toContain('lang="ar" dir="rtl"')
    expect(html).toContain('lang="en" dir="ltr"')
    expect(html).toContain('lang="tr" dir="ltr"')
    expect(html).toContain('lang="id" dir="ltr"')
    expect(html).toContain('Ana Sayfa')
  })
})
