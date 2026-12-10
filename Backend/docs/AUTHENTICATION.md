# Authentication

Run the interactive administrator bootstrap after migrations. It refuses a second bootstrap. Session IDs are random 256-bit opaque tokens, stored in PostgreSQL as SHA-256 digests. Host-only HttpOnly SameSite=Strict cookies are Secure in staging or production. Local development may use HTTP on a configured loopback origin.

Login requires the exact dashboard origin and valid credentials. Argon2id hashes use 64 MiB memory, three passes and two lanes. Login limits are applied by account and by the trusted network peer. Client disconnects and invalid login do not confer access. A normal session expires in eight hours. Remembered sessions use an explicit eight-hour cookie lifetime instead of a browser-session cookie. All state-changing authenticated routes check the exact Origin and X-CSRF-Token. Users and permission assignments are checked on every protected request.

Password changes revoke sessions and other pending reset tokens. Administrative reset issues a single 15-minute token in a privileged no-store response. Deliver it privately to a verified user through an approved channel and have them redeem it via POST /api/account/reset-password. Tokens are revocable and consumed atomically. There is no email delivery capability. Avoid copying reset values into logging, tickets or URLs.
