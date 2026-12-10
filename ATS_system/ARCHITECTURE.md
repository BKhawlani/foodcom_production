# FOODCOM ATS architecture

The fixture and phase notes below describe project history. Current deployment uses the [VPS runbook](../DEPLOYMENT.md) and [FastAPI contracts](../Backend/docs/API-REFERENCE.md).

## Project structure

| Location | Responsibility |
| --- | --- |
| `src/app` | Route composition, localization, mock session provider, application shell, and sidebar preferences |
| `src/domain` | Candidate, application, resume, queue task, and user types |
| `src/data` | Dashboard repository contract and replaceable synthetic adapter |
| `src/features` | Login, overview, candidates, candidate profile, PDF viewer, AI Monitor, Settings, and the development showcase |
| `src/shared` | Reusable controls, layout primitives, centralized styles, formatters, and locale dictionaries |
| `tests/e2e` | Browser integration tests and screenshot capture |
| `server` | Same-origin Express gateway, provider adapters, security ports, and mocked integration tests |

Overview, Candidates, Candidate Profile, and AI Monitor share a mock repository and its snapshot query through TanStack Query. Each demo workspace uses one adapter and cache entry per scenario. The provider is scoped to the authenticated workspace and unmounts when the demo session ends. The snapshot read model is for the local fixture. Production reads need purpose-specific DTOs scoped to the caller's permissions, with server-side search, filtering, sorting, and pagination.

## Routes and shell

The Admin Portal uses FastAPI sessions and permissions through the same origin. Demo identity and browser expiry markers are available on the explicit Vite fixture server. The former Google gateway and its contract fixtures are in the legacy archive.

React Router owns the route tree. The shell renders its child route in the main workspace, updates the document title from route labels, and moves focus to main content after a pathname change. Navigation uses links, including parent highlighting for candidate profiles. `/login` is a sibling of the shell. The demo guard redirects signed-out visitors to login. Successful sign-in replaces the login history entry with Overview. The host should use SPA fallback for deep links.

### Mock authentication

`features/login/demo-auth.ts` validates the form with Zod and compares it with the publicly displayed synthetic account after a short delay. The provider stores only an expiry marker in session storage for eight hours, or in local storage for seven days when Remember me is selected. Sign-out clears both storage locations and returns to login. A storage failure falls back to in-memory session state.

Mock authentication is not a production security boundary. The credentials, route guard, and synthetic fixtures are client-side. A future integration must enforce authentication and authorization at the API.

The `/__showcase` route and its lazy import are gated by `import.meta.env.DEV`. In production, requesting that URL resolves to the normal not-found route.

## Localization and responsive preferences

`src/shared/i18n/messages.ts` contains the complete Arabic and English dictionaries for this milestone. English keys type-check the Arabic dictionary, and the unit test confirms matching interpolation keys. i18next starts before rendering. It updates the root `lang` and `dir` when the language changes and persists `foodcom.language` to local storage. Arabic is the fallback and default.

Use `formatDate` for display dates in the Asia/Aden time zone and `formatNumber` for localized counts. The Arabic locale uses Gregorian dates and Arabic-Indic digits. Preserve source content using bidi isolation and the source `lang` where available.

Persist only an explicit sidebar choice in `foodcom.sidebar`. With no saved choice, the sidebar uses the viewport's default. On mobile, the drawer's open state is transient and native modal focus handling restores focus to the trigger on dismissal.

`foodcom.workspacePreferences` stores validated density, default table page size, and monitor polling interval. Language and sidebar use their existing storage keys. Pagination overrides last for the current table visit. Monitor polling defaults to off and only runs while the monitor query is active in the foreground.

## Data model

A candidate can submit multiple applications. Each application identifies its own uploaded resume, and AI queue tasks refer to the processing of a specific resume. Keep stable string IDs for each entity. Store applicant-submitted contact details separately from extracted resume fields. An absent optional value is null and renders as localized unavailable text. Domain codes are translated by the UI. Names, job titles, resume content, and other free text retain their original language.

Use ISO 8601 timestamps for real instants. Treat resume periods such as a year or month as source text when precision varies. Document reporting time zone and time windows alongside period-based metrics. Compute analytics from the same applications, resumes, and tasks the user can inspect.

### Overview reporting

`synthetic-recruitment.ts` generates Arabic and English fixture candidates, application records, associated resumes, and independent AI task IDs around a snapshot `asOf` instant. The mock adapter provides snapshot, candidate, and synthetic PDF reads.

The 7-, 30-, and 90-day windows include the snapshot's current calendar day in Asia/Aden. The all-time window starts with the earliest application. All windows exclude applications after the snapshot instant. The activity chart uses daily buckets for 7 and 30 days, and seven-day buckets for 90 days and all time.

The headline candidate total is all-time and deduplicated by candidate ID. New applications count application rows in the selected period. Analyzed and awaiting counts deduplicate resume IDs from those applications. Awaiting includes pending and scheduled retries. Field counts and recent rows use the same selected applications. Missing fields use Unspecified. The processing summary counts the current state of each task across the full snapshot.

### Candidate projection and discovery

`candidate-model.ts` merges records by candidate ID and deduplicates applications by application ID. It considers applications owned by that candidate and submitted no later than the snapshot instant. The newest submission wins. Exact timestamp ties use the first application ID in ascending order. The displayed status and extracted fields come from that application's linked resume. A missing or mismatched resume yields unavailable analysis fields. A prior completed analysis never substitutes for a newer pending, processing, retrying, or failed resume.

Highest education uses the supplied degree level in ascending order from secondary through doctorate. Unknown levels follow the ranked entries when selecting the highest. Equal levels use the later completion year, then source order. Specialization comes from that same entry. Missing experience remains null and is excluded from numeric ranges. Reporting dates use inclusive Asia/Aden calendar days.

Search indexes names, email, phone, title, professional field, specialization, and skills. It matches case-insensitive tokens, ignores Arabic diacritics and tatweel, and folds common letter variants. Phone-like searches compare digits after normalizing Arabic-Indic and Eastern Arabic digits. Source values retain their submitted or extracted text. All active filters combine with AND semantics. Optional nationality and country columns are display-only.

TanStack Table handles sort, page, and selection state. The Candidates route group keeps the temporary view and scroll offsets while its profile route is open. Browser storage contains only column visibility and widths. The Phase 05 synthetic fixture enriches the existing entities with optional education, skills, experience, and contact fields while preserving the Overview entity and status totals.

### Profile and document lifecycle

The profile resolves its candidate in the same snapshot. It starts with the latest owned application and uses `?application=<id>` for a selected version. A foreign or unknown application ID falls back to the latest owned application. Status and extraction belong to the associated resume. Provider, model, attempts, and safe issue text come from the most recently queued task for that resume. Applicant-submitted contact details remain the same across application versions. Date periods whose source precision is a year stay in that form.

On list entry, previous and next use all matching candidates in the active sort order across pagination. Direct profile entry falls back to stable snapshot order. Candidates restores the saved filter, sort, page, selection, and scroll state when the list remounts.

`scripts/generate-synthetic-resumes.mjs` prints original fictional Arabic and English documents from the same fixtures. Several candidates have two-page PDFs and distinct versions. The generator receives an explicit synthetic source document while the snapshot exposes extracted fields only for completed resumes. `resume-18-1` intentionally has no PDF fixture. These assets contain synthetic information and live in the application bundle.

The viewer lazily loads PDF.js and its local worker. In connected mode, the API client fetches the selected resume on the same origin with the session cookie and passes its original bytes to PDF.js as a `Uint8Array`. The ATS runtime proxy describes the requested preview as inline binary with no download filename and streams the unchanged body from FastAPI. Explicit downloads use the protected attachment response and its separate permission. The fixture repository decodes an allowlisted synthetic PDF into a Blob. On smaller screens, the viewer mounts on the resume tab and releases its resources when that tab closes. Leaving the profile, switching applications, and viewer errors abort pending reads, cancel canvas and text rendering, destroy the PDF.js loading task, and revoke any fixture download URL. The viewer renders the selected page to a device-scaled canvas with a bounded pixel budget and a selectable text layer. PDF retry reloads the document.

### AI Monitor and demo permissions

The queue projects one row per task and resolves the owning application by resume ID. Status and provider totals are all-time task counts. The provider distribution counts the assigned provider once per task and includes unassigned tasks. It does not represent attempt history. Details use reporting time in Asia/Aden and map fixture error codes to safe interface copy.

An in-memory role defaults to HR. Both roles can view the queue, and Admin can simulate a retry for a failed task. The mock adapter checks role and current status before atomically setting the task and linked resume to retry scheduled. A repeat request is rejected once the status transitions. The action preserves the prior attempt count, timestamps, and safe issue code and invalidates the shared snapshot query. It does not start a worker or contact a provider. A future adapter must drop the client-provided role argument and rely on server authorization.

## Future dashboard API

See [Dashboard API specification](DASHBOARD_API.md) for Phase 09 requests, DTOs, errors, authorization, and protected PDF delivery.

Express uses a provider-independent repository and a separate resume stream interface. `src/data/dashboard-dto.ts` defines shared wire types. The Google adapter validates the Apps Script envelope and maps allowlisted fields. In the opt-in synthetic API mode, React uses endpoint-specific TanStack Query reads with validated responses. The standalone local repository remains available. Deployment and fail-closed startup behavior are documented in [RENDER_DEPLOYMENT.md](RENDER_DEPLOYMENT.md).

Introduce a dedicated Node.js and Express dashboard API behind authenticated session cookies. Validate responses with Zod in a replacement repository adapter. Resolve roles on the server and enforce authorization per endpoint and resume. Add explicit CSRF controls for cookie-authenticated mutations. Keep document access behind an authorized streaming or short-lived delivery endpoint and audit resume views, downloads, and retry requests. Render errors from typed error codes and keep personal data and raw provider diagnostics out of client telemetry.

| Proposed operation | Mapping to define with backend owners |
| --- | --- |
| `GET /api/dashboard/overview` | Identify timestamp and status columns and document reporting windows, deduplication, and fallback counting. |
| `GET /api/dashboard/candidates` | Confirm stable person identity and how repeated applications are associated. Map searchable fields and supported sort/filter keys. |
| `GET /api/dashboard/candidates/:id` | Return candidate fields, owned application versions, linked resume metadata and nullable extraction, and resume-scoped task summaries. Confirm schema version, language, provenance, and safe error codes. |
| `GET /api/dashboard/resumes/:id/content` | Resolve the private document reference on the server. Authorize the candidate and application association, validate content type and filename, audit access, and support byte ranges where appropriate. Replace the fixture URL resolver with this authenticated response. |
| `GET /api/dashboard/ai-tasks` | Normalize known status variants and provider codes. Confirm attempt numbering, timestamp precision, and sanitized failure codes. |
| `POST /api/dashboard/ai-tasks/:id/retry` | Define administrative authorization, idempotency, concurrency semantics, and audit events before enabling live retries. |
| Session operations | Define sign-in, sign-out, session expiry, and Admin and HR permission policy. |

The table describes a proposed contract. Validate it against an authorized schema export before integration. The Careers API secret cannot serve as a dashboard credential. Demo role switches and mock sessions are local UX fixtures.
