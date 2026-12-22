# Foodcom backup and restore procedure

## Contents and safety

The procedure in `Backend/scripts/production_backup.py` creates a PostgreSQL custom-format dump and compressed archives of the Compose volumes `private_files`, `cms_media`, and `website_dist`. It deliberately excludes `cms_previews`; previews and abandoned temporary builds are regenerable. Production environment secrets are copied only when `--config-secret` is explicitly supplied and are stored under `restricted-config/` with owner-only access. Keep that directory separate from the ordinary backup destination and off-server copy.

The command briefly stops only the API, ATS worker, and consolidated CMS worker that are already running, takes the database and volume snapshots, and starts those same services again. Nginx may continue serving the active release during this interval. Do not run it during a migration, release activation, rollback, or filesystem maintenance operation. The script checks free space (4 GiB by default), creates SHA-256 checksums and a manifest, verifies archive paths and checksums, and applies a 30-day configurable local retention policy. It never prunes Docker volumes or CMS revisions.

## Manual backup

Run from the repository root with Docker Compose access:

```powershell
python Backend/scripts/production_backup.py backup `
  --compose-file docker-compose.production.yml `
  --env-file .env.production `
  --backup-dir /var/backups/foodcom `
  --config-secret /secure/config/foodcom.env `
  --retention-days 30
```

On Linux, create the backup root as the dedicated backup operator with mode `0700`; generated files use `0600`. Store `.env.production` separately in a restricted secret manager or encrypted offline store. Do not place it in the same broadly accessible destination as ordinary backups. For secure off-server storage, preconfigure SSH keys and host verification, then add `--remote backup-user@backup-host:/restricted/foodcom/` and, if using `--config-secret`, `--remote-config backup-user@backup-host:/restricted/foodcom-config/`. The tool uses rsync over SSH and owner-only destination modes; it does not provision a remote service or upload during development.

Schedule a daily backup and a periodic restore drill using the host scheduler (systemd timer or cron). Keep database and filesystem archives from the same quiesced run. Monitor disk free space and the returned manifest/checksum paths. Do not schedule the operation during release or revision deletion activity.

## Verify without touching the active database

```powershell
python Backend/scripts/production_backup.py verify `
  --compose-file docker-compose.production.yml `
  --env-file .env.production `
  --manifest /var/backups/foodcom/foodcom_backup_<timestamp>_manifest.json
```

Verification validates all checksums, restores PostgreSQL into a uniquely named temporary database, compares migration/content pointer fingerprints, extracts each filesystem archive into a temporary directory, rejects unsafe links/paths, and drops only the temporary database it created. The active database and Docker volumes are not restore targets.

## Restore procedure

Restoration is a controlled maintenance operation on a verified backup set. First take a fresh backup, stop API/ATS/CMS writers and Nginx, restore the database into a separately named database, and restore each volume from its corresponding archive into the intended existing volume only after checking the target and archive manifest. Validate Alembic head, CMS pointers, release symlink, file ownership, and checksums before starting services. Keep the previous volume/database snapshots intact until smoke tests pass. Never use the isolated verification command as a production restore command, and never restore a local database into production.

## Local Phase 9B evidence

The local pre-migration dump is `backups/phase9b/foodcom_pre_0014_20261221.dump` (SHA-256 `3dfe49473e614e9db768fda7beea69ebfb54409bed08fff414102f36472a5333`). A post-migration backup/isolated restore was also verified during Phase 9B; the generated artifacts remain under the ignored `backups/` directory and are not intended for Git.
