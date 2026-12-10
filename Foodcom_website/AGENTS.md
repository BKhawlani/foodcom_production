# Foodcom Catering website

Maintain the multilingual company website for شركة فودكوم للإعاشة (Foodcom Catering). Arabic is the default language. English, Turkish and Indonesian are first-class locales. The project and publication target are documented in the [README](README.md).

## Technical conventions

- Use Astro static output, strict TypeScript, npm, Tailwind via its Vite plugin, native CSS and Astro-compatible Lucide icons. Keep presentation, localized JSON, configuration and route logic in their existing folders.
- Build static assets for the V2 Nginx deployment. Prefer semantic HTML and native controls. Keep client JavaScript limited to approved interactions. Store credentials and environment secrets outside source control, public assets and build output.
- Run the Astro check, TypeScript check and production build for implementation changes. Use local browser checks for localization, responsive behavior, keyboard navigation and existing interactions.

## Localization and navigation

- Maintain `/ar/`, `/en/`, `/tr/` and `/id/`. Keep the static Arabic root redirect and equivalent-page language switching. Maintain `lang`, `dir`, readable focus order and RTL-aware spacing.
- Put localized public text in `src/content/`. Keep Arabic fallback complete and preserve the language and direction of fallback text. Use self-canonicals, reciprocal hreflang and Arabic `x-default` for localized equivalents.
- Maintain the existing homepage sequence, anchor navigation, header, carousel, Services controls and dedicated localized Careers and Contact routes.

## Content and assets

- Use the approved company identity and email from `src/config/company.ts`. Verify all capacity figures, certifications, company history, project profiles, customers, partners, hiring details, phone numbers and addresses before publishing them.
- Preserve supplied logo and photography originals. Record rights and verify that photos presented as company evidence depict confirmed FOODCOM operations.
- Keep the approved FOODCOM palette and existing typography configuration. Obtain approval before adopting a new font, making unrelated design changes, replacing company images or altering architecture.
- Retain the local non-indexable build until publication is approved. Confirm the independent FOODCOM hosting account, domain and permissions before publishing or making infrastructure changes. Keep the original company project outside the scope of this workspace.

## Skills and references

Use the installed accessibility, SEO, web-quality-audit and Playwright skills for content and release checks. Use the relevant installed frontend, RTL, performance and Core Web Vitals guidance for approved visual work. Read applicable local skill instructions and obtain approval before installing any new skill.

The [FOODCOM visual identity report](docs/foodcom-review/REPORT.md), [content migration report](docs/CONTENT_MIGRATION.md) and current summary at the top of [architecture](docs/ARCHITECTURE.md) supersede inherited company-specific directions in the historical documents.
