# Candidate authentication (Phase 1)

This phase adds candidate-only authentication to the existing FastAPI service. It does not create ATS candidate/application rows, change the current Careers form, or expose the routes through production Nginx. The API routes can be tested directly on the local API port; an approved rollout must add explicit edge routing later.

## Database and security

Migration `0015_candidate_authentication` adds `candidate_accounts`, `candidate_sessions`, and `candidate_email_tokens`. Emails are case-normalized by the API and checked lowercase by PostgreSQL; email, session digest, and token digest are unique. Accounts have an optional unique FK to `candidates`, left unset by registration. Account status, locale, token purpose, attempt count, and expiry are constrained in PostgreSQL. Session and token records cascade only when an account is removed.

Candidate cookies and tables are independent from staff sessions. Production uses the host-only `__Host-candidate_session` cookie (`Secure`, `HttpOnly`, `SameSite=Strict`); local development uses `candidate_session`. Mutating authenticated requests require the configured candidate origin and the CSRF token returned by the session endpoint. Session and token values are stored only as keyed HMAC digests using `CANDIDATE_TOKEN_HMAC_KEY`.

## Routes

All API responses use the existing `schemaVersion` envelope except `204` responses.

- `POST /api/candidate/accounts` — `{ "email": "person@example.com", "password": "Long Pass 123", "locale": "en" }`; returns `202 { "schemaVersion": 1, "data": { "accepted": true } }` without indicating whether the email already existed.
- `POST /api/candidate/email-verification/request` — `{ "email": "person@example.com" }`; same generic accepted response. Resend cooldown and rate limits apply.
- `POST /api/candidate/email-verification/confirm` — `{ "email": "person@example.com", "code": "123456" }`; returns `204` on success.
- `POST /api/candidate/session` — `{ "email": "person@example.com", "password": "Long Pass 123" }`; returns `201`, sets the candidate cookie, and provides `email`, `verifiedAt`, `expiresAt`, and `csrfToken` in `data`.
- `GET /api/candidate/session` — returns the authenticated candidate session view.
- `DELETE /api/candidate/session` — requires `Origin` and `X-CSRF-Token`, revokes the server session, clears the cookie, and returns `204`.
- `POST /api/candidate/password-recovery` — `{ "email": "person@example.com" }`; always returns the generic accepted response.
- `POST /api/candidate/password-recovery/confirm` — `{ "token": "<64 lowercase hex characters>", "password": "New Long Pass 456" }`; returns `204`, revokes all candidate sessions, and sends a localized change notice.

Passwords must be 12–256 characters and contain letters and numbers. Login and token errors are generic. OTPs are six digits, single use, expire after 600 seconds by default, have a 60 second resend cooldown, and are limited to five attempts. Password reset tokens expire after 900 seconds.

## Email configuration

Email rendering is provider-independent. The SMTP adapter uses STARTTLS with the system certificate store, a 15 second connection timeout by default, and at most two delivery attempts. SMTP errors are logged by sanitized category/template only. Delivery runs in synchronous FastAPI endpoints, which FastAPI dispatches to its worker thread pool; it does not block the async event loop. There is no outbox: a delivery failure leaves an unverified account and a replaceable token, and the candidate can request another code after the cooldown. A successful password reset is not reversed if its confirmation email fails.

Local `.env.example` selects `EMAIL_PROVIDER=mock`; mock delivery never logs or returns codes. Tests monkeypatch the mail adapter and do not send real email. Non-local settings reject mock mode and require a private HMAC key plus configured SMTP credentials.

Templates in `app/modules/identity/candidate_email.py` provide HTML and plain text in Arabic, English, Turkish, and Indonesian. Arabic uses `dir="rtl"`. Recovery links put the token in the URL fragment so browsers do not send it in HTTP requests or Referer headers.

## Local setup

1. Copy `Backend/.env.example` to `Backend/.env` and set the database password/DSNs and a random candidate HMAC key. For local tests, keep `EMAIL_PROVIDER=mock`.
2. Apply the additive migration and start the local API:

```powershell
docker compose --env-file Backend/.env -f Backend/docker-compose.yml up -d db
docker compose --env-file Backend/.env -f Backend/docker-compose.yml run --rm migrate
docker compose --env-file Backend/.env -f Backend/docker-compose.yml up -d api
```

The migration affects only the database selected by `DATABASE_URL`/`MIGRATION_DATABASE_URL`; inspect those locally before running it. Production migration is not part of this phase.

## Gmail App Password setup

For a real delivery check, configure a Gmail account with 2-Step Verification enabled, then create an App Password in the Google Account security settings. Put the generated App Password in the untracked runtime `.env` as `SMTP_PASSWORD`; set `SMTP_USERNAME` and `SMTP_FROM_EMAIL` to that Gmail address, leave `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, and `SMTP_STARTTLS=true`, and set `EMAIL_PROVIDER=smtp`. Protect the environment file and do not paste the password into source or logs. Gmail test mail remains **pending** until valid credentials exist and the owner approves sending a real message.

## Direct API smoke test

Set `$origin` to the exact configured `CANDIDATE_ALLOWED_ORIGIN`. These calls do not use the corporate-site Nginx proxy, which intentionally has no candidate-auth routes yet.

```powershell
$origin = 'http://localhost:8000'
$headers = @{ Origin = $origin }
$body = @{ email = 'synthetic-candidate@example.com'; password = 'Synthetic Pass 123'; locale = 'en' } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri 'http://localhost:8000/api/candidate/accounts' -Headers $headers -ContentType 'application/json' -Body $body
```

With mocked email, no code is delivered. For API flow tests, the test suite substitutes a synthetic mail adapter; do not enable a production debug response that returns OTPs.

## Verification

The focused test file `tests/test_candidate_auth.py` covers registration and duplicate concurrency, normalized uniqueness, no ATS record creation, OTP expiry/replay/cooldown/attempt lockout/replacement, verified login, disabled/expired sessions, cookie/CSRF/logout and staff-session isolation, password reset and session revocation, SMTP STARTTLS and bounded attempts, sanitized configuration failure, production rejection of mock delivery, and localized RTL/LTR rendering. The shared test fixture applies Alembic migrations in a unique disposable PostgreSQL schema.
