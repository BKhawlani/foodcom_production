"""Transactional CMS snapshot, revision, and media-reference operations."""
from __future__ import annotations

from typing import Any

from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core import Problem, audit, one
from app.database import new_id
from app.database_schema import cms_content, cms_media, cms_revision_media, cms_revisions
from app.modules.cms.repository import advance_content_revision
from app.modules.cms.schema import (
    LOCALES, SECTION_SCHEMAS, iter_media_references, validate_site_snapshot,
)

CONTENT_KEY = "foodcom-site"
MEDIA_FIELD_PREFIXES = {
    "home.hero": "/images/home/hero/", "home.about": "/images/about/",
    "home.services": "/images/services/", "home.why_choose_us": "/images/why-ikram/",
    "home.partners": "/images/partners/", "careers.hero": "/images/careers/",
    "contact.hero": "/images/contact/", "footer.editorial": "/images/footer/",
    "site.branding": "/images/brand/",
}


def content_record(db: Session, *, lock: bool = False) -> dict:
    statement = select(cms_content).where(cms_content.c.content_key == CONTENT_KEY)
    result = one(db, statement.with_for_update() if lock else statement)
    if not result or not result["draft_revision_id"] or not result["published_revision_id"]:
        raise Problem(503, "CMS_NOT_INITIALIZED")
    return result


def revision_record(db: Session, revision_id: str) -> dict:
    result = one(db, select(cms_revisions).where(
        cms_revisions.c.content_key == CONTENT_KEY, cms_revisions.c.id == revision_id
    ))
    if not result:
        raise Problem(404, "NOT_FOUND")
    return result


def section_id_or_404(section_id: str) -> str:
    if section_id not in SECTION_SCHEMAS:
        raise Problem(404, "NOT_FOUND")
    return section_id


def validate_snapshot(snapshot: dict[str, Any]) -> dict[str, Any]:
    try:
        return validate_site_snapshot(snapshot)
    except (ValidationError, ValueError, TypeError) as error:
        raise Problem(422, "INVALID_CMS_CONTENT") from error


def validate_section(section_id: str, value: dict[str, Any]) -> dict[str, Any]:
    try:
        return SECTION_SCHEMAS[section_id].model_validate(value).model_dump(mode="json")
    except (ValidationError, ValueError, TypeError) as error:
        raise Problem(422, "INVALID_CMS_CONTENT") from error


def validate_media_references(db: Session, snapshot: dict[str, Any]) -> None:
    references = list(iter_media_references(snapshot))
    ids = {media_id for _, media_id, _ in references}
    if not ids:
        return
    records = {
        item["id"]: item
        for item in db.execute(select(cms_media.c.id, cms_media.c.source_path, cms_media.c.storage_kind,
                                     cms_media.c.category, cms_media.c.asset_role,
                                     cms_media.c.availability_status)
                               .where(cms_media.c.id.in_(ids))).mappings()
    }
    for field_path, media_id, source_path in references:
        item = records.get(media_id)
        section = ".".join(field_path.split(".", 2)[:2])
        prefix = MEDIA_FIELD_PREFIXES.get(section)
        if (not item or item["source_path"] != source_path
                or item["storage_kind"] not in {"legacy_public", "public_volume"}
                or item["availability_status"] != "available"
                or item["asset_role"] not in {"legacy", "variant"}
                or (item["asset_role"] == "variant" and item["category"] != section)
                or not prefix or not source_path.startswith(prefix)):
            raise Problem(422, "INVALID_MEDIA_REFERENCE")


def preserve_collection_identities(previous: Any, replacement: Any) -> None:
    """Keep schema-defined ordered collections and their established identifiers intact."""
    if isinstance(previous, list):
        if not isinstance(replacement, list) or len(previous) != len(replacement):
            raise Problem(422, "INVALID_CMS_CONTENT")
        if previous and all(isinstance(item, dict) and "id" in item for item in previous):
            if not all(isinstance(item, dict) and "id" in item for item in replacement):
                raise Problem(422, "INVALID_CMS_CONTENT")
            old_ids = [item["id"] for item in previous]
            new_ids = [item["id"] for item in replacement]
            if len(set(old_ids)) != len(old_ids) or set(old_ids) != set(new_ids):
                raise Problem(422, "INVALID_CMS_CONTENT")
            old_by_id = {item["id"]: item for item in previous}
            for item in replacement:
                preserve_collection_identities(old_by_id[item["id"]], item)
        else:
            for old_item, new_item in zip(previous, replacement, strict=True):
                preserve_collection_identities(old_item, new_item)
    elif isinstance(previous, dict) and isinstance(replacement, dict):
        for key in previous.keys() & replacement.keys():
            # Responsive candidates belong to an immutable image selection, not
            # the editorial collections whose identities and sizes are fixed.
            if key == "srcset" and {"media_id", "src"} <= previous.keys() and {"media_id", "src"} <= replacement.keys():
                continue
            preserve_collection_identities(previous[key], replacement[key])


def revision_summary(revision: dict, *, is_draft: bool = False, is_published: bool = False) -> dict:
    return {
        "id": revision["id"], "revisionNumber": revision["revision_number"],
        "source": revision["source"], "createdAt": revision["created_at"],
        "createdBy": revision["created_by"], "isDraft": is_draft, "isPublished": is_published,
    }


def content_status(db: Session, record: dict | None = None) -> dict:
    record = record or content_record(db)
    if not record["draft_revision_id"] or not record["published_revision_id"]:
        raise Problem(503, "CMS_NOT_INITIALIZED")
    draft = revision_record(db, record["draft_revision_id"])
    published = revision_record(db, record["published_revision_id"])
    return {
        "contentKey": record["content_key"], "schemaVersion": record["schema_version"],
        "lockVersion": record["lock_version"],
        "draft": revision_summary(draft, is_draft=True),
        "published": revision_summary(published, is_published=True),
    }


def apply_locale_patch(current: Any, patch: Any, locale: str, path: str = "", *, localized: bool = False) -> Any:
    """Patch only localized text; shared fields and collection identities remain fixed."""
    if isinstance(current, dict) and set(current) == {"values"}:
        if not isinstance(patch, str):
            raise Problem(422, "INVALID_CMS_CONTENT")
        return {"values": {**current["values"], locale: patch}}

    if (isinstance(current, dict) and current and set(current) <= set(LOCALES)
            and "ar" in current and all(isinstance(value, dict) for value in current.values())):
        if not isinstance(patch, dict):
            raise Problem(422, "INVALID_CMS_CONTENT")
        result = dict(current)
        result[locale] = apply_locale_patch(current.get(locale, current["ar"]), patch, locale, path,
                                            localized=True)
        return result

    if isinstance(current, dict):
        if not isinstance(patch, dict) or not set(patch) <= set(current):
            raise Problem(422, "INVALID_CMS_CONTENT")
        result = dict(current)
        for key, value in patch.items():
            result[key] = apply_locale_patch(current[key], value, locale, f"{path}.{key}", localized=localized)
        return result

    if isinstance(current, list):
        if not isinstance(patch, list):
            raise Problem(422, "INVALID_CMS_CONTENT")
        if current and all(isinstance(item, dict) and "id" in item for item in current):
            existing = {item["id"]: index for index, item in enumerate(current)}
            requested_ids = [item.get("id") if isinstance(item, dict) else None for item in patch]
            if (any(not isinstance(item_id, str) or item_id not in existing for item_id in requested_ids)
                    or len(requested_ids) != len(set(requested_ids))):
                raise Problem(422, "INVALID_CMS_CONTENT")
            result = list(current)
            for item in patch:
                index = existing[item["id"]]
                result[index] = apply_locale_patch(current[index], item, locale, f"{path}.{index}",
                                                   localized=localized)
            return result
        if len(patch) != len(current):
            raise Problem(422, "INVALID_CMS_CONTENT")
        result = []
        for index, (before, after) in enumerate(zip(current, patch, strict=True)):
            if isinstance(before, dict) and "id" in before:
                if not isinstance(after, dict) or after.get("id") != before["id"]:
                    raise Problem(422, "INVALID_CMS_CONTENT")
            result.append(apply_locale_patch(before, after, locale, f"{path}.{index}", localized=localized))
        return result

    if current == patch:
        return current
    if isinstance(current, str) and isinstance(patch, str) and localized:
        # HeroCopy stores locale strings directly beneath translations[locale].
        return patch
    raise Problem(422, "INVALID_CMS_CONTENT")


def new_revision(db: Session, request, actor: dict, record: dict, snapshot: dict[str, Any], *,
                 source: str, action: str, section_id: str | None = None,
                 locale: str | None = None, restored_from_revision_id: str | None = None) -> dict:
    snapshot = validate_snapshot(snapshot)
    validate_media_references(db, snapshot)
    latest_number = db.scalar(select(func.max(cms_revisions.c.revision_number)).where(
        cms_revisions.c.content_key == CONTENT_KEY
    )) or 0
    revision_id = new_id()
    db.execute(cms_revisions.insert().values(
        id=revision_id, content_key=CONTENT_KEY, revision_number=latest_number + 1,
        snapshot=snapshot, source=source, created_by=actor["id"],
    ))
    db.execute(cms_revision_media.insert(), [
        {"content_key": CONTENT_KEY, "revision_id": revision_id,
         "field_path": field_path, "media_id": media_id}
        for field_path, media_id, _ in iter_media_references(snapshot)
    ])
    if not advance_content_revision(
        db, CONTENT_KEY, record["lock_version"], draft_revision_id=revision_id, updated_by=actor["id"]
    ):
        raise Problem(409, "CMS_REVISION_CONFLICT")
    details = {
        "previousRevisionId": record["draft_revision_id"], "newRevisionId": revision_id,
        "expectedLockVersion": record["lock_version"], "lockVersion": record["lock_version"] + 1,
    }
    if section_id:
        details["sectionId"] = section_id
    if locale:
        details["locale"] = locale
    if restored_from_revision_id:
        details["restoredFromRevisionId"] = restored_from_revision_id
    audit(db, request, action, "cms_content", CONTENT_KEY, actor["id"], **details)
    db.commit()
    return revision_record(db, revision_id)


def update_section(db: Session, request, actor: dict, section_id: str, lock_version: int,
                   section: dict[str, Any], *, locale: str | None = None) -> dict:
    record = content_record(db, lock=True)
    if record["lock_version"] != lock_version:
        raise Problem(409, "CMS_REVISION_CONFLICT")
    draft = revision_record(db, record["draft_revision_id"])
    snapshot = validate_snapshot(draft["snapshot"])
    previous_section = snapshot["sections"][section_id]
    validated_section = validate_section(section_id, section)
    preserve_collection_identities(previous_section, validated_section)
    next_snapshot = {**snapshot, "sections": {**snapshot["sections"], section_id: validated_section}}
    next_snapshot = validate_snapshot(next_snapshot)
    validate_media_references(db, next_snapshot)
    if next_snapshot == snapshot:
        return {"changed": False, "status": content_status(db, record),
                "section": previous_section}
    revision = new_revision(db, request, actor, record, next_snapshot, source="editor",
                            action="cms.draft.section_updated", section_id=section_id, locale=locale)
    fresh = content_record(db)
    return {"changed": True, "status": content_status(db, fresh),
            "revision": revision_summary(revision, is_draft=True),
            "section": validated_section}
