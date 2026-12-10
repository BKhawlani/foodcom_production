# Database schema

Alembic revision 0001_initial creates the schema from a frozen revision-specific snapshot. app/database_schema.py is the runtime SQLAlchemy Core model set. Don’t edit a deployed migration. Generate later revisions with Alembic and review their DDL before use.

| Tables | Relationship and integrity |
|---|---|
| candidates, jobs | Stable text keys accommodate UUIDs and prefixed legacy IDs. Candidate email and phone are neither unique nor merged. |
| applications, application_history | Application references candidate, optional job and a composite resume/candidate owner pair. A database trigger prevents updates to submitted identity, consent, submission time and the candidate/resume link. History retains status changes and note-change events. |
| resumes, resume_extractions | Resume metadata includes private key, hash, byte size, MIME, page count and validation state. Separate versioned JSONB extraction keeps provider/model and review state. One committed extraction per processing job. |
| ai_jobs, ai_attempts | A partial unique index allows one active job per resume. Each attempt is unique by job and attempt number. Due and lease indexes support polling. |
| intake_receipts | Canonical idempotency key, fingerprint, state and application FK. Legacy unresolved receipts may have no application. |
| interviews | Application FK and optional interviewer user FK. Scheduling fields are available for imports. |
| users, roles, permissions, user_roles, role_permissions | Identity and many-to-many grants with immutable built-in role definitions at the API. |
| sessions, password_reset_tokens, rate_buckets | Token digests, lifecycle dates and durable fixed-window throttling state. |
| audit_logs, settings | Server-generated action history and allowlisted settings values. |

Timestamps use timestamptz. Wire values normalize to UTC and reporting groups by configured timezone. Partial resume dates, contacts and legacy identifiers remain text. JSONB supports distinct missing, null and empty arrays. Deletions on jobs and users are soft. File reconciliation removes only aged unreferenced object/stage files after validation. Applicant deletion requires an approved workflow spanning all records and backups.
