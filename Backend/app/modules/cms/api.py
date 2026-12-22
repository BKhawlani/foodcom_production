"""Authenticated administrative API for Foodcom editorial content."""
import json
import os
from pathlib import Path as FsPath
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Form, Path, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import Field
from sqlalchemy import func, select

from app.config import get_settings
from app.core import DB, Problem, envelope, one, rows
from app.database_schema import cms_content as cms_content_table
from app.database_schema import (audit_logs, cms_media, cms_media_variants, cms_preview_jobs,
                                cms_publication_jobs, cms_release_rollback_jobs, cms_revision_deletion_jobs, cms_revision_media,
                                cms_revisions, users)
from app.modules.cms.image_processing import ImageRejected, validate_crop_region, validate_focal_point
from app.modules.cms.media_profiles import PROFILES, get_profile
from app.modules.cms.media_service import _public_metadata, upload_and_process
from app.modules.cms.media_storage import MediaStorage, StorageError
from app.modules.cms.schema import SECTION_KEYS
from app.modules.cms.service import (
    CONTENT_KEY, apply_locale_patch, content_record, content_status, new_revision, revision_record,
    revision_summary, section_id_or_404, update_section, validate_media_references, validate_snapshot,
)
from app.modules.cms.revision_deletion import ACTIVE_DELETION, ACTIVE_PREVIEW, ACTIVE_PUBLICATION, deletion_pending
from app.modules.identity.access import Body, need

router = APIRouter(prefix="/api/admin/cms", tags=["CMS"])
Reader = Annotated[dict, Depends(need("cms.content.read"))]
Editor = Annotated[dict, Depends(need("cms.drafts.edit"))]
RevisionReader = Annotated[dict, Depends(need("cms.revisions.read"))]
Restorer = Annotated[dict, Depends(need("cms.revisions.restore"))]
MediaReader = Annotated[dict, Depends(need("cms.media.read"))]
MediaPreviewer = Annotated[dict, Depends(need("cms.media.preview"))]
MediaUploader = Annotated[dict, Depends(need("cms.media.upload"))]
MediaRegenerator = Annotated[dict, Depends(need("cms.media.variants.generate"))]
Page = Annotated[int, Query(ge=1, le=99999)]
PageSize = Annotated[int, Query(ge=1, le=100)]
SectionId = Annotated[str, Path(min_length=1, max_length=80)]
LocaleId = Annotated[str, Path(pattern=r"^(ar|en|tr|id)$")]


class SectionWrite(Body):
    lockVersion: int = Field(ge=1)
    content: dict[str, Any]


class RevisionRestore(Body):
    lockVersion: int = Field(ge=1)


class RegenerateVariants(Body):
    profile: str = Field(min_length=1, max_length=64)
    focalX: float = Field(default=0.5, ge=0, le=1)
    focalY: float = Field(default=0.5, ge=0, le=1)
    crop: dict[str, float] | None = None
    mobileFocalX: float | None = Field(default=None, ge=0, le=1)
    mobileFocalY: float | None = Field(default=None, ge=0, le=1)
    mobileCrop: dict[str, float] | None = None
    mobileSourceMediaId: str | None = Field(default=None, min_length=1, max_length=128)
    baseVariantId: str | None = Field(default=None, min_length=1, max_length=128)


def _media_or_404(db, media_id: str):
    item = one(db, select(cms_media).where(cms_media.c.id == media_id))
    if not item or item["availability_status"] != "available":
        raise Problem(404, "NOT_FOUND")
    return item


def _media_variants(db, media_id: str):
    return rows(db, select(cms_media_variants, cms_media.c.source_path, cms_media.c.mime_type,
                           cms_media.c.byte_size, cms_media.c.width, cms_media.c.height, cms_media.c.sha256)
                .join(cms_media, cms_media.c.id == cms_media_variants.c.variant_media_id)
                .where(cms_media_variants.c.source_media_id == media_id,
                       cms_media.c.availability_status == "available")
                .order_by(cms_media_variants.c.processing_profile, cms_media_variants.c.variant_type,
                          cms_media_variants.c.created_at.desc()))


def _media_source_path(item: dict, storage: MediaStorage):
    if item["storage_kind"] in {"public_volume", "private_source"} and item["storage_key"]:
        try:
            return storage.read_key(item["storage_key"])
        except (StorageError, FileNotFoundError) as error:
            raise Problem(404, "CMS_MEDIA_UNAVAILABLE") from error
    if item["storage_kind"] == "legacy_public":
        root = get_settings().cms_website_source_root
        if not root:
            root = FsPath(__file__).resolve().parents[4] / "Foodcom_website" / "public"
        root = root.resolve()
        relative = item["source_path"].removeprefix("/images/")
        path = (root / "images" / relative)
        try:
            resolved = path.resolve(strict=True)
        except OSError as error:
            raise Problem(404, "CMS_MEDIA_UNAVAILABLE") from error
        if (root / "images") not in resolved.parents or path.is_symlink() or not resolved.is_file():
            raise Problem(404, "CMS_MEDIA_UNAVAILABLE")
        return resolved
    raise Problem(404, "CMS_MEDIA_UNAVAILABLE")


@router.get("/media/profiles")
def media_profiles(actor: MediaReader):
    items = []
    for profile in PROFILES.values():
        items.append({"id": profile.key, "version": profile.version, "categories": list(profile.categories),
                      "slotId": profile.slot_id,
                      "minimumResolution": {"width": profile.min_width, "height": profile.min_height},
                      "preservesTransparency": profile.allow_transparency, "lossless": profile.lossless,
                      "automaticCropping": profile.crop,
                      "variants": [{"type": item.kind, "width": item.width, "height": item.height,
                                    "format": item.output.lower(), "quality": item.quality,
                                    "crop": item.crop, "upscaling": False}
                                   for item in profile.renditions]})
    return envelope({"items": items, "uploadLimits": {
        "maxBytes": get_settings().cms_upload_max_bytes,
        "maxPixels": get_settings().cms_image_max_pixels,
        "maxDimension": get_settings().cms_image_max_dimension,
    }})


@router.get("/media")
def media_list(db: DB, actor: MediaReader, page: Page = 1, pageSize: PageSize = 25,
               search: str = Query(default="", max_length=255), category: str | None = Query(default=None, max_length=80),
               profile: str | None = Query(default=None, max_length=64)):
    filters = [cms_media.c.availability_status == "available",
               cms_media.c.asset_role.in_(("source", "legacy"))]
    if search:
        filters.append(func.coalesce(cms_media.c.original_filename, cms_media.c.source_path)
                       .contains(search, autoescape=True))
    if category:
        filters.append(cms_media.c.category == category)
    statement = select(cms_media).where(*filters)
    if profile:
        statement = statement.join(cms_media_variants, cms_media_variants.c.source_media_id == cms_media.c.id)
        filters.append(cms_media_variants.c.processing_profile == profile)
        statement = statement.where(cms_media_variants.c.processing_profile == profile).distinct()
    total = db.scalar(select(func.count()).select_from(statement.subquery())) or 0
    items = rows(db, statement.order_by(cms_media.c.created_at.desc(), cms_media.c.id.desc())
                 .offset((page - 1) * pageSize).limit(pageSize))
    return envelope({"items": [_public_metadata(item) for item in items], "page": page,
                     "pageSize": pageSize, "total": total})


@router.post("/media", status_code=201)
def media_upload(db: DB, request: Request, actor: MediaUploader,
                 file: UploadFile = File(...), category: str = Form(...), profile: str = Form(...),
                 focal_x: float = Form(0.5), focal_y: float = Form(0.5), crop: str | None = Form(None),
                 mobile_focal_x: float | None = Form(None), mobile_focal_y: float | None = Form(None),
                 mobile_crop: str | None = Form(None),
                 mobile_image: UploadFile | None = File(None)):
    storage = MediaStorage()
    try:
        selected_profile = get_profile(profile)
        if category not in selected_profile.categories:
            raise Problem(422, "CMS_MEDIA_PROFILE_CATEGORY_MISMATCH")
        focal_x, focal_y = validate_focal_point(focal_x, focal_y)
        crop_region = validate_crop_region(json.loads(crop) if crop else None)
        mobile_focal_x, mobile_focal_y = validate_focal_point(
            mobile_focal_x if mobile_focal_x is not None else focal_x,
            mobile_focal_y if mobile_focal_y is not None else focal_y)
        mobile_crop_region = validate_crop_region(json.loads(mobile_crop) if mobile_crop else crop_region)
    except (ValueError, json.JSONDecodeError, ImageRejected) as error:
        raise Problem(422, "INVALID_CMS_MEDIA_SETTINGS") from error
    temp_keys = []
    try:
        try:
            source_key, _, _ = storage.write_temp(iter(lambda: file.file.read(64 * 1024), b""),
                                                  max_bytes=get_settings().cms_upload_max_bytes)
            temp_keys.append(source_key)
            mobile_key = None
            if mobile_image:
                mobile_key, _, _ = storage.write_temp(iter(lambda: mobile_image.file.read(64 * 1024), b""),
                                                      max_bytes=get_settings().cms_upload_max_bytes)
                temp_keys.append(mobile_key)
        except ValueError as error:
            raise Problem(413, "CMS_MEDIA_UPLOAD_TOO_LARGE") from error
        result = upload_and_process(db, request, actor, storage, storage.read_key(source_key),
                                    file.filename or "image", file.content_type or "application/octet-stream",
                                    category, profile, mobile_path=storage.read_key(mobile_key) if mobile_key else None,
                                    mobile_filename=mobile_image.filename if mobile_image else None,
                                    mobile_mime=mobile_image.content_type if mobile_image else None,
                                    focal_x=focal_x, focal_y=focal_y, crop_region=crop_region,
                                    mobile_focal_x=mobile_focal_x, mobile_focal_y=mobile_focal_y,
                                    mobile_crop_region=mobile_crop_region)
        return envelope(result)
    finally:
        for key in temp_keys:
            storage.remove_key(key)


@router.get("/media/{media_id}")
def media_detail(media_id: str, db: DB, actor: MediaReader):
    item = _media_or_404(db, media_id)
    variants = _media_variants(db, media_id)
    parent = one(db, select(cms_media_variants.c.source_media_id).where(
        cms_media_variants.c.variant_media_id == media_id).limit(1)) if item["asset_role"] == "variant" else None
    return envelope({**_public_metadata(item), "sourceMediaId": parent["source_media_id"] if parent else None, "variants": [{
        "id": row["variant_media_id"], "variantId": row["id"], "type": row["variant_type"],
        "profile": row["processing_profile"], "profileVersion": row["profile_version"],
        "src": row["source_path"], "mimeType": row["mime_type"], "targetWidth": row["target_width"],
        "width": row["width"],
        "height": row["height"], "byteSize": row["byte_size"], "sha256": row["sha256"],
        "focalPoint": {"x": float(row["focal_x"]), "y": float(row["focal_y"])},
        "crop": row["crop_parameters"],
        "mobileSourceMediaId": row["mobile_source_media_id"],
        "variantSetId": row["fingerprint"],
    } for row in variants]})


@router.get("/media/{media_id}/variants")
def media_variants(media_id: str, db: DB, actor: MediaReader):
    _media_or_404(db, media_id)
    return envelope({"items": [{"id": row["variant_media_id"], "variantId": row["id"],
                                 "type": row["variant_type"], "profile": row["processing_profile"],
                                 "variantSetId": row["fingerprint"],
                                 "profileVersion": row["profile_version"], "src": row["source_path"],
                                 "targetWidth": row["target_width"],
                                 "mimeType": row["mime_type"], "width": row["width"], "height": row["height"],
                                 "byteSize": row["byte_size"], "sha256": row["sha256"]}
                                for row in _media_variants(db, media_id)]})


@router.get("/media/{media_id}/preview")
def media_preview(media_id: str, db: DB, actor: MediaPreviewer):
    item = _media_or_404(db, media_id)
    path = _media_source_path(item, MediaStorage())
    return FileResponse(path, media_type=item["mime_type"])


@router.get("/media/{media_id}/variants/{variant_id}/preview")
def media_variant_preview(media_id: str, variant_id: str, db: DB, actor: MediaPreviewer):
    _media_or_404(db, media_id)
    row = one(db, select(cms_media, cms_media_variants.c.source_media_id).join(
        cms_media_variants, cms_media_variants.c.variant_media_id == cms_media.c.id).where(
            cms_media.c.id == variant_id, cms_media_variants.c.source_media_id == media_id,
            cms_media.c.availability_status == "available"))
    if not row:
        raise Problem(404, "NOT_FOUND")
    path = _media_source_path(row, MediaStorage())
    return FileResponse(path, media_type=row["mime_type"])


@router.post("/media/{media_id}/variants/regenerate")
def regenerate_media_variants(media_id: str, body: RegenerateVariants, request: Request,
                              db: DB, actor: MediaRegenerator):
    source = _media_or_404(db, media_id)
    if source["asset_role"] != "source":
        raise Problem(422, "CMS_MEDIA_SOURCE_REQUIRED")
    profile = get_profile(body.profile)
    if source["category"] not in profile.categories:
        raise Problem(422, "CMS_MEDIA_PROFILE_CATEGORY_MISMATCH")
    try:
        focal_x, focal_y = validate_focal_point(body.focalX, body.focalY)
        crop_region = validate_crop_region(body.crop)
        mobile_focal_x, mobile_focal_y = validate_focal_point(
            body.mobileFocalX if body.mobileFocalX is not None else focal_x,
            body.mobileFocalY if body.mobileFocalY is not None else focal_y)
        mobile_crop_region = validate_crop_region(body.mobileCrop) if "mobileCrop" in body.model_fields_set else crop_region
        storage = MediaStorage()
        source_path = _media_source_path(source, storage)
        mobile_source = None
        mobile_id = body.mobileSourceMediaId
        if "mobileSourceMediaId" not in body.model_fields_set and body.baseVariantId:
            base = one(db, select(cms_media_variants).where(
                cms_media_variants.c.variant_media_id == body.baseVariantId,
                cms_media_variants.c.source_media_id == media_id,
                cms_media_variants.c.processing_profile == body.profile))
            if not base:
                raise Problem(422, "INVALID_MEDIA_REFERENCE")
            mobile_id = base["mobile_source_media_id"]
        if mobile_id:
            mobile_row = _media_or_404(db, mobile_id)
            if mobile_row["asset_role"] != "source" or mobile_row["category"] != source["category"]:
                raise Problem(422, "CMS_MEDIA_PROFILE_CATEGORY_MISMATCH")
            mobile_source = _media_source_path(mobile_row, storage)
        result = upload_and_process(db, request, actor, storage, source_path,
                                    source["original_filename"] or "image", source["mime_type"],
                                    source["category"], body.profile, mobile_path=mobile_source,
                                    focal_x=focal_x, focal_y=focal_y, crop_region=crop_region,
                                    mobile_focal_x=mobile_focal_x, mobile_focal_y=mobile_focal_y,
                                    mobile_crop_region=mobile_crop_region,
                                    action="cms.media.variants.regenerated")
        return envelope(result)
    except ImageRejected as error:
        raise Problem(422, error.code) from error


@router.get("/media/{media_id}/usage")
def media_usage(media_id: str, db: DB, actor: MediaReader):
    _media_or_404(db, media_id)
    refs = rows(db, select(cms_revision_media.c.revision_id, cms_revision_media.c.field_path,
                           cms_revisions.c.revision_number,
                           cms_content_table.c.draft_revision_id, cms_content_table.c.published_revision_id)
                .join(cms_revisions, cms_revisions.c.id == cms_revision_media.c.revision_id)
                .join(cms_content_table, cms_content_table.c.content_key == cms_revision_media.c.content_key)
                .where(cms_revision_media.c.media_id == media_id)
                .order_by(cms_revisions.c.revision_number.desc()))
    return envelope({"items": [{"revisionId": item["revision_id"], "revisionNumber": item["revision_number"],
                                 "fieldPath": item["field_path"],
                                 "isDraft": item["revision_id"] == item["draft_revision_id"],
                                 "isPublished": item["revision_id"] == item["published_revision_id"]}
                                for item in refs]})


@router.get("")
def cms_content(db: DB, actor: Reader):
    record = content_record(db)
    draft = revision_record(db, record["draft_revision_id"])
    published = revision_record(db, record["published_revision_id"])
    snapshot = validate_snapshot(draft["snapshot"])
    published_snapshot = validate_snapshot(published["snapshot"])
    return envelope({**content_status(db, record), "draftContent": snapshot,
                     "publishedContent": published_snapshot})


@router.get("/status")
def cms_status(db: DB, actor: Reader):
    return envelope(content_status(db))


@router.get("/sections")
def sections(db: DB, actor: Reader):
    record = content_record(db)
    draft = revision_record(db, record["draft_revision_id"])
    snapshot = validate_snapshot(draft["snapshot"])
    return envelope({"items": [{"id": key, "content": snapshot["sections"][key]} for key in SECTION_KEYS],
                     "lockVersion": record["lock_version"], "draftRevisionId": draft["id"]})


@router.get("/sections/{section_id}")
def section_detail(section_id: SectionId, db: DB, actor: Reader):
    section_id_or_404(section_id)
    record = content_record(db)
    draft = revision_record(db, record["draft_revision_id"])
    snapshot = validate_snapshot(draft["snapshot"])
    return envelope({"id": section_id, "content": snapshot["sections"][section_id],
                     "lockVersion": record["lock_version"], "draftRevisionId": draft["id"]})


def _revision_metadata(db, entries: list[dict]) -> dict:
    """Expose only CMS revision attribution and whitelisted audit metadata."""
    ids = [item['id'] for item in entries]
    actor_ids = {item['created_by'] for item in entries if item['created_by']}
    names = {item['id']: item['name'] for item in rows(db, select(users.c.id, users.c.name).where(users.c.id.in_(actor_ids)))} if actor_ids else {}
    events = rows(db, select(audit_logs.c.details).where(
        audit_logs.c.entity_type == 'cms_content', audit_logs.c.entity_id == CONTENT_KEY,
        audit_logs.c.action.in_(('cms.draft.section_updated', 'cms.draft.revision_restored')),
        audit_logs.c.details['newRevisionId'].astext.in_(ids),
    ).order_by(audit_logs.c.created_at)) if ids else []
    changes = {event['details']['newRevisionId']: {
        key: event['details'][key] for key in ('sectionId', 'locale', 'previousRevisionId', 'restoredFromRevisionId') if key in event['details']
    } for event in events}
    return {item['id']: {'createdByName': names.get(item['created_by']), 'change': changes.get(item['id'])} for item in entries}


@router.get("/revisions")
def revisions(db: DB, actor: RevisionReader, page: Page = 1, pageSize: PageSize = 25):
    record = content_record(db)
    total = db.scalar(select(func.count()).select_from(cms_revisions).where(
        cms_revisions.c.content_key == CONTENT_KEY
    )) or 0
    entries = rows(db, select(cms_revisions).where(cms_revisions.c.content_key == CONTENT_KEY)
                   .order_by(cms_revisions.c.revision_number.desc(), cms_revisions.c.id.desc())
                   .offset((page - 1) * pageSize).limit(pageSize))
    metadata = _revision_metadata(db, entries)
    ids = [item["id"] for item in entries]
    blocked = set(db.scalars(select(cms_preview_jobs.c.revision_id).where(
        cms_preview_jobs.c.revision_id.in_(ids), cms_preview_jobs.c.status.in_(ACTIVE_PREVIEW)))) if ids else set()
    blocked.update(db.scalars(select(cms_publication_jobs.c.revision_id).where(
        cms_publication_jobs.c.revision_id.in_(ids), cms_publication_jobs.c.status.in_(ACTIVE_PUBLICATION)))) if ids else None
    blocked.update(db.scalars(select(cms_release_rollback_jobs.c.revision_id).where(
        cms_release_rollback_jobs.c.revision_id.in_(ids), cms_release_rollback_jobs.c.status.in_(("queued", "activating"))))) if ids else None
    available_releases = set(db.scalars(select(cms_publication_jobs.c.revision_id).where(
        cms_publication_jobs.c.revision_id.in_(ids), cms_publication_jobs.c.status == "published",
        cms_publication_jobs.c.release_available.is_(True)))) if ids else set()
    deletions = rows(db, select(cms_revision_deletion_jobs).where(
        cms_revision_deletion_jobs.c.revision_id.in_(ids)).order_by(
            cms_revision_deletion_jobs.c.created_at.desc())) if ids else []
    deletion_by_revision = {}
    for item in deletions:
        deletion_by_revision.setdefault(item["revision_id"], item)
    return envelope({"items": [{**revision_summary(
        item, is_draft=item["id"] == record["draft_revision_id"],
        is_published=item["id"] == record["published_revision_id"],
    ), **metadata[item['id']], "deletable": item["id"] not in (record["draft_revision_id"], record["published_revision_id"])
        and item["id"] not in blocked and not deletion_pending(db, item["id"]),
        "deletionStatus": deletion_by_revision[item["id"]]["status"] if item["id"] in deletion_by_revision else None,
        "deletionJobId": deletion_by_revision[item["id"]]["id"] if item["id"] in deletion_by_revision else None,
        "hasAvailableRelease": item["id"] in available_releases,
    } for item in entries], "page": page, "pageSize": pageSize, "total": total})


@router.get("/revisions/{revision_id}")
def revision_detail(revision_id: str, db: DB, actor: RevisionReader):
    record = content_record(db)
    revision = revision_record(db, revision_id)
    snapshot = validate_snapshot(revision["snapshot"])
    return envelope({**revision_summary(
        revision, is_draft=revision_id == record["draft_revision_id"],
        is_published=revision_id == record["published_revision_id"],
    ), **_revision_metadata(db, [revision])[revision_id],
        "deletable": revision_id not in (record["draft_revision_id"], record["published_revision_id"])
            and not _revision_busy(db, revision_id) and not deletion_pending(db, revision_id),
        "deletionStatus": (one(db, select(cms_revision_deletion_jobs.c.status).where(
            cms_revision_deletion_jobs.c.revision_id == revision_id).order_by(
                cms_revision_deletion_jobs.c.created_at.desc()).limit(1)) or {}).get("status"),
        "hasAvailableRelease": bool(one(db, select(cms_publication_jobs.c.id).where(
            cms_publication_jobs.c.revision_id == revision_id, cms_publication_jobs.c.status == "published",
            cms_publication_jobs.c.release_available.is_(True)).limit(1))),
        "snapshot": snapshot})


def _revision_busy(db, revision_id):
    return bool(one(db, select(cms_preview_jobs.c.id).where(cms_preview_jobs.c.revision_id == revision_id,
        cms_preview_jobs.c.status.in_(ACTIVE_PREVIEW)).limit(1)) or one(db, select(cms_publication_jobs.c.id).where(
        cms_publication_jobs.c.revision_id == revision_id, cms_publication_jobs.c.status.in_(ACTIVE_PUBLICATION)).limit(1)) or
        one(db, select(cms_release_rollback_jobs.c.id).where(cms_release_rollback_jobs.c.revision_id == revision_id,
            cms_release_rollback_jobs.c.status.in_(("queued", "activating"))).limit(1)))


@router.get("/release-storage")
def release_storage(db: DB, actor: RevisionReader):
    root = get_settings().cms_website_dist_root
    releases = root / "releases"
    if root.is_symlink() or releases.is_symlink() or not root.is_dir() or not releases.is_dir():
        raise Problem(503, "CMS_RELEASE_STORAGE_UNAVAILABLE")
    current = root / "current"
    active_id = None
    if current.is_symlink():
        raw = os.readlink(current).replace("\\", "/")
        parts = raw.split("/")
        target = releases / parts[1] if len(parts) == 2 and parts[0] == "releases" else None
        if not target or target.is_symlink() or not target.is_dir() or target.resolve(strict=True).parent != releases.resolve(strict=True):
            raise Problem(503, "CMS_RELEASE_STORAGE_UNAVAILABLE")
        active_id = target.name
    used = 0
    count = 0
    for item in releases.iterdir():
        if item.is_symlink():
            raise Problem(503, "CMS_RELEASE_STORAGE_UNAVAILABLE")
        if not item.is_dir():
            continue
        if item.resolve(strict=True).parent != releases.resolve(strict=True):
            raise Problem(503, "CMS_RELEASE_STORAGE_UNAVAILABLE")
        count += 1
        for file in item.rglob("*"):
            if file.is_symlink():
                raise Problem(503, "CMS_RELEASE_STORAGE_UNAVAILABLE")
            if file.is_file():
                used += file.stat().st_size
    usage = os.statvfs(root)
    active_revision = one(db, select(cms_publication_jobs.c.revision_id).where(
        cms_publication_jobs.c.release_id == active_id, cms_publication_jobs.c.status == "published")) if active_id else None
    active_number = one(db, select(cms_revisions.c.revision_number).where(
        cms_revisions.c.id == active_revision["revision_id"])) if active_revision else None
    return envelope({"releaseCount": count, "storageBytes": used,
                     "availableBytes": usage.f_bavail * usage.f_frsize,
                     "retentionLimit": get_settings().cms_release_retention_count,
                     "activeRevisionNumber": active_number["revision_number"] if active_number else None,
                     "activeReleaseAvailable": bool(active_id)})


@router.put("/sections/{section_id}")
def replace_section(section_id: SectionId, body: SectionWrite, request: Request, db: DB, actor: Editor):
    section_id_or_404(section_id)
    result = update_section(db, request, actor, section_id, body.lockVersion, body.content)
    return envelope(result)


@router.patch("/sections/{section_id}/locales/{locale}")
def patch_section_locale(section_id: SectionId, locale: LocaleId, body: SectionWrite,
                         request: Request, db: DB, actor: Editor):
    section_id_or_404(section_id)
    record = content_record(db, lock=True)
    if record["lock_version"] != body.lockVersion:
        raise Problem(409, "CMS_REVISION_CONFLICT")
    draft = revision_record(db, record["draft_revision_id"])
    snapshot = validate_snapshot(draft["snapshot"])
    patched = apply_locale_patch(snapshot["sections"][section_id], body.content, locale)
    result = update_section(db, request, actor, section_id, body.lockVersion, patched, locale=locale)
    return envelope(result)


@router.post("/revisions/{revision_id}/restore")
def restore_revision(revision_id: str, body: RevisionRestore, request: Request, db: DB, actor: Restorer):
    record = content_record(db, lock=True)
    if record["lock_version"] != body.lockVersion:
        raise Problem(409, "CMS_REVISION_CONFLICT")
    if deletion_pending(db, revision_id):
        raise Problem(409, "CMS_REVISION_DELETION_PENDING")
    source = revision_record(db, revision_id)
    snapshot = validate_snapshot(source["snapshot"])
    validate_media_references(db, snapshot)
    revision = new_revision(db, request, actor, record, snapshot, source="restore",
                            action="cms.draft.revision_restored", restored_from_revision_id=revision_id)
    fresh = content_record(db)
    return envelope({"status": content_status(db, fresh),
                     "revision": revision_summary(revision, is_draft=True)})
