"""Copy the existing Astro image assets byte-for-byte into isolated CMS storage.

The default is a report-only dry run. Apply mode is limited to `recruitment_test`, or to an
explicitly confirmed `APP_ENV=production` bootstrap after reviewing the dry-run report.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from urllib.parse import urlsplit

from sqlalchemy import create_engine, select, update

from app.config import get_settings
from app.database_schema import cms_media
from app.modules.cms.media_storage import MediaStorage


def _source_file(root: Path, source_path: str) -> Path:
    if not source_path.startswith("/images/") or ".." in source_path.split("/"):
        raise ValueError("INVALID_SOURCE_PATH")
    images_root = (root / "images").resolve(strict=True)
    candidate = images_root / source_path.removeprefix("/images/")
    if candidate.is_symlink():
        raise ValueError("SYMLINK_SOURCE_NOT_ALLOWED")
    resolved = candidate.resolve(strict=True)
    if images_root not in resolved.parents or not resolved.is_file():
        raise ValueError("SOURCE_OUTSIDE_WEBSITE_ROOT")
    return resolved


def _hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def migrate(engine, storage: MediaStorage, website_root: Path, *, dry_run: bool = True) -> dict:
    root = website_root.resolve(strict=True)
    migrated, skipped, errors, new_keys = [], [], [], []
    with engine.connect() as connection:
        assets = [dict(row) for row in connection.execute(
            select(cms_media).order_by(cms_media.c.source_path)).mappings()]
    try:
        for asset in assets:
            try:
                if asset["storage_kind"] in {"public_volume", "private_source"} and asset["storage_key"]:
                    target = storage.read_key(asset["storage_key"])
                    if _hash(target) != asset["sha256"]:
                        raise ValueError("CMS_STORAGE_CHECKSUM_MISMATCH")
                    skipped.append({"mediaId": asset["id"], "reason":
                                    "existing-upload" if asset["storage_kind"] == "private_source"
                                    else "already-migrated"})
                    continue
                if asset["storage_kind"] != "legacy_public" or asset["storage_key"] is not None:
                    raise ValueError("UNSUPPORTED_STORAGE_ORIGIN")
                source = _source_file(root, asset["source_path"])
                digest = _hash(source)
                if digest != asset["sha256"]:
                    raise ValueError("SOURCE_CHECKSUM_MISMATCH")
                suffix = source.suffix.lower()
                trusted_svg = (suffix == ".svg" and asset.get("category") == "site.branding"
                               and asset["source_path"].startswith("/images/brand/"))
                if suffix not in {".jpg", ".jpeg", ".png", ".webp"} and not trusted_svg:
                    raise ValueError("UNSUPPORTED_SOURCE_EXTENSION")
                key = f"sources/legacy-{asset['id']}{suffix}"
                if not dry_run:
                    try:
                        staged = storage.read_key(key)
                        if _hash(staged) != digest:
                            raise ValueError("EXISTING_CMS_FILE_CHECKSUM_MISMATCH")
                    except FileNotFoundError:
                        storage.write_immutable(key, source.read_bytes())
                    new_keys.append(key)
                    with engine.begin() as connection:
                        connection.execute(update(cms_media).where(
                            cms_media.c.id == asset["id"], cms_media.c.storage_kind == "legacy_public",
                            cms_media.c.storage_key.is_(None),
                        ).values(storage_kind="public_volume", storage_key=key))
                migrated.append({"mediaId": asset["id"], "sourcePath": asset["source_path"],
                                 "storageKey": key, "byteSize": asset["byte_size"], "sha256": digest})
            except (OSError, ValueError) as error:
                errors.append({"mediaId": asset["id"], "sourcePath": asset["source_path"],
                               "error": str(error)})
    except BaseException:
        if not dry_run:
            for key in new_keys:
                try:
                    with engine.connect() as connection:
                        used = connection.execute(select(cms_media.c.id).where(
                            cms_media.c.storage_key == key).limit(1)).first()
                    if not used:
                        storage.remove_key(key)
                except Exception:
                    pass
        raise
    return {"dryRun": dry_run, "total": len(assets), "migrated": migrated,
            "skipped": skipped, "errors": errors}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--website-root", type=Path, default=get_settings().cms_website_source_root)
    parser.add_argument("--apply", action="store_true", help="copy registered public legacy images into CMS media storage")
    parser.add_argument("--confirm-production", action="store_true",
                        help="allow media copy against APP_ENV=production after a dry-run review")
    args = parser.parse_args()
    if args.website_root is None:
        parser.error("--website-root (or CMS_WEBSITE_SOURCE_ROOT) is required")
    settings = get_settings()
    if args.apply:
        database = urlsplit(settings.database_url.get_secret_value()).path.rsplit("/", 1)[-1]
        if database != "recruitment_test" and not (settings.app_env == "production" and args.confirm_production):
            parser.error("--apply requires recruitment_test or APP_ENV=production with --confirm-production")
        if args.confirm_production and settings.app_env != "production":
            parser.error("--confirm-production is accepted only with APP_ENV=production")
    engine = create_engine(settings.database_url.get_secret_value(), hide_parameters=True)
    try:
        result = migrate(engine, MediaStorage(), args.website_root, dry_run=not args.apply)
        print(json.dumps(result, indent=2))
        if result["errors"]:
            raise SystemExit(1)
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
