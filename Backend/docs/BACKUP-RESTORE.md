# Backup and restore

Pair one PostgreSQL custom-format backup with one private object archive and an administrative record of migration revision and capture time. For a cold, consistent local pair, stop API and worker and suspend all other writers. Use a new output location. Copy archives to authorized encrypted off-server storage with access and retention control. Never commit them or post them into logs.

Example run from Backend in PowerShell. Create an empty backups directory before the copy.

```powershell
docker compose stop api worker
docker compose exec -T db sh -c 'pg_dump -Fc --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB" -f /tmp/recruitment.dump'
docker compose cp db:/tmp/recruitment.dump ./backups/recruitment.dump
docker compose run --rm --no-deps --volume "${PWD}/backups:/backup" api python -m scripts.backup_files create /backup/objects.tar.gz
docker compose run --rm --no-deps --volume "${PWD}/backups:/backup:ro" api python -m scripts.backup_files verify /backup/objects.tar.gz
docker compose start api worker
```

Rehearse in a new Compose project with independent empty volumes and no existing records. Keep its API and worker stopped. Use docker compose -p foodcom-v2-restore up -d db with an isolated restore environment and copy the dump into that database container. Run pg_restore --exit-on-error --single-transaction --no-owner --no-acl against its empty database. Use the same restore project and python -m scripts.backup_files restore-empty /backup/objects.tar.gz to restore verified objects. The file utility rejects unexpected archive members, link entries, repeat names and checksum mismatches and requires an empty private volume.

Run python -m scripts.verify_database_objects against the restored database and private volume. Check Alembic current revision, record totals, ownership, sample PDF reads and health before opening any restored service. Never restore over an existing database for testing. Schedule separate verification for recovery time, retention, pair consistency and encrypted off-host access.
