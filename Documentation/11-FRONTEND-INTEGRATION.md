# FOODCOM V2 frontend integration

## Local startup

Keep the existing Backend Compose project and volumes. The validated development configuration uses FastAPI on http://localhost:8000, CAREERS_MODE=synthetic and AI_MODE=off. Both development frontend gateways validate the exact browser Origin on mutations and use the existing Backend local origin http://localhost:8000 after validation. No CORS wildcard or browser-stored session credentials are required. Use the host spelling localhost in both browser tabs.

```powershell
# Existing backend, if stopped. Rebuild the API image only after backend source changes.
cd 'D:/My_works_Ikram/FoodCom_VPS/Backend'
docker compose up -d
docker compose up -d --build --no-deps api

# Corporate website, in a second terminal.
cd 'D:/My_works_Ikram/FoodCom_VPS/Foodcom_website'
npm.cmd run dev

# ATS, in a third terminal.
cd 'D:/My_works_Ikram/FoodCom_VPS/ATS_system'
npm.cmd run dev
```

- The website runs at http://localhost:4321/ar/ and http://localhost:4321/en/careers/. The localized routes are ar, en, tr, and id.
- ATS runs at http://localhost:4317/. Sign in with the existing local Backend user. Backend builds and normal development runs enable connected mode. The fixture mode is reserved for explicit regression testing.
- Backend OpenAPI and database health run at http://localhost:8000/docs and http://localhost:8000/health/database.
- For a built frontend, run npm.cmd run build and npm.cmd run start in its project directory. The default ports are 4321 and 4317 respectively. BACKEND_ORIGIN is server-side only. Set it in the shell before the dev command when using a different local backend origin. The built Node servers read their local server-side environment through the existing start commands.

## Contracts and implementation

The website uses relative Careers config, apply, and jobs paths. The browser retains original PDF and PNG page images because the current intake schema requires both and includes image bytes in its legacy fingerprint. Backend processing uses the validated original PDF. The website displays only OPEN jobs returned by the public projection and uses safe text insertion for vacancy data. Existing locales, PDF validation, Turnstile, retry keys and receipt UI remain in place.

ATS uses the existing schemaVersion 1 envelopes, candidate and selected-application IDs, explicit nulls, and protected PDF streaming. The session carries effective permissions and account identity, and protected browser writes send X-CSRF-Token. Account changes, role grants, session revocation, job operations and manual retry are recorded by the existing Backend audit service. Admin reset codes can be copied from a temporary dialog and redeemed at /reset-password. No mail delivery is configured. The audit API supports pagination; the audit screen presents only safe metadata keys and values.

The app exposes server-supported candidate search and preferred-field filtering, AI task filtering, and reporting ranges. Jobs are opened and closed explicitly. Candidate correction and original submitted identity are presented separately. ATS Settings shows PostgreSQL connectivity and configured storage/AI processing state. Worker liveness is not inferred from AI configuration.

## Backend changes

- Added public GET /api/careers/jobs with only vacancy ID, title, department, location, employment type and description where the job is open and has not been deleted.
- Added user ID, name, role IDs, and effective permissions to the existing session response, and protected role options for user administration.
- Added authorized reads for operational candidate fields and application notes/status, plus additive extraction review/provenance and AI configuration status in dashboard results.
- Supported the official dummy challenge response only for the official passing widget and exact dummy token on loopback, in a local synthetic deployment, after successful Siteverify. Standard verification requires the matching hostname and action. Staging and production settings reject synthetic intake. [Cloudflare test response contract](https://developers.cloudflare.com/turnstile/troubleshooting/testing/)
- Fixed the SQLAlchemy candidate list join by naming the candidate table as its starting point. The live endpoint returned HTTP 500 before the correction. A PostgreSQL compilation regression covers the join, and the live candidate search returned schemaVersion 1 after the API rebuild.
- Added Backend tests for these extensions. The existing database schema, configuration, and local volumes were retained.

Nginx routes the public Careers endpoints and the protected portal endpoints to FastAPI in the VPS deployment. The Node gateways support local checks against FastAPI. The Apps Script source, the former Worker, and Google gateway contract fixtures are kept in the legacy archive.

## Verification commands

```powershell
# Foodcom_website/
npm.cmd run check
npm.cmd run typecheck
npm.cmd run build
npm.cmd run test:server
npx.cmd playwright test -c playwright.careers.config.ts
npx.cmd playwright test tests/mobile-header.spec.ts

# ATS_system/
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
npm.cmd run test:e2e
npx.cmd playwright test -c playwright.integration.config.ts
```

If Playwright on Windows waits for the completed Careers preview to exit, stop that preview from `Foodcom_website/` with `node ./node_modules/astro/bin/astro.mjs preview stop`.

The integration run reads the optional ignored `Backend/.env.e2e` file with Node's dotenv parser and keeps traces, video, and automatic screenshots disabled. The screenshot suite uses synthetic route fixtures. Live tests require the local synthetic backend, both frontends, and a disposable Super Admin account for protected operations. Use `FOODCOM_CHROMIUM_PATH` or `FOODCOM_PLAYWRIGHT_EXECUTABLE` to select Chromium.

Use the following option for the Careers portion when browser access to the Turnstile widget is restricted. Omit it for ordinary browser acceptance testing.

```powershell
# ATS_system/
$env:FOODCOM_E2E_FIXTURE_WIDGET = '1'
npx.cmd playwright test -c playwright.integration.config.ts live.spec.ts --reporter=line
```

The widget flag supplies Cloudflare's documented dummy token when the browser cannot load the widget script. FastAPI makes the actual Siteverify request and must receive a successful response.

The ATS resume preview fetches `/api/dashboard/resumes/{id}/content?disposition=inline` with the session cookie and `Accept: application/vnd.ats.resume-preview`. The ATS runtime preserves the original bytes and returns `Content-Disposition: inline` without a filename. Explicit downloads request `disposition=attachment` and retain the PDF MIME type and filename. FastAPI still checks view and download permissions independently. Legacy inline requests and byte-range requests retain their existing API behavior. Route ATS resume traffic through the ATS runtime when deploying behind Nginx so the preview representation is available.

## Local verification results

| Check | Result |
| --- | --- |
| Website and ATS builds and type checks | Passed |
| Website server and Worker proxy tests | 3 passed |
| Careers browser regression across four locales | 10 passed |
| Website header and responsive interaction on the built website | 22 passed |
| ATS unit and contract tests | 56 passed |
| ATS browser regressions | 31 passed, 3 opt-in legacy fixture tests skipped |
| V2 Playwright integration | 6 passed in the original integration run |
| Isolated backend assertions | 3 Turnstile checks, 1 PostgreSQL query compilation check, and 6 AI mock cases passed |

The live integration accepted a synthetic application and replayed the receipt, found the candidate in PostgreSQL through the dashboard, validated private PDF and attachment responses, displayed application history, saved a status change and notes, confirmed a pending AI job, and returned seven-day statistics. It also verified Viewer navigation and API restrictions, custom role changes, session revocation, account deactivation, audit records, and public vacancy visibility. AI_MODE remained off. The original integration run used a widget fixture and a PDF transport fixture. The current PDF viewer uses browser-native fetch and no longer needs the PDF fixture. In the PDF follow-up, Chromium intermittently received a 204 with an empty body for the ordinary PDF response while the same authenticated request through the API client returned the original file. The negotiated preview returned HTTP 200 with the same 44,106 bytes and rendered in Chromium. The browser test through the built ATS runtime passed without response interception and verified pagination, zoom, the attachment response, anonymous rejection, the Viewer role's download denial, and worker cleanup on mobile. The follow-up also passed 58 unit and contract tests, 31 browser regressions, type checking, and the production build. Three legacy browser fixture tests remained opt-in. Full backend pytest requires its isolated test environment and was outside the available host tooling for this run.

The administration fixture suite generated 18 PNGs under `ATS_system/output/playwright/` for Users, Roles and Permissions, and Audit Logs in English and Arabic at 1440, 900, and 390 pixels. It checked keyboard operation, accessible page structure, direction, and viewport overflow. The live test retained synthetic application data in the development database.

## Future Nginx deployment

Use separate server blocks and hostnames for Careers and ATS. Each site serves its own build and keeps its public API path same-origin. Configure Backend origins to the matching HTTPS frontend origins and trust only the actual proxy process address. Forward the validated Host and Origin, preserve Set-Cookie, Range and Retry-After, and disable proxy caching for protected APIs. The website host must return 404 for /api/admin, /api/account, /api/dashboard and /api/v1. Review trusted proxy IP attribution, staging live Turnstile configuration, Privileged MFA, PDF malware scanning, and provider privacy/retention before production.

No Cloudflare or AWS deployment was performed.
