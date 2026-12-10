import i18next from 'i18next'
import { initReactI18next } from 'react-i18next'
import { ar, en } from './messages'

export type AppLanguage = 'ar' | 'en'
export type MessageKey = keyof typeof en
const preferenceKey = 'foodcom.language'

declare module 'i18next' {
  interface CustomTypeOptions {
    resources: { translation: typeof en }
  }
}

export function normalizeLanguage(value: string | null | undefined): AppLanguage {
  return value === 'en' ? 'en' : 'ar'
}

export function formatNumber(value: number, language: AppLanguage) {
  return new Intl.NumberFormat(language === 'ar' ? 'ar-YE-u-nu-arab' : 'en-GB').format(value)
}

export function formatDate(value: string | Date, language: AppLanguage, style: 'full' | 'axis' | 'timestamp' = 'full') {
  return new Intl.DateTimeFormat(language === 'ar' ? 'ar-YE-u-ca-gregory-nu-arab' : 'en-GB', {
    ...(style === 'axis' ? { day: 'numeric', month: 'short' } : { dateStyle: 'medium' }),
    ...(style === 'timestamp' ? { timeStyle: 'short' } : {}),
    timeZone: 'Asia/Aden',
  }).format(new Date(value))
}

function storedLanguage() {
  try {
    return normalizeLanguage(localStorage.getItem(preferenceKey))
  } catch {
    return 'ar'
  }
}

export const i18n = i18next.createInstance()

export async function initializeLocalization() {
  i18n.on('languageChanged', (value) => {
    const language = normalizeLanguage(value)
    document.documentElement.lang = language
    document.documentElement.dir = i18n.dir(language)
    try {
      localStorage.setItem(preferenceKey, language)
    } catch {
      // The current tab still applies the language when storage is blocked.
    }
  })
  await i18n.use(initReactI18next).init({
    lng: storedLanguage(),
    fallbackLng: 'ar',
    resources: { ar: { translation: ar }, en: { translation: en } },
    interpolation: { escapeValue: false },
  })
}
