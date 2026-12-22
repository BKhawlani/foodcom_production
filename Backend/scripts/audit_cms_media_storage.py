"""Read-only report for interrupted media writes, missing assets, and unreferenced files."""
from __future__ import annotations

import json

from sqlalchemy import create_engine, select

from app.config import get_settings
from app.database_schema import cms_media
from app.modules.cms.media_storage import MediaStorage, StorageError


def inspect_storage(engine, storage: MediaStorage) -> dict:
    with engine.connect() as connection:
        rows = [dict(row) for row in connection.execute(select(
            cms_media.c.id, cms_media.c.storage_key, cms_media.c.storage_kind,
            cms_media.c.availability_status,
        )).mappings()]
    registered = {item["storage_key"]: item for item in rows if item["storage_key"]}
    missing = []
    for key, item in registered.items():
        try:
            path = storage.read_key(key)
            if path.is_file():
                continue
        except (OSError, ValueError, StorageError):
            pass
        missing.append({"mediaId": item["id"], "storageKey": key,
                        "status": item["availability_status"]})
    actual = set()
    for directory in ("sources", "variants", "thumbnails", "tmp"):
        base = storage.root / directory
        for path in base.rglob("*"):
            if path.is_file() and not path.is_symlink():
                actual.add(path.relative_to(storage.root).as_posix())
    incomplete = sorted(key for key in actual if key.startswith("tmp/"))
    orphaned = sorted(key for key in actual if not key.startswith("tmp/") and key not in registered)
    return {"missingAssets": missing, "orphanedAssets": orphaned,
            "incompleteUploads": incomplete, "counts": {"registered": len(registered),
                "missing": len(missing), "orphaned": len(orphaned), "incomplete": len(incomplete)}}


def main():
    settings = get_settings()
    engine = create_engine(settings.database_url.get_secret_value(), hide_parameters=True)
    try:
        print(json.dumps(inspect_storage(engine, MediaStorage()), indent=2))
    finally:
        engine.dispose()


if __name__ == "__main__":
    main()
