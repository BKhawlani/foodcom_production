from copy import deepcopy
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, func, inspect, insert, select, update
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.config import get_settings
from app.database_schema import cms_content, cms_media, cms_media_variants, cms_revision_media, cms_revisions
from app.modules.cms.repository import advance_content_revision
from scripts.initialize_cms import build_import_bundle, seed_database


def _engine():
    return create_engine(get_settings().database_url.get_secret_value(), hide_parameters=True)


def test_initial_import_is_idempotent_and_never_overwrites_edits(db_settings):
    bundle = build_import_bundle()
    engine = _engine()
    try:
        with engine.begin() as connection:
            first = seed_database(connection, bundle)
            assert first["status"] == "initialized"
            assert first["published"] is True
            assert first["overwritten"] is False
            initial = connection.execute(select(cms_content).where(cms_content.c.content_key == "foodcom-site")).mappings().one()
            assert initial["draft_revision_id"] == initial["published_revision_id"]
            assert connection.scalar(select(cms_media.c.id).limit(1)) is not None
            assert connection.scalar(select(cms_revision_media.c.media_id).limit(1)) is not None
            initial_revision = connection.execute(select(cms_revisions).where(
                cms_revisions.c.id == initial["published_revision_id"]
            )).mappings().one()
            assert initial_revision["source"] == "initial-import"
            assert initial_revision["revision_number"] == 1
            assert initial_revision["snapshot"] == bundle.snapshot
            assert connection.scalar(select(func.count()).select_from(cms_media)) == 50
            assert connection.scalar(select(func.count()).select_from(cms_revision_media)) == 54

            edited = deepcopy(bundle.snapshot)
            edited["sections"]["home.about"]["heading"]["values"]["en"] = "Edited in CMS"
            draft_id = str(uuid4())
            connection.execute(insert(cms_revisions).values(id=draft_id, content_key="foodcom-site", revision_number=2,
                snapshot=edited, source="editor", created_by=None))
            assert advance_content_revision(connection, "foodcom-site", initial["lock_version"],
                                            draft_revision_id=draft_id)
            assert not advance_content_revision(connection, "foodcom-site", initial["lock_version"],
                                                draft_revision_id=initial["draft_revision_id"])

            second = seed_database(connection, bundle)
            assert second == {"status": "already-initialized", "content_key": "foodcom-site", "overwritten": False}
            current = connection.execute(select(cms_content).where(cms_content.c.content_key == "foodcom-site")).mappings().one()
            assert current["draft_revision_id"] == draft_id
            assert current["published_revision_id"] == initial["published_revision_id"]
            assert current["lock_version"] == initial["lock_version"] + 1
            assert connection.scalar(select(cms_revisions.c.revision_number).where(cms_revisions.c.id == draft_id)) == 2
            current_revision = connection.scalar(
                select(cms_revisions.c.snapshot).where(cms_revisions.c.id == draft_id)
            )
            assert current_revision["sections"]["home.about"]["heading"]["values"]["en"] == "Edited in CMS"
            assert advance_content_revision(connection, "foodcom-site", current["lock_version"],
                                            published_revision_id=draft_id)
            published = connection.execute(select(cms_content).where(
                cms_content.c.content_key == "foodcom-site")).mappings().one()
            assert published["draft_revision_id"] == draft_id
            assert published["published_revision_id"] == draft_id
            assert published["lock_version"] == current["lock_version"] + 1
    finally:
        engine.dispose()


def test_cms_revisions_are_database_immutable(db_settings):
    bundle = build_import_bundle()
    engine = _engine()
    try:
        with engine.begin() as connection:
            seed_database(connection, bundle)
            revision_id = connection.scalar(select(cms_content.c.draft_revision_id).where(cms_content.c.content_key == "foodcom-site"))
        with pytest.raises(DBAPIError, match="CMS revisions are immutable"):
            with engine.begin() as connection:
                connection.execute(update(cms_revisions).where(cms_revisions.c.id == revision_id).values(source="editor"))
        with pytest.raises(DBAPIError, match="CMS revisions are immutable"):
            with engine.begin() as connection:
                connection.execute(cms_revisions.delete().where(cms_revisions.c.id == revision_id))
    finally:
        engine.dispose()


def test_cms_migration_upgrade_and_downgrade_in_isolated_schema(db_settings):
    engine = _engine()
    config_path = Path(__file__).resolve().parents[1] / "alembic.ini"
    config = Config(str(config_path))
    try:
        command.upgrade(config, "head")
        with engine.connect() as connection:
            assert inspect(connection).has_table("cms_content")
            assert inspect(connection).has_table("cms_revisions")
            assert inspect(connection).has_table("cms_media")
            assert inspect(connection).has_table("cms_revision_media")
            assert inspect(connection).has_table("cms_media_variants")
            for table in (cms_content, cms_revisions, cms_media, cms_media_variants, cms_revision_media):
                actual_columns = {item["name"] for item in inspect(connection).get_columns(table.name)}
                assert actual_columns == set(table.columns.keys())
            assert {item["name"] for item in inspect(connection).get_columns("cms_content")} >= {
                "draft_revision_id", "published_revision_id", "lock_version", "updated_by"
            }
            assert {item["name"] for item in inspect(connection).get_foreign_keys("cms_content")} >= {
                "fk_cms_content_draft_revision", "fk_cms_content_published_revision"
            }
            assert "cms_revisions_immutable" in {
                item["name"] for item in inspect(connection).get_check_constraints("cms_revisions")
            } or connection.exec_driver_sql(
                "SELECT 1 FROM pg_trigger WHERE tgname = 'cms_revisions_immutable' "
                "AND tgrelid = 'cms_revisions'::regclass AND NOT tgisinternal"
            ).scalar_one_or_none() == 1
            assert connection.exec_driver_sql(
                "SELECT 1 FROM pg_trigger WHERE tgname = 'cms_media_assets_immutable' "
                "AND tgrelid = 'cms_media'::regclass AND NOT tgisinternal"
            ).scalar_one_or_none() == 1
            assert connection.exec_driver_sql(
                "SELECT 1 FROM pg_trigger WHERE tgname = 'cms_media_variants_immutable' "
                "AND tgrelid = 'cms_media_variants'::regclass AND NOT tgisinternal"
            ).scalar_one_or_none() == 1
            assert connection.exec_driver_sql(
                "SELECT 1 FROM pg_trigger WHERE tgname = 'cms_media_variant_links_valid' "
                "AND tgrelid = 'cms_media_variants'::regclass AND NOT tgisinternal"
            ).scalar_one_or_none() == 1
        command.downgrade(config, "0006_inquiry_privacy")
        with engine.connect() as connection:
            assert not inspect(connection).has_table("cms_content")
            assert not inspect(connection).has_table("cms_revisions")
            assert not inspect(connection).has_table("cms_media")
            assert not inspect(connection).has_table("cms_revision_media")
            assert not inspect(connection).has_table("cms_media_variants")
        command.upgrade(config, "head")
        with engine.connect() as connection:
            assert inspect(connection).has_table("cms_content")
    finally:
        engine.dispose()


def test_media_referential_integrity_and_transaction_rollback(db_settings):
    bundle = build_import_bundle()
    engine = _engine()
    try:
        invalid_bundle = deepcopy(bundle)
        invalid_bundle.media[0]["storage_kind"] = "private_resume"
        with pytest.raises(IntegrityError):
            with engine.begin() as connection:
                seed_database(connection, invalid_bundle)
        with engine.connect() as connection:
            assert connection.scalar(select(func.count()).select_from(cms_content)) == 0
            assert connection.scalar(select(func.count()).select_from(cms_revisions)) == 0
            assert connection.scalar(select(func.count()).select_from(cms_media)) == 0

        with engine.begin() as connection:
            seed_database(connection, bundle)
        with pytest.raises(DBAPIError):
            with engine.begin() as connection:
                connection.execute(insert(cms_revision_media).values(
                    content_key="foodcom-site", revision_id=connection.scalar(
                        select(cms_content.c.draft_revision_id).where(cms_content.c.content_key == "foodcom-site")
                    ), field_path="sections.home.fake.image", media_id="missing-media-row"
                ))
        with engine.connect() as connection:
            assert connection.scalar(select(func.count()).select_from(cms_revision_media)) == 54
    finally:
        engine.dispose()
