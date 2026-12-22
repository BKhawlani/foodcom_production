import type { MessageKey } from '../../shared/i18n'

export type CmsGroupId = 'home' | 'careers' | 'contact' | 'branding-footer'

export type CmsSectionDefinition = {
  id: string
  path: string
  label: MessageKey
  description: MessageKey
}

export type CmsGroupDefinition = {
  id: CmsGroupId
  path: string
  label: MessageKey
  description: MessageKey
  sections: readonly CmsSectionDefinition[]
}

const section = (id: string, path: string, label: MessageKey, description: MessageKey): CmsSectionDefinition =>
  ({ id, path, label, description })

export const cmsGroups: readonly CmsGroupDefinition[] = [
  {
    id: 'home', path: '/content/home', label: 'cmsHome', description: 'cmsHomeBody', sections: [
      section('home.hero', 'hero', 'cmsHomeHero', 'cmsHomeHeroBody'),
      section('home.about', 'about', 'cmsHomeAbout', 'cmsHomeAboutBody'),
      section('home.capabilities', 'capabilities', 'cmsHomeCapabilities', 'cmsHomeCapabilitiesBody'),
      section('home.services', 'services', 'cmsHomeServices', 'cmsHomeServicesBody'),
      section('home.why_choose_us', 'why-choose-us', 'cmsHomeWhy', 'cmsHomeWhyBody'),
      section('home.partners', 'partners', 'cmsHomePartners', 'cmsHomePartnersBody'),
    ],
  },
  {
    id: 'careers', path: '/content/careers', label: 'cmsCareers', description: 'cmsCareersBody', sections: [
      section('careers.hero', 'hero', 'cmsCareersHero', 'cmsCareersHeroBody'),
      section('careers.editorial', 'editorial', 'cmsCareersEditorial', 'cmsCareersEditorialBody'),
    ],
  },
  {
    id: 'contact', path: '/content/contact', label: 'cmsContact', description: 'cmsContactBody', sections: [
      section('contact.hero', 'hero', 'cmsContactHero', 'cmsContactHeroBody'),
      section('contact.editorial', 'editorial', 'cmsContactEditorial', 'cmsContactEditorialBody'),
      section('contact.information', 'information', 'cmsContactInformation', 'cmsContactInformationBody'),
    ],
  },
  {
    id: 'branding-footer', path: '/content/branding-footer', label: 'cmsBrandingFooter',
    description: 'cmsBrandingFooterBody', sections: [
      section('site.branding', 'branding', 'cmsBranding', 'cmsBrandingBody'),
      section('footer.editorial', 'footer', 'cmsFooter', 'cmsFooterBody'),
    ],
  },
]

export const cmsSectionDefinitions = cmsGroups.flatMap(group => group.sections)
export const cmsLocales = ['ar', 'en', 'tr', 'id'] as const
export type CmsLocale = typeof cmsLocales[number]

export function cmsGroupForSection(sectionId: string) {
  return cmsGroups.find(group => group.sections.some(item => item.id === sectionId))
}

export function cmsSectionForId(sectionId: string) {
  return cmsSectionDefinitions.find(item => item.id === sectionId)
}

export function cmsPermissionForPath(path: string): string | null {
  if (path === '/content/media' || path.startsWith('/content/media/')) return 'cms.media.read'
  if (path === '/content/revisions' || path.startsWith('/content/revisions/')) return 'cms.revisions.read'
  if (path === '/content' || path.startsWith('/content/')) return 'cms.content.read'
  return null
}
