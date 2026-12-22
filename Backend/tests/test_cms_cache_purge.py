from datetime import timedelta
from types import SimpleNamespace

from pydantic import SecretStr
from sqlalchemy import select

from app.database import now, session_factory
from app.database_schema import cms_cache_purge_jobs
from app.config import get_settings
from app.workers.cms_publisher_worker import enqueue_cache_purge
from app.workers.cms_publisher_worker import cache_purge_urls
from app.workers import cms_cache_purge_worker


def test_cloudflare_purge_payload_and_bounded_batch(monkeypatch):
    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

        def read(self):
            return b'{"success":true}'

    seen = []
    def opener(request, timeout):
        seen.append((request.full_url, request.get_header("Authorization"), timeout, request.data))
        return Response()

    zone = "a" * 32
    cms_cache_purge_worker.send_batch(zone, "token", ["https://foodcom.test/en/"], opener)
    assert seen[0][:3] == (f"https://api.cloudflare.com/client/v4/zones/{zone}/purge_cache", "Bearer token", 15)
    assert b"https://foodcom.test/en/" in seen[0][3]


def test_cache_urls_cover_locales_pages_redirects_and_hostname_aliases(monkeypatch):
    monkeypatch.setenv("CMS_PUBLIC_CACHE_HOSTS", "www.foodcom.test,foodcom.test")
    urls = cache_purge_urls("revision")
    assert "https://www.foodcom.test/ar/" in urls
    assert "https://foodcom.test/tr/careers/" in urls
    assert "https://foodcom.test/id/contact" in urls
    assert "http://foodcom.test/en/" in urls
    assert all("/api/" not in url for url in urls)


def test_publication_purge_is_queued_durably_only_when_enabled(db_settings, monkeypatch):
    monkeypatch.setenv("CMS_CLOUDFLARE_PURGE_ENABLED", "true")
    monkeypatch.setenv("CMS_PUBLIC_CACHE_HOSTS", "www.foodcom.test")
    get_settings.cache_clear()
    try:
        with session_factory()() as db:
            enqueue_cache_purge(db, "phase9a-enabled-publication", "publication", "pinned-revision")
            row = db.execute(select(cms_cache_purge_jobs).where(
                cms_cache_purge_jobs.c.operation_id == "phase9a-enabled-publication")).mappings().one()
            assert row["status"] == "queued"
            assert "https://www.foodcom.test/ar/" in row["urls"]
            db.execute(cms_cache_purge_jobs.delete().where(cms_cache_purge_jobs.c.id == row["id"]))
            db.commit()
    finally:
        get_settings.cache_clear()


def test_cloudflare_purge_retries_and_records_terminal_failure(db_settings, monkeypatch):
    identifier = "phase9a-purge-test"
    with session_factory()() as db:
        db.execute(cms_cache_purge_jobs.insert().values(
            id=identifier, operation_id="isolated-publication", operation_type="publication",
            urls=["https://foodcom.test/en/"], status="queued", attempts=0, created_at=now(), updated_at=now()))
        db.commit()

    monkeypatch.setattr(cms_cache_purge_worker, "send_batch", lambda *_: (_ for _ in ()).throw(RuntimeError("mock outage")))
    config = SimpleNamespace(cms_cloudflare_purge_enabled=True, cloudflare_zone_id="a" * 32,
                             cloudflare_api_token=SecretStr("synthetic"), cms_cache_purge_max_attempts=2)
    assert cms_cache_purge_worker.run_once(session_factory(), config)
    with session_factory()() as db:
        row = db.execute(select(cms_cache_purge_jobs).where(cms_cache_purge_jobs.c.id == identifier)).mappings().one()
        assert row["status"] == "queued" and row["attempts"] == 1
        db.execute(cms_cache_purge_jobs.update().where(cms_cache_purge_jobs.c.id == identifier).values(
            next_attempt_at=now() - timedelta(seconds=1)))
        db.commit()
    assert cms_cache_purge_worker.run_once(session_factory(), config)
    with session_factory()() as db:
        row = db.execute(select(cms_cache_purge_jobs).where(cms_cache_purge_jobs.c.id == identifier)).mappings().one()
        assert row["status"] == "failed" and row["attempts"] == 2
        db.execute(cms_cache_purge_jobs.delete().where(cms_cache_purge_jobs.c.id == identifier))
        db.commit()
