"""Single-slot worker for validated, atomic CMS website releases."""
import fcntl
import hashlib
import json
import logging
import os
import re
import shutil
import stat
import subprocess
import sys
import time
from datetime import timedelta
from pathlib import Path, PurePosixPath

from sqlalchemy import select

from app.config import get_settings
from app.core import one
from app.database import new_id, now, session_factory
from app.database_schema import (audit_logs, cms_cache_purge_jobs, cms_content,
                                 cms_publication_jobs, cms_release_rollback_jobs)
from app.modules.cms.service import CONTENT_KEY
from app.workers.cms_build_lock import astro_build_lock

log = logging.getLogger("cms-publisher-worker")
ACTIVE = ("queued", "exporting", "building", "validating", "activating")
LOCALES = ("ar", "en", "tr", "id")


def cache_purge_urls(revision_id: str, db=None) -> list[str]:
    hosts = [item.strip().lower() for item in os.getenv("CMS_PUBLIC_CACHE_HOSTS", "").split(",") if item.strip()]
    hosts = [host for host in hosts if re.fullmatch(r"[a-z0-9.-]+(?::[0-9]{1,5})?", host)]
    if not hosts:
        return []
    paths = {"/", "/sitemap-index.xml"}
    for locale in LOCALES:
        paths.add(f"/{locale}/")
        for page in ("careers", "contact"):
            paths.add(f"/{locale}/{page}")
            paths.add(f"/{locale}/{page}/")
    return sorted({f"{scheme}://{host}{path}" for scheme in ("https", "http")
                   for host in hosts for path in paths})


def enqueue_cache_purge(db, operation_id: str, operation_type: str, revision_id: str) -> None:
    if not get_settings().cms_cloudflare_purge_enabled:
        return
    db.execute(cms_cache_purge_jobs.insert().values(
        id=new_id(), operation_id=operation_id, operation_type=operation_type,
        urls=cache_purge_urls(revision_id, db), status="queued", attempts=0,
        created_at=now(), updated_at=now()))
ROUTES = tuple(["index.html"] + [
    f"{locale}/index.html" if not page else f"{locale}/{page}/index.html"
    for locale in LOCALES for page in ("", "careers", "contact", "about")
])


def checksum(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _private_tree(path: Path):
    """Restrict build-only/cache data to the publisher account."""
    if not path.exists():
        return
    if path.is_symlink() or not path.is_dir():
        raise RuntimeError("OUTPUT_INVALID")
    os.chmod(path, 0o700)
    for item in path.rglob("*"):
        if item.is_symlink():
            raise RuntimeError("OUTPUT_INVALID")
        os.chmod(item, 0o700 if item.is_dir() else 0o600)


def repair_website_dist_permissions(root: Path):
    """Repair only the public release tree and publisher-private working paths."""
    if root.is_symlink() or not root.is_dir():
        raise RuntimeError("OUTPUT_INVALID")
    os.chmod(root, 0o711)
    releases = root / "releases"
    staging = root / "staging"
    if releases.is_symlink() or staging.is_symlink() or not releases.is_dir() or not staging.is_dir():
        raise RuntimeError("OUTPUT_INVALID")
    os.chmod(releases, 0o711)
    os.chmod(staging, 0o700)
    for release in releases.iterdir():
        if release.is_symlink() or not release.is_dir():
            raise RuntimeError("OUTPUT_INVALID")
        os.chmod(release, 0o711)
        site = release / "site"
        if site.is_symlink() or not site.is_dir():
            raise RuntimeError("OUTPUT_INVALID")
        os.chmod(site, 0o755)
        for item in site.rglob("*"):
            if item.is_symlink() or not (item.is_dir() or item.is_file()):
                raise RuntimeError("OUTPUT_INVALID")
            os.chmod(item, 0o755 if item.is_dir() else 0o644)
        marker = release / ".release.json"
        if marker.exists():
            if marker.is_symlink() or not marker.is_file():
                raise RuntimeError("OUTPUT_INVALID")
            os.chmod(marker, 0o600)
    for item in staging.iterdir():
        _private_tree(item)
    _private_tree(root / ".astro-cache")
    lock = root / ".publisher.lock"
    if lock.exists():
        if lock.is_symlink() or not lock.is_file():
            raise RuntimeError("OUTPUT_INVALID")
        os.chmod(lock, 0o600)


def stage(factory, job_id, status):
    with factory() as db:
        db.execute(cms_publication_jobs.update().where(cms_publication_jobs.c.id == job_id).values(
            status=status, updated_at=now()))
        db.commit()


def _safe_file_set(site: Path):
    if not site.is_dir() or site.is_symlink():
        return None
    files = {}
    for path in site.rglob("*"):
        if path.is_symlink():
            return None
        if path.is_dir():
            continue
        if not path.is_file():
            return None
        relative = path.relative_to(site).as_posix()
        rel = PurePosixPath(relative)
        if rel.is_absolute() or "\\" in relative or any(part in {"", ".", ".."} for part in rel.parts):
            return None
        files[relative] = checksum(path)
    if not set(ROUTES).issubset(files):
        return None
    for name in files:
        if name.casefold().startswith(("private/", "resumes/")):
            return None
    for name in files:
        if name.endswith((".html", ".js", ".css")):
            body = (site / Path(*PurePosixPath(name).parts)).read_text(encoding="utf-8")
            if "Private preview:" in body or "/api/admin/cms/previews/" in body:
                return None
    return files


def release_manifest(folder: Path):
    marker = folder / ".release.json"
    if marker.is_symlink() or not marker.is_file():
        return None
    try:
        value = json.loads(marker.read_text(encoding="utf-8"))
        site = folder / "site"
        actual = _safe_file_set(site)
        if (actual is None or value.get("files") != actual or
                not set(ROUTES).issubset(value.get("routes", []))):
            return None
        return value
    except (OSError, ValueError, TypeError):
        return None


def valid_release(job, root: Path):
    releases = root / "releases"
    folder = releases / job["release_id"]
    try:
        if folder.is_symlink() or folder.resolve(strict=True).parent != releases.resolve(strict=True):
            return False
        value = release_manifest(folder)
        return bool(value and value.get("releaseId") == job["release_id"]
                    and value.get("publicationId") == job["id"]
                    and value.get("revisionId") == job["revision_id"]
                    and value.get("fingerprint") == job["fingerprint"])
    except OSError:
        return False


def current_target(root: Path):
    current = root / "current"
    if not current.is_symlink():
        if current.exists():
            raise RuntimeError("CURRENT_INVALID")
        return None
    raw = os.readlink(current).replace("\\", "/")
    path = PurePosixPath(raw)
    if path.is_absolute() or len(path.parts) != 2 or path.parts[0] != "releases" or path.parts[1] in {".", ".."}:
        raise RuntimeError("CURRENT_INVALID")
    target = root / path.parts[0] / path.parts[1]
    if target.is_symlink() or not target.is_dir() or target.resolve(strict=True).parent != (root / "releases").resolve(strict=True):
        raise RuntimeError("CURRENT_INVALID")
    return path.parts[1]


def activate(root: Path, job):
    current_target(root)  # Refuse to replace an unexpected directory or unsafe link.
    release = root / "releases" / job["release_id"]
    if not valid_release(job, root):
        raise RuntimeError("OUTPUT_INVALID")
    temporary = root / f".current-{job['id']}"
    if temporary.is_symlink():
        temporary.unlink()
    elif temporary.exists():
        raise RuntimeError("CURRENT_INVALID")
    temporary.symlink_to(Path("releases") / job["release_id"], target_is_directory=True)
    os.replace(temporary, root / "current")
    descriptor = os.open(root, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    if current_target(root) != job["release_id"]:
        raise RuntimeError("ACTIVATION_FAILED")
    return release


def build(job, config):
    root = config.cms_website_dist_root
    staging = root / "staging" / job["id"]
    releases = root / "releases"
    root.mkdir(parents=True, exist_ok=True)
    if shutil.disk_usage(root).free < config.cms_build_min_free_mib * 1024 * 1024:
        raise RuntimeError("CMS_STORAGE_LOW")
    os.chmod(root, 0o711)
    staging.parent.mkdir(parents=True, exist_ok=True)
    os.chmod(staging.parent, 0o700)
    releases.mkdir(parents=True, exist_ok=True)
    os.chmod(releases, 0o711)
    if staging.is_symlink() or (releases / job["release_id"]).is_symlink():
        raise RuntimeError("OUTPUT_INVALID")
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(mode=0o700)
    website = config.cms_website_source_root.resolve().parents[0]
    export_dir = staging / "input"
    stage(session_factory(), job["id"], "exporting")
    env = {**os.environ, "FOODCOM_PREVIEW_MODE": "0", "FOODCOM_PREVIEW_ID": "",
           "FOODCOM_PREVIEW_ROOT": str(config.cms_preview_root),
           "FOODCOM_ASTRO_CACHE_DIR": str(root / ".astro-cache"),
           "ASTRO_TELEMETRY_DISABLED": "1"}
    deadline = time.monotonic() + config.cms_publish_build_timeout
    exporter = subprocess.run([sys.executable, "-m", "scripts.export_cms_revision", "--revision-id",
                               job["revision_id"], "--output", str(export_dir)],
                              cwd="/srv/Backend", env=env, capture_output=True, text=True,
                              timeout=max(1, deadline - time.monotonic()))
    if exporter.returncode:
        raise RuntimeError("EXPORT_FAILED")
    stage(session_factory(), job["id"], "building")
    astro_workspace = website / ".astro"
    astro_work = astro_workspace / ".work" / job["id"]
    astro_output = astro_work / "site"
    astro_work.mkdir(parents=True, exist_ok=False)
    build_env = {**env, "FOODCOM_PREVIEW_BUILD_ROOT": str(astro_workspace),
                 "FOODCOM_OUT_DIR": str(astro_output)}
    try:
        with astro_build_lock(session_factory(), max(1, int(deadline - time.monotonic()))):
            builder = subprocess.run(["node", "scripts/build-site.mjs", "cms", "--input", str(export_dir),
                                      "--out", str(astro_output)], cwd=website, env=build_env,
                                     capture_output=True, text=True,
                                     timeout=max(1, deadline - time.monotonic()))
        if builder.returncode:
            log.error("Website build failed (%s): %s", job["id"], (builder.stderr or builder.stdout)[-2000:])
            raise RuntimeError("BUILD_FAILED")
        shutil.copytree(astro_output, staging / "site", symlinks=True)
    finally:
        shutil.rmtree(astro_work, ignore_errors=True)
    _private_tree(root / ".astro-cache")
    shutil.rmtree(export_dir, ignore_errors=True)
    stage(session_factory(), job["id"], "validating")
    files = _safe_file_set(staging / "site")
    if files is None:
        raise RuntimeError("OUTPUT_INVALID")
    manifest = {"publicationId": job["id"], "releaseId": job["release_id"],
                "revisionId": job["revision_id"], "fingerprint": job["fingerprint"],
                "schemaVersion": 1, "routes": list(ROUTES), "files": files}
    marker = staging / ".release.json"
    marker.write_text(json.dumps(manifest, sort_keys=True, separators=(",", ":")) + "\n", encoding="utf-8")
    for path in (staging / "site", *(staging / "site").rglob("*")):
        if path.is_symlink():
            raise RuntimeError("OUTPUT_INVALID")
        os.chmod(path, 0o755 if path.is_dir() else 0o644)
    os.chmod(marker, 0o600)
    os.chmod(staging, 0o711)
    release = releases / job["release_id"]
    if release.exists():
        if not valid_release(job, root):
            raise RuntimeError("OUTPUT_INVALID")
        shutil.rmtree(staging)
    else:
        os.replace(staging, release)
    return release


def finalize(factory, job, *, reconciled=False):
    config = get_settings()
    if current_target(config.cms_website_dist_root) != job["release_id"] or not valid_release(job, config.cms_website_dist_root):
        raise RuntimeError("ACTIVATION_FAILED")
    with factory() as db:
        locked = one(db, select(cms_publication_jobs).where(
            cms_publication_jobs.c.id == job["id"]).with_for_update())
        if not locked or locked["status"] == "published":
            db.commit()
            return
        content = one(db, select(cms_content).where(
            cms_content.c.content_key == CONTENT_KEY).with_for_update())
        if not content:
            raise RuntimeError("CMS_CONTENT_UNAVAILABLE")
        instant = now()
        db.execute(cms_content.update().where(cms_content.c.content_key == CONTENT_KEY).values(
            published_revision_id=job["revision_id"]))
        db.execute(cms_publication_jobs.update().where(cms_publication_jobs.c.id == job["id"]).values(
            status="published", error_code=None, lease_until=None, completed_at=instant,
            activated_at=instant, updated_at=instant, release_available=True))
        enqueue_cache_purge(db, job["id"], "publication", job["revision_id"])
        db.execute(audit_logs.insert().values(
            id=new_id(), request_id=f"publish-{job['id']}", actor_id=job["requested_by"],
            action="cms.publication.published", entity_type="cms_publication", entity_id=job["id"],
            details={"revision_id": job["revision_id"], "release_id": job["release_id"],
                     "reconciled": reconciled}))
        db.commit()


def claim(factory):
    config = get_settings()
    with factory() as db:
        instant = now()
        stale = db.execute(select(cms_publication_jobs).where(
            cms_publication_jobs.c.status.in_(ACTIVE),
            cms_publication_jobs.c.lease_until < instant,
        ).with_for_update(skip_locked=True)).mappings().all()
        for job in stale:
            if job["status"] == "activating":
                try:
                    if current_target(config.cms_website_dist_root) == job["release_id"]:
                        db.commit()
                        finalize(factory, job, reconciled=True)
                        return None
                except (OSError, RuntimeError):
                    pass
            shutil.rmtree(config.cms_website_dist_root / "staging" / job["id"], ignore_errors=True)
            failed = job["attempts"] >= 2
            db.execute(cms_publication_jobs.update().where(cms_publication_jobs.c.id == job["id"]).values(
                status="failed" if failed else "queued", error_code="PUBLISH_WORKER_INTERRUPTED" if failed else None,
                lease_until=None, updated_at=instant, completed_at=instant if failed else None))
        job = one(db, select(cms_publication_jobs).where(cms_publication_jobs.c.status == "queued")
                  .order_by(cms_publication_jobs.c.created_at, cms_publication_jobs.c.id)
                  .limit(1).with_for_update(skip_locked=True))
        if not job:
            db.commit()
            return None
        # Bootstrap and local source-refresh jobs intentionally have no release
        # directory until a worker claims them. Pin one durable ID in the same
        # transaction as the lease so retries and recovery reuse the same path.
        release_id = job["release_id"] or new_id()
        db.execute(cms_publication_jobs.update().where(cms_publication_jobs.c.id == job["id"]).values(
            status="exporting", attempts=job["attempts"] + 1,
            release_id=release_id,
            lease_until=instant + timedelta(seconds=config.cms_publish_build_timeout + 90), updated_at=instant))
        db.commit()
        return {**job, "release_id": release_id, "attempts": job["attempts"] + 1}


def claim_rollback(factory):
    with factory() as db:
        instant = now()
        job = one(db, select(cms_release_rollback_jobs).where(
            (cms_release_rollback_jobs.c.status == "queued")
            | (cms_release_rollback_jobs.c.status == "activating") &
              ((cms_release_rollback_jobs.c.lease_until.is_(None)) | (cms_release_rollback_jobs.c.lease_until < instant))
        ).order_by(cms_release_rollback_jobs.c.created_at).limit(1).with_for_update(skip_locked=True))
        if not job:
            db.commit()
            return None
        db.execute(cms_release_rollback_jobs.update().where(cms_release_rollback_jobs.c.id == job["id"]).values(
            status="activating", attempts=job["attempts"] + 1,
            lease_until=instant + timedelta(minutes=5), updated_at=instant, error_code=None))
        db.commit()
        return {**job, "attempts": job["attempts"] + 1}


def rollback_once(factory, job):
    config = get_settings()
    with factory() as db:
        publication = one(db, select(cms_publication_jobs).where(
            cms_publication_jobs.c.id == job["publication_id"], cms_publication_jobs.c.revision_id == job["revision_id"],
            cms_publication_jobs.c.status == "published", cms_publication_jobs.c.release_available.is_(True)))
    if not publication or not valid_release(publication, config.cms_website_dist_root):
        raise RuntimeError("RELEASE_UNAVAILABLE")
    target = publication["release_id"]
    if current_target(config.cms_website_dist_root) != target:
        release = config.cms_website_dist_root / "releases" / target
        # Reuse the same manifest validator and atomic symlink replacement as publication.
        current_target(config.cms_website_dist_root)
        temporary = config.cms_website_dist_root / f".current-rollback-{job['id']}"
        if temporary.exists() or temporary.is_symlink():
            if temporary.is_symlink():
                temporary.unlink()
            else:
                raise RuntimeError("CURRENT_INVALID")
        temporary.symlink_to(Path("releases") / target, target_is_directory=True)
        os.replace(temporary, config.cms_website_dist_root / "current")
        descriptor = os.open(config.cms_website_dist_root, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
        if current_target(config.cms_website_dist_root) != target:
            raise RuntimeError("ACTIVATION_FAILED")
    with factory() as db:
        rollback = one(db, select(cms_release_rollback_jobs).where(
            cms_release_rollback_jobs.c.id == job["id"]).with_for_update())
        content = one(db, select(cms_content).where(cms_content.c.content_key == CONTENT_KEY).with_for_update())
        if not rollback or not content:
            raise RuntimeError("ROLLBACK_STATE_INVALID")
        instant = now()
        db.execute(cms_content.update().where(cms_content.c.content_key == CONTENT_KEY).values(
            published_revision_id=job["revision_id"], updated_at=instant))
        db.execute(cms_release_rollback_jobs.update().where(cms_release_rollback_jobs.c.id == job["id"]).values(
            status="completed", lease_until=None, error_code=None, completed_at=instant, updated_at=instant))
        enqueue_cache_purge(db, job["id"], "rollback", job["revision_id"])
        db.execute(audit_logs.insert().values(
            id=new_id(), request_id=f"rollback-{job['id']}", actor_id=job["requested_by"],
            action="cms.publication.rolled_back", entity_type="cms_publication", entity_id=publication["id"],
            details={"revision_id": job["revision_id"], "release_id": target, "rollback_job_id": job["id"]}))
        db.commit()


def prune_releases(factory, config):
    root = config.cms_website_dist_root
    active_release = current_target(root)
    with factory() as db:
        rows = db.execute(select(cms_publication_jobs).where(
            cms_publication_jobs.c.status == "published", cms_publication_jobs.c.release_available.is_(True)
        ).order_by(cms_publication_jobs.c.activated_at.desc().nullslast(), cms_publication_jobs.c.id.desc())).mappings().all()
        rollback_publications = {row[0] for row in db.execute(select(cms_release_rollback_jobs.c.publication_id).where(
            cms_release_rollback_jobs.c.status.in_(("queued", "activating")))).all()}
        rollback_releases = {row["release_id"] for row in rows if row["id"] in rollback_publications}
    kept = {active_release} if active_release else set()
    kept.update(rollback_releases)
    releases = root / "releases"
    for row in rows:
        release_id = row["release_id"]
        folder = releases / release_id
        exists = folder.is_dir() and not folder.is_symlink()
        if folder.is_symlink():
            raise RuntimeError("UNSAFE_RELEASE_PATH")
        if release_id in kept:
            continue
        if not exists:
            with factory() as db:
                db.execute(cms_publication_jobs.update().where(cms_publication_jobs.c.id == row["id"]).values(release_available=False))
                db.commit()
            continue
        if len(kept) < config.cms_release_retention_count:
            kept.add(release_id)
            continue
        if folder.resolve(strict=True).parent != releases.resolve(strict=True):
            raise RuntimeError("UNSAFE_RELEASE_PATH")
        if _safe_file_set(folder / "site") is None:
            raise RuntimeError("UNSAFE_RELEASE_PATH")
        shutil.rmtree(folder)
        with factory() as db:
            db.execute(cms_publication_jobs.update().where(cms_publication_jobs.c.id == row["id"]).values(release_available=False))
            db.commit()


def cleanup_abandoned_staging(factory, config):
    root = config.cms_website_dist_root / "staging"
    if root.is_symlink() or not root.is_dir():
        return
    with factory() as db:
        active_ids = set(db.scalars(select(cms_publication_jobs.c.id).where(
            cms_publication_jobs.c.status.in_(ACTIVE))))
    cutoff = time.time() - 3600
    for child in root.iterdir():
        if child.name in active_ids or child.is_symlink() or not child.is_dir():
            continue
        resolved = child.resolve(strict=True)
        if resolved.parent != root.resolve(strict=True):
            raise RuntimeError("UNSAFE_RELEASE_PATH")
        if child.stat().st_mtime < cutoff:
            _private_tree(child)
            shutil.rmtree(child)


def _requeue_or_fail(factory, job, code):
    config = get_settings()
    if current_target(config.cms_website_dist_root) == job["release_id"]:
        with factory() as db:
            db.execute(cms_publication_jobs.update().where(cms_publication_jobs.c.id == job["id"]).values(
                status="activating", error_code=None, lease_until=now() - timedelta(seconds=1), updated_at=now()))
            db.commit()
        return
    shutil.rmtree(config.cms_website_dist_root / "staging" / job["id"], ignore_errors=True)
    retry = job["attempts"] < 2
    with factory() as db:
        db.execute(cms_publication_jobs.update().where(cms_publication_jobs.c.id == job["id"]).values(
            status="queued" if retry else "failed", error_code=None if retry else code,
            lease_until=None, completed_at=None if retry else now(), updated_at=now()))
        db.commit()


def run_once(factory=None):
    factory = factory or session_factory()
    rollback = claim_rollback(factory)
    if rollback:
        try:
            rollback_once(factory, rollback)
        except Exception:
            log.exception("Rollback operation failed (%s)", rollback["id"])
            with factory() as db:
                retry = rollback["attempts"] < 3
                db.execute(cms_release_rollback_jobs.update().where(cms_release_rollback_jobs.c.id == rollback["id"]).values(
                    status="queued" if retry else "failed", error_code=None if retry else "ROLLBACK_FAILED",
                    lease_until=None, updated_at=now()))
                db.commit()
        return True
    job = claim(factory)
    if not job:
        prune_releases(factory, get_settings())
        cleanup_abandoned_staging(factory, get_settings())
        return False
    config = get_settings()
    try:
        if not valid_release(job, config.cms_website_dist_root):
            build(job, config)
        stage(factory, job["id"], "activating")
        with factory() as db:
            db.execute(cms_publication_jobs.update().where(cms_publication_jobs.c.id == job["id"]).values(
                lease_until=now() + timedelta(seconds=config.cms_publish_build_timeout + 90), updated_at=now()))
            db.commit()
        activate(config.cms_website_dist_root, job)
        finalize(factory, job)
        prune_releases(factory, config)
        return True
    except subprocess.TimeoutExpired:
        code = "BUILD_TIMEOUT"
    except Exception as error:
        code = str(error) if str(error) in {"EXPORT_FAILED", "BUILD_FAILED", "OUTPUT_INVALID",
                                           "CURRENT_INVALID", "ACTIVATION_FAILED"} else "BUILD_FAILED"
        log.exception("Publication failed (%s)", job["id"])
    _requeue_or_fail(factory, job, code)
    return True


def main():
    logging.basicConfig(level=logging.INFO)
    config = get_settings()
    config.cms_website_dist_root.mkdir(parents=True, exist_ok=True)
    for directory in ("releases", "staging"):
        path = config.cms_website_dist_root / directory
        if path.is_symlink():
            raise RuntimeError("Website distribution root is unsafe")
        path.mkdir(exist_ok=True)
    repair_website_dist_permissions(config.cms_website_dist_root)
    factory = session_factory()
    lock_stream = (config.cms_website_dist_root / ".publisher.lock").open("a+")
    os.chmod(config.cms_website_dist_root / ".publisher.lock", 0o600)
    fcntl.flock(lock_stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    while True:
        try:
            # Serialize release activation with permanent revision artifact cleanup.
            operation_path = config.cms_website_dist_root / ".release-operation.lock"
            with operation_path.open("a+") as operation:
                os.chmod(operation_path, 0o600)
                fcntl.flock(operation.fileno(), fcntl.LOCK_EX)
                worked = run_once(factory)
                fcntl.flock(operation.fileno(), fcntl.LOCK_UN)
            if not worked:
                time.sleep(config.worker_poll_seconds)
        except Exception:
            log.exception("Publisher worker loop failed")
            time.sleep(config.worker_poll_seconds)


if __name__ == "__main__":
    main()
