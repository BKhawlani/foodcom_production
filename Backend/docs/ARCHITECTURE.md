# Architecture

One modular FastAPI application runs with a separate Python worker and PostgreSQL 17. Application and worker share PostgreSQL and the private file volume. The migration container runs Alembic before the two long-running processes start.

- app/compatibility implements the existing Careers and Dashboard wire protocols.
- app/modules/identity owns sessions, roles, permissions and administration.
- app/modules/recruitment owns job and application writes and operational candidate corrections.
- app/modules/files stores validated PDFs and provides bounded subprocess rendering for AI.
- app/modules/resume_ai owns provider transport, prompt and result normalization.
- app/workers owns durable queue execution with PostgreSQL leases and fencing.
- scripts contains administrator bootstrap, offline import, reconciliation and backup tools.

Intake protects the receipt key under a transaction-scoped advisory lock. After PDF validation, content is privately staged and atomically promoted. Candidate, application, resume, receipt and queue rows commit together. Orphan cleanup handles the file/transaction gap with a grace period and the corresponding storage advisory lock.

Each deployment owns its configuration, database, credentials and volumes. Future CMS modules can share IAM, sessions, audit and settings within the deployment. Public media will require a separate storage and serving policy.
