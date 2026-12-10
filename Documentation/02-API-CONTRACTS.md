# API contracts and compatibility

All current contracts below are **Confirmed** in the workspace. Production behavior is **Unknown**. The names and types describe the actual boundary used by the clients.

## Public careers API

Same-origin endpoints with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. Both the Worker and Express mount the same handler below `/api/careers/`. See `Foodcom_website/server/careers.ts:27–33,397–407`, `Foodcom_website/worker/careers.ts:8–17` and `Foodcom_website/server/index.mjs:46–80`.

| Method and path | Request and success |
|---|---|
| `GET /api/careers/config` | No request body. HTTP 200 `{siteKey: string, mode: "synthetic" \| "live"}`. A nonblank public site key is required by the client. Blank, missing or `off` mode returns 503 `closed`. Bad or mismatched required settings return 503 `not_configured`. Browser waits up to 8 seconds and distinguishes closed from unavailable. |
| `POST /api/careers/apply` | Exact site Origin, `Content-Type: application/json`, trusted client address and valid Turnstile token. JSON described below. HTTP 200 `{success: true, application_id: ID, status: "RECEIVED"}`. No success envelope version. The gateway omits the upstream `duplicate` flag. |
| Other paths | Careers-prefix paths other than these two give JSON 404 `not_found`. Wrong methods give 405 `method_not_allowed`. Website Express exposes `GET /health` with `{ok:boolean}` and 200/503 based on static Arabic output, redirects `GET /` to `/ar/` (301), hides `/_redirects` and serves other generated assets/static pages. Astro can generate `GET /sitemap.xml` at build time when indexing is enabled. |

Source for the table: `Foodcom_website/src/services/recruitment.ts:54–118`, `Foodcom_website/server/careers.ts:262–407`, `Foodcom_website/server/index.mjs:41–94` and `Foodcom_website/src/pages/[sitemap].xml.ts:7–25`.

### Apply payload and validation

Outer fields: `application` object, `file_name` string ending `.pdf` (case-insensitive, up to 255, no path separators or control characters), `resume` PDF data-URL string, `page_images` array of 1–5 PNG data-URL strings, and nonempty `turnstile_token` string up to 2,048. Application fields are mandatory JSON keys, including the keys that carry empty strings. Extra properties are ignored by field projection. Reference: `Foodcom_website/server/careers.ts:121–220` and `Foodcom_website/src/services/recruitment.ts:79–105`.

| Application key | Website gateway contract |
|---|---|
| `full_name` | String, maximum 120, nonblank after trim. Apps Script requires at least three characters after trim. |
| `email` | String, maximum 254, a nonwhitespace local and domain part separated by one @. Browser trims and checks the email control. Apps Script requires a dotted domain and lowercases. |
| `phone` | String, plus prefix, first digit 1–9, 7–15 total digits, max length 16. Never a numeric field. |
| `nationality`, `country` | Uppercase two-letter ASCII code or empty string. |
| `city`, `preferred_field` | String up to 120, empty permitted. |
| `job_id` | String up to 128 in gateway, up to 100 in Apps Script. Empty means general application. |
| `locale` | One of `ar`, `en`, `tr`, `id`. |
| `consent` | Literal JSON boolean `true`. |
| `idempotency_key` | UUID v4 string, 36 characters. Apps Script accepts generic UUID shape and lowercases. |

String controls are rejected by the gateway. Browser checks parsed page count and raster dimensions. Server checks declared MIME, base64 structure, magic signatures and size, without checking page count in the PDF itself or image-to-PDF correspondence. Website PDF max 5,000,000 bytes, images max 10,000,000 decoded aggregate, Worker JSON max 20,050,000 raw bytes, Express overrides to 22 MiB. The Apps Script POST uses a 22 MiB string-length guard, fixed ceilings of 5 MiB and 10 MiB on decoded files, and a configurable PDF validator limit. Direct Script accepts omitted/empty images and JPEG as well as PNG. See `Foodcom_website/src/services/recruitment-contract.ts:1–9`, `Foodcom_website/src/services/resume-pdf.ts:47–99`, `Foodcom_website/server/index.mjs:10,64–71`, `GoogleAppScript/CareersAPI.js:34–64,103–154,195–204`, `GoogleAppScript/ApplicationService.js:29–114` and `GoogleAppScript/Storage.js:17–55`.

| HTTP | Error codes on website gateway |
|---|---|
| 400 | `invalid_request` for unreadable/invalid body or invalid Express URL. |
| 403 | `origin`, `client_address`, or `verification`. |
| 404 / 405 / 415 | `not_found`, `method_not_allowed`, `content_type`, respectively. |
| 413 | `too_large` for wire or attachment byte cap. |
| 422 | `invalid_application`, `synthetic_only`, or `ats_rejected`. Synthetic mode restricts the applicant email to the example.test domain. |
| 429 | `rate_limit`. |
| 502 | `ats_rejected`, `invalid_ats_response`, or `ats_unavailable`. |
| 503 | `closed`, `not_configured`, `unavailable` for limiter failure, or `verification_unavailable`. |
| 400/401/409/413/422/429/503 upstream HTTP | Forwarded status with `ats_rejected`. Apps Script's normal logical rejections inside successful HTTP responses become 422. |
| 500 in Express catch | `unavailable`. |

Error shape `{success:false, code:string}`. Browser maps by HTTP status and uses generic failure for unmapped status. It shows distinct offline, local PDF issues and readiness states, and never uses an upstream success message as UI copy. See `Foodcom_website/server/careers.ts:267–394`, `Foodcom_website/src/services/recruitment.ts:30–39,57–64,90–114` and `Foodcom_website/src/scripts/careers-form.ts:228–240`.

### Apps Script intake and replay

`GET` on the Apps Script web-app deployment returns `{service:"Foodcom Careers API",status:"available"}`. `POST` sends the validated app fields plus files, `action:"submit_application"` and a server-injected configured auth field that must resolve to `api_secret`. The gateway strips Turnstile token before forwarding. Production target is allowlisted to HTTPS Apps Script `/macros/s/<deployment>/exec`, with a single approved Google content redirect on 302/303 and 55-second deadline. Response JSON capped at 65,536 bytes. See `GoogleAppScript/code.js:23–36`, `GoogleAppScript/CareersAPI.js:69–99,182–253` and `Foodcom_website/server/careers.ts:45–63,223–259,335–394`.

- The Script returns `{success:true,application_id,status:"RECEIVED",duplicate:boolean}` from the active idempotency path. The return below it in `CareersAPI.js:166–176` is unreachable. Failed results carry `code` such as `UNAUTHORIZED`, `INVALID_ACTION`, `EMPTY_REQUEST`, `INVALID_REQUEST_SIZE`, `INVALID_REQUEST`, `APPLICATION_ERROR`, `REQUEST_BUSY`, `IDEMPOTENCY_CONFLICT` or `REQUEST_REVIEW_REQUIRED`. `APPLICATION_ERROR` includes a generic message.
- Browser retains attempt UUID and prepared bytes in memory for an unchanged retry and requests a fresh Turnstile token. Input, vacancy or file changes reset the key. Apps Script hashes normalized application, sanitized filename, PDF hash and ordered image hashes. A same-key, same-hash completed request returns the existing application ID. A different hash conflicts. Incomplete records require review. A fresh key can create a duplicate candidate even with the same email or file. See `Foodcom_website/src/scripts/careers-form.ts:60–73,103–104,155–168,197–215`, `Foodcom_website/src/services/recruitment.ts:65–105` and `GoogleAppScript/Idempotency.js:2–175`.

## Dashboard browser HTTP API

JSON success `{schemaVersion:1,data:T}`. JSON error `{schemaVersion:1,error:{code:string,requestId:string}}`. The browser requires success version 1, type-valid data and, for non-2xx, recognizes code matching `^[A-Z_]{1,64}$`; otherwise `REQUEST_FAILED`. Bad successful payload becomes client `502 INVALID_RESPONSE`. Calls use same-origin credentials, reject redirects, combine an abort signal with 15-second timeout and dispatch a session-expired event on data-request 401. Logout 204 has an empty body. Responses carry a gateway request ID and protected responses are private/no-store. See `ATS_system/src/data/http-dashboard.ts:4–39,111–135` and `ATS_system/server/app.ts:45–94`.

All paths below except `/health` are prefixed `/api/dashboard`.

| Endpoint | Query/body | Successful result |
|---|---|---|
| `GET /overview` | Optional `range=7\|30\|90\|all`; connected Google mode rejects supplied range. | `Overview` |
| `GET /candidates` | Page query described below. Google rejects `q`. | `Page<CandidateRow>` |
| `GET /candidates/:id` | Optional `applicationId: ID`. Google chooses requested application from returned history, falling back to latest if missing. | `CandidateDetail` |
| `GET /ai-tasks` | Page query plus optional status and provider (including `unassigned`). Google rejects these filters and `q`. | `Page<TaskDetail>` plus count objects |
| `GET /ai-tasks/:id` | Empty query. | `TaskDetail` |
| `GET /resumes/:id/content` | Optional `disposition=inline\|attachment`, default inline, optional Range header. | Raw 200/206 PDF, never a JSON success envelope. |
| `GET /integration` | Empty query, configured Google probe only, authenticated. | `{appsScript:"reachable",drive:"verified-on-pdf-request"}`. |
| `GET /session`, `POST /session`, `DELETE /session` | Google mode only. POST exact Origin and strict `{email,password,remember}` JSON ≤2 KB. Email max 254, password 1–256 chars, remember boolean. DELETE exact Origin and `X-CSRF-Token` for active session. | GET 200/POST 201 with `{expiresAt:number,csrfToken:string,email:string}` in envelope. Expiry is epoch milliseconds, token 64 lowercase hex, email valid. DELETE 204. |
| `GET /demo-session`, `POST /demo-session`, `DELETE /demo-session` | Explicit synthetic HTTP only. Same field names, password max 128, origin checked on mutation. | GET 200/POST 201 with only `{expiresAt:number}` in envelope. DELETE 204. |
| `GET /health` (unprefixed) | No auth. | HTTP 200 `{status:"ok"}` outside envelope. |

Page query `page` is decimal digit string for 1–99,999 (default 1), `pageSize` is 10, 25 or 50 (default 10), and `q` trims to 1–200 characters if supplied. Unknown query keys rejected on validated data endpoints. Facets explicitly return 404. Any other API path falls back to 404. There is no retry, application write, search facet, job management, interview, audit-feed or user management route. See `ATS_system/server/routes.ts:12–29,49–160`, `ATS_system/server/app.ts:58–67`, `ATS_system/server/google/repository.ts:8–40`, `ATS_system/server/admin-session.ts:17–97` and `ATS_system/server/demo-session.ts:9–71`.

### Dashboard response shape reference

Fields in this section must be present unless marked optional. `T?` means required key with `T | null`. `i` means nonnegative integer, `n` finite nonnegative number, `s` string, `ts` ISO 8601 timestamp with Z/offset, `day` ISO YYYY-MM-DD. ID is a case-preserved string matching `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$`. The runtime validator allows legacy IDs and UUIDs independently of TypeScript fixture prefixes. `Locale` is `ar|en`, `Provider` is `gemini|nvidia`, `State` is `pending|processing|completed|retrying|failed`. Null counts mean unavailable. Keep explicit nulls and distinguish null collections from empty arrays. See `ATS_system/src/data/http-dashboard.ts:40–109`, `ATS_system/src/data/dashboard-dto.ts:3–109` and `ATS_system/src/domain/recruitment.ts:1–6`.

| DTO | Exact wire fields |
|---|---|
| `Submitted` | `name:s,email:s?,phone:s?,city:s?,country:s?,nationality:s?` |
| `CandidateRow` | All Submitted fields, `id:ID,language:Locale?,currentTitle:s?,preferredField:s?,yearsOfExperience:n?,education:s?,specialization:s?,skills:s[]?,applicationCount:i?,latestApplicationId:ID?,resumeId:ID?,appliedAt:ts?,analysisStatus:State?` |
| `Page<T>` | `items:T[]` (max 50), `page` and `pageSize` positive integers (size max 50), `total:i,totalPages:i,asOf:ts?`. Returned page and size must match request. Items length ≤ size and total. Task page adds `statusCounts:StatusCounts?,providerCounts:ProviderCounts?`. |
| `StatusCounts`, `ProviderCounts` | Each state key maps to `i?`. Provider keys `gemini,nvidia,unassigned` each map to `i?`. |
| `TaskDetail` | `id:ID,resumeId:ID?,candidateId:ID?,candidateName:s?,candidateLanguage:Locale?,applicationId:ID?,status:State?,provider:Provider?,attempts:i?,queuedAt:ts?,startedAt:ts?,finishedAt:ts?,retryAt:ts?,model:s?,lastErrorCode:s?`. Task ID equals request for detail. |
| `ResumeMetadata` | `id:ID,fileName:s?,language:Locale?,status:State?,provider:Provider?,analyzedAt:ts?,contentAvailable:boolean?` |
| `ApplicationSummary` | `id:ID,candidateId:ID,submittedAt:ts?,preferredField:s?,status:("received"\|"underReview"\|"closed")?,resume:ResumeMetadata?` |
| `CandidateDetail` | `candidate:{id:ID,language:Locale?,submitted:Submitted},totalApplications:i,applications:ApplicationSummary[],selectedApplicationId:ID?,latestApplicationId:ID?,extraction:Extraction?,analysis:TaskDetail?,navigation:{previousId:ID?,nextId:ID?,source:"default"\|"view"}?` |
| `Extraction` | `resumeId:ID,language:Locale?,currentTitle:s?,summary:s?,yearsOfExperience:n?,experience:Experience[]?,education:Education[]?,skills:{name:s}[]?,certifications:{name:s,issuer:s?,issuedOn:s?}[]?,languages:{name:s,proficiency:s?}[]?` |
| `Experience` | `title:s,employer:s?,start:s?,end:s?,description:s?`. Resume dates may be partial or original-language text. |
| `Education` | `qualification:s,specialization:s?,institution:s?,completionYear:i?`. `level` optional if omitted and otherwise `secondary\|diploma\|bachelor\|master\|doctorate`. |
| `Overview` | `asOf:ts?,reportingTimeZone:s?,range:("7"\|"30"\|"90"\|"all")?,bucketDays:positive_int?,totalCandidates:i?,newApplications:i?,analyzedResumes:i?,awaitingResumes:i?,activity:{date:day,count:i}[]?,fields:{field:s,count:i}[]?,statusCounts:StatusCounts?,recent:Recent[]?` |
| `Recent` | `candidateId:ID,candidateName:s,candidateLanguage:Locale?,applicationId:ID,submittedAt:ts,preferredField:s?,currentTitle:s?,resumeId:ID?,resumeLanguage:Locale?,analysisStatus:State?` |

Candidate detail enforces requested candidate ID, candidate ownership for all applications, selected/latest IDs contained in history, and extraction/analysis tied to selected resume. Analysis candidate may be null, otherwise must match. Upstream status aliases are normalized in the compatibility layer. Preserve browser field casing, scalar types and shape. See `ATS_system/src/data/http-dashboard.ts:89–107,115–119`.

### PDF and gateway errors

Authenticated PDF uses an internal resolver then resource authorization, with positive size ≤5,000,000, content type `application/pdf`, sanitized `Content-Disposition`, exact `Content-Length`, `Accept-Ranges: bytes`, and `Content-Range` on 206. Accept a single closed, open-ended or suffix byte range. Invalid range gives 416 `INVALID_RANGE` with `Content-Range: bytes */<size>`. Google adapter validates upstream status/media type/size/range. Failed streams after headers are terminated. Drive-specific metadata stays internal. Source: `ATS_system/server/routes.ts:130–159`, `ATS_system/server/storage.ts:6–50`, `ATS_system/server/google/drive.ts:21–56`.

- `400 INVALID_REQUEST` (validation), `400 UNSUPPORTED_QUERY` (connected Google filters), `401 UNAUTHENTICATED`, `403 FORBIDDEN` (dashboard-wide or session guard), `404 NOT_FOUND` (missing or denied scoped resource), `405 METHOD_NOT_ALLOWED` (GET-only route handler), `413 REQUEST_TOO_LARGE` / `PDF_TOO_LARGE`, `429 RATE_LIMITED`, `500 INTERNAL_ERROR`.
- Upstream mappings include 502 `INVALID_UPSTREAM_RESPONSE`, `UPSTREAM_REJECTED`, `UPSTREAM_UNAVAILABLE`, `INVALID_PDF_RESPONSE`, `PDF_STORAGE_UNAVAILABLE`; 503 `UPSTREAM_UNAVAILABLE` or `PDF_STORAGE_UNAVAILABLE`; 504 `UPSTREAM_TIMEOUT`; Drive 404 `PDF_UNAVAILABLE`. Synthetic session expiry is eight hours, or 24 hours with remember enabled. Login rate limit supplies `Retry-After`. See `ATS_system/server/errors.ts:1–12`, `ATS_system/server/security.ts:27–45`, `ATS_system/server/admin-session.ts:49–97`, `ATS_system/server/google/apps-script.ts:27–35,94–104` and `ATS_system/server/google/drive.ts:21–56`.

### Express to Apps Script compatibility

Same Apps Script POST entry, body `{action,api_secret,params}`. Usual response success `{success:true,data:object}` or failure `{success:false,code:string}`. Special health has `success,service,version,status,timestamp` at root and current script version string `"1.0"`. This value and AI storage version `"1.0"` are independent of numeric browser `schemaVersion:1`. Gateway caps JSON at 2,000,000 bytes, requires JSON MIME and uses 12-second deadline with approved ContentService redirect. See `GoogleAppScript/DashboardAPI.js:12–31` and `ATS_system/server/google/apps-script.ts:6–35,39–123`.

| Action | Params | Source payload and mapping |
|---|---|---|
| `dashboard_health` | `{}` | Root health object. |
| `dashboard_get_overview` | `{}` | `as_of,reporting_time_zone,range,bucket_days,total_candidates,new_applications,analyzed_resumes,awaiting_resumes,activity,fields,status_counts,recent`. Recent uses snake_case versions of the wire keys. |
| `dashboard_list_candidates` | `{page:number,limit:10\|25\|50}` | `{as_of,items,pagination:{page,limit,total,total_pages}}`. Rows have `candidate_id,full_name,email,phone,city,country,nationality,language,current_title,preferred_field,years_of_experience,education,specialization,skills,application_count,latest_application_id,resume_id,applied_at,analysis_status`. |
| `dashboard_get_candidate` | `{candidate_id:ID}` | `{candidate,total_applications,latest_application,applications}`. Latest carries candidate/application IDs only. History carries IDs, submitted date, preferred field, status, nested resume metadata and sibling `parsed_data`. Parsed fields: `resume_id,language,current_title,years_of_experience,summary,work_experience,education,skills,certifications,languages`. |
| `dashboard_list_ai_tasks` | Page params above | Same page structure plus `status_counts,provider_counts`. |
| `dashboard_get_ai_task` | `{task_id:ID}` | Task structure `task_id,resume_id,candidate_id,candidate_name,candidate_language,application_id,status,provider,model,attempts,queued_at,started_at,finished_at,retry_at,last_error_code`. |
| `dashboard_resolve_resume` | `{resume_id:ID}` | `resume_id,candidate_id,drive_file_id,file_name,mime_type:"application/pdf",file_size:positive_int,page_count:i?,uploaded_at:ts?`. |

Projection references: `GoogleAppScript/DashboardService.js:4–82,135–281`, `ATS_system/server/google/dto.ts:6–214`, `ATS_system/server/google/repository.ts:12–42`. Zod accepts legacy aliases in selected upstream fields (e.g. `id` and `candidate_id`, blank optional timestamps, normalized status/provider, string graduation years). Strict browser data keeps canonical camelCase and string phone numbers. Script projects safe integer legacy phones to strings at the boundary, which cannot restore formatting already lost in Sheets. `RETRY` becomes retrying, `SAVING` becomes processing, and resume `REVIEW_REQUIRED` with valid parsed data becomes completed. Application `NEW` maps through `received`, `UNDER_REVIEW` through `underReview`, and unknown states to null. API issue labels recognized by gateway are `PROVIDER_TIMEOUT`, `DOCUMENT_UNREADABLE`, `UNKNOWN_PROCESSING_ISSUE`. Current Script emits the generic label if last error is present. Preserve case and semantics where the browser relies on them.
