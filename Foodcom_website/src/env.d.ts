/// <reference types="astro/client" />
interface ImportMetaEnv {
  readonly CMS_PREVIEW?: boolean;
  readonly CMS_PREVIEW_ID?: string;
  readonly PUBLIC_CAREERS_PORTAL_URL?: string;
  readonly PUBLIC_WEBSITE_URL?: string;
}
interface ImportMeta { readonly env: ImportMetaEnv }
