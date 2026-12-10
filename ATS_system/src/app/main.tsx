import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { I18nextProvider } from 'react-i18next'
import { RouterProvider } from 'react-router-dom'
import '@fontsource/inter/latin-400.css'
import '@fontsource/inter/latin-500.css'
import '@fontsource/inter/latin-600.css'
import '@fontsource/ibm-plex-sans-arabic/arabic-400.css'
import '@fontsource/ibm-plex-sans-arabic/arabic-500.css'
import '@fontsource/ibm-plex-sans-arabic/arabic-600.css'
import '../shared/styles/index.css'
import { i18n, initializeLocalization } from '../shared/i18n'
import { DemoSessionProvider } from './demo-session'
import { router } from './router'

const root = document.getElementById('root')
if (!root) throw new Error('Missing app mount element')

await initializeLocalization()

createRoot(root).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <DemoSessionProvider><RouterProvider router={router} /></DemoSessionProvider>
    </I18nextProvider>
  </StrictMode>,
)
