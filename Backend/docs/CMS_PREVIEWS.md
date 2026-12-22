# Protected CMS website previews

CMS previews pin the current immutable draft revision when the Admin Portal creates a job. FastAPI stores the job and audit event; the separate `cms-preview-worker` claims queued jobs, runs the Phase 5 exporter, builds Astro in static mode, validates every locale and output file, then atomically promotes the completed directory under `/data/cms-previews/<preview-id>`. The API mounts that volume read-only and serves every page and asset through an authenticated CMS permission check.

## API and permissions

- `POST /api/admin/cms/previews` queues or reuses a preview of the saved draft (`cms.preview.create`).
- `GET /api/admin/cms/previews` and `GET /{preview-id}` report job state (`cms.content.read`).
- `POST /{preview-id}/retry` retries a failed job within the attempt limit (`cms.preview.create`).
- `GET|HEAD /{preview-id}/site/{path}` serves authenticated static files (`cms.content.read`).
- `POST /{preview-id}/submission-disabled/{careers|careers-verify|contact}` rejects preview form submissions at the server boundary.

Preview creation and retry are written to the existing audit log. Draft and published pointers are never modified by preview jobs.

## Local setup

From the repository root:

```powershell
docker compose -f Backend/docker-compose.yml up -d --build api cms-preview-worker
```

The existing `migrate` dependency applies the preview-job migration. The preview worker image pins Python 3.12 and Node 24 dependencies from the existing lockfiles. Rebuild the worker image after website source changes. Bump `CMS_PREVIEW_FINGERPRINT` in the Compose service when changing build behavior or compatibility that must invalidate old previews.

Run the Admin Portal locally with its backend origin set to `http://127.0.0.1:8000`. Open Content Management, save the desired edits, and use **Create website preview** from the content overview. The preview tab uses the authenticated backend origin; every page and asset request is authorized independently.

## Storage and limits

`cms_previews` is a dedicated persistent Docker volume mounted read/write only by the preview worker and read-only by FastAPI. It is separate from PostgreSQL, CMS media, private recruitment files, and public website output. Builds use a private `.work` area on that volume and are promoted with an atomic directory rename only after validation.

Defaults: one worker slot, a 10-job queue ceiling, a 10-minute total build timeout, two automatic worker attempts, at most three attempts including user retries, 24-hour expiry, and 12 retained ready previews. Override `CMS_PREVIEW_TTL_HOURS`, `CMS_PREVIEW_RETENTION`, `CMS_PREVIEW_BUILD_TIMEOUT`, and `CMS_PREVIEW_FINGERPRINT` in local Compose configuration. Expired and excess output directories are removed by the preview worker; CMS media and source assets are never touched.

Careers applications and Contact submissions show a localized disabled-submission notice in preview builds, and their form actions are rewritten to protected preview-only endpoints that reject submissions. The backend also rejects public intake POSTs when a same-origin referrer identifies a protected preview URL. Public ATS job listing reads remain available so the preview reflects current vacancies. Preview responses use `private, no-store`, `X-Robots-Tag: noindex, nofollow, noarchive`, `nosniff`, and `no-referrer` headers. This local workflow does not verify against Cloudflare Turnstile; no synthetic verification should be described as external Cloudflare verification.
