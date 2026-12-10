# Implementation report

The new source lives under Backend, with the non-root API/worker image, schema migration, independent PostgreSQL queue and an isolated test Compose profile. See [API inventory](API-REFERENCE.md), [database relationships](DATABASE-SCHEMA.md) and [permissions matrix](PERMISSIONS-MATRIX.md).

## Verification status

- Four Python 3.12 standard-library checks passed. They cover Python syntax, the frozen schema snapshot, backup checksum inventory and required source modules.
- Migration SQL ran in an isolated PostgreSQL 18.3 single-user cluster. It created 20 tables, seeded five roles and 21 permissions, exercised a synthetic job claim, and verified the consent-immutability trigger. This was a PostgreSQL smoke test using the migration SQL, without the Alembic runner.
- Cached dependencies supported separate in-process checks for root, health, docs, OpenAPI and closed intake. Argon2 was substituted in that route-only harness and the database was unused. Additional no-network smoke checks passed for mixed-language normalization, Gemini success, Gemini 503 retry with NVIDIA fallback, and provider rate limiting using HTTPX mock transports. The fallback renderer was substituted for that test.
- The sandbox service identity was denied access to both Docker Desktop engine pipes and WSL. Docker Compose configuration validation was available. The daemon could not start or inspect the requested containers.
- The PyPI dependency resolver failed with Windows socket permission error 10013. requirements.txt contains exact pins, pending full resolver and wheel verification in an approved environment.
- PostgreSQL 17 startup, Alembic against a running PostgreSQL 17 DB, application health, administrator login, live browser DTO compatibility, mocked AI pipeline inside the worker container, and the isolated backup/restore exercise still require execution. No external AI provider or applicant data was used.

The full definition of done is still open until the Docker and Pytest verifications pass. Use the exact commands in [local setup](LOCAL-SETUP.md) and [backup](BACKUP-RESTORE.md).
