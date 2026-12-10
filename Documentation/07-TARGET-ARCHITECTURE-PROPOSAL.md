# Target architecture proposal

**Inferred recommendation.** Use a cloud-agnostic FastAPI modular monolith, PostgreSQL as the authoritative record, Celery on Redis for execution, private persistent storage and Nginx for serving and proxying. Reuse the code for IKRAM through independent deployments, databases, credentials, storage, hostnames and users. Keep brand, default locales, timezone, notice versions, domains and model choice in typed deployment configuration. No tenant IDs, shared tenant tables or tenant routing.

```mermaid
flowchart LR
  P[Public Astro site] --> N[Nginx / same-origin routing]
  H[Recruiter React ATS] --> N
  N --> F[FastAPI modular monolith]
  F --> DB[(PostgreSQL)]
  F --> S[(Private file storage)]
  DB --> O[Outbox dispatcher and recovery]
  O --> R[(Redis broker)]
  R --> W[Celery workers]
  W --> DB
  W --> S
  W --> AI[Gemini / NVIDIA]
```

## Application boundaries

Use a single Python distribution and separately runnable API, dispatcher and worker processes. Each module owns its rules, interfaces and data access. Shared components cover configuration, transaction management, request/error envelopes and telemetry.

| Proposed module | Responsibilities and source evidence |
|---|---|
| `identity` | User lifecycle, role grants and server sessions. Preserve dashboard login DTOs. Current configured admin and cookie contract in `ATS_system/server/admin-session.ts:17–105`. |
| `recruitment` | Jobs, candidates, intake, application state, consent, receipts and reporting. Explicit orchestration calls files and AI job services. `GoogleAppScript/ApplicationService.js:2–310`, `GoogleAppScript/Idempotency.js:2–175`. |
| `files` | Object metadata, validation and state, storage adapter, PDF range delivery and retention. `GoogleAppScript/Storage.js:17–372`, `ATS_system/server/routes.ts:130–159`. |
| `resume_ai` | Extraction, durable task execution, prompts and providers. Results attach to resume and preserve identity provenance. `GoogleAppScript/AIWorker.js:18–317`, `GoogleAppScript/ResumeParser.js:34–210`. |
| `audit` | Durable access and business events, safe request correlation and scoped access. `ATS_system/server/routes.ts:63–74`, `GoogleAppScript/Database.js:123–131`. |
| `compatibility` | Careers and ATS v1 formats including explicit nulls, states, errors, session and PDF streaming. `Foodcom_website/src/services/recruitment-contract.ts:1–24`, `ATS_system/src/data/http-dashboard.ts:15–135`. |
| Future `content`, `media`, `integrations` | Independent domain permissions and lifecycles over the platform. Content never receives private ATS data. |

## API and data

- **Compatibility.** Keep the two careers paths and dashboard APIs in [API contracts](02-API-CONTRACTS.md). Preserve connected, read-only UI affordances. When serving an unchanged ATS bundle, provide its expected connected HTML marker until a coordinated adapter release introduces a neutral marker. Prove the page cannot fall through to mock mode. Place new writes behind explicit versioned endpoints after workflow approval.
- **Boundaries.** Strict Pydantic where applicable, bounded streamed JSON and compatibility exception handlers. Limit request body at proxy and app. Authorize scope before returning user data or file bytes. Keep a minimal public liveness endpoint and separately protect detailed readiness/metrics. Use the Apps Script protocol only for temporary transition paths that need it.
- **PostgreSQL.** Module-owned tables or schemas in one database per instance. Enforce real FKs, jointly consistent application/resume ownership and unique scoped idempotency keys. Apply SQLAlchemy with transaction-scoped services and Alembic using a separate migration credential. Read ATS metrics against consistent snapshots, index stable ordering and keep date-only reporting labels, UTC instants and source date text distinct. See [schema proposal](03-CURRENT-DATABASE-SCHEMA.md).
- **File/DB consistency.** Decode, hash and stage bounded uploads durably outside static roots. Promote files via atomic same-filesystem move or verify object-store write before committing the transaction that references them as available. Commit candidate, application, document, job, outbox and final receipt together. Track stage/promote state or use recoverable deterministic keys, and sweep unreferenced files after a grace period. Verify ownership and absence of references before deletion. If expensive validation is asynchronous, mark quarantine and withhold file/AI access until cleared. Decide whether receipt denotes durable intake with validation pending or a fully validated application, and agree on compatibility, user handling and recovery.
- **Same-key behavior.** Fingerprint normalized immutable business fields and uploaded bytes, including legacy ordered image hashes and filename semantics where replay compatibility requires them. Keep challenge metadata outside the fingerprint. Unique key plus transaction arbitration permits one receipt. Return the original receipt for matching replay and a stable conflict for differing input, with bounded handling of a concurrent in-flight submission. Candidate deduplication needs its own product rule.

## Durable processing

1. Commit business mutation, job row and outbox event together. Index due jobs and outbox state. Broker payload carries job/event IDs only.
2. Dispatcher claims due rows in short `FOR UPDATE SKIP LOCKED` batches and commits claims before network I/O. Mark dispatched after publish. A crash between publish and marking can duplicate delivery. Reconciliation republishes missed due jobs on a bounded schedule. Keep retry timestamps in PostgreSQL. [PostgreSQL locking clause](https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE)
3. Worker conditionally claims eligible state and records a unique token/version, owner, attempt and lease expiry. Renew within bounded worker time where needed. Writes to extraction, projections and completion must match the active token. Persist one result per job/schema generation and atomically advance job and derived state. Provider calls may repeat after ambiguous failures, so meter cost and use provider request correlation where available.
4. Use late acknowledgments where verified, bounded network/process timeouts, low prefetch and broker visibility exceeding maximum normal execution. Keep delayed jobs and durable status in the DB. Redis loss, worker termination and publish/commit gaps must be detected by the reconciler. [Celery task idempotency](https://docs.celeryq.dev/en/stable/userguide/tasks.html) · [Celery Redis caveats](https://docs.celeryq.dev/en/latest/getting-started/backends-and-brokers/redis.html)
5. Release raw provider payloads after normalization, retain attempt metadata and safe error labels, require review for partial or unverified extraction, and alert on backlog age, expired leases, quota failures and blocked documents.

## Storage and authentication

Start with private persistent filesystem storage if capacity, backup and recovery checks pass. Use opaque object names outside static roots and Nginx internal transfer or bounded app streaming after ownership authorization. Preserve 206/416 and inline/download semantics. Use separate restricted volumes or buckets for ATS and future public media. Back up database and the corresponding object inventory with checksums and test a paired restore. Add a portable S3-compatible adapter if volumes or multi-host needs justify it.

Use same-origin Secure/HttpOnly host-only session cookies and opaque random IDs with shared revocable server-side state. Adopt vetted password hashing or approved OIDC and require MFA for privileged users where supported. Keep compatible JSON fields (`expiresAt` epoch milliseconds, CSRF token and email), origin guard and CSRF on writes. Apply individual permissions and candidate/resume scope, privacy-safe audit, no shared cache for protected content, isolated PDF renderer and controlled AI egress. Use independent secrets per environment. See [security audit](05-SECURITY-AUDIT.md).

## Deployment, stack and verification

- **Staging.** User reports Ubuntu 24.04 LTS EC2 m7i-flex.large, 2 vCPU, 8 GB RAM, 30 GB, secured SSH/UFW, Docker/Compose and `/opt/foodcom`. This is unverified. Compose can run Nginx, API, PostgreSQL, Redis, dispatcher and worker. Begin with one render/AI concurrency slot and a small API process count, then use measurement to set limits. Keep DB/Redis on a private network. Budget for PDFs, derivatives, PostgreSQL/WAL, logs and images. Encrypt off-host backups and verify restore. Production uses a separate VPS with portable environment configuration.
- **Cloudflare.** Keep optional CDN/WAF and Turnstile with public site and dashboard same-origin routes. Protect direct origins, validate proxy headers, apply TLS and cache public static assets only. Use isolated staging hostnames, credentials, data and indexing policy.
- **Stack.** No proposed platform element needs replacement initially. Add a PostgreSQL driver such as psycopg, bounded HTTP client, vetted session/password support, PDF parsing/rendering sandbox, approved scanning and structured telemetry/testing tools. Pin supported versions at implementation. Redis is transport and optional short-lived coordination. PostgreSQL owns durable schedule, receipts and state. No Kubernetes, AWS-specific application service or search cluster for baseline.
- **Tests.** Seed contract tests from `ATS_system/src/data/http-dashboard.test.ts`, `ATS_system/server/gateway.test.ts`, `Foodcom_website/worker/careers.test.ts` and `Foodcom_website/tests/careers-submission.spec.ts`. Add transaction/concurrency, fault injection, storage ranges, authz, XLS/CSV import and browser parity using synthetic fixtures and mocked providers. Test interrupted upload, uncertain response, worker death before/after commit, Redis loss, import replay, malformed documents and restore.
- **Cutover and rollback.** Rehearse final delta and one active intake owner. Preserve receipts across the boundary and assign only one processing owner to imported pending jobs. Use reversible routing and expand/contract schema updates. Before first target write, return routing to legacy if gates fail. After target writes, preserve new applications, receipts and files, stop conflicting activity, and reconcile/backfill before moving authority. Prefer forward repair if rollback would strand accepted IDs. Agree RPO/RTO, incident responsibilities and the post-write rollback decision before opening traffic. See [roadmap](09-IMPLEMENTATION-ROADMAP.md).
