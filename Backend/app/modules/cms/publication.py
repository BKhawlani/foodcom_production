"""Authorized publication job API for immutable CMS revisions."""
import hashlib

from fastapi import APIRouter, Depends, Request
from pydantic import Field
from sqlalchemy import select

from app.config import get_settings
from app.core import DB, Problem, advisory, audit, envelope, one
from app.database import new_id, now
from app.database_schema import (cms_content, cms_publication_jobs, cms_release_rollback_jobs,
                                 cms_revision_deletion_jobs, cms_revisions)
from app.modules.cms.service import CONTENT_KEY
from app.modules.cms.revision_deletion import deletion_pending
from app.modules.identity.access import Body, need

router = APIRouter(prefix="/api/admin/cms/publications", tags=["CMS publications"])
Reader = Depends(need("cms.content.read"))
Publisher = Depends(need("cms.content.publish"))
ACTIVE = ("queued", "exporting", "building", "validating", "activating")
ROLLBACK_ACTIVE = ("queued", "activating")


class PublicationRequest(Body):
    revisionId: str = Field(min_length=1, max_length=128)


def _view(row, draft_id=None, published_id=None, status_override=None):
    config = get_settings()
    current_fingerprint = hashlib.sha256(
        f"{row['revision_id']}:{config.cms_publish_fingerprint}".encode()).hexdigest()
    return {"id": row["id"], "revisionId": row["revision_id"], "releaseId": row["release_id"],
            "status": status_override or row["status"], "createdAt": row["created_at"].isoformat(),
            "completedAt": row["completed_at"].isoformat() if row["completed_at"] else None,
            "activatedAt": row["activated_at"].isoformat() if row["activated_at"] else None,
            "errorCode": row["error_code"], "isCurrentDraft": draft_id == row["revision_id"],
            "isPublished": published_id == row["revision_id"],
            "isCurrentBuild": row["fingerprint"] == current_fingerprint and row["release_available"]}


def _content(db):
    return one(db, select(cms_content).where(cms_content.c.content_key == CONTENT_KEY))


@router.post("")
def create(body: PublicationRequest, request: Request, db: DB, actor=Publisher):
    config = get_settings()
    advisory(db, "cms-publication-create")
    content = one(db, select(cms_content).where(
        cms_content.c.content_key == CONTENT_KEY).with_for_update())
    if not content or not content["draft_revision_id"]:
        raise Problem(409, "CMS_DRAFT_UNAVAILABLE")
    revision_id = body.revisionId
    if revision_id not in {content["draft_revision_id"], content["published_revision_id"]}:
        raise Problem(409, "CMS_DRAFT_CHANGED")
    fingerprint = hashlib.sha256(f"{revision_id}:{config.cms_publish_fingerprint}".encode()).hexdigest()
    active_rollback = one(db, select(cms_release_rollback_jobs).where(
        cms_release_rollback_jobs.c.status.in_(ROLLBACK_ACTIVE)).order_by(
            cms_release_rollback_jobs.c.created_at.desc()).limit(1).with_for_update())
    if active_rollback:
        if active_rollback["revision_id"] == revision_id:
            previous = one(db, select(cms_publication_jobs).where(
                cms_publication_jobs.c.id == active_rollback["publication_id"]))
            if previous:
                db.commit()
                return envelope(_view(previous, content["draft_revision_id"], content["published_revision_id"], "activating"))
        raise Problem(409, "CMS_PUBLICATION_BUSY", {"Retry-After": "5"})
    previous = one(db, select(cms_publication_jobs).where(
        cms_publication_jobs.c.fingerprint == fingerprint,
        (cms_publication_jobs.c.status.in_(ACTIVE)) | ((cms_publication_jobs.c.status == "published")
                                                       & cms_publication_jobs.c.release_available.is_(True)),
    ).order_by(cms_publication_jobs.c.created_at.desc()).limit(1).with_for_update())
    if previous:
        if previous["status"] in ACTIVE or content["published_revision_id"] == revision_id:
            db.commit()
            return envelope(_view(previous, content["draft_revision_id"], content["published_revision_id"]))
        # Reuse an already-built retained release instead of compiling the same immutable revision again.
        rollback_id, instant = new_id(), now()
        db.execute(cms_release_rollback_jobs.insert().values(
            id=rollback_id, publication_id=previous["id"], revision_id=revision_id,
            requested_by=actor["id"], status="queued", error_code=None, attempts=0,
            lease_until=None, created_at=instant, updated_at=instant, completed_at=None))
        audit(db, request, "cms.publication.reactivated", "cms_publication", previous["id"],
              actor=actor["id"], revision_id=revision_id, rollback_job_id=rollback_id)
        db.commit()
        return envelope(_view(previous, content["draft_revision_id"], content["published_revision_id"], "activating"))
    active = one(db, select(cms_publication_jobs).where(
        cms_publication_jobs.c.status.in_(ACTIVE)
    ).order_by(cms_publication_jobs.c.created_at).limit(1).with_for_update())
    if active:
        raise Problem(409, "CMS_PUBLICATION_BUSY", {"Retry-After": "5"})
    if not one(db, select(cms_revisions.c.id).where(
            cms_revisions.c.content_key == CONTENT_KEY, cms_revisions.c.id == revision_id)):
        raise Problem(409, "CMS_DRAFT_UNAVAILABLE")
    job_id, instant = new_id(), now()
    row = {"id": job_id, "revision_id": revision_id, "requested_by": actor["id"],
           "status": "queued", "fingerprint": fingerprint, "release_id": job_id,
           "error_code": None, "attempts": 0, "lease_until": None,
           "release_available": False,
           "created_at": instant, "updated_at": instant, "completed_at": None, "activated_at": None}
    db.execute(cms_publication_jobs.insert().values(**row))
    audit(db, request, "cms.publication.queued", "cms_publication", job_id,
          actor=actor["id"], revision_id=revision_id)
    db.commit()
    return envelope(_view(row, revision_id, content["published_revision_id"]))


@router.get("")
def list_publications(db: DB, actor=Reader):
    content = _content(db)
    rows = db.execute(select(cms_publication_jobs).order_by(
        cms_publication_jobs.c.created_at.desc(), cms_publication_jobs.c.id.desc()).limit(30)).mappings()
    active_rollbacks = set(db.scalars(select(cms_release_rollback_jobs.c.publication_id).where(
        cms_release_rollback_jobs.c.status.in_(ROLLBACK_ACTIVE))))
    items = [_view(row, content["draft_revision_id"] if content else None,
                   content["published_revision_id"] if content else None,
                   "activating" if row["id"] in active_rollbacks else None) for row in rows]
    last = next((row["activatedAt"] for row in items
                 if row["status"] == "published" and row["activatedAt"]), None)
    return envelope({"items": items, "lastPublishedAt": last,
                     "publishedRevisionId": content["published_revision_id"] if content else None})


@router.get("/{publication_id}")
def status(publication_id: str, db: DB, actor=Reader):
    row = one(db, select(cms_publication_jobs).where(cms_publication_jobs.c.id == publication_id))
    if not row:
        raise Problem(404, "NOT_FOUND")
    content = _content(db)
    active = one(db, select(cms_release_rollback_jobs.c.id).where(
        cms_release_rollback_jobs.c.publication_id == publication_id,
        cms_release_rollback_jobs.c.status.in_(ROLLBACK_ACTIVE)).limit(1))
    return envelope(_view(row, content["draft_revision_id"] if content else None,
                          content["published_revision_id"] if content else None,
                          "activating" if active else None))


@router.post("/{publication_id}/retry")
def retry(publication_id: str, request: Request, db: DB, actor=Publisher):
    one(db, select(cms_content).where(cms_content.c.content_key == CONTENT_KEY).with_for_update())
    row = one(db, select(cms_publication_jobs).where(
        cms_publication_jobs.c.id == publication_id).with_for_update())
    if not row or row["status"] != "failed" or row["attempts"] >= 3:
        raise Problem(409, "CMS_PUBLICATION_NOT_RETRYABLE")
    if deletion_pending(db, row["revision_id"]):
        raise Problem(409, "CMS_REVISION_DELETION_PENDING")
    advisory(db, "cms-publication-create")
    if one(db, select(cms_release_rollback_jobs.c.id).where(cms_release_rollback_jobs.c.status.in_(ROLLBACK_ACTIVE)).limit(1)):
        raise Problem(409, "CMS_PUBLICATION_BUSY", {"Retry-After": "5"})
    active = one(db, select(cms_publication_jobs).where(
        cms_publication_jobs.c.status.in_(ACTIVE), cms_publication_jobs.c.id != publication_id
    ).limit(1).with_for_update())
    if active:
        raise Problem(409, "CMS_PUBLICATION_BUSY", {"Retry-After": "5"})
    db.execute(cms_publication_jobs.update().where(cms_publication_jobs.c.id == publication_id).values(
        status="queued", error_code=None, lease_until=None, updated_at=now()))
    audit(db, request, "cms.publication.retried", "cms_publication", publication_id,
          actor=actor["id"], revision_id=row["revision_id"])
    fresh = one(db, select(cms_publication_jobs).where(cms_publication_jobs.c.id == publication_id))
    content = _content(db)
    db.commit()
    return envelope(_view(fresh, content["draft_revision_id"], content["published_revision_id"]))


Rollbacker = Depends(need("cms.releases.rollback"))


@router.post("/rollbacks", status_code=202)
def create_rollback(body: PublicationRequest, request: Request, db: DB, actor=Rollbacker):
    advisory(db, "cms-publication-create")
    content = one(db, select(cms_content).where(cms_content.c.content_key == CONTENT_KEY).with_for_update())
    if not content:
        raise Problem(409, "CMS_CONTENT_UNAVAILABLE")
    revision_id = body.revisionId
    publication = one(db, select(cms_publication_jobs).where(
        cms_publication_jobs.c.revision_id == revision_id, cms_publication_jobs.c.status == "published",
        cms_publication_jobs.c.release_available.is_(True)).order_by(
            cms_publication_jobs.c.activated_at.desc().nullslast()).limit(1).with_for_update())
    if not publication:
        raise Problem(409, "CMS_RELEASE_UNAVAILABLE")
    if revision_id == content["published_revision_id"]:
        raise Problem(409, "CMS_RELEASE_ALREADY_ACTIVE")
    if one(db, select(cms_revision_deletion_jobs.c.id).where(
        cms_revision_deletion_jobs.c.revision_id == revision_id,
        cms_revision_deletion_jobs.c.status.in_(("queued", "cleaning", "deleting"))).limit(1)):
        raise Problem(409, "CMS_REVISION_DELETION_PENDING")
    busy = one(db, select(cms_publication_jobs.c.id).where(cms_publication_jobs.c.status.in_(ACTIVE)).limit(1))
    rollback_busy = one(db, select(cms_release_rollback_jobs.c.id).where(
        cms_release_rollback_jobs.c.status.in_(ROLLBACK_ACTIVE)).limit(1))
    if busy or rollback_busy:
        raise Problem(409, "CMS_PUBLICATION_BUSY", {"Retry-After": "5"})
    job_id, instant = new_id(), now()
    row = {"id": job_id, "publication_id": publication["id"], "revision_id": revision_id,
           "requested_by": actor["id"], "status": "queued", "error_code": None,
           "attempts": 0, "lease_until": None, "created_at": instant, "updated_at": instant,
           "completed_at": None}
    db.execute(cms_release_rollback_jobs.insert().values(**row))
    audit(db, request, "cms.publication.rollback_queued", "cms_publication", publication["id"],
          actor=actor["id"], revision_id=revision_id, rollback_job_id=job_id)
    db.commit()
    return envelope({"id": job_id, "revisionId": revision_id, "status": "queued",
                     "createdAt": instant.isoformat(), "completedAt": None, "errorCode": None})


@router.get("/rollbacks")
def list_rollbacks(db: DB, actor=Reader):
    items = db.execute(select(cms_release_rollback_jobs).order_by(
        cms_release_rollback_jobs.c.created_at.desc()).limit(20)).mappings().all()
    return envelope({"items": [{"id": row["id"], "revisionId": row["revision_id"], "status": row["status"],
                                "createdAt": row["created_at"].isoformat(),
                                "completedAt": row["completed_at"].isoformat() if row["completed_at"] else None,
                                "errorCode": row["error_code"]} for row in items]})


@router.get("/rollbacks/{rollback_id}")
def rollback_status(rollback_id: str, db: DB, actor=Reader):
    row = one(db, select(cms_release_rollback_jobs).where(cms_release_rollback_jobs.c.id == rollback_id))
    if not row:
        raise Problem(404, "NOT_FOUND")
    return envelope({"id": row["id"], "revisionId": row["revision_id"], "status": row["status"],
                     "createdAt": row["created_at"].isoformat(),
                     "completedAt": row["completed_at"].isoformat() if row["completed_at"] else None,
                     "errorCode": row["error_code"]})
