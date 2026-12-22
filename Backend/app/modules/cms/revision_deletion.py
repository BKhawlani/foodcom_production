"""Explicitly authorized, durable permanent deletion of historical CMS revisions."""
from typing import Annotated

from fastapi import APIRouter, Depends, Request
from pydantic import Field
from sqlalchemy import select

from app.core import DB, Problem, advisory, audit, envelope, one
from app.database import new_id, now
from app.database_schema import (
    cms_content, cms_preview_jobs, cms_publication_jobs, cms_release_rollback_jobs,
    cms_revision_deletion_jobs, cms_revisions,
)
from app.modules.cms.service import CONTENT_KEY
from app.modules.identity.access import Body, need

router = APIRouter(prefix="/api/admin/cms", tags=["CMS revision deletion"])
Deleter = Annotated[dict, Depends(need("cms.revisions.delete"))]
Reader = Annotated[dict, Depends(need("cms.revisions.read"))]
ACTIVE_PREVIEW = ("queued", "exporting", "building", "validating")
ACTIVE_PUBLICATION = ("queued", "exporting", "building", "validating", "activating")
ACTIVE_DELETION = ("queued", "cleaning", "deleting")


def _view(row):
    return {"id": row["id"], "revisionId": row["revision_id"], "revisionNumber": row["revision_number"],
            "status": row["status"], "createdAt": row["created_at"].isoformat(),
            "completedAt": row["completed_at"].isoformat() if row["completed_at"] else None,
            "errorCode": row["error_code"], "deletedPreviews": row["deleted_previews"],
            "deletedReleases": row["deleted_releases"]}


def _has_active_use(db, revision_id: str) -> bool:
    return bool(
        one(db, select(cms_preview_jobs.c.id).where(
            cms_preview_jobs.c.revision_id == revision_id,
            cms_preview_jobs.c.status.in_(ACTIVE_PREVIEW)).limit(1))
        or one(db, select(cms_publication_jobs.c.id).where(
            cms_publication_jobs.c.revision_id == revision_id,
            cms_publication_jobs.c.status.in_(ACTIVE_PUBLICATION)).limit(1))
        or one(db, select(cms_release_rollback_jobs.c.id).where(
            cms_release_rollback_jobs.c.revision_id == revision_id,
            cms_release_rollback_jobs.c.status.in_(("queued", "activating"))).limit(1))
    )


def deletion_pending(db, revision_id: str) -> bool:
    return one(db, select(cms_revision_deletion_jobs.c.id).where(
        cms_revision_deletion_jobs.c.revision_id == revision_id,
        cms_revision_deletion_jobs.c.status.in_(ACTIVE_DELETION)).limit(1)) is not None


@router.post("/revisions/{revision_id}/deletion", status_code=202)
def request_deletion(revision_id: str, request: Request, db: DB, actor: Deleter):
    advisory(db, "cms-revision-deletion")
    content = one(db, select(cms_content).where(cms_content.c.content_key == CONTENT_KEY).with_for_update())
    revision = one(db, select(cms_revisions).where(
        cms_revisions.c.content_key == CONTENT_KEY, cms_revisions.c.id == revision_id).with_for_update())
    if not content or not revision:
        raise Problem(404, "NOT_FOUND")
    if revision_id in (content["draft_revision_id"], content["published_revision_id"]):
        raise Problem(409, "CMS_REVISION_PROTECTED")
    if _has_active_use(db, revision_id):
        raise Problem(409, "CMS_REVISION_BUSY")
    pending = one(db, select(cms_revision_deletion_jobs).where(
        cms_revision_deletion_jobs.c.revision_id == revision_id,
        cms_revision_deletion_jobs.c.status.in_(ACTIVE_DELETION)).with_for_update())
    if pending:
        db.commit()
        return envelope(_view(pending))
    job_id = new_id()
    row = {"id": job_id, "revision_id": revision_id, "revision_number": revision["revision_number"],
           "content_key": CONTENT_KEY, "requested_by": actor["id"], "request_id": request.state.request_id,
           "status": "queued", "error_code": None, "attempts": 0, "lease_until": None,
           "deleted_previews": 0, "deleted_releases": 0, "created_at": now(), "updated_at": now(),
           "completed_at": None}
    db.execute(cms_revision_deletion_jobs.insert().values(**row))
    audit(db, request, "cms.revision.deletion_queued", "cms_revision", revision_id,
          actor=actor["id"], revision_number=revision["revision_number"], deletion_job_id=job_id)
    db.commit()
    return envelope(_view(row))


@router.get("/revision-deletions/{job_id}")
def deletion_status(job_id: str, db: DB, actor: Reader):
    row = one(db, select(cms_revision_deletion_jobs).where(cms_revision_deletion_jobs.c.id == job_id))
    if not row:
        raise Problem(404, "NOT_FOUND")
    return envelope(_view(row))
