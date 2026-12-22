import hashlib
import json
import os
import stat
from pathlib import Path
from datetime import timedelta

from sqlalchemy import select

from app.config import get_settings
from app.database import now, session_factory
from app.database_schema import (audit_logs, cms_content, cms_publication_jobs, cms_release_rollback_jobs,
                                 cms_revisions, role_permissions)
from app.modules.cms.service import CONTENT_KEY
from scripts.initialize_cms import build_import_bundle, seed_database

API = "/api/admin/cms/publications"
CMS = "/api/admin/cms"


def seed():
    with session_factory()() as db:
        seed_database(db.connection(), build_import_bundle())
        db.commit()
        return db.scalar(select(cms_content.c.draft_revision_id).where(cms_content.c.content_key == CONTENT_KEY))


def edited_draft(client, admin):
    seed()
    _, headers = admin
    sections = client.get(f"{CMS}/sections").json()["data"]
    hero = client.get(f"{CMS}/sections/home.hero").json()["data"]["content"]
    slide = hero["slides"][0]
    result = client.patch(f"{CMS}/sections/home.hero/locales/en", headers=headers, json={
        "lockVersion": sections["lockVersion"],
        "content": {"slides": [{"id": slide["id"], "translations": {"heading": "Phase 7 synthetic publish"}}]},
    })
    assert result.status_code == 200, result.text
    return result.json()["data"]["status"]["draft"]["id"]


def test_publication_pins_draft_deduplicates_and_does_not_publish_before_activation(client, admin):
    revision = edited_draft(client, admin)
    _, headers = admin
    first = client.post(API, headers=headers, json={"revisionId": revision})
    assert first.status_code == 200, first.text
    item = first.json()["data"]
    assert item["revisionId"] == revision and item["status"] == "queued"
    duplicate = client.post(API, headers=headers, json={"revisionId": revision})
    assert duplicate.status_code == 200 and duplicate.json()["data"]["id"] == item["id"]
    assert client.post(API, headers=headers, json={"revisionId": "other-revision"}).status_code == 409
    with session_factory()() as db:
        row = db.execute(select(cms_content).where(cms_content.c.content_key == CONTENT_KEY)).mappings().one()
        assert row["draft_revision_id"] == revision
        assert row["published_revision_id"] != revision


def test_concurrent_publication_requests_share_one_active_job(client, admin, parallel):
    revision = edited_draft(client, admin)
    _, headers = admin
    responses = list(parallel.map(lambda _: client.post(API, headers=headers, json={"revisionId": revision}), range(3)))
    assert all(response.status_code == 200 for response in responses), [response.text for response in responses]
    assert len({response.json()["data"]["id"] for response in responses}) == 1


def test_publication_requires_publish_permission(client, admin):
    revision = edited_draft(client, admin)
    _, headers = admin
    with session_factory()() as db:
        db.execute(role_permissions.delete().where(
            role_permissions.c.role_id == "super-admin",
            role_permissions.c.permission_id == "cms.content.publish"))
        db.commit()
    assert client.post(API, headers=headers, json={"revisionId": revision}).status_code == 403


def test_current_published_revision_can_be_rebuilt_after_website_source_fingerprint_changes(client, admin, monkeypatch):
    from app.config import get_settings

    revision = seed()
    with session_factory()() as db:
        db.execute(cms_content.update().where(cms_content.c.content_key == CONTENT_KEY).values(
            published_revision_id=revision))
        db.commit()
    monkeypatch.setenv("CMS_PUBLISH_FINGERPRINT", "website-source-refresh-test")
    get_settings.cache_clear()
    try:
        _, headers = admin
        response = client.post(API, headers=headers, json={"revisionId": revision})
        assert response.status_code == 200, response.text
        job = response.json()["data"]
        assert job["revisionId"] == revision and job["status"] == "queued"
        duplicate = client.post(API, headers=headers, json={"revisionId": revision})
        assert duplicate.status_code == 200 and duplicate.json()["data"]["id"] == job["id"]
        with session_factory()() as db:
            row = db.execute(select(cms_content).where(cms_content.c.content_key == CONTENT_KEY)).mappings().one()
            assert row["draft_revision_id"] == revision
            assert row["published_revision_id"] == revision
    finally:
        get_settings.cache_clear()


def test_publication_claim_assigns_durable_release_id_when_job_has_none(client, admin):
    from app.database import new_id
    from app.workers.cms_publisher_worker import claim

    revision = seed()
    _, headers = admin
    job_id = new_id()
    from app.database_schema import user_roles
    with session_factory()() as db:
        actor = db.execute(select(user_roles.c.user_id).where(
            user_roles.c.role_id == "super-admin").limit(1)).scalar_one()
    with session_factory()() as db:
        db.execute(cms_publication_jobs.insert().values(
            id=job_id, revision_id=revision, requested_by=actor, status="queued",
            fingerprint=f"missing-release-{job_id}", release_id=None, error_code=None,
            attempts=0, lease_until=None, created_at=now(), updated_at=now(),
            completed_at=None, activated_at=None, release_available=False))
        db.commit()
    claimed = claim(session_factory())
    assert claimed and claimed["id"] == job_id and claimed["release_id"]
    with session_factory()() as db:
        persisted = db.scalar(select(cms_publication_jobs.c.release_id).where(
            cms_publication_jobs.c.id == job_id))
    assert persisted == claimed["release_id"]


def test_release_rollback_requires_dedicated_permission(client, admin):
    revision = edited_draft(client, admin)
    _, headers = admin
    with session_factory()() as db:
        db.execute(role_permissions.delete().where(
            role_permissions.c.role_id == "super-admin",
            role_permissions.c.permission_id == "cms.releases.rollback"))
        db.commit()
    assert client.post(f"{API}/rollbacks", headers=headers, json={"revisionId": revision}).status_code == 403


def test_real_publisher_build_activates_isolated_release(client, admin, monkeypatch, tmp_path):
    import pytest
    if not os.path.exists("/usr/local/bin/node"):
        pytest.skip("Real publisher integration requires the cms-publisher-worker image")
    revision = edited_draft(client, admin)
    _, headers = admin
    queued = client.post(API, headers=headers, json={"revisionId": revision}).json()["data"]
    root = tmp_path.parent / f"{tmp_path.name}-website-dist"
    monkeypatch.setenv("CMS_WEBSITE_DIST_ROOT", str(root))
    get_settings.cache_clear()
    try:
        from app.workers.cms_publisher_worker import run_once
        assert run_once(session_factory()) is True
        result = client.get(f"{API}/{queued['id']}").json()["data"]
        assert result["status"] == "published" and result["isPublished"] is True
        assert (root / "current").resolve() == (root / "releases" / queued["releaseId"]).resolve()
        release = root / "current"
        manifest = json.loads((release / ".release.json").read_text(encoding="utf-8"))
        assert manifest["revisionId"] == revision and len(manifest["routes"]) == 17
        assert stat.S_IMODE(root.stat().st_mode) == 0o711
        assert stat.S_IMODE((root / "releases").stat().st_mode) == 0o711
        assert stat.S_IMODE(release.stat().st_mode) == 0o711
        assert stat.S_IMODE((release / "site").stat().st_mode) == 0o755
        assert stat.S_IMODE((release / ".release.json").stat().st_mode) == 0o600
        for locale in ("ar", "en", "tr", "id"):
            assert (release / "site" / locale / "index.html").is_file()
            careers = (release / "site" / locale / "careers" / "index.html").read_text(encoding="utf-8")
            contact = (release / "site" / locale / "contact" / "index.html").read_text(encoding="utf-8")
            assert "Private preview:" not in careers + contact
        with session_factory()() as db:
            row = db.execute(select(cms_content).where(cms_content.c.content_key == CONTENT_KEY)).mappings().one()
            assert row["published_revision_id"] == revision
    finally:
        get_settings.cache_clear()


def test_existing_release_permission_repair_preserves_release_and_current_link(tmp_path):
    from app.workers.cms_publisher_worker import repair_website_dist_permissions

    root = tmp_path / "website-dist"
    site = root / "releases" / "kept-release" / "site"
    asset = site / "assets" / "main.css"
    asset.parent.mkdir(parents=True)
    asset.write_text("body { color: #123; }", encoding="utf-8")
    marker = site.parent / ".release.json"
    marker.write_text('{"releaseId":"kept-release"}', encoding="utf-8")
    (root / "staging").mkdir(parents=True)
    (root / "current").symlink_to(Path("releases") / "kept-release", target_is_directory=True)
    for path in (root, root / "releases", site.parent, site, asset.parent):
        os.chmod(path, 0o700)
    os.chmod(asset, 0o600)
    os.chmod(marker, 0o644)

    repair_website_dist_permissions(root)

    assert (root / "current").readlink() == Path("releases") / "kept-release"
    assert asset.read_text(encoding="utf-8") == "body { color: #123; }"
    assert stat.S_IMODE(root.stat().st_mode) == 0o711
    assert stat.S_IMODE((root / "releases").stat().st_mode) == 0o711
    assert stat.S_IMODE(site.parent.stat().st_mode) == 0o711
    assert stat.S_IMODE(site.stat().st_mode) == 0o755
    assert stat.S_IMODE(asset.parent.stat().st_mode) == 0o755
    assert stat.S_IMODE(asset.stat().st_mode) == 0o644
    assert stat.S_IMODE(marker.stat().st_mode) == 0o600


def test_failed_build_preserves_active_release_and_published_pointer(client, admin, monkeypatch, tmp_path):
    revision = edited_draft(client, admin)
    published_before = client.get("/api/admin/cms/status").json()["data"]["published"]["id"]
    _, headers = admin
    queued = client.post(API, headers=headers, json={"revisionId": revision}).json()["data"]
    root = tmp_path.parent / f"{tmp_path.name}-website-dist"
    previous = root / "releases" / "previous-release"
    (previous / "site").mkdir(parents=True)
    root.mkdir(exist_ok=True)
    (root / "current").symlink_to(Path("releases") / "previous-release", target_is_directory=True)
    monkeypatch.setenv("CMS_WEBSITE_DIST_ROOT", str(root))
    get_settings.cache_clear()
    from app.workers import cms_publisher_worker as worker
    monkeypatch.setattr(worker, "build", lambda *_: (_ for _ in ()).throw(RuntimeError("BUILD_FAILED")))
    try:
        assert worker.run_once(session_factory()) is True
        assert worker.current_target(root) == "previous-release"
        result = client.get(f"{API}/{queued['id']}").json()["data"]
        assert result["status"] == "queued"
        with session_factory()() as db:
            row = db.execute(select(cms_content).where(cms_content.c.content_key == CONTENT_KEY)).mappings().one()
            assert row["published_revision_id"] == published_before
            assert row["published_revision_id"] != revision
    finally:
        get_settings.cache_clear()


def test_interrupted_activation_reconciles_pointer_and_audit(client, admin, monkeypatch, tmp_path):
    revision = edited_draft(client, admin)
    user_id, headers = admin
    queued = client.post(API, headers=headers, json={"revisionId": revision}).json()["data"]
    root = tmp_path.parent / f"{tmp_path.name}-website-dist"
    release = root / "releases" / queued["releaseId"]
    site = release / "site"
    site.mkdir(parents=True)
    from app.workers import cms_publisher_worker as worker
    for relative in worker.ROUTES:
        target = site / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("<!doctype html><title>Published site</title>", encoding="utf-8")
    files = worker._safe_file_set(site)
    with session_factory()() as db:
        db.execute(cms_publication_jobs.update().where(cms_publication_jobs.c.id == queued["id"]).values(
            status="activating", attempts=1, lease_until=now() - timedelta(seconds=1)))
        row = db.execute(select(cms_publication_jobs).where(cms_publication_jobs.c.id == queued["id"])).mappings().one()
        db.commit()
    (release / ".release.json").write_text(json.dumps({"publicationId": queued["id"], "releaseId": queued["releaseId"],
        "revisionId": revision, "fingerprint": row["fingerprint"], "schemaVersion": 1,
        "routes": list(worker.ROUTES), "files": files}), encoding="utf-8")
    root.mkdir(exist_ok=True)
    (root / "current").symlink_to(Path("releases") / queued["releaseId"], target_is_directory=True)
    monkeypatch.setenv("CMS_WEBSITE_DIST_ROOT", str(root))
    get_settings.cache_clear()
    try:
        assert worker.claim(session_factory()) is None
        result = client.get(f"{API}/{queued['id']}").json()["data"]
        assert result["status"] == "published" and result["isPublished"] is True
        with session_factory()() as db:
            assert db.scalar(select(cms_content.c.published_revision_id).where(
                cms_content.c.content_key == CONTENT_KEY)) == revision
    finally:
        get_settings.cache_clear()


def _write_test_release(root, publication_id, revision_id, fingerprint):
    from app.workers.cms_publisher_worker import ROUTES, _safe_file_set
    release_id = publication_id
    folder = root / "releases" / release_id
    site = folder / "site"
    for relative in ROUTES:
        target = site / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text("<!doctype html><title>Isolated release</title>", encoding="utf-8")
    files = _safe_file_set(site)
    (folder / ".release.json").write_text(json.dumps({"publicationId": publication_id, "releaseId": release_id,
        "revisionId": revision_id, "fingerprint": fingerprint, "schemaVersion": 1,
        "routes": list(ROUTES), "files": files}), encoding="utf-8")
    return release_id


def test_rollback_activates_existing_release_preserves_draft_and_audits(client, admin, monkeypatch, tmp_path):
    from app.workers.cms_publisher_worker import run_once, current_target
    draft = edited_draft(client, admin)
    _, headers = admin
    root = tmp_path.parent / f"{tmp_path.name}-release-store"
    root.mkdir()
    get_settings.cache_clear()
    monkeypatch.setenv("CMS_WEBSITE_DIST_ROOT", str(root))
    get_settings.cache_clear()
    try:
        with session_factory()() as db:
            content = db.execute(select(cms_content).where(cms_content.c.content_key == CONTENT_KEY)).mappings().one()
            old_revision = content["published_revision_id"]
            instant = now()
            jobs = []
            publish_fingerprint = get_settings().cms_publish_fingerprint
            for job_id, revision_id, activated_at in (("release-before", old_revision, instant - timedelta(days=1)),
                                                       ("release-current", draft, instant)):
                fingerprint = hashlib.sha256(f"{revision_id}:{publish_fingerprint}".encode()).hexdigest()
                _write_test_release(root, job_id, revision_id, fingerprint)
                jobs.append({"id": job_id, "revision_id": revision_id, "requested_by": admin[0], "status": "published",
                    "fingerprint": fingerprint, "release_id": job_id, "error_code": None, "attempts": 1,
                    "lease_until": None, "created_at": activated_at, "updated_at": activated_at,
                    "completed_at": activated_at, "activated_at": activated_at, "release_available": True})
            db.execute(cms_publication_jobs.insert(), jobs)
            db.execute(cms_content.update().where(cms_content.c.content_key == CONTENT_KEY).values(published_revision_id=draft))
            db.commit()
        (root / "current").symlink_to(Path("releases") / "release-current", target_is_directory=True)
        response = client.post(f"{API}/rollbacks", headers=headers, json={"revisionId": old_revision})
        assert response.status_code == 202, response.text
        assert client.post(f"{API}/rollbacks", headers=headers, json={"revisionId": old_revision}).status_code == 409
        assert run_once(session_factory()) is True
        with session_factory()() as db:
            content = db.execute(select(cms_content).where(cms_content.c.content_key == CONTENT_KEY)).mappings().one()
            assert content["draft_revision_id"] == draft
            assert content["published_revision_id"] == old_revision
            job = db.execute(select(cms_release_rollback_jobs).where(
                cms_release_rollback_jobs.c.id == response.json()["data"]["id"])).mappings().one()
            assert job["status"] == "completed"
            assert db.scalar(select(audit_logs.c.action).where(audit_logs.c.action == "cms.publication.rolled_back"))
        assert current_target(root) == "release-before"
        reactivated = client.post(API, headers=headers, json={"revisionId": draft})
        assert reactivated.status_code == 200 and reactivated.json()["data"]["status"] == "activating"
    finally:
        get_settings.cache_clear()


def test_release_retention_only_removes_generated_release_artifacts(client, admin, monkeypatch, tmp_path):
    from app.workers.cms_publisher_worker import prune_releases
    revision = edited_draft(client, admin)
    root = tmp_path.parent / f"{tmp_path.name}-retained-releases"
    root.mkdir()
    monkeypatch.setenv("CMS_WEBSITE_DIST_ROOT", str(root))
    monkeypatch.setenv("CMS_RELEASE_RETENTION_COUNT", "3")
    get_settings.cache_clear()
    try:
        with session_factory()() as db:
            instant = now()
            jobs = []
            for index in range(4):
                job_id, fingerprint = f"retention-{index}", f"retention-fp-{index}"
                _write_test_release(root, job_id, revision, fingerprint)
                jobs.append({"id": job_id, "revision_id": revision, "requested_by": admin[0], "status": "published",
                    "fingerprint": fingerprint, "release_id": job_id, "error_code": None, "attempts": 1,
                    "lease_until": None, "created_at": instant - timedelta(hours=4-index),
                    "updated_at": instant, "completed_at": instant, "activated_at": instant - timedelta(hours=4-index),
                    "release_available": True})
            db.execute(cms_publication_jobs.insert(), jobs)
            db.commit()
        (root / "current").symlink_to(Path("releases") / "retention-0", target_is_directory=True)
        prune_releases(session_factory(), get_settings())
        assert (root / "releases" / "retention-0").is_dir()
        assert len([path for path in (root / "releases").iterdir() if path.is_dir()]) == 3
        with session_factory()() as db:
            assert db.scalar(select(cms_revisions.c.revision_number).where(cms_revisions.c.id == revision))
            assert db.scalar(select(cms_publication_jobs.c.release_available).where(cms_publication_jobs.c.id == "retention-1")) is False
    finally:
        get_settings.cache_clear()


def test_astro_build_lock_serializes_workers_and_releases_when_connection_dies(db_settings):
    import pytest
    from app.workers.cms_build_lock import astro_build_lock

    first = astro_build_lock(session_factory(), 2)
    first.__enter__()
    try:
        with pytest.raises(TimeoutError, match="ASTRO_BUILD_LOCK_TIMEOUT"):
            with astro_build_lock(session_factory(), 1):
                pass
    finally:
        # Closing the database session models worker termination; PostgreSQL drops session locks.
        first.connection.close()
        session_factory().kw["bind"].dispose()
        first.connection = None
    with astro_build_lock(session_factory(), 2):
        pass


def test_release_storage_summary_reads_only_release_artifacts(client, admin, monkeypatch, tmp_path):
    root = tmp_path.parent / f"{tmp_path.name}-storage-summary"
    site = root / "releases" / "storage-release" / "site" / "en"
    site.mkdir(parents=True)
    artifact = site / "index.html"
    artifact.write_text("public static output", encoding="utf-8")
    (root / "current").symlink_to(Path("releases") / "storage-release", target_is_directory=True)
    with session_factory()() as db:
        revision = db.scalar(select(cms_content.c.published_revision_id).where(cms_content.c.content_key == CONTENT_KEY))
        if revision:
            db.execute(cms_publication_jobs.insert().values(
                id="storage-release-job", revision_id=revision, requested_by=admin[0], status="published",
                fingerprint="storage-release-fingerprint", release_id="storage-release", release_available=True,
                attempts=1, created_at=now(), updated_at=now(), completed_at=now(), activated_at=now()))
            db.commit()
    monkeypatch.setenv("CMS_WEBSITE_DIST_ROOT", str(root))
    get_settings.cache_clear()
    try:
        response = client.get("/api/admin/cms/release-storage")
        assert response.status_code == 200, response.text
        data = response.json()["data"]
        assert data["releaseCount"] == 1 and data["storageBytes"] == artifact.stat().st_size
        assert data["activeReleaseAvailable"] is True
    finally:
        get_settings.cache_clear()
