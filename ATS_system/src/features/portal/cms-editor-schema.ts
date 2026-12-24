import type { MessageKey } from '../../shared/i18n'
import type { CmsGroupId } from './cms-content'

export type CmsPathToken = string | number | { id: string }
export type CmsInputKind = 'text' | 'textarea' | 'email' | 'tel' | 'url' | 'number' | 'numberOrText' | 'checkbox' | 'select'
export type CmsFieldMode = 'localized-values' | 'localized-translations' | 'shared'

export type CmsFieldSpec = {
  id: string
  label: MessageKey
  path: CmsPathToken[]
  mode: CmsFieldMode
  input: CmsInputKind
  required?: boolean
  maxLength?: number
  min?: number
  options?: readonly { value: string; label: MessageKey }[]
  patchUnsupported?: boolean
}

export type CmsCollectionSpec = {
  id: string
  label: MessageKey
  path: string
  idKey?: string
  itemLabel?: MessageKey
  itemInput?: CmsInputKind
  imagePath?: string[]
  fields: readonly CmsFieldSpec[]
}

export type CmsImageSpec = { id: string; label: MessageKey; path: string[] }

export type CmsSectionEditorSchema = {
  group: CmsGroupId
  fields: readonly CmsFieldSpec[]
  collections: readonly CmsCollectionSpec[]
  images: readonly CmsImageSpec[]
}

const localized = (id: string, label: MessageKey, path: CmsPathToken[], input: CmsInputKind = 'text', maxLength = 12_000,
  extra: Partial<CmsFieldSpec> = {}): CmsFieldSpec => ({ id, label, path, mode: 'localized-values', input, maxLength, ...extra })
const translated = (id: string, label: MessageKey, path: CmsPathToken[], input: CmsInputKind = 'text', maxLength = 12_000): CmsFieldSpec =>
  ({ id, label, path, mode: 'localized-translations', input, maxLength })
const shared = (id: string, label: MessageKey, path: CmsPathToken[], input: CmsInputKind = 'text', extra: Partial<CmsFieldSpec> = {}): CmsFieldSpec =>
  ({ id, label, path, mode: 'shared', input, ...extra })
const collection = (id: string, label: MessageKey, path: string, fields: readonly CmsFieldSpec[], extra: Partial<CmsCollectionSpec> = {}): CmsCollectionSpec =>
  ({ id, label, path, fields, ...extra })
const image = (id: string, label: MessageKey, path: string[]): CmsImageSpec => ({ id, label, path })

const surfaceOptions = [
  { value: 'dark', label: 'cmsSurfaceDark' },
  { value: 'primary', label: 'cmsSurfacePrimary' },
  { value: 'secondary', label: 'cmsSurfaceSecondary' },
] as const

export const CMS_SECTION_EDITORS: Record<string, CmsSectionEditorSchema> = {
  'home.hero': {
    group: 'home', fields: [], images: [],
    collections: [collection('slides', 'cmsSlides', 'slides', [
      translated('eyebrow', 'cmsFieldEyebrow', ['translations', 'eyebrow']),
      translated('heading', 'cmsFieldHeading', ['translations', 'heading']),
      translated('description', 'cmsFieldDescription', ['translations', 'description'], 'textarea'),
      localized('alt', 'cmsFieldAltText', ['image', 'alt']),
      shared('enabled', 'cmsFieldEnabled', ['enabled'], 'checkbox'),
      shared('surface', 'cmsFieldSurface', ['surface'], 'select', { options: surfaceOptions }),
    ], { itemLabel: 'cmsSlide', imagePath: ['image'] })],
  },
  'home.about': {
    group: 'home',
    fields: [localized('eyebrow', 'cmsFieldEyebrow', ['eyebrow']), localized('heading', 'cmsFieldHeading', ['heading'])],
    collections: [
      collection('paragraphs', 'cmsParagraphs', 'paragraphs', [localized('text', 'cmsFieldText', ['text'], 'textarea')],
        { itemLabel: 'cmsParagraph' }),
      collection('images', 'cmsImages', 'images', [localized('alt', 'cmsFieldAltText', ['image', 'alt'])],
        { itemLabel: 'cmsImage', imagePath: ['image'] }),
    ], images: [],
  },
  'home.capabilities': {
    group: 'home', fields: [localized('eyebrow', 'cmsFieldEyebrow', ['eyebrow']),
      localized('heading', 'cmsFieldHeading', ['heading']), localized('intro', 'cmsFieldIntro', ['intro'], 'textarea')],
    collections: [collection('metrics', 'cmsMetrics', 'metrics', [
      shared('value', 'cmsFieldMetricValue', ['value'], 'numberOrText', { required: true }),
      localized('label', 'cmsFieldLabel', ['label']),
      localized('unit', 'cmsFieldUnit', ['unit']),
      localized('spoken_unit', 'cmsFieldSpokenUnit', ['spoken_unit']),
    ], { itemLabel: 'cmsMetric' })], images: [],
  },
  'home.services': {
    group: 'home', fields: [localized('eyebrow', 'cmsFieldEyebrow', ['eyebrow']),
      localized('heading', 'cmsFieldHeading', ['heading']), localized('intro_heading', 'cmsFieldIntroHeading', ['intro_heading']),
      localized('intro', 'cmsFieldIntro', ['intro'], 'textarea')],
    collections: [collection('items', 'cmsServiceItems', 'items', [
      localized('title', 'cmsFieldTitle', ['title']), localized('description', 'cmsFieldDescription', ['description'], 'textarea'),
      localized('alt', 'cmsFieldAltText', ['image', 'alt']),
    ], { itemLabel: 'cmsService', imagePath: ['image'] })], images: [],
  },
  'home.why_choose_us': {
    group: 'home', fields: [localized('eyebrow', 'cmsFieldEyebrow', ['eyebrow']), localized('heading', 'cmsFieldHeading', ['heading'])],
    collections: [collection('items', 'cmsAdvantageItems', 'items', [
      localized('title', 'cmsFieldTitle', ['title']), localized('description', 'cmsFieldDescription', ['description'], 'textarea'),
      localized('alt', 'cmsFieldAltText', ['image', 'alt']),
    ], { itemLabel: 'cmsAdvantage', imagePath: ['image'] })], images: [],
  },
  'home.partners': {
    group: 'home', fields: [localized('eyebrow', 'cmsFieldEyebrow', ['eyebrow']), localized('heading', 'cmsFieldHeading', ['heading']),
      localized('description', 'cmsFieldDescription', ['description'], 'textarea')],
    collections: [collection('items', 'cmsPartnerItems', 'items', [
      localized('alt', 'cmsFieldAltText', ['image', 'alt']),
      shared('name', 'cmsFieldPartnerName', ['name'], 'text', { required: true, maxLength: 250 }),
      shared('order', 'cmsFieldOrder', ['order'], 'number', { min: 0, required: true }),
      shared('enabled', 'cmsFieldVisible', ['enabled'], 'checkbox'),
    ], { itemLabel: 'cmsPartner', imagePath: ['image'] })], images: [],
  },
  'careers.hero': {
    group: 'careers', fields: [localized('alt', 'cmsFieldAltText', ['alt'])], collections: [],
    images: [image('hero', 'cmsImage', [])],
  },
  'careers.editorial': {
    group: 'careers', fields: [
      localized('seo_description', 'cmsFieldSeoDescription', ['seo_description'], 'textarea'),
      localized('hero_heading', 'cmsFieldHeroHeading', ['hero_heading']),
      localized('hero_intro', 'cmsFieldHeroIntro', ['hero_intro'], 'textarea'),
      localized('workplace_heading', 'cmsFieldWorkplaceHeading', ['workplace_heading']),
      localized('openings_heading', 'cmsFieldOpeningsHeading', ['openings_heading']),
      localized('openings_intro', 'cmsFieldOpeningsIntro', ['openings_intro'], 'textarea'),
      localized('application_heading', 'cmsFieldApplicationHeading', ['application_heading']),
      localized('application_intro', 'cmsFieldApplicationIntro', ['application_intro'], 'textarea'),
      localized('portal_hero_cta_label', 'cmsFieldCareersPortalHeroCta', ['portal_hero_cta_label']),
      localized('portal_cta_heading', 'cmsFieldCareersPortalCtaHeading', ['portal_cta_heading']),
      localized('portal_cta_description', 'cmsFieldCareersPortalCtaDescription', ['portal_cta_description'], 'textarea'),
      localized('portal_cta_button_label', 'cmsFieldCareersPortalCtaButton', ['portal_cta_button_label']),
    ],
    collections: [collection('workplace_paragraphs', 'cmsWorkplaceParagraphs', 'workplace_paragraphs', [
      localized('text', 'cmsFieldText', [], 'textarea', 12_000, { patchUnsupported: true }),
    ], { itemLabel: 'cmsParagraph', itemInput: 'textarea' })], images: [],
  },
  'contact.hero': {
    group: 'contact', fields: [localized('alt', 'cmsFieldAltText', ['alt'])], collections: [],
    images: [image('hero', 'cmsImage', [])],
  },
  'contact.editorial': {
    group: 'contact', fields: [localized('title', 'cmsFieldTitle', ['title']),
      localized('description', 'cmsFieldDescription', ['description'], 'textarea'),
      localized('intro', 'cmsFieldIntro', ['intro'], 'textarea'),
      localized('details_heading', 'cmsFieldDetailsHeading', ['details_heading']),
      localized('location_heading', 'cmsFieldLocationHeading', ['location_heading']),
      localized('form_heading', 'cmsFieldFormHeading', ['form_heading']),
      localized('form_intro', 'cmsFieldFormIntro', ['form_intro'], 'textarea')],
    collections: [], images: [],
  },
  'contact.information': {
    group: 'contact', fields: [
      shared('email', 'cmsFieldEmail', ['email'], 'email', { required: true }),
      shared('phone', 'cmsFieldPhone', ['phone'], 'tel', { required: true }),
      localized('address', 'cmsFieldAddress', ['address'], 'textarea'),
      shared('postal_code', 'cmsFieldPostalCode', ['postal_code'], 'text', { required: true, maxLength: 24 }),
      shared('map_link', 'cmsFieldMapLink', ['map_link'], 'url', { required: true }),
      localized('location_name', 'cmsFieldLocationName', ['location_name']),
    ], collections: [], images: [],
  },
  'footer.editorial': {
    group: 'branding-footer', fields: [
      localized('slogan_first', 'cmsFieldSloganFirst', ['slogan_first']),
      localized('slogan_second', 'cmsFieldSloganSecond', ['slogan_second']),
      localized('cta_message', 'cmsFieldCtaMessage', ['cta_message'], 'textarea'),
      localized('cta_action', 'cmsFieldCtaAction', ['cta_action']),
      localized('copyright', 'cmsFieldCopyright', ['copyright']),
      localized('mina_alt', 'cmsFieldAltText', ['mina_image', 'alt']),
    ], collections: [], images: [image('mina', 'cmsFooterImage', ['mina_image'])],
  },
  'site.branding': {
    group: 'branding-footer', fields: [localized('company_name', 'cmsFieldCompanyName', ['company_name']),
      localized('logo_alt', 'cmsFieldAltText', ['logo', 'alt'])],
    collections: [], images: [image('logo', 'cmsCompanyLogo', ['logo'])],
  },
}

export function editorSchema(sectionId: string): CmsSectionEditorSchema | undefined {
  return CMS_SECTION_EDITORS[sectionId]
}
