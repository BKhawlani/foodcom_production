# Implementation roadmap

**Inferred proposal.** Numbered phases are planning gates. Phase 01 is the source audit, and approval is required before implementation. No production system change is part of this audit.

| Phase | Work | Acceptance gate |
|---|---|---|
| 02 Foundations and contract harness | Resolve blockers in [open questions](10-OPEN-QUESTIONS-AND-RISKS.md). Define module ownership, DTO parity fixtures, error mapping, architecture decision records, initial DB model and local isolated Compose foundation. Confirm HTTP route ownership and app marker. | Approved decision log and contract baseline. Synthetic test environment boots with separate secrets and no production dependency. |
| 03 Intake, identity and private files | Implement compatible config/apply, approved consent, safe PDF pipeline, idempotency transaction, private storage and durable queue outbox stub. Provision role-scoped sessions and PDF delivery. | Repeated key with identical canonical payload returns one stored receipt under concurrent requests and connection failure. PII-safe logs, rate limits, sandbox boundaries and range requests verified. |
| 04 Durable AI processing | Add dispatcher, worker lease/token recovery, provider adapters, structured extraction and safe review semantics. Compare approved bilingual synthetic fixtures and fault cases. | Provider 503 fallback, 429 policy, timeouts, corrupt PDFs, fabricated/partial output and interruption/restart exercised with mocks. DB produces one committed result and recovers broker loss. |
| 05 Dashboard parity | Connect existing SPA to compatibility API, preserve auth, statistics, history/detail, queue monitor, bytes and locale behavior. Test read-only contract and nulls/IDs. | Browser and API parity in EN/AR with synthetic and approved migration fixtures. No silent local/mock fallback, no UI redesign. |
| 06 Migration rehearsal and staging | With approval, collect metadata and build replayable import. Run synthetic rehearsal, staging load and restore test. Profile capacity and validate target production VPS independently. | Counts, file hashes, FKs, receipt replay and job ownership reconcile. PII controls, incident ownership, rollback plan and recovery targets signed off. |
| 07 Cutover and stabilization | Via approved change window, run final snapshot/delta, route intake to verified new origin, move worker ownership and monitor. Keep rollback entry points and reconcile pre-cutover receipts. | Consistent public receipt success, PDF access, reporting and task health. Reconcile accepted records over agreed observation window before retiring legacy integration. |
| 08 ATS enhancements and CMS | Approve real status transitions, interactive search/filters, manual retry, recruitment workflow, notifications and CMS independently. Prepare reusable independent deployment recipe for IKRAM after FOODCOM validation. | Product acceptance, security policy and compatibility/versioning reviewed separately. |

## Evidence-backed test plan

| Layer | Scenarios and source anchors |
|---|---|
| Contract | Freeze receipt shape and localized readiness/errors from `Foodcom_website/src/services/recruitment.ts:30–118`. Replay DTO examples against browser Zod in `ATS_system/src/data/http-dashboard.ts:15–135`. Exercise unknown/nullable dates, phone as string, source IDs, enum mapping, envelopes, query strictness and selected-resume coherence. |
| Transaction and storage | Same-key race and hash conflict, lost response, concurrent requests, partial write, storage interruption and orphan cleanup. Resume can use both older flat metadata and newer image fields. Evaluate signaled failures before/after DB commit. `GoogleAppScript/Idempotency.js:56–175`, `GoogleAppScript/Storage.js:74–128,196–372`. |
| Security | Origin/CSRF, session expiry, account scope, unauthenticated/unauthorized ranges, HTTP cache, filename sanitization, validation and quarantined files. Cover source controls from `ATS_system/server/admin-session.ts:22–103`, `ATS_system/server/routes.ts:130–159`, `Foodcom_website/server/careers.ts:267–362`. |
| Worker | Simulate repeat delivery, provider overload, timeout, unknown output, render crash, PDF missing, lease expiry, old worker racing a replacement, Redis loss and recovery. Compare projected status with `GoogleAppScript/AIWorker.js:18–317`, `GoogleAppScript/DashboardService.js:120–128,193–225`. |
| Browser | Arabic, English, Turkish and Indonesian careers progress and failure/success, RTL and application reference. Recruiter login, expiring session, list/page, candidate history and PDF ranges/download. Reuse existing Playwright fixture patterns from `Foodcom_website/tests/careers-submission.spec.ts` and `ATS_system/tests/e2e/google-admin.spec.ts`. |
| Operations | Synthetic load and 30 GB capacity test, disk exhaustion behavior, controlled sharing and logs, alerts, rolling migration, restore and failback rehearsal involving both DB and referenced objects. |

## Cutover guardrails

- Practice route flip and revert using staging routes, synthetic receipts and duplicate retry across the boundary. Retain previous frontends and origin mapping.
- Establish a bounded write pause, or an approved reconciliation protocol where a write pause is unavailable. Snapshot and reconcile legacy row and Drive file totals. Transfer only approved pending jobs, with a single worker owner. Confirm age/expiry of legacy idempotency records before accepting target writes.
- Define stop conditions for receipt errors, missing documents, permission mismatches, queue lag and reconciliation failures. Define the pre-write rollback and post-write data-preserving recovery procedures separately, as new receipts and objects change the rollback requirements.
- Validate through synthetic traffic first. Live access, migration, cutover and legacy changes require their own approvals. Phase 02 starts only after explicit user approval.
