from sqlalchemy import select

from app.config import get_settings
from app.database import session_factory
from app.database_schema import cms_content, cms_publication_jobs
from app.modules.cms.service import CONTENT_KEY
from scripts.initialize_cms import build_import_bundle, seed_database
from scripts.queue_initial_cms_release import queue_initial_release


def test_initial_release_queue_is_idempotent_and_keeps_revision_pointers(db_settings, admin):
    with session_factory()() as db:
        seed_database(db.connection(), build_import_bundle())
        db.commit()

    with session_factory()() as db:
        initial = db.execute(select(cms_content).where(cms_content.c.content_key == CONTENT_KEY)).mappings().one()
        draft, published = initial["draft_revision_id"], initial["published_revision_id"]
        preview = queue_initial_release(db, get_settings(), apply=False)
        db.rollback()
    assert preview["status"] == "ready-to-queue" and preview["revision_id"] == draft

    with session_factory()() as db:
        queued = queue_initial_release(db, get_settings(), apply=True)
        pointers = db.execute(select(cms_content.c.draft_revision_id, cms_content.c.published_revision_id)
                              .where(cms_content.c.content_key == CONTENT_KEY)).one()
        assert pointers == (draft, published)
        assert db.scalar(select(cms_publication_jobs.c.status).where(
            cms_publication_jobs.c.id == queued["publication_id"])) == "queued"
        db.commit()
    with session_factory()() as db:
        repeated = queue_initial_release(db, get_settings(), apply=True)
        assert repeated["publication_id"] == queued["publication_id"]
        db.rollback()
