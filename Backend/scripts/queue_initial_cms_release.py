"""Queue the saved CMS revision for its first release or a website-source rebuild."""
import argparse
import hashlib
import json

from sqlalchemy import or_, select, text

from app.config import get_settings
from app.database import new_id, now, session_factory
from app.database_schema import audit_logs, cms_content, cms_publication_jobs, cms_release_rollback_jobs, user_roles
from app.modules.cms.service import CONTENT_KEY


def queue_initial_release(db, config, *, apply: bool) -> dict:
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('cms-publication-create', 0))"))
    content = db.execute(select(cms_content).where(cms_content.c.content_key == CONTENT_KEY)
                         .with_for_update()).mappings().one_or_none()
    if not content or not content["draft_revision_id"]:
        raise RuntimeError("CMS_INITIAL_CONTENT_MISSING")
    revision_id = content["draft_revision_id"]
    fingerprint = hashlib.sha256(f"{revision_id}:{config.cms_publish_fingerprint}".encode()).hexdigest()
    existing = db.execute(select(cms_publication_jobs).where(
        cms_publication_jobs.c.fingerprint == fingerprint,
        or_(cms_publication_jobs.c.status.in_(
                ["queued", "exporting", "building", "validating", "activating"]),
            (cms_publication_jobs.c.status == "published") & cms_publication_jobs.c.release_available.is_(True))
    ).order_by(cms_publication_jobs.c.created_at.desc()).limit(1)).mappings().one_or_none()
    if existing:
        return {"status": "existing", "publication_id": existing["id"], "revision_id": revision_id,
                "release_available": existing["release_available"]}
    active = db.execute(select(cms_publication_jobs.c.id).where(cms_publication_jobs.c.status.in_(
        ["queued", "exporting", "building", "validating", "activating"])).limit(1)).first()
    rollback = db.execute(select(cms_release_rollback_jobs.c.id).where(
        cms_release_rollback_jobs.c.status.in_(["queued", "activating"])).limit(1)).first()
    if active or rollback:
        raise RuntimeError("CMS_RELEASE_OPERATION_ACTIVE")
    actor = db.execute(select(user_roles.c.user_id).where(user_roles.c.role_id == "super-admin").limit(1)).scalar_one_or_none()
    if not actor:
        raise RuntimeError("CMS_BOOTSTRAP_ADMIN_MISSING")
    if not apply:
        return {"status": "ready-to-queue", "revision_id": revision_id, "release_available": False,
                "source_refresh": content["published_revision_id"] == revision_id}
    instant, job_id = now(), new_id()
    db.execute(cms_publication_jobs.insert().values(
        id=job_id, revision_id=revision_id, requested_by=actor, status="queued", fingerprint=fingerprint,
        release_id=None, error_code=None, attempts=0, lease_until=None, created_at=instant,
        updated_at=instant, completed_at=None, activated_at=None, release_available=False))
    source_refresh = content["published_revision_id"] == revision_id
    db.execute(audit_logs.insert().values(
        id=new_id(), actor_id=actor,
        action="cms.publication.source_refresh_queued" if source_refresh else "cms.publication.initial_bootstrap_queued",
        entity_type="cms_publication", entity_id=job_id, request_id=f"cms-bootstrap-{job_id}",
        details={"revision_id": revision_id, "initial_release": not source_refresh,
                 "source_refresh": source_refresh}, created_at=instant))
    db.commit()
    return {"status": "queued", "publication_id": job_id, "revision_id": revision_id,
            "source_refresh": source_refresh}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="queue the selected saved revision for normal worker publication")
    parser.add_argument("--refresh-local", action="store_true",
                        help="allow a local code-only refresh when draft and published pointers are already identical")
    parser.add_argument("--confirm-production", action="store_true")
    args = parser.parse_args()
    config = get_settings()
    if config.app_env == "production" and not args.confirm_production:
        parser.error("production release activation requires --confirm-production")
    if args.refresh_local and config.app_env != "development":
        parser.error("--refresh-local is restricted to APP_ENV=development")
    if config.app_env not in {"production", "development"}:
        parser.error("release queueing is available only in development or production")
    if config.app_env == "development" and not args.refresh_local:
        parser.error("local source refresh requires --refresh-local")
    with session_factory()() as db:
        if args.refresh_local:
            content = db.execute(select(cms_content).where(cms_content.c.content_key == CONTENT_KEY)).mappings().one()
            if content["draft_revision_id"] != content["published_revision_id"]:
                parser.error("local source refresh requires identical draft and published revision pointers")
        result = queue_initial_release(db, config, apply=args.apply)
        if not args.apply:
            db.rollback()
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
