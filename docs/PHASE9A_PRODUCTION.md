# Phase 9A production preparation

This phase changes local deployment files only. It does not deploy, provision volumes on AWS,
alter Cloudflare, or retire the legacy website container.

## Local validation

```powershell
docker compose --env-file .env.production.example -f docker-compose.production.yml config --quiet
```

The production `cms-worker` uses `Backend/Dockerfile.preview` so one non-root image contains
Python, Node, Astro, and the locked website dependencies. It has a read-only root filesystem,
1.5 CPU / 3 GiB limits, and mounts CMS media read-only, previews writable, and website releases
writable. API gets CMS media writable and preview/release storage read-only. Edge Nginx gets only
the website release volume read-only. ATS Worker retains its existing image, queue, and private
resume volume.

## First production bootstrap

Run this only after Phase 9B reviews the release, backs up the database and existing persistent
volumes, and confirms the worker image's website source matches the currently deployed website.
Keep `.env.production` mode `0600`. Never restore a development database into production.

1. Build the production images and apply the additive migrations while Nginx still serves the
   legacy `website` service. Existing PostgreSQL and private files volumes remain mounted.
2. Validate and seed the currently deployed source baseline. The initializer is idempotent and
   returns `already-initialized` without changing any existing CMS revision:

   ```sh
   docker compose --env-file .env.production -f docker-compose.production.yml run --rm --no-deps cms-worker \
     python -m scripts.initialize_cms --website-root /srv/Foodcom_website --dry-run
   docker compose --env-file .env.production -f docker-compose.production.yml run --rm --no-deps cms-worker \
     python -m scripts.initialize_cms --website-root /srv/Foodcom_website --apply --confirm-production
   ```

3. Review the media migration report, then run it with an explicit writable override for the
   dedicated media volume. The override should name the exact `cms_media` volume reported by
   `docker volume ls`; it must not name private files or PostgreSQL storage:

   ```sh
   docker compose --env-file .env.production -f docker-compose.production.yml run --rm --no-deps \
     --volume <compose-cms-media-volume>:/data/cms-media:rw cms-worker \
     python -m scripts.migrate_cms_media --website-root /srv/Foodcom_website --apply --confirm-production
   ```

   The dry run is the same command without `--apply --confirm-production`. It copies only
   registered public legacy images, checks source paths and checksums, and leaves originals in
   place. Its CLI rejects writes unless `APP_ENV=production` and the confirmation flag are both
   present (or the database is the isolated `recruitment_test`).
4. Queue the initial release from the existing saved draft through the normal durable Publisher
   Worker. This command does not alter draft or published pointers:

   ```sh
   docker compose --env-file .env.production -f docker-compose.production.yml run --rm --no-deps cms-worker \
     python -m scripts.queue_initial_cms_release --confirm-production
   docker compose --env-file .env.production -f docker-compose.production.yml run --rm --no-deps cms-worker \
     python -m scripts.queue_initial_cms_release --apply --confirm-production
   ```

5. Verify the publication job is `published`, `website_dist/current` points to its validated
   release, and all locale routes and assets return 200. The edge has a named fallback to the
   legacy website while `current` is absent or a requested file is absent. Keep `website` until
   this verification and the post-cutover observation window are complete.

Nginx reads `current/site` directly and has `open_file_cache off`, so atomic symlink changes and
rollback are visible without an Nginx restart. The old website service remains available as a
fallback; Phase 9B must be the separate approval to retire it.

## Cloudflare cache purge

Disabled unless `CMS_CLOUDFLARE_PURGE_ENABLED=true`. The worker needs a Cache Purge token scoped
to the configured zone only. Set `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_API_TOKEN`, and
`CMS_PUBLIC_CACHE_HOSTS` in the protected runtime environment. Do not commit a real token or use
one in local tests.

Publication and rollback insert a durable purge outbox row in the same database transaction as
their successful activation. Purge errors and retries are tracked independently; they never
change publication status or trigger a release rollback. Worker retries are bounded by
`CMS_CACHE_PURGE_MAX_ATTEMPTS`; requests are sent in batches of at most 30 URLs. The URL set
covers all four locale home, Careers and Contact pages, their slash variants, sitemap, HTTP to
HTTPS redirect variants, and all configured public hostname aliases. Query-string cache keys
must not be configured for these HTML pages; use the supplied HTML revalidation headers and
keep authenticated/API responses on existing private no-store paths.

CMS media variant URLs include unique UUID paths and are served with immutable caching. They are
not included in purges. Retention remains three successful releases, and no content revision or
shared media is removed by that policy.

## Storage and resources

Compose provisions `cms_media`, `cms_previews`, and `website_dist` separately from `postgres_data`
and `private_files`. CMS builds stop before export/build if less than `CMS_BUILD_MIN_FREE_MIB`
(default 2048 MiB) remains. Keep Docker local logging at 10 MiB × 3 files per service. The CMS
worker has 1.5 CPU and 3 GiB maximum; together with PostgreSQL (1 GiB), API (1.5 GiB), ATS Worker
(1 GiB), Nginx, and OS reserve, this fits an 8 GiB host as limits rather than reservations. CPU
limits can oversubscribe the 2 vCPU host, but CMS and ATS workers are separately capped and the
unified CMS scheduler permits one CMS operation at a time.
