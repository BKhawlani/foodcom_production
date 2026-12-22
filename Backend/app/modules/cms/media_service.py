"""Transactional CMS media registration and immutable responsive asset generation."""
from __future__ import annotations

import hashlib
import json
import re
import time
import uuid
from pathlib import Path

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.config import get_settings
from app.core import Problem, audit, rows
from app.database import new_id
from app.database_schema import cms_media, cms_media_variants
from app.modules.cms.image_processing import ImageRejected, process_image, validate_image
from app.modules.cms.media_profiles import Profile, get_profile
from app.modules.cms.media_storage import MediaStorage, StorageError

PREFIXES = {
    "home.hero": "/images/home/hero/", "home.about": "/images/about/",
    "home.services": "/images/services/", "home.why_choose_us": "/images/why-ikram/",
    "home.partners": "/images/partners/", "careers.hero": "/images/careers/",
    "contact.hero": "/images/contact/", "footer.editorial": "/images/footer/",
    "site.branding": "/images/brand/",
}
SAFE_FILENAME = re.compile(r"[^A-Za-z0-9._ -]+")


def safe_original_name(value: str | None) -> str:
    value = (value or "image").replace("\\", "/").split("/")[-1]
    value = SAFE_FILENAME.sub("_", value).strip(" .")[:255]
    return value or "image"


def asset_id(source_path: str) -> str:
    return "media-" + hashlib.sha256(source_path.encode("utf-8")).hexdigest()


def media_identity(source_path: str, category: str, digest: str, role: str, created_by: str,
                   original_filename: str | None, storage_kind: str, storage_key: str,
                   mime_type: str, byte_size: int, width: int, height: int) -> dict:
    return {
        "id": asset_id(source_path), "source_path": source_path, "storage_kind": storage_kind,
        "storage_key": storage_key, "mime_type": mime_type, "byte_size": byte_size, "sha256": digest,
        "width": width, "height": height, "original_filename": original_filename, "category": category,
        "asset_role": role, "availability_status": "available", "created_by": created_by,
    }


def _fingerprint(source_sha: str, mobile_sha: str | None, profile: Profile, x: float, y: float,
                 crop: dict | None, mobile_x: float, mobile_y: float, mobile_crop: dict | None) -> str:
    value = {"source": source_sha, "mobile": mobile_sha, "profile": profile.key, "version": profile.version,
             "cropAlgorithm": 2 if profile.crop else 1,
             "focal": [round(x, 4), round(y, 4)], "crop": crop,
             "mobileFocal": [round(mobile_x, 4), round(mobile_y, 4)], "mobileCrop": mobile_crop,
             "renditions": [
                 {"type": item.kind, "w": item.width, "h": item.height, "crop": item.crop,
                  "format": item.output, "quality": item.quality} for item in profile.renditions]}
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _find_source(db: Session, checksum: str, category: str):
    return db.execute(select(cms_media).where(
        cms_media.c.sha256 == checksum, cms_media.c.category == category,
        cms_media.c.asset_role == "source", cms_media.c.availability_status == "available",
    ).order_by(cms_media.c.id).limit(1).with_for_update()).mappings().first()


def _existing_variants(db: Session, source_id: str, fingerprint: str) -> list[dict]:
    statement = (select(cms_media_variants, cms_media.c.source_path, cms_media.c.mime_type,
                        cms_media.c.byte_size, cms_media.c.width, cms_media.c.height, cms_media.c.sha256)
                 .join(cms_media, cms_media.c.id == cms_media_variants.c.variant_media_id)
                 .where(cms_media_variants.c.source_media_id == source_id,
                        cms_media_variants.c.fingerprint == fingerprint,
                        cms_media.c.availability_status == "available")
                 .order_by(cms_media_variants.c.variant_type, cms_media_variants.c.variant_width))
    return rows(db, statement)


def upload_and_process(db: Session, request, actor: dict, storage: MediaStorage,
                       source_path: Path, original_filename: str, mime_type: str,
                       category: str, profile_key: str, *, mobile_path: Path | None = None,
                       mobile_filename: str | None = None, mobile_mime: str | None = None,
                       focal_x: float = 0.5, focal_y: float = 0.5, crop_region: dict | None = None,
                       mobile_focal_x: float | None = None, mobile_focal_y: float | None = None,
                       mobile_crop_region: dict | None = None,
                       action: str = "cms.media.uploaded") -> dict:
    profile = get_profile(profile_key)
    if category not in profile.categories or category not in PREFIXES:
        raise Problem(422, "CMS_MEDIA_PROFILE_CATEGORY_MISMATCH")
    try:
        validate_image(source_path, mime_type)
        mobile_info = validate_image(mobile_path, mobile_mime) if mobile_path else None
    except ImageRejected as error:
        raise Problem(422, error.code) from error
    source_sha = _hash_file(source_path)
    mobile_sha = _hash_file(mobile_path) if mobile_path else None
    original_filename = safe_original_name(original_filename)
    mobile_focal_x = focal_x if mobile_focal_x is None else mobile_focal_x
    mobile_focal_y = focal_y if mobile_focal_y is None else mobile_focal_y
    fingerprint = _fingerprint(source_sha, mobile_sha, profile, focal_x, focal_y, crop_region,
                               mobile_focal_x, mobile_focal_y, mobile_crop_region)
    created_keys: list[str] = []
    # The transaction advisory lock serializes compatible uploads across all API workers.
    lock_key = hashlib.sha256(f"cms-media:{category}:{source_sha}".encode()).hexdigest()
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_key, 0))"), {"lock_key": lock_key})
    source_row = _find_source(db, source_sha, category)
    duplicate = bool(source_row)
    source_id = source_row["id"] if source_row else None
    mobile_row = _find_source(db, mobile_sha, category) if mobile_sha else None
    mobile_id = mobile_row["id"] if mobile_row else None
    existing = _existing_variants(db, source_id, fingerprint) if source_id else []
    if source_id and len(existing) == len(profile.renditions):
        db.commit()
        audit(db, request, action, "cms_media", source_id, actor["id"], category=category,
              profile=profile.key, profileVersion=profile.version, deduplicated=True,
              variantIds=[item["variant_media_id"] for item in existing],
              focalPoint={"x": focal_x, "y": focal_y}, mobileFocalPoint={"x": mobile_focal_x, "y": mobile_focal_y},
              crop=crop_region, mobileCrop=mobile_crop_region)
        db.commit()
        return _upload_result(source_row, existing, profile, True, [])
    config = get_settings()
    slot = next((index for index in range(config.cms_media_processing_slots)
                 if db.scalar(text("SELECT pg_try_advisory_xact_lock(hashtextextended(:slot, 0))"),
                              {"slot": f"cms-media-processing:{index}"})), None)
    if slot is None:
        db.rollback()
        raise Problem(503, "CMS_MEDIA_BUSY", {"Retry-After": "5"})
    started = time.monotonic()
    try:
        info, outputs, warnings_out = process_image(source_path, profile, focal_x=focal_x, focal_y=focal_y,
                                                    crop_region=crop_region, mobile_path=mobile_path,
                                                    mobile_focal_x=mobile_focal_x, mobile_focal_y=mobile_focal_y,
                                                    mobile_crop_region=mobile_crop_region)
        if source_id and len(existing) == len(outputs):
            audit(db, request, action, "cms_media", source_id, actor["id"], category=category,
                  profile=profile.key, profileVersion=profile.version, deduplicated=True,
                  variantIds=[item["variant_media_id"] for item in existing], warningCodes=warnings_out,
                  focalPoint={"x": focal_x, "y": focal_y}, mobileFocalPoint={"x": mobile_focal_x, "y": mobile_focal_y},
                  crop=crop_region, mobileCrop=mobile_crop_region)
            db.commit()
            return _upload_result(dict(source_row), existing, profile, True, warnings_out)
        if source_id is None:
            source_id, source_record = _store_source(storage, source_path, info, source_sha, category,
                                                     original_filename, actor["id"], PREFIXES[category])
            created_keys.append(source_record["storage_key"])
            db.execute(cms_media.insert().values(**source_record))
        if mobile_path and mobile_id is None and mobile_info:
            mobile_id, mobile_record = _store_source(storage, mobile_path, mobile_info, mobile_sha, category,
                                                     safe_original_name(mobile_filename), actor["id"], PREFIXES[category])
            created_keys.append(mobile_record["storage_key"])
            db.execute(cms_media.insert().values(**mobile_record))
        variant_payloads = []
        reused_outputs = {}
        for output in outputs:
            # A unique URL makes output records and their revision references immutable.
            ext = "png" if output.mime_type == "image/png" else "webp"
            checksum = hashlib.sha256(output.data).hexdigest()
            output_signature = (checksum, output.mime_type, output.width, output.height)
            stored = reused_outputs.get(output_signature)
            if stored is None:
                logical_path = f"{PREFIXES[category]}cms/{profile.key}/v{profile.version}/{uuid.uuid4().hex}.{ext}"
                variant_id = asset_id(logical_path)
                storage_key = f"{'thumbnails' if output.variant_type == 'thumbnail' else 'variants'}/{source_id}/{profile.key}-v{profile.version}-{output.variant_type}-{uuid.uuid4().hex}.{ext}"
                storage.write_immutable(storage_key, output.data)
                created_keys.append(storage_key)
                db.execute(cms_media.insert().values(**media_identity(
                    logical_path, category, checksum, "variant", actor["id"], None, "public_volume", storage_key,
                    output.mime_type, len(output.data), output.width, output.height)))
                stored = (variant_id, logical_path, storage_key)
                reused_outputs[output_signature] = stored
            variant_id, _, _ = stored
            variant_payloads.append({
                "id": new_id(), "source_media_id": source_id, "variant_media_id": variant_id,
                "mobile_source_media_id": mobile_id, "variant_type": output.variant_type,
                "target_width": output.target_width, "variant_width": output.width,
                "processing_profile": profile.key, "profile_version": profile.version,
                "fingerprint": fingerprint, "focal_x": output.focal_x, "focal_y": output.focal_y,
                "crop_parameters": output.crop_region or {}, "created_by": actor["id"],
            })
        db.execute(cms_media_variants.insert(), variant_payloads)
        if time.monotonic() - started > get_settings().cms_media_processing_seconds:
            raise Problem(503, "CMS_MEDIA_PROCESSING_TIMEOUT")
        source_row = db.execute(select(cms_media).where(cms_media.c.id == source_id)).mappings().one()
        generated = _existing_variants(db, source_id, fingerprint)
        audit(db, request, action, "cms_media", source_id, actor["id"], category=category,
              profile=profile.key, profileVersion=profile.version, variantIds=[item["id"] for item in generated],
              deduplicated=duplicate, warningCodes=warnings_out,
              focalPoint={"x": focal_x, "y": focal_y}, mobileFocalPoint={"x": mobile_focal_x, "y": mobile_focal_y},
              crop=crop_region, mobileCrop=mobile_crop_region)
        db.commit()
        return _upload_result(dict(source_row), generated, profile, duplicate, warnings_out)
    except Problem:
        db.rollback()
        _clean_new_files(db, created_keys, storage)
        raise
    except (ImageRejected, StorageError, OSError, ValueError) as error:
        db.rollback()
        _clean_new_files(db, created_keys, storage)
        if isinstance(error, ImageRejected):
            raise Problem(422, error.code) from error
        if isinstance(error, ValueError) and str(error).startswith("UPLOAD_"):
            raise Problem(413, "CMS_MEDIA_UPLOAD_TOO_LARGE") from error
        raise Problem(422, "CMS_MEDIA_PROCESSING_FAILED") from error
    except Exception:
        db.rollback()
        _clean_new_files(db, created_keys, storage)
        raise


def _store_source(storage: MediaStorage, path: Path, info, checksum: str, category: str,
                  original_filename: str | None, actor_id: str, prefix: str):
    source_id = new_id()
    ext = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}[info.mime_type]
    logical_path = f"{prefix}cms/source/{uuid.uuid4().hex}.{ext}"
    source_id = asset_id(logical_path)
    key = f"sources/{source_id}.{ext}"
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != checksum:
        raise StorageError("Upload source changed during processing")
    storage.write_immutable(key, data)
    return source_id, media_identity(logical_path, category, checksum, "source", actor_id,
                                     original_filename, "private_source", key,
                                     info.mime_type, len(data), info.width, info.height)


def _hash_file(path: Path | None) -> str | None:
    if path is None:
        return None
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _clean_new_files(db: Session, keys: list[str], storage: MediaStorage):
    # A database outage is ambiguous; keep files for the orphan-recovery report rather than
    # risk deleting bytes referenced by a commit that succeeded but whose acknowledgement failed.
    for key in keys:
        try:
            used = db.scalar(select(cms_media.c.id).where(cms_media.c.storage_key == key).limit(1))
            if not used:
                storage.remove_key(key)
        except Exception:
            return


def _upload_result(source: dict, variants: list[dict], profile: Profile,
                   deduplicated: bool, warnings_out: list[str]) -> dict:
    return {
        "media": _public_metadata(source), "profile": profile.key, "profileVersion": profile.version,
        "deduplicated": deduplicated, "warnings": warnings_out,
        "variants": [{"id": item["variant_media_id"], "variantId": item["id"],
                      "type": item["variant_type"], "src": item["source_path"],
                      "mimeType": item["mime_type"], "targetWidth": item["target_width"],
                      "width": item["width"], "height": item["height"],
                      "byteSize": item["byte_size"], "sha256": item["sha256"]} for item in variants],
    }


def _public_metadata(item: dict) -> dict:
    return {"id": item["id"], "originalFilename": item.get("original_filename") or
            item["source_path"].rsplit("/", 1)[-1],
            "category": item.get("category"), "mimeType": item["mime_type"],
            "byteSize": item["byte_size"], "width": item["width"], "height": item["height"],
            "sha256": item["sha256"], "status": item["availability_status"],
            "createdAt": item.get("created_at"), "assetRole": item["asset_role"]}
