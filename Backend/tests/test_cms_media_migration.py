from pathlib import Path

from sqlalchemy import func, select

from app.config import get_settings
from app.database import session_factory
from app.database_schema import cms_media, cms_revision_media
from app.modules.cms.media_storage import MediaStorage
from scripts.audit_cms_media_storage import inspect_storage
from scripts.initialize_cms import build_import_bundle, seed_database
from scripts.migrate_cms_media import _source_file, migrate


def test_existing_asset_migration_is_dry_run_repeatable_and_byte_preserving(db_settings):
    with session_factory()() as db:
        seed_database(db.connection(), build_import_bundle())
        db.commit()
    source_root = Path(__file__).resolve().parents[2] / "Foodcom_website" / "public"
    settings = get_settings()
    storage = MediaStorage(settings.cms_media_root)
    engine = session_factory().kw["bind"]
    with session_factory()() as db:
        before = db.execute(select(cms_media.c.id, cms_media.c.source_path, cms_media.c.sha256,
                                   cms_media.c.byte_size)).mappings().all()
        old_ids = {row["id"] for row in before}
        old_refs = db.scalar(select(func.count()).select_from(cms_revision_media))

    dry_run = migrate(engine, storage, source_root, dry_run=True)
    assert dry_run["total"] == 50
    assert len(dry_run["migrated"]) == 50
    assert not dry_run["errors"]
    assert not list((storage.root / "sources").iterdir())

    result = migrate(engine, storage, source_root, dry_run=False)
    assert result["total"] == 50
    assert len(result["migrated"]) == 50
    assert not result["errors"]
    one = result["migrated"][0]
    public_file = source_root / one["sourcePath"].removeprefix("/")
    stored_file = storage.read_key(one["storageKey"])
    assert stored_file.read_bytes() == public_file.read_bytes()
    assert storage.checksum(one["storageKey"]) == one["sha256"]

    repeated = migrate(engine, storage, source_root, dry_run=False)
    assert len(repeated["skipped"]) == 50
    assert not repeated["errors"]
    with session_factory()() as db:
        after = db.execute(select(cms_media.c.id, cms_media.c.source_path, cms_media.c.storage_kind,
                                  cms_media.c.storage_key, cms_media.c.category)).mappings().all()
        assert {row["id"] for row in after} == old_ids
        assert all(row["storage_kind"] == "public_volume" and row["storage_key"] for row in after)
        assert all(row["category"] for row in after)
        assert db.scalar(select(func.count()).select_from(cms_revision_media)) == old_refs == 54

    healthy = inspect_storage(engine, storage)
    assert healthy["counts"] == {"registered": 50, "missing": 0, "orphaned": 0, "incomplete": 0}
    storage.write_immutable("variants/orphan/unknown.webp", b"orphan")
    temp_key, _, _ = storage.write_temp((b"unfinished",), max_bytes=64)
    report = inspect_storage(engine, storage)
    assert "variants/orphan/unknown.webp" in report["orphanedAssets"]
    assert temp_key in report["incompleteUploads"]


def test_existing_asset_migration_rejects_traversal_and_reports_missing_files(tmp_path):
    images = tmp_path / "public" / "images"
    images.mkdir(parents=True)
    try:
        _source_file(tmp_path / "public", "/images/../../private.jpg")
    except ValueError as error:
        assert str(error) == "INVALID_SOURCE_PATH"
    else:
        raise AssertionError("path traversal was accepted")


def test_legacy_migration_preserves_existing_private_uploads(client, admin):
    from tests.test_cms_api import seed_cms
    from tests.test_cms_media_api import _upload

    seed_cms()
    _, headers = admin
    uploaded = _upload(client, headers)
    assert uploaded.status_code == 201
    source_id = uploaded.json()["data"]["media"]["id"]
    engine = session_factory().kw["bind"]
    storage = MediaStorage()
    source_root = Path(__file__).resolve().parents[2] / "Foodcom_website" / "public"
    with engine.connect() as connection:
        before = dict(connection.execute(select(cms_media).where(cms_media.c.id == source_id)).mappings().one())
    original = storage.read_key(before["storage_key"]).read_bytes()
    for dry_run in (True, False, False):
        result = migrate(engine, storage, source_root, dry_run=dry_run)
        assert not result["errors"]
        assert {"mediaId": source_id, "reason": "existing-upload"} in result["skipped"]
        assert storage.read_key(before["storage_key"]).read_bytes() == original
        with engine.connect() as connection:
            after = dict(connection.execute(select(cms_media).where(cms_media.c.id == source_id)).mappings().one())
        assert after == before
