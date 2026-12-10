# Frontend integration

The implemented V2 setup, routes, and test commands are in [Frontend integration](../../Documentation/11-FRONTEND-INTEGRATION.md). The notes below describe the original compatibility baseline.

Careers remains same-origin. Point /api/careers/config and /api/careers/apply at the new backend when rollout is approved. The new API consumes the existing JSON and PNG page fields, verifies Turnstile itself and keeps the legacy receipt shape and canonical fingerprint. Existing browser status mapping uses 409 for conflicts. Continue sending the PNG fields until a jointly released PDF-only version is enabled. The original PDF is authoritative for AI.

For ATS, route /api/dashboard and /api/account to the same-origin backend. Serve the legacy connected HTML marker temporarily if testing the unchanged SPA. The existing implementation uses the Google marker to disable candidate-search/task filters and date ranges and to select the admin session contract. A later frontend change can use a backend-neutral connected marker and enable backend-supported controls. Synthetic markers retain their own fixture semantics.

The compatibility layer returns existing camelCase DTOs and numeric schemaVersion 1. The integration diagnostic returns appsScript and drive as null and adds real database and private storage status. Replace legacy provider-specific diagnostic labels where consumed. Existing PDFs are served via the same authenticated path with ranges. Use the protected admin endpoints in a separate ATS frontend task for user, role and write controls.

No website or dashboard source changes were made. Parity against a running backend and unmodified frontends remains a release gate.
