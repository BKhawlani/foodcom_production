# Independent recruitment backend

Python 3.12, FastAPI, PostgreSQL 17, SQLAlchemy, Alembic, an independent database-backed worker, and private filesystem storage. This folder is self-contained. The website and ATS sources are upstream contract references.

- [Local setup](docs/LOCAL-SETUP.md)
- [API inventory](docs/API-REFERENCE.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Implementation and verification report](docs/IMPLEMENTATION-REPORT.md)

The local API binds to 127.0.0.1:8000. Existing environment files are preserved. Use synthetic data and keep provider processing disabled unless explicitly approved. The full local workflow still requires a successful Docker and package-enabled verification run.
