"""Durable CMS preview jobs and authenticated static preview delivery."""
import hashlib
import json
import re
from pathlib import Path, PurePosixPath

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse
from pydantic import Field
from sqlalchemy import func, select

from app.config import get_settings
from app.core import DB, Problem, advisory, audit, envelope, one
from app.database import new_id, now
from app.database_schema import cms_content, cms_preview_jobs, cms_revisions
from app.modules.identity.access import need
from app.modules.identity.access import Body
from app.modules.cms.service import CONTENT_KEY
from app.modules.cms.revision_deletion import deletion_pending

router = APIRouter(prefix="/api/admin/cms/previews", tags=["CMS previews"])
Reader = Depends(need("cms.content.read"))
Creator = Depends(need("cms.preview.create"))
ACTIVE = ("queued", "exporting", "building", "validating")


class PreviewRequest(Body):
    revisionId: str = Field(min_length=1, max_length=128)


def _valid_checksum(output: Path, name: str, expected: str) -> bool:
    relative = PurePosixPath(name)
    if relative.is_absolute() or "\\" in name or any(part in {"", ".", ".."} for part in relative.parts):
        return False
    path = output.joinpath(*relative.parts)
    try:
        return (not path.is_symlink() and output.resolve(strict=True) in path.resolve(strict=True).parents
                and hashlib.sha256(path.read_bytes()).hexdigest() == expected)
    except OSError:
        return False


def view(row, current_revision=None):
    return {"id": row["id"], "revisionId": row["revision_id"], "status": row["status"],
            "createdAt": row["created_at"].isoformat(),
            "completedAt": row["completed_at"].isoformat() if row["completed_at"] else None,
            "expiresAt": row["expires_at"].isoformat() if row["expires_at"] else None,
            "errorCode": row["error_code"], "isCurrentDraft": current_revision == row["revision_id"],
            "url": f"/api/admin/cms/previews/{row['id']}/site/en/" if row["status"] == "ready" else None}


@router.post("")
def create(body: PreviewRequest, request: Request, db: DB, actor=Creator):
    config = get_settings()
    advisory(db, "cms-preview-create")
    content = one(db, select(cms_content).where(cms_content.c.content_key == CONTENT_KEY).with_for_update())
    if not content or not content["draft_revision_id"]:
        raise Problem(409, "CMS_DRAFT_UNAVAILABLE")
    revision_id = body.revisionId
    if revision_id != content["draft_revision_id"]:
        raise Problem(409, "CMS_DRAFT_CHANGED")
    fingerprint = hashlib.sha256(f"{revision_id}:{config.cms_preview_fingerprint}".encode()).hexdigest()
    prior = one(db, select(cms_preview_jobs).where(
        cms_preview_jobs.c.fingerprint == fingerprint,
        cms_preview_jobs.c.status.in_((*ACTIVE, "ready")),
    ).order_by(cms_preview_jobs.c.created_at.desc()).limit(1).with_for_update())
    if prior and prior["status"] == "ready":
        output = config.cms_preview_root / prior["output_key"] / "site"
        try:
            preview_dir = config.cms_preview_root / prior["output_key"]
            if (prior["output_key"] != prior["id"] or preview_dir.is_symlink()
                    or preview_dir.resolve(strict=True).parent != config.cms_preview_root.resolve(strict=True)):
                raise ValueError("invalid preview path")
            marker_path = output.parent / ".preview-ok"
            if marker_path.is_symlink():
                raise ValueError("invalid manifest")
            marker = json.loads(marker_path.read_text(encoding="utf-8"))
            entries = list(output.rglob("*"))
            actual_files = {path.relative_to(output).as_posix() for path in entries if path.is_file()}
            checksums = marker.get("files", {})
            if not isinstance(checksums, dict):
                raise ValueError("invalid manifest")
            valid = (prior["expires_at"] and prior["expires_at"] > now() and output.is_dir()
                     and not any(path.is_symlink() for path in entries)
                     and marker.get("previewId") == prior["id"] and marker.get("revisionId") == revision_id
                     and marker.get("fingerprint") == fingerprint and actual_files == set(checksums)
                     and all(_valid_checksum(output, name, checksums[name]) for name in checksums)
                     and all((output / locale / "index.html").is_file() for locale in ("ar", "en", "tr", "id")))
        except (OSError, ValueError, TypeError):
            valid = False
        if valid:
            db.commit()
            return envelope(view(prior, revision_id))
        db.execute(cms_preview_jobs.update().where(cms_preview_jobs.c.id == prior["id"]).values(status="expired"))
        prior = None
    if prior:
        db.commit()
        return envelope(view(prior, revision_id))
    active_count = db.scalar(select(func.count()).select_from(cms_preview_jobs).where(cms_preview_jobs.c.status.in_(ACTIVE)))
    if active_count >= 10:
        raise Problem(429, "CMS_PREVIEW_QUEUE_FULL", {"Retry-After": "30"})
    if not one(db, select(cms_revisions.c.id).where(cms_revisions.c.id == revision_id)):
        raise Problem(409, "CMS_DRAFT_UNAVAILABLE")
    instant = now()
    job_id = new_id()
    row = {"id": job_id, "revision_id": revision_id, "requested_by": actor["id"], "status": "queued",
           "fingerprint": fingerprint, "output_key": job_id, "attempts": 0,
           "error_code": None, "completed_at": None, "expires_at": None,
           "created_at": instant, "updated_at": instant}
    db.execute(cms_preview_jobs.insert().values(**row))
    audit(db, request, "cms.preview.queued", "cms_preview", job_id, actor=actor["id"], revision_id=revision_id)
    db.commit()
    return envelope(view(row, revision_id))


@router.get("")
def list_previews(db: DB, actor=Reader):
    content = one(db, select(cms_content).where(cms_content.c.content_key == CONTENT_KEY))
    rows = db.execute(select(cms_preview_jobs).order_by(cms_preview_jobs.c.created_at.desc()).limit(30)).mappings()
    return envelope({"items": [view(row, content["draft_revision_id"] if content else None) for row in rows]})


@router.get("/{preview_id}")
def status(preview_id: str, db: DB, actor=Reader):
    row = one(db, select(cms_preview_jobs).where(cms_preview_jobs.c.id == preview_id))
    if not row:
        raise Problem(404, "NOT_FOUND")
    content = one(db, select(cms_content).where(cms_content.c.content_key == CONTENT_KEY))
    return envelope(view(row, content["draft_revision_id"] if content else None))


@router.post("/{preview_id}/retry")
def retry(preview_id: str, request: Request, db: DB, actor=Creator):
    one(db, select(cms_content).where(cms_content.c.content_key == CONTENT_KEY).with_for_update())
    row = one(db, select(cms_preview_jobs).where(cms_preview_jobs.c.id == preview_id).with_for_update())
    if not row or row["status"] != "failed" or row["attempts"] >= 3:
        raise Problem(409, "CMS_PREVIEW_NOT_RETRYABLE")
    if deletion_pending(db, row["revision_id"]):
        raise Problem(409, "CMS_REVISION_DELETION_PENDING")
    db.execute(cms_preview_jobs.update().where(cms_preview_jobs.c.id == preview_id).values(
        status="queued", error_code=None, lease_until=None, updated_at=now()))
    audit(db, request, "cms.preview.retried", "cms_preview", preview_id, actor=actor["id"], revision_id=row["revision_id"])
    fresh = one(db, select(cms_preview_jobs).where(cms_preview_jobs.c.id == preview_id))
    db.commit()
    return envelope(view(fresh))


@router.post("/{preview_id}/submission-disabled/{form_kind}")
def submission_disabled(preview_id: str, form_kind: str, db: DB, actor=Reader):
    if form_kind not in {"careers", "careers-verify", "contact"}:
        raise Problem(404, "NOT_FOUND")
    row = one(db, select(cms_preview_jobs).where(cms_preview_jobs.c.id == preview_id))
    if not row or row["status"] != "ready" or not row["expires_at"] or row["expires_at"] <= now():
        raise Problem(404, "NOT_FOUND")
    raise Problem(403, "PREVIEW_SUBMISSIONS_DISABLED")


@router.api_route("/{preview_id}/site/{asset_path:path}", methods=["GET", "HEAD"])
def asset(preview_id: str, asset_path: str, db: DB, actor=Reader):
    row = one(db, select(cms_preview_jobs).where(cms_preview_jobs.c.id == preview_id))
    if not row or row["status"] != "ready" or not row["expires_at"] or row["expires_at"] <= now():
        raise Problem(404, "NOT_FOUND")
    try:
        volume = get_settings().cms_preview_root.resolve(strict=True)
        preview_dir = volume / row["output_key"]
        if row["output_key"] != preview_id or preview_dir.is_symlink():
            raise Problem(404, "NOT_FOUND")
        preview_dir = preview_dir.resolve(strict=True)
        if preview_dir.parent != volume:
            raise Problem(404, "NOT_FOUND")
        root_path = preview_dir / "site"
        if root_path.is_symlink():
            raise Problem(404, "NOT_FOUND")
        root = root_path.resolve(strict=True)
        if root.parent != preview_dir:
            raise Problem(404, "NOT_FOUND")
    except OSError:
        raise Problem(404, "NOT_FOUND")
    decoded = asset_path
    if "\\" in decoded or "\x00" in decoded or re.search(r"%2f|%5c|%2e", decoded, re.I) or ".." in Path(decoded).parts:
        raise Problem(404, "NOT_FOUND")
    target_rel = decoded or "index.html"
    if target_rel.endswith("/"):
        target_rel += "index.html"
    try:
        target = (root / target_rel).resolve(strict=True)
    except OSError:
        raise Problem(404, "NOT_FOUND")
    if root not in target.parents or not target.is_file() or target.is_symlink():
        raise Problem(404, "NOT_FOUND")
    cursor = root
    for part in Path(target_rel).parts:
        cursor = cursor / part
        if cursor.is_symlink():
            raise Problem(404, "NOT_FOUND")
    try:
        marker_path = preview_dir / ".preview-ok"
        if marker_path.is_symlink():
            raise Problem(404, "NOT_FOUND")
        marker = json.loads(marker_path.read_text(encoding="utf-8"))
        expected = marker.get("files", {}).get(target.relative_to(root).as_posix())
        if (marker.get("previewId") != preview_id or marker.get("revisionId") != row["revision_id"]
                or not expected or hashlib.sha256(target.read_bytes()).hexdigest() != expected):
            raise Problem(404, "NOT_FOUND")
    except (OSError, ValueError):
        raise Problem(404, "NOT_FOUND")
    return FileResponse(target, headers={"X-Robots-Tag": "noindex, nofollow, noarchive",
                                         "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"})
