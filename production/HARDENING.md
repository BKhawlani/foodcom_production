# Hostinger readiness

- Use a non-root SSH administrator with key authentication. Confirm a second login before disabling password authentication and direct root login. Restrict SSH to trusted source addresses.
- Proxy both hostnames through Cloudflare. Keep each origin request's Host and TLS SNI on the same configured hostname. Use Full (strict) and valid certificates covering the corresponding names.
- Allow origin HTTPS and any required HTTP redirects only from current Cloudflare IPv4 and IPv6 ranges. Enforce this on the provider firewall or in Docker's forwarding firewall rules. Check published Docker ports separately from UFW. Keep the Nginx trusted IP list synchronized.
- Bypass Cloudflare caching for `/api/*` on both hosts and honor the Admin HTML cache policy. Preserve immutable caching for hashed static assets. Let the origin supply security headers. Keep existing Turnstile host registration and Careers rate rules. Review CSP diagnostics before enforcement, especially PDF.js's reported `eval` probe. Report-Only currently uses browser diagnostics without a remote collector.
- Restrict `.env.production` to the deployment operator with mode `0600`. Restrict TLS directory traversal and private keys to the owner and `TLS_READER_GID` with directory mode `0750` and key mode `0640`. The edge uses UID `101` and that dedicated supplemental group. PostgreSQL uses UID/GID `999`, and private resume storage uses `10001:10001`. Verify restored volume ownership before starting services.
- Keep runtime egress limited to DNS and required HTTPS services at the host or an approved egress proxy. The API needs Turnstile, and the worker needs Gemini and NVIDIA. Keep the database and migration containers on the internal database network.
- Enable Ubuntu unattended security updates. Schedule Docker and image maintenance. Store encrypted database and private-file backups off-host with separate credentials. Verify restore procedures using isolated data.

## Local deployment checks

Use Docker Compose 2.33.1 or later and run from the repository root in a Linux shell. Use only local test certificates, credentials and volumes. Builds may need registry access if dependencies or base images are absent from the cache. Approve that access separately before building with a cold cache.

```bash
fixture_dir="$(mktemp -d)"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
  -subj '/CN=foodcom-public.test' \
  -addext 'subjectAltName=DNS:foodcom-public.test,DNS:foodcom-admin.test' \
  -keyout "$fixture_dir/public.key" -out "$fixture_dir/public.crt"
cp "$fixture_dir/public.key" "$fixture_dir/admin.key"
cp "$fixture_dir/public.crt" "$fixture_dir/admin.crt"
chmod 0750 "$fixture_dir"
chmod 0640 "$fixture_dir"/*.key "$fixture_dir"/*.crt
export TLS_CERTS_DIR="$fixture_dir" TLS_READER_GID="$(id -g)"
export PUBLIC_HOST=foodcom-public.test ADMIN_HOST=foodcom-admin.test
export EDGE_HTTP_PUBLISH=127.0.0.1:18080 EDGE_HTTPS_PUBLISH=127.0.0.1:18443
export API_PROXY_SUBNET=172.30.241.0/28 API_PROXY_ADDRESS_POOL=172.30.241.8/29 NGINX_PROXY_IP=172.30.241.2
export POSTGRES_DB=foodcom_smoke POSTGRES_USER=foodcom_smoke
export POSTGRES_PASSWORD="$(openssl rand -hex 16)"
export DATABASE_URL="postgresql+psycopg://${POSTGRES_USER}:${POSTGRES_PASSWORD}@db:5432/${POSTGRES_DB}"
export MIGRATION_DATABASE_URL="$DATABASE_URL" WORKER_DATABASE_URL="$DATABASE_URL" CAREERS_MODE=off AI_MODE=off
compose04() { docker compose -p foodcom-04a-check --env-file .env.production.example -f docker-compose.production.yml "$@"; }
compose04 config --quiet
compose04 build api website admin
compose04 run --rm --no-deps --pull never nginx nginx -t
compose04 up -d --wait --no-build --pull never
node production/tests/edge-smoke.mjs "$fixture_dir/public.crt"
compose04 down
```

The smoke checks use loopback only. They cover HTTPS redirects, hostname boundaries, hidden paths, security header inheritance, anonymous authentication and private PDF rejection, and cache rules. Keeping Careers and AI off prevents calls to external providers.

## Scans requiring separate approval

```bash
(cd Foodcom_website && npm audit --omit=dev)
(cd ATS_system && npm audit --omit=dev)
uv tool install pip-audit
pip-audit --strict -r Backend/requirements.txt
docker scout cves local://foodcom-v2/backend:production
docker scout cves local://ghcr.io/nginx/nginx-unprivileged:1.30.9-alpine
docker scout cves local://postgres:17-bookworm
```

These scans may contact registries or advisory services. Scan the built website and Admin images as well. Record reviewed image digests before deployment and approve any version changes separately.
