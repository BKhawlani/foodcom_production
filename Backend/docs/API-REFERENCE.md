# API reference

OpenAPI is served at GET /docs and GET /openapi.json. All protected JSON success responses use schemaVersion 1 and data. Errors include error.code and error.requestId. Careers has its legacy success and error bodies. Logout and revocation return 204 where indicated. PDFs are binary 200/206 with 416 for invalid ranges.

| Surface | Methods and paths |
|---|---|
| Health | GET /, /health, /health/database |
| Public Careers | GET /api/careers/config, POST /api/careers/apply |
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

Candidate listing accepts page, pageSize, q and optional field. AI task listing additionally accepts status and provider. Overview accepts range 7, 30, 90 or all. Candidate details accept applicationId. PDF accepts disposition inline or attachment and one Range. Page sizes are 10, 25 or 50 for dashboard lists. User and role lists have search and bounded page size.

Jobs start CLOSED, require explicit activation and soft deletion closes intake without removing history. NEW or RECEIVED can move to UNDER_REVIEW or CLOSED. UNDER_REVIEW can move to CLOSED. Reopens and invented hiring stages are outside the current workflow. Notes are current operational values and record a dated history event. Manual retry creates a fresh job after prior terminal failure, preserving the original job and attempts.
