"""Recoverable CMS revision deletion with filesystem and database safety checks."""
import fcntl
import logging
import os
import re
import shutil
import time
from datetime import timedelta
from pathlib import Path, PurePosixPath

from sqlalchemy import select, text

from app.config import get_settings
from app.core import one
from app.database import now, session_factory
from app.database_schema import (
    audit_logs, cms_content, cms_preview_jobs, cms_publication_jobs, cms_release_rollback_jobs,
    cms_revision_deletion_jobs, cms_revision_media, cms_revisions,
)
from app.modules.cms.revision_deletion import ACTIVE_DELETION, ACTIVE_PREVIEW, ACTIVE_PUBLICATION
from app.modules.cms.service import CONTENT_KEY

log = logging.getLogger("cms-revision-deletion-worker")
SAFE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")
ACTIVE_JOB = ("queued", "cleaning", "deleting")
LEASE = timedelta(minutes=15)


class UnsafeArtifactPath(RuntimeError):
    pass


def _walk_without_links(path: Path):
    if path.is_symlink() or not path.is_dir():
        raise UnsafeArtifactPath("UNSAFE_ARTIFACT_PATH")
    for root, dirs, files in os.walk(path, followlinks=False):
        base = Path(root)
        for name in [*dirs, *files]:
            child = base / name
            if child.is_symlink() or not (child.is_dir() or child.is_file()):
                raise UnsafeArtifactPath("UNSAFE_ARTIFACT_PATH")


def remove_child(root: Path, child_name: str) -> bool:
    """Remove only one direct, non-symlink child from an expected storage root."""
    if not SAFE_ID.fullmatch(child_name) or root.is_symlink() or not root.is_dir():
        raise UnsafeArtifactPath("UNSAFE_ARTIFACT_PATH")
    real_root = root.resolve(strict=True)
    target = root / child_name
    if target.is_symlink():
        raise UnsafeArtifactPath("UNSAFE_ARTIFACT_PATH")
    if not target.exists():
        return False
    resolved = target.resolve(strict=True)
    if resolved.parent != real_root or resolved == real_root or not resolved.is_dir():
        raise UnsafeArtifactPath("UNSAFE_ARTIFACT_PATH")
    _walk_without_links(target)
    shutil.rmtree(target)
    return True


def _current_release(root: Path) -> str | None:
    current = root / "current"
    if not current.is_symlink():
        if current.exists():
            raise UnsafeArtifactPath("UNSAFE_ACTIVE_RELEASE")
        return None
    raw = os.readlink(current).replace("\\", "/")
    link = PurePosixPath(raw)
    if link.is_absolute() or len(link.parts) != 2 or link.parts[0] != "releases" or not SAFE_ID.fullmatch(link.parts[1]):
        raise UnsafeArtifactPath("UNSAFE_ACTIVE_RELEASE")
    releases = root / "releases"
    target = releases / link.parts[1]
    if releases.is_symlink() or target.is_symlink() or not target.is_dir() or target.resolve(strict=True).parent != releases.resolve(strict=True):
        raise UnsafeArtifactPath("UNSAFE_ACTIVE_RELEASE")
    return link.parts[1]


def _claim(factory):
    with factory() as db:
        db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('cms-revision-deletion-worker', 0))"))
        instant = now()
        row = one(db, select(cms_revision_deletion_jobs).where(
            (cms_revision_deletion_jobs.c.status == "queued")
            | (cms_revision_deletion_jobs.c.status.in_(("cleaning", "deleting"))
               & ((cms_revision_deletion_jobs.c.lease_until.is_(None))
                  | (cms_revision_deletion_jobs.c.lease_until <= instant)))
        ).order_by(cms_revision_deletion_jobs.c.created_at, cms_revision_deletion_jobs.c.id)
            .limit(1).with_for_update(skip_locked=True))
        if not row:
            db.commit()
            return None
        stage = "cleaning" if row["status"] == "queued" else row["status"]
        db.execute(cms_revision_deletion_jobs.update().where(cms_revision_deletion_jobs.c.id == row["id"]).values(
            status=stage, attempts=cms_revision_deletion_jobs.c.attempts + 1,
            lease_until=instant + LEASE, updated_at=instant, error_code=None))
        db.commit()
        row["status"] = stage
        row["attempts"] += 1
        return row


def _artifact_jobs(db, revision_id):
    previews = db.execute(select(cms_preview_jobs).where(cms_preview_jobs.c.revision_id == revision_id)).mappings().all()
    releases = db.execute(select(cms_publication_jobs).where(cms_publication_jobs.c.revision_id == revision_id)).mappings().all()
    return previews, releases


def _clean_artifacts(config, previews, releases):
    preview_count = 0
    for row in previews:
        key = row["output_key"]
        if key and key != row["id"]:
            raise UnsafeArtifactPath("UNSAFE_ARTIFACT_PATH")
        if key and remove_child(config.cms_preview_root, key):
            preview_count += 1
    release_count = 0
    current = _current_release(config.cms_website_dist_root)
    release_root = config.cms_website_dist_root / "releases"
    if release_root.is_symlink() or not release_root.is_dir():
        raise UnsafeArtifactPath("UNSAFE_ARTIFACT_PATH")
    for row in releases:
        key = row["release_id"]
        if not key:
            continue
        if key == current:
            raise UnsafeArtifactPath("ACTIVE_RELEASE_PROTECTED")
        if remove_child(release_root, key):
            release_count += 1
    return preview_count, release_count


def _stage_deleting(factory, job_id, previews, releases):
    with factory() as db:
        db.execute(cms_revision_deletion_jobs.update().where(cms_revision_deletion_jobs.c.id == job_id).values(
            status="deleting", lease_until=None, deleted_previews=previews,
            deleted_releases=releases, updated_at=now()))
        db.commit()


def _finish_delete(factory, job):
    with factory() as db:
        content = one(db, select(cms_content).where(
            cms_content.c.content_key == job["content_key"]).with_for_update())
        deletion = one(db, select(cms_revision_deletion_jobs).where(
            cms_revision_deletion_jobs.c.id == job["id"]).with_for_update())
        revision = one(db, select(cms_revisions).where(
            cms_revisions.c.content_key == job["content_key"],
            cms_revisions.c.id == job["revision_id"]).with_for_update())
        if not content or not deletion or deletion["status"] != "deleting":
            raise RuntimeError("DELETION_STATE_INVALID")
        if not revision:
            # A crash cannot commit the revision delete without the completed job and audit,
            # because those changes share one transaction. Treat any mismatch as corruption.
            raise RuntimeError("REVISION_NOT_FOUND")
        if revision["revision_number"] != job["revision_number"] or job["revision_id"] in (
                content["draft_revision_id"], content["published_revision_id"]):
            raise RuntimeError("REVISION_PROTECTED")
        if one(db, select(cms_preview_jobs.c.id).where(
                cms_preview_jobs.c.revision_id == job["revision_id"],
                cms_preview_jobs.c.status.in_(ACTIVE_PREVIEW)).limit(1)) or one(db, select(cms_publication_jobs.c.id).where(
                cms_publication_jobs.c.revision_id == job["revision_id"],
                cms_publication_jobs.c.status.in_(ACTIVE_PUBLICATION)).limit(1)) or one(db, select(
                cms_release_rollback_jobs.c.id).where(
                cms_release_rollback_jobs.c.revision_id == job["revision_id"],
                cms_release_rollback_jobs.c.status.in_(("queued", "activating"))).limit(1)):
            raise RuntimeError("REVISION_BUSY")

        db.execute(text("SELECT set_config('app.cms_revision_delete_job', :job_id, true)"), {"job_id": job["id"]})
        # Preserve completed job audit history while removing its FK references; media rows
        # themselves are shared and remain intact.
        db.execute(cms_preview_jobs.delete().where(cms_preview_jobs.c.revision_id == job["revision_id"]))
        db.execute(cms_publication_jobs.delete().where(cms_publication_jobs.c.revision_id == job["revision_id"]))
        db.execute(cms_release_rollback_jobs.delete().where(cms_release_rollback_jobs.c.revision_id == job["revision_id"]))
        db.execute(cms_revision_media.delete().where(cms_revision_media.c.revision_id == job["revision_id"]))
        db.execute(cms_revisions.delete().where(cms_revisions.c.id == job["revision_id"]))
        completed_at = now()
        db.execute(audit_logs.insert().values(
            id=f"cms-delete-{job['id']}", request_id=job["request_id"], actor_id=job["requested_by"],
            action="cms.revision.deleted", entity_type="cms_revision", entity_id=job["revision_id"],
            details={"revisionNumber": job["revision_number"], "deletionJobId": job["id"],
                     "deletedPreviews": job["deleted_previews"], "deletedReleases": job["deleted_releases"]},
            created_at=completed_at,
        ))
        db.execute(cms_revision_deletion_jobs.update().where(cms_revision_deletion_jobs.c.id == job["id"]).values(
            status="completed", lease_until=None, error_code=None, completed_at=completed_at, updated_at=completed_at))
        db.commit()


def _fail(factory, job, code):
    with factory() as db:
        failed = job["attempts"] >= 3 or code in {"UNSAFE_ARTIFACT_PATH", "UNSAFE_ACTIVE_RELEASE", "ACTIVE_RELEASE_PROTECTED"}
        db.execute(cms_revision_deletion_jobs.update().where(cms_revision_deletion_jobs.c.id == job["id"]).values(
            status="failed" if failed else "queued", lease_until=None,
            error_code=code if failed else None, updated_at=now()))
        db.commit()


def run_once(factory=None, config=None):
    factory = factory or session_factory()
    config = config or get_settings()
    job = _claim(factory)
    if not job:
        return False
    try:
        if job["status"] == "cleaning":
            with factory() as db:
                current = one(db, select(cms_revision_deletion_jobs).where(
                    cms_revision_deletion_jobs.c.id == job["id"]))
                if not current or current["status"] != "cleaning":
                    return True
                previews, releases = _artifact_jobs(db, job["revision_id"])
            counts = _clean_artifacts(config, previews, releases)
            _stage_deleting(factory, job["id"], *counts)
            job["status"] = "deleting"
            job["deleted_previews"], job["deleted_releases"] = counts
        _finish_delete(factory, job)
    except Exception as error:
        code = str(error) if str(error) in {"UNSAFE_ARTIFACT_PATH", "UNSAFE_ACTIVE_RELEASE",
                "ACTIVE_RELEASE_PROTECTED", "DELETION_STATE_INVALID", "REVISION_NOT_FOUND",
                "REVISION_PROTECTED", "REVISION_BUSY"} else "DELETION_FAILED"
        log.exception("CMS revision deletion failed (%s)", job["id"])
        _fail(factory, job, code)
    return True


def main():
    logging.basicConfig(level=logging.INFO)
    config = get_settings()
    config.cms_preview_root.mkdir(parents=True, exist_ok=True)
    config.cms_website_dist_root.mkdir(parents=True, exist_ok=True)
    release_lock = config.cms_website_dist_root / ".release-maintenance.lock"
    stream = release_lock.open("a+")
    os.chmod(release_lock, 0o600)
    fcntl.flock(stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    factory = session_factory()
    while True:
        try:
            with config.cms_website_dist_root.joinpath(".release-operation.lock").open("a+") as operation:
                fcntl.flock(operation.fileno(), fcntl.LOCK_EX)
                worked = run_once(factory, config)
                fcntl.flock(operation.fileno(), fcntl.LOCK_UN)
            if not worked:
                time.sleep(config.worker_poll_seconds)
        except Exception:
            log.exception("CMS revision deletion worker loop failed")
            time.sleep(config.worker_poll_seconds)


if __name__ == "__main__":
    main()
