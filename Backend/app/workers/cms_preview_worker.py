"""Single-slot durable worker for isolated Astro previews."""
import hashlib
import fcntl
import json
import logging
import os
import shutil
import shutil
import subprocess
import sys
import time
from datetime import timedelta
from pathlib import Path, PurePosixPath

from sqlalchemy import or_, select, update

from app.config import get_settings
from app.core import one
from app.database import now, session_factory
from app.database_schema import cms_preview_jobs
from app.workers.cms_build_lock import astro_build_lock

log = logging.getLogger("cms-preview-worker")


def claim(factory):
    config = get_settings()
    with factory() as db:
        instant = now()
        stale = db.execute(select(cms_preview_jobs).where(
            cms_preview_jobs.c.status.in_(["exporting", "building", "validating"]),
            cms_preview_jobs.c.lease_until < instant,
        ).with_for_update(skip_locked=True)).mappings().all()
        for job in stale:
            shutil.rmtree(config.cms_preview_root / ".work" / job["id"], ignore_errors=True)
            failed = job["attempts"] >= 2
            db.execute(cms_preview_jobs.update().where(cms_preview_jobs.c.id == job["id"]).values(
                status="failed" if failed else "queued", attempts=job["attempts"],
                error_code="WORKER_INTERRUPTED" if failed else None, lease_until=None, updated_at=instant))
        job = one(db, select(cms_preview_jobs).where(cms_preview_jobs.c.status == "queued")
                  .order_by(cms_preview_jobs.c.created_at, cms_preview_jobs.c.id).limit(1).with_for_update(skip_locked=True))
        if not job:
            db.commit()
            return None
        db.execute(cms_preview_jobs.update().where(cms_preview_jobs.c.id == job["id"]).values(
            status="exporting", attempts=job["attempts"] + 1,
            lease_until=instant + timedelta(seconds=get_settings().cms_preview_build_timeout + 90), updated_at=instant))
        db.commit()
        return {**job, "attempts": job["attempts"] + 1}


def stage(factory, job, status):
    with factory() as db:
        db.execute(cms_preview_jobs.update().where(cms_preview_jobs.c.id == job["id"]).values(
            status=status, updated_at=now()))
        db.commit()


def safe_output(site: Path):
    if not site.is_dir() or site.is_symlink():
        return False
    for path in site.rglob("*"):
        if path.is_symlink() or (not path.is_dir() and not path.is_file()):
            return False
    return all((site / locale / "index.html").is_file() for locale in ("ar", "en", "tr", "id"))


def valid_output(job, root: Path):
    folder = root / job["id"]
    site = folder / "site"
    try:
        if folder.is_symlink() or folder.resolve(strict=True).parent != root.resolve(strict=True):
            return False
        marker_path = folder / ".preview-ok"
        if marker_path.is_symlink():
            return False
        marker = json.loads(marker_path.read_text(encoding="utf-8"))
        if (marker.get("previewId") != job["id"] or marker.get("revisionId") != job["revision_id"]
                or marker.get("fingerprint") != job["fingerprint"] or not safe_output(site)):
            return False
        entries = list(site.rglob("*"))
        files = {path.relative_to(site).as_posix() for path in entries if path.is_file()}
        checksums = marker.get("files", {})
        if any(path.is_symlink() for path in entries) or files != set(checksums):
            return False
        for name, expected in checksums.items():
            relative = PurePosixPath(name)
            if relative.is_absolute() or "\\" in name or any(part in {"", ".", ".."} for part in relative.parts):
                return False
            target = site.joinpath(*relative.parts)
            if target.is_symlink() or site.resolve() not in target.resolve(strict=True).parents:
                return False
            if hashlib.sha256(target.read_bytes()).hexdigest() != expected:
                return False
        return True
    except (OSError, ValueError, TypeError):
        return False


def rewrite_preview_urls(site: Path, preview_id: str):
    prefix = f"/api/admin/cms/previews/{preview_id}/site"
    for path in site.rglob("*"):
        if path.is_file() and path.suffix.lower() in {".html", ".css"}:
            source = path.read_text(encoding="utf-8")
            if path.suffix.lower() == ".html":
                import re
                source = re.sub(r'((?:href|src|action|srcset)=["\'])([^"\']+)',
                                lambda match: match.group(1) + re.sub(
                                    r'(?<![A-Za-z0-9:])/(?!/|api/|#)', prefix + "/", match.group(2)), source)
                source = source.replace("</head>", '<meta name="robots" content="noindex,nofollow,noarchive"></head>')
            else:
                import re
                source = re.sub(r'url\(["\']?/(?!/|api/)', f'url({prefix}/', source)
            path.write_text(source, encoding="utf-8")


def build(job, config):
    root = config.cms_preview_root
    root.mkdir(parents=True, exist_ok=True)
    if shutil.disk_usage(root).free < config.cms_build_min_free_mib * 1024 * 1024:
        raise RuntimeError("CMS_STORAGE_LOW")
    work = root / ".work" / job["id"]
    output = root / job["id"] / "site"
    prior_output = root / job["id"]
    if prior_output.is_symlink():
        raise RuntimeError("OUTPUT_INVALID")
    if prior_output.exists():
        shutil.rmtree(prior_output)
    work.mkdir(parents=True, exist_ok=False)
    website = config.cms_website_source_root.resolve().parents[0]
    export_dir, build_dir = work / "input", work / "site"
    astro_work = website / ".astro" / ".work" / job["id"]
    astro_build_dir = astro_work / "site"
    env = {**os.environ, "CMS_PREVIEW_ROOT": str(root), "FOODCOM_PREVIEW_MODE": "1",
           "FOODCOM_PREVIEW_ID": job["id"], "FOODCOM_PREVIEW_BUILD_ROOT": str(root),
           "FOODCOM_ASTRO_CACHE_DIR": str(root / ".cache"),
           "ASTRO_TELEMETRY_DISABLED": "1",
           "FOODCOM_OUT_DIR": str(build_dir)}
    timeout = config.cms_preview_build_timeout
    deadline = time.monotonic() + timeout
    stage(session_factory(), job, "exporting")
    exporter = subprocess.run([sys.executable, "-m", "scripts.export_cms_revision", "--revision-id",
                               job["revision_id"], "--output", str(export_dir)],
                              cwd="/srv/Backend", env=env, capture_output=True, text=True,
                              timeout=max(1, deadline - time.monotonic()))
    if exporter.returncode:
        raise RuntimeError("EXPORT_FAILED")
    stage(session_factory(), job, "building")
    astro_work.mkdir(parents=True, exist_ok=False)
    build_env = {**env, "FOODCOM_PREVIEW_BUILD_ROOT": str(website / ".astro"),
                 "FOODCOM_OUT_DIR": str(astro_build_dir)}
    try:
        with astro_build_lock(session_factory(), max(1, int(deadline - time.monotonic()))):
            builder = subprocess.run(["node", "scripts/build-site.mjs", "cms", "--input", str(export_dir), "--out", str(astro_build_dir)],
                                    cwd=website, env=build_env, capture_output=True, text=True,
                                    timeout=max(1, deadline - time.monotonic()))
        if builder.returncode:
            log.error("Preview build failed (%s): %s", job["id"], (builder.stderr or builder.stdout)[-2000:])
            raise RuntimeError("BUILD_FAILED")
        shutil.copytree(astro_build_dir, build_dir, symlinks=True)
    finally:
        shutil.rmtree(astro_work, ignore_errors=True)
    shutil.rmtree(export_dir, ignore_errors=True)
    stage(session_factory(), job, "validating")
    if not safe_output(build_dir):
        raise RuntimeError("OUTPUT_INVALID")
    rewrite_preview_urls(build_dir, job["id"])
    files = {path.relative_to(build_dir).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
             for path in build_dir.rglob("*") if path.is_file()}
    marker = {"previewId": job["id"], "revisionId": job["revision_id"],
              "fingerprint": job["fingerprint"], "files": files}
    (work / ".preview-ok").write_text(json.dumps(marker, sort_keys=True), encoding="utf-8")
    output.parent.mkdir(parents=True, exist_ok=True)
    os.replace(work, output.parent)
    return output


def run_once(factory=None):
    factory = factory or session_factory()
    job = claim(factory)
    if not job:
        return False
    config = get_settings()
    try:
        if not valid_output(job, config.cms_preview_root):
            build(job, config)
        instant = now()
        with factory() as db:
            db.execute(cms_preview_jobs.update().where(cms_preview_jobs.c.id == job["id"]).values(
                status="ready", error_code=None, lease_until=None, completed_at=instant, updated_at=instant,
                expires_at=instant + timedelta(hours=config.cms_preview_ttl_hours)))
            db.commit()
        return True
    except subprocess.TimeoutExpired:
        code = "BUILD_TIMEOUT"
    except Exception as error:
        code = str(error) if str(error) in {"EXPORT_FAILED", "BUILD_FAILED", "OUTPUT_INVALID"} else "BUILD_FAILED"
        log.exception("Preview job failed: %s", job["id"])
    shutil.rmtree(config.cms_preview_root / ".work" / job["id"], ignore_errors=True)
    retry = job["attempts"] < 2
    with factory() as db:
        db.execute(cms_preview_jobs.update().where(cms_preview_jobs.c.id == job["id"]).values(
            status="queued" if retry else "failed", error_code=None if retry else code,
            lease_until=None, completed_at=None if retry else now(), updated_at=now()))
        db.commit()
    return True


def cleanup(factory=None):
    config = get_settings()
    factory = factory or session_factory()
    cutoff = now()
    with factory() as db:
        expired = db.execute(select(cms_preview_jobs).where(
            cms_preview_jobs.c.status == "ready", cms_preview_jobs.c.expires_at <= cutoff
        )).mappings().all()
        for row in expired:
            if row["output_key"] == row["id"] and not (config.cms_preview_root / row["id"]).is_symlink():
                shutil.rmtree(config.cms_preview_root / row["id"], ignore_errors=True)
            db.execute(cms_preview_jobs.update().where(cms_preview_jobs.c.id == row["id"]).values(status="expired"))
        retained = db.execute(select(cms_preview_jobs).where(cms_preview_jobs.c.status == "ready")
                              .order_by(cms_preview_jobs.c.completed_at.desc())).mappings().all()
        for row in retained[config.cms_preview_retention:]:
            if row["output_key"] == row["id"] and not (config.cms_preview_root / row["id"]).is_symlink():
                shutil.rmtree(config.cms_preview_root / row["id"], ignore_errors=True)
            db.execute(cms_preview_jobs.update().where(cms_preview_jobs.c.id == row["id"]).values(status="expired"))
        active_work = set(db.scalars(select(cms_preview_jobs.c.id).where(
            cms_preview_jobs.c.status.in_(["queued", "exporting", "building", "validating"]))))
        db.commit()
    work_root = config.cms_preview_root / ".work"
    if work_root.is_symlink() or not work_root.exists():
        return
    if not work_root.is_dir():
        raise RuntimeError("UNSAFE_PREVIEW_WORK_ROOT")
    stale_before = time.time() - config.cms_preview_build_timeout - 120
    for child in work_root.iterdir():
        if child.name in active_work or child.is_symlink() or not child.is_dir():
            continue
        if child.stat().st_mtime < stale_before:
            shutil.rmtree(child)


def main():
    logging.basicConfig(level=logging.INFO)
    config = get_settings()
    config.cms_preview_root.mkdir(parents=True, exist_ok=True)
    factory = session_factory()
    lock_stream = (config.cms_preview_root / ".worker.lock").open("a+")
    fcntl.flock(lock_stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    while True:
        cleanup(factory)
        if not run_once(factory):
            time.sleep(config.worker_poll_seconds)


if __name__ == "__main__":
    main()
