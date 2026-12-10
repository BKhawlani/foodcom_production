# Future CMS readiness

## Existing foundation

- **Confirmed.** Site is already organized around localized JSON, Astro prerendered routes and reusable presentation components. Company identity, navigation, locale, release/indexability and hero assets live in config/content with local bindings. See `Foodcom_website/src/config/company.ts`, `src/config/locales.ts:1–11`, `src/config/publication.ts:1–2`, `src/i18n/translations.ts`, `src/pages/[locale]/index.astro:2–25`, and `src/layouts/BaseLayout.astro:28–77` under the same project.
- **Confirmed.** SEO primitives include self-canonical URLs, hreflang and x-default, publication gating and conditional sitemap. Careers availability and vacancies are separate current concerns: static vacancy array and API-backed submit/readiness. See `Foodcom_website/src/layouts/BaseLayout.astro:28–77`, `src/pages/[sitemap].xml.ts:7–25`, `src/config/careers.ts:20`, and `server/careers.ts:397–407` under the same project.
- **Confirmed.** Existing admin sessions authorize a single user broadly. Current dashboard data and files already have repository/authorization abstractions, and no CMS implementation appears. See `ATS_system/server/admin-session.ts:100–105`, `server/security.ts:10–48`, and `server/repository.ts:5–14` under the same project.

## Extension design

| Concern | Inferred proposal |
|---|---|
| Users and permissions | Share identity/session service, user provisioning and audit infrastructure inside each independent FOODCOM deployment. Define distinct recruiter, editor, publisher, media manager and platform-admin grants. A CMS grant conveys zero applicant access. A user may hold independently granted roles. Approval rules and MFA requirements go through owners. |
| Module boundaries | Content owns pages, revisions, translations, routing metadata, drafts and release state. Media owns public derivatives, rights and publishing metadata. ATS owns applications/jobs and private documents. The two sets interact only through explicit service contracts where approved. Keep moving pieces out of the initial ATS compatibility release. |
| Public media vs resumes | Dedicated storage namespace, credentials, serving route, cache and retention policy for public media. Only published derivatives reach CDN. Private resumes are read through authorized ATS routes; avoid shared bucket policies and public preview paths. Keep rights/attribution and asset version metadata in media. |
| Localization | Stable content identity with locale-specific title, body, slug, description, alt text and canonical information. Support ar/en/tr/id in FOODCOM config and preserve direction metadata. Define allowed fallback per field and whether all locales publish atomically. Draft or fallback text must not produce bogus alternate URLs. |
| Revisions and workflow | Immutable revisions, draft/edit/review/publish/unpublish transitions, optimistic concurrency, editor attribution and scheduled publish only if requested. Use an outbox event to trigger publication/build processes. Publish a stable revision snapshot per locale. Preview uses separate auth, no shared cache and no indexing. |
| SEO and Astro | Keep static builds initially. Fetch published content snapshot at build, validate Pydantic/TypeScript schemas and trigger signed or internal rebuilds on publish. Retain existing route/SEO behavior, canonical/hreflang correctness, audited redirects from slug change and last-good artifacts on build failure. Serve localized Open Graph data, meta descriptions and robots/sitemap state from published fields. |
| Job content | Recruitment remains authoritative on whether a job accepts submissions. CMS may later present approved localized editorial copy via a job reference. Clearly handle closed jobs and stale static builds with the existing server-side open check. `GoogleAppScript/ApplicationService.js:106–114`. |
| Audit and failure isolation | Record who edited/approved/published which revision with safe metadata. Content release errors do not block applicant intake. Keep build credentials separate from ATS secrets, and scope read models so site builds can access published content only. |

**Unknown.** Editing roles and workflow, default language and fallbacks per content type, asset rights, preview audiences, rebuild hooks and target publication latency. Resolve these when CMS is approved. This phase defines boundaries only.
