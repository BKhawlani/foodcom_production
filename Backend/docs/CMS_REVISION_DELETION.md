# Permanent CMS revision deletion

Historical CMS revisions can be permanently deleted only through the authenticated Admin Portal revision history and the dedicated `cms.revisions.delete` permission. Migration `0012_cms_revision_deletion` grants this permission to Super Admin only. Current draft and published pointers are rejected by both the API and the deletion worker.

The API stores a durable deletion job pinned to the exact revision ID and number. The isolated `cms-revision-deletion-worker` removes only direct preview output directories and website release directories referenced by that revision's jobs. It rejects traversal, symlinks, unexpected release roots, and the release targeted by `website_dist/current`. The publisher and deletion worker serialize their website release filesystem operations with `.release-operation.lock`.

After filesystem cleanup, a worker transaction rechecks content pointers and active preview/publication jobs, removes the revision's media-reference rows and terminal dependent job rows, and deletes the immutable revision only when the transaction-local deletion job matches the database trigger guard. Shared `cms_media` rows, CMS media files, and original images are not touched. The same transaction completes the tombstone and writes `cms.revision.deleted` with the actor, revision number, timestamp, and cleanup counts.

Jobs use leases and idempotent cleanup. An interrupted worker resumes from its durable stage after lease expiry. Unsafe paths fail closed. A failed revision remains in history and can be explicitly submitted again after the cause is resolved.

Preview expiration and any future automatic release retention may remove generated website artifacts only. CMS revision deletion remains an explicit, confirmed administrative action.

Local worker startup after applying migrations:

```powershell
docker compose -f Backend/docker-compose.yml up -d api cms-publisher-worker cms-revision-deletion-worker
```

Focused isolated verification:

```powershell
python Backend/scripts/run_isolated_publication_tests.py revision-deletion
```
