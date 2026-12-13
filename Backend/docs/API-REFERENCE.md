# API reference

OpenAPI is served at GET /docs and GET /openapi.json. All protected JSON success responses use schemaVersion 1 and data. Errors include error.code and error.requestId. Careers has its legacy success and error bodies. Logout and revocation return 204 where indicated. PDFs are binary 200/206 with 416 for invalid ranges.

| Surface | Methods and paths |
|---|---|
| Health | GET /, /health, /health/database |
| Public Careers | GET /api/careers/config, POST /api/careers/apply |
| Public Contact | GET /api/contact/config, POST /api/contact/submit |
| Sessions | GET/POST/DELETE /api/dashboard/session |
| Account | POST /api/account/password, /api/account/reset-password |
| Dashboard | GET /api/dashboard/overview, /candidates, /candidates/{candidate_id}, /ai-tasks, /ai-tasks/{task_id}, /resumes/{resume_id}/content, /integration. The paths after the first share /api/dashboard. Legacy facets returns 404. |
| Jobs | Under /api/v1, GET/POST /jobs, GET/PATCH/DELETE /jobs/{job_id}, POST /jobs/{job_id}/activate and /close |
| Applications and candidates | Under /api/v1, PATCH /candidates/{candidate_id}, PATCH /applications/{application_id}, GET /applications/{application_id}/history |
| AI writes | POST /api/v1/ai-tasks/{task_id}/retry |
| Users | Under /api/admin, GET/POST /users, GET/PATCH/DELETE /users/{user_id}, POST /users/{user_id}/activate and /deactivate |
| User sessions and reset | Under /api/admin, GET /users/{user_id}/sessions, DELETE /users/{user_id}/sessions/{session_id}, POST /users/{user_id}/revoke-sessions, POST/DELETE /users/{user_id}/reset-password |
| Roles and grants | Under /api/admin, GET/POST /roles, GET/PATCH /roles/{role_id}, GET /permissions, PUT/DELETE /users/{user_id}/roles/{role_id} |
| Audit and settings | GET /api/admin/audit-logs, GET /api/admin/settings, PUT /api/admin/settings/{key} |
| Inquiries | Under /api/admin/inquiries. See Contact and Inquiries below. |

Candidate listing accepts page, pageSize, q and optional field. AI task listing additionally accepts status and provider. Overview accepts range 7, 30, 90 or all. Candidate details accept applicationId. PDF accepts disposition inline or attachment and one Range. Page sizes are 10, 25 or 50 for dashboard lists. User and role lists have search and bounded page size.

Jobs start CLOSED, require explicit activation and soft deletion closes intake without removing history. NEW or RECEIVED can move to UNDER_REVIEW or CLOSED. UNDER_REVIEW can move to CLOSED. Reopens and invented hiring stages are outside the current workflow. Notes are current operational values and record a dated history event. Manual retry creates a fresh job after prior terminal failure, preserving the original job and attempts.

## Contact and Inquiries

The corporate site calls `GET /api/contact/config` for the public Turnstile site key. It posts JSON to `POST /api/contact/submit` with `full_name`, optional `company`, `email`, `phone`, `category`, `message`, `language`, a UUID v4 `idempotency_key`, and `turnstile_token`. Historical clients may supply an explicit `consent: true` and a matching `notice_version` together. New submissions omit both and store both consent fields as null. A committed submission returns `201` with `success` and `reference`. A matching replay returns `200` and the same receipt. A reused key with different content returns `409`. Retries should keep the key and use a fresh Turnstile token.

Admin endpoints use the existing session cookie, CSRF header for mutations, and versioned response envelope. All routes under `/api/admin/inquiries` require `inquiries.read`.

| Method and path relative to `/api/admin/inquiries` | Operation | Additional permission |
| --- | --- | --- |
| GET on the base path | List or search by `q`, with `page`, `pageSize`, `sort`, `direction`, `status`, `category`, `assignee`, `fromDate`, `toDate`, `read`, and `folder` | Super Admin for trash |
| GET `/stats`, `/unread-count`, `/assignees` | Statistics, personal unread count, and assignment options | |
| GET `/{id}`, `/{id}/notes`, `/{id}/history` | Inquiry detail, paginated notes, and paginated audit events | Super Admin for trash |
| PUT `/{id}/read` | Change the signed-in staff member's read marker | Super Admin for trash |
| PATCH `/{id}/status`, PUT `/{id}/assignment`, POST `/{id}/notes` | Change workflow status, assignee, or add a note | `inquiries.manage` |
| PUT or DELETE `/{id}/archive` | Move between inbox and archive | `inquiries.manage` |
| DELETE `/{id}`, POST `/bulk-delete`, POST `/{id}/restore` | Trash one or more inquiries or restore an inquiry to its previous folder | Super Admin with `inquiries.delete` |
| DELETE `/{id}/permanent` | Permanently erase a trashed inquiry | Super Admin with `inquiries.delete` and `inquiries.purge` |

Date filters are inclusive calendar days in the configured reporting time zone. The list supports full-text search across reference, contact details and message. The API records timestamps in UTC.

Run the backend suite with `TEST_DATABASE_URL` pointing at the dedicated `recruitment_test` database. To include the connected Playwright suite, run `npm run build` in both frontend projects. Install a Playwright Chromium browser or set `FOODCOM_PLAYWRIGHT_EXECUTABLE` to a Chromium executable. Set `FOODCOM_RUN_BROWSER_TESTS=1` and run `python -m pytest -q tests/test_inquiries.py tests/test_contact_browser.py` from `Backend`. The suite creates an isolated PostgreSQL schema and uses the live Cloudflare widget and Siteverify endpoint with official test credentials. Browser runs require network access to Cloudflare and Google Maps.
