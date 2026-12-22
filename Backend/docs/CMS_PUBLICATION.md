# Local CMS website publishing

The Admin Portal queues the exact saved draft revision through `/api/admin/cms/publications`. A dedicated `cms-publisher-worker` exports that immutable revision, builds the static Astro site with preview mode disabled, validates the 17 route outputs and every asset, stages a checksummed release, atomically swaps `website_dist/current`, then updates the CMS published pointer and audit log. If the database commit is interrupted after activation, the worker reconciles the activated release on its next pass. A failed build leaves the previous `current` link and published pointer intact.

The worker is separate from both the ATS worker and preview worker. Its root filesystem is read only, it runs as UID 10001, and it has access to CMS media read only plus the dedicated `website_dist` volume. On startup it repairs the existing release modes: volume/release parent traversal is `0711`, public site directories are `0755`, public files are `0644`, release manifests and publisher-only work paths are `0600`/`0700`. The local `cms-website` Nginx service runs as UID 101, mounts the volume read only, serves from `current/site`, and only proxies `/api/careers/*` and `/api/contact/*`; other `/api/*` paths return 404. Normal published pages use the production form behavior and contain no preview notice or submission restriction.

## Local startup

From the project root, build only the affected API, migration, and publisher images, apply the additive migration, then start the API and worker:

```powershell
docker compose -f Backend/docker-compose.yml build api migrate cms-publisher-worker
docker compose -f Backend/docker-compose.yml run --rm --no-deps migrate
docker compose -f Backend/docker-compose.yml up -d api cms-publisher-worker
```

After a first successful publication creates `website_dist/current`, start the local read only website server:

```powershell
docker compose -f Backend/docker-compose.yml up -d cms-website
```

The website is available at `http://localhost:4340`. The API uses `CMS_WEBSITE_ORIGIN` for the public Careers and Contact form origin; it defaults to `http://localhost:4340`. Do not start Nginx before a first release if you want to avoid an expected empty-volume 404.

The database migration adds only `cms_publication_jobs` and its queue/active-job indexes. It does not change existing CMS revision pointers. Old releases are retained; release pruning and rollback UI are not part of this phase.

## Isolated publication tests

`Backend/scripts/run_isolated_publication_tests.py` derives the local PostgreSQL connection without printing it, switches only the database name to `recruitment_test`, and mounts the current tests into the API image. The test fixture creates and drops a unique schema inside that database. The real Astro publication integration uses a per-test temporary `website_dist` directory, never the active named volume.

```powershell
rtk python Backend/scripts/run_isolated_publication_tests.py
rtk python Backend/scripts/run_isolated_publication_tests.py "concurrent_publication or failed_build or interrupted_activation"
```
