import json
import hashlib
import os
import shutil
import time
from pathlib import Path
from datetime import timedelta

from sqlalchemy import select

from app.database import new_id, now, session_factory
from app.database_schema import cms_content, cms_preview_jobs, role_permissions, roles, user_roles, users
from app.modules.identity.access import hasher
from app.modules.cms.service import CONTENT_KEY
from scripts.initialize_cms import build_import_bundle, seed_database

ORIGIN = "http://localhost:8000"
API = "/api/admin/cms/previews"


def seed():
    with session_factory()() as db:
        seed_database(db.connection(), build_import_bundle())
        db.commit()
        return db.scalar(select(cms_content.c.draft_revision_id).where(cms_content.c.content_key == CONTENT_KEY))


def reader(headers, permissions):
    user_id, role_id = new_id(), new_id()
    email, password = f"preview-reader-{user_id[:8]}@example.com", "preview reader password 123"
    with session_factory()() as db:
        db.execute(roles.insert().values(id=role_id, name=f"Preview Reader {user_id[:8]}", system=False))
        db.execute(users.insert().values(id=user_id, email=email, name="Preview Reader", password_hash=hasher.hash(password)))
        db.execute(user_roles.insert().values(user_id=user_id, role_id=role_id))
        for permission in permissions:
            db.execute(role_permissions.insert().values(role_id=role_id, permission_id=permission))
        db.commit()
    from fastapi.testclient import TestClient
    from app.main import create_app
    client = TestClient(create_app(), base_url=ORIGIN)
    login = client.post("/api/dashboard/session", json={"email": email, "password": password, "remember": False},
                        headers={"Origin": ORIGIN})
    assert login.status_code == 201, login.text
    return client, {"Origin": ORIGIN, "X-CSRF-Token": login.json()["data"]["csrfToken"]}


def test_preview_jobs_pin_revision_and_deduplicate(client, admin, monkeypatch, tmp_path):
    revision = seed()
    user_id, headers = admin
    first = client.post(API, headers=headers, json={"revisionId": revision})
    assert first.status_code == 200
    job = first.json()["data"]
    assert job["revisionId"] == revision and job["status"] == "queued"
    assert client.post(API, headers=headers, json={"revisionId": revision}).json()["data"]["id"] == job["id"]
    assert client.get(f"{API}/{job['id']}").json()["data"]["revisionId"] == revision
    with session_factory()() as db:
        assert db.scalar(select(cms_content.c.draft_revision_id).where(cms_content.c.content_key == CONTENT_KEY)) == revision
        assert db.scalar(select(cms_content.c.published_revision_id).where(cms_content.c.content_key == CONTENT_KEY)) == revision


def test_preview_requires_permission_and_protects_every_asset(client, admin, monkeypatch, tmp_path):
    from app.config import get_settings
    from fastapi.testclient import TestClient
    from app.main import create_app
    revision = seed()
    denied, denied_headers = reader({}, {"cms.content.read"})
    assert denied.post(API, headers=denied_headers).status_code == 403
    denied.close()

    user_id, headers = admin
    root = tmp_path.parent / f"{tmp_path.name}-previews"
    monkeypatch.setenv("CMS_PREVIEW_ROOT", str(root))
    get_settings.cache_clear()
    preview_id = new_id()
    output = root / preview_id / "site"
    (output / "en").mkdir(parents=True)
    (output / "en" / "index.html").write_text("protected preview", encoding="utf-8")
    marker = {"previewId": preview_id, "revisionId": revision, "fingerprint": "fingerprint",
              "files": {"en/index.html": hashlib.sha256(b"protected preview").hexdigest()}}
    (output.parent / ".preview-ok").write_text(json.dumps(marker), encoding="utf-8")
    with session_factory()() as db:
        db.execute(cms_preview_jobs.insert().values(
            id=preview_id, revision_id=revision, requested_by=user_id, status="ready", fingerprint="fingerprint",
            output_key=preview_id, attempts=1, created_at=now(), updated_at=now(), completed_at=now(),
            expires_at=now().replace(year=now().year + 1)))
        db.commit()
    response = client.get(f"{API}/{preview_id}/site/en/")
    assert response.status_code == 200 and response.text == "protected preview"
    assert response.headers["cache-control"] == "private, no-store"
    assert response.headers["x-robots-tag"] == "noindex, nofollow, noarchive"
    assert client.post(f"{API}/{preview_id}/submission-disabled/careers", headers=headers, json={}).status_code == 403
    assert client.post(f"{API}/{preview_id}/submission-disabled/contact", headers=headers, json={}).status_code == 403
    anonymous = TestClient(create_app(), base_url=ORIGIN)
    assert anonymous.get(f"{API}/{preview_id}/site/en/").status_code == 401
    anonymous.close()
    assert client.get(f"{API}/{preview_id}/site/%2e%2e/secret").status_code in {400, 404}
    assert client.get(f"{API}/{preview_id}/site/missing").status_code == 404


def test_preview_submission_boundary_blocks_careers_and_contact(client):
    headers = {"Origin": ORIGIN, "Referer": f"{ORIGIN}/api/admin/cms/previews/{new_id()}/site/en/careers/"}
    assert client.post("/api/careers/apply", headers=headers, json={}).status_code == 403
    assert client.post("/api/contact/submit", headers=headers, json={}).status_code == 403


def test_preview_cleanup_expires_outputs_and_only_removes_stale_orphan_work(client, admin, monkeypatch, tmp_path):
    from app.config import get_settings
    from app.workers.cms_preview_worker import cleanup
    revision = seed()
    user_id, _ = admin
    root = tmp_path.parent / f"{tmp_path.name}-cleanup-previews"
    monkeypatch.setenv("CMS_PREVIEW_ROOT", str(root))
    get_settings.cache_clear()
    try:
        expired_id, active_id = new_id(), new_id()
        expired = root / expired_id
        (expired / "site").mkdir(parents=True)
        (expired / "site" / "index.html").write_text("expired", encoding="utf-8")
        work = root / ".work"
        orphan, active = work / "orphan-work", work / active_id
        orphan.mkdir(parents=True); active.mkdir(parents=True)
        (orphan / "temp").write_text("temporary", encoding="utf-8")
        (active / "temp").write_text("active", encoding="utf-8")
        old = time.time() - 3600
        os.utime(orphan, (old, old)); os.utime(active, (old, old))
        with session_factory()() as db:
            db.execute(cms_preview_jobs.insert().values(
                id=expired_id, revision_id=revision, requested_by=user_id, status="ready", fingerprint="expired-fp",
                output_key=expired_id, attempts=1, created_at=now(), updated_at=now(), completed_at=now(),
                expires_at=now().replace(year=now().year - 1)))
            db.execute(cms_preview_jobs.insert().values(
                id=active_id, revision_id=revision, requested_by=user_id, status="queued", fingerprint="active-fp",
                output_key=active_id, attempts=0, created_at=now(), updated_at=now()))
            db.commit()
        cleanup(session_factory())
        assert not expired.exists() and not orphan.exists() and active.exists()
        with session_factory()() as db:
            assert db.scalar(select(cms_preview_jobs.c.status).where(cms_preview_jobs.c.id == expired_id)) == "expired"
            assert db.scalar(select(cms_preview_jobs.c.status).where(cms_preview_jobs.c.id == active_id)) == "queued"
    finally:
        get_settings.cache_clear()


def test_preview_worker_reclaims_an_expired_build_lease(client, admin, monkeypatch, tmp_path):
    from app.config import get_settings
    from app.workers.cms_preview_worker import claim
    revision = seed()
    user_id, _ = admin
    root = tmp_path.parent / f"{tmp_path.name}-recovered-previews"
    work = root / ".work" / "interrupted-preview"
    work.mkdir(parents=True)
    (work / "partial").write_text("unpublished build", encoding="utf-8")
    monkeypatch.setenv("CMS_PREVIEW_ROOT", str(root))
    get_settings.cache_clear()
    try:
        with session_factory()() as db:
            db.execute(cms_preview_jobs.insert().values(
                id="interrupted-preview", revision_id=revision, requested_by=user_id, status="building",
                fingerprint="interrupted-fingerprint", output_key="interrupted-preview", attempts=1,
                lease_until=now() - timedelta(seconds=1), created_at=now(), updated_at=now()))
            db.commit()
        job = claim(session_factory())
        assert job and job["id"] == "interrupted-preview" and job["attempts"] == 2
        assert not work.exists()
        with session_factory()() as db:
            row = db.execute(select(cms_preview_jobs).where(cms_preview_jobs.c.id == job["id"])).mappings().one()
            assert row["status"] == "exporting" and row["lease_until"] > now()
    finally:
        get_settings.cache_clear()


def test_preview_worker_exports_builds_and_protects_real_static_output(client, admin):
    import pytest
    if not shutil.which("node"):
        pytest.skip("Astro preview worker integration requires Node.js in the preview-worker image")
    from app.config import get_settings
    from app.workers.cms_preview_worker import run_once

    revision = seed()
    _, headers = admin
    queued = client.post(API, headers=headers, json={"revisionId": revision}).json()["data"]
    status = None
    for _ in range(2):
        assert run_once(session_factory()) is True
        status = client.get(f"{API}/{queued['id']}").json()["data"]
        if status["status"] != "queued":
            break
    assert status["status"] == "ready"
    assert status["revisionId"] == queued["revisionId"]
    for locale in ("ar", "en", "tr", "id"):
        page = client.get(f"{API}/{queued['id']}/site/{locale}/")
        assert page.status_code == 200
        assert f"/api/admin/cms/previews/{queued['id']}/site/" in page.text
        assert page.headers["cache-control"] == "private, no-store"
    careers = client.get(f"{API}/{queued['id']}/site/en/careers/").text
    contact = client.get(f"{API}/{queued['id']}/site/en/contact/").text
    assert "Private preview: job applications are disabled." in careers and "disabled" in careers
    assert "Private preview: inquiry submissions are disabled." in contact and "disabled" in contact
    assert f"/api/admin/cms/previews/{queued['id']}/submission-disabled/careers" in careers
    assert f"/api/admin/cms/previews/{queued['id']}/submission-disabled/contact" in contact
    reused = client.post(API, headers=headers, json={"revisionId": revision}).json()["data"]
    assert reused["id"] == queued["id"] and reused["status"] == "ready"
    settings = get_settings()
    shutil.rmtree(settings.cms_preview_root / queued["id"], ignore_errors=True)
