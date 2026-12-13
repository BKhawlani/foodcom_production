# FOODCOM production Compose

Run these commands from the workspace root on the Ubuntu VPS. Use a Bash shell and Docker Compose v2. Keep the database and private resume volumes under the same Compose project across updates.

## Configure and start

1. Transfer the approved source and deployment files. `Foodcom_website` and `ATS_system` have independent Git metadata. Before making a unified repository, choose submodules or use clean source copies. The working-tree copies of `ATS_system/pass`, `ATS_system/season code`, and `Foodcom_website/session_code` were moved to the private legacy archive. Keep the archive outside the source upload. Review the nested Git histories before publishing either repository.
2. Create `.env.production` from the template. Set both hostnames and generate the database password with `openssl rand -hex 32`. The template supports separate runtime and migration-owner DSNs. See [backend privileges](Backend/docs/DEPLOYMENT.md) when provisioning those roles. Leave Careers and AI off until their settings are ready.
3. Place `public.crt`, `public.key`, `admin.crt`, and `admin.key` in `certs/` or `TLS_CERTS_DIR`. Use a valid Cloudflare Origin CA or publicly trusted certificate for each configured hostname. Keep the keys readable only by the server administrator. At cutover, point the Cloudflare-proxied DNS records at the VPS, remove any old Worker route that overrides Careers, allow TCP 80 and 443, and select Full (strict). Keep Cloudflare caching bypassed for `/api/*` and Admin Portal HTML. [Full (strict) requirements](https://developers.cloudflare.com/ssl/origin-configuration/ssl-modes/full-strict/)

```bash
if [ ! -e .env.production ]; then (umask 077; cp .env.production.example .env.production); fi
chmod 600 .env.production
${EDITOR:-nano} .env.production
install -d -m 700 certs
# Place the TLS files described above before running the validation command.
dc() { docker compose --env-file .env.production -f docker-compose.production.yml "$@"; }
dc config --quiet
dc pull nginx db
dc --parallel 1 build website admin api
dc run --rm --no-deps nginx nginx -t
dc up -d --no-build
dc ps -a
```

Alembic runs before the API and worker. On a new database, run `dc exec api python -m scripts.bootstrap_admin` to provision the first administrator interactively. Only Nginx publishes ports. Keep its Cloudflare trust list synchronized with the [official ranges](https://www.cloudflare.com/ips/).

Before setting `CAREERS_MODE=live`, configure `PRIVACY_NOTICE_VERSION` and the Turnstile keys for the public hostname. Before setting `AI_MODE=live`, configure the provider credentials and model IDs. Apply environment changes with `dc up -d --no-build api worker`.

Contact intake uses the same public host, Cloudflare cache bypass, Turnstile widget, and Nginx proxy as Careers. The public host exposes only `GET /api/contact/config` and `POST /api/contact/submit` for this feature. Admin uses the existing `/api/admin/` route on the Admin host. The additive Alembic revision `0005_inquiries` runs through the existing migration service.

Keep `CONTACT_MODE=off` in production until the privacy owner approves the basis for processing the form without a consent checkbox. The decision must cover the purpose of the form, the relevant privacy disclosures, retention, and the use of Turnstile and the embedded map. If the owner determines that explicit consent is required, leave intake off until that workflow is approved and implemented. Set `CONTACT_NON_CONSENT_APPROVED=true` only after approval, configure production Turnstile credentials for the public hostname, and then set `CONTACT_MODE=live`. New public submissions leave both consent fields empty. Revision `0006_inquiry_privacy` preserves historical consent records. `CONTACT_PRIVACY_NOTICE_VERSION` is used only to validate explicit consent from older clients.

For loopback-only local testing, use `CONTACT_MODE=synthetic` with Cloudflare's official passing credentials in `CONTACT_TURNSTILE_SITE_KEY` and `CONTACT_TURNSTILE_SECRET_KEY`. These overrides leave Careers credentials intact. `CONTACT_LIMIT` defaults to eight submission attempts per source IP per minute, in addition to Nginx limits. Verify that Cloudflare proxies the public host to the VPS and bypasses caching for `/api/*`. [Turnstile test credentials](https://developers.cloudflare.com/turnstile/troubleshooting/testing/)

Grant `inquiries.read` to staff who may see the inbox, archive, and inquiry audit history. Grant `inquiries.manage` to staff who may change status, assign, archive, or add notes. The built-in Super Admin role is required for individual and bulk deletion, trash access, restoration, and permanent deletion. The existing `inquiries.delete` and `inquiries.purge` grants are reserved to that role. Permanent deletion removes the inquiry, notes, and read markers. The audit log retains the action, actor, and internal inquiry ID. Dashboard totals include the inbox and archive. The unread indicator counts the signed-in user's unread inbox items.

The Contact page uses responsive WebP variants configured in `Foodcom_website/src/config/contact.ts`. The original photo stays beside its derivatives. The official telephone, directions URL, and Google Maps iframe URL are in `Foodcom_website/src/config/company.ts`.

## Stop and update

```bash
# Stop while keeping containers and persistent volumes.
dc stop

# After copying a reviewed release and taking a paired backup, build first.
dc pull nginx db
dc --parallel 1 build --pull website admin api
dc stop api worker
dc up -d --wait db
dc run --rm --no-deps migrate
dc up -d --no-build
dc up -d --no-deps --no-build --force-recreate --wait nginx
dc exec -T nginx nginx -t
dc ps -a
```

## Paired backup

Run during a maintenance window. Stopping API and worker writes keeps the database dump and private resumes aligned. Keep the resulting pair encrypted off-server.

```bash
(
  set -e
  umask 077
  backup_dir="$PWD/backups/$(date -u +%Y%m%dT%H%M%SZ)"
  mkdir -p "$backup_dir"
  sudo install -d -m 0700 -o 10001 -g 10001 "$backup_dir/private"
  trap 'dc start api worker' EXIT
  dc stop api worker
  dc exec -T db sh -ec 'exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-acl' > "$backup_dir/database.dump"
  dc run --rm -T --no-deps -v "$backup_dir/private:/backup" api python -m scripts.backup_files create /backup/objects.tar.gz
  dc run --rm -T --no-deps -v "$backup_dir/private:/backup:ro" api python -m scripts.backup_files verify /backup/objects.tar.gz
  (cd "$backup_dir" && sudo sha256sum database.dump private/objects.tar.gz > SHA256SUMS)
  printf '%s\n' "$backup_dir"
)
```

## Restore into empty volumes

Use a new project name and a separate `.env.recovery` with matching database settings and unused proxy network ranges. For example, use `API_PROXY_SUBNET=172.30.241.0/28`, `API_PROXY_ADDRESS_POOL=172.30.241.8/29`, and `NGINX_PROXY_IP=172.30.241.2` if those ranges are free. Supply a database-owner DSN for recovery verification. Keep its API, worker and Nginx stopped while restoring.

```bash
set -eo pipefail
backup_dir=/absolute/path/to/one/backup
recovery_project="foodcom-recovery-$(date -u +%Y%m%d%H%M%SZ)"
recovery() { docker compose -p "$recovery_project" --env-file .env.recovery -f docker-compose.production.yml "$@"; }
(cd "$backup_dir" && sudo sha256sum -c SHA256SUMS)
recovery up -d --wait db
sudo cat "$backup_dir/database.dump" | recovery exec -T db sh -ec 'exec pg_restore --exit-on-error --single-transaction --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
recovery run --rm -T --no-deps -v "$backup_dir/private:/backup:ro" api python -m scripts.backup_files restore-empty /backup/objects.tar.gz
recovery run --rm -T --no-deps api python -m scripts.verify_database_objects
recovery run --rm -T --no-deps migrate
```

Keep copied backup directories readable by container UID 10001 for the private-file restore. The existing production volumes stay in their original project. After validating recovery and configuring its live domains and certificates, use the following only at the planned cutover.

```bash
dc stop nginx api worker
recovery up -d --no-build
recovery ps -a
```
