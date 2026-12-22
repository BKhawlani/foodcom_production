/// <reference types="astro/client" />
interface ImportMetaEnv { readonly CMS_PREVIEW?: boolean; readonly CMS_PREVIEW_ID?: string }
interface ImportMeta { readonly env: ImportMetaEnv }
