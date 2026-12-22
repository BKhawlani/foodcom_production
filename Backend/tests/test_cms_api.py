from copy import deepcopy
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.exc import DBAPIError

from app.database import new_id, session_factory
from app.database_schema import (
    audit_logs, cms_content, cms_revision_media, cms_revisions,
    role_permissions, roles, user_roles, users,
)
from app.modules.identity.access import hasher
from scripts.initialize_cms import build_import_bundle, seed_database

ORIGIN = "http://localhost:8000"
CMS = "/api/admin/cms"


def seed_cms():
    with session_factory()() as db:
        seed_database(db.connection(), build_import_bundle())
        db.commit()


def read_snapshot(db):
    revision_id = db.scalar(select(cms_content.c.draft_revision_id).where(
        cms_content.c.content_key == "foodcom-site"
    ))
    return db.scalar(select(cms_revisions.c.snapshot).where(cms_revisions.c.id == revision_id))


def make_reader(headers, permissions_to_grant):
    suffix, user_id, role_id = uuid4().hex[:8], new_id(), new_id()
    email, password = f"cms-reader-{suffix}@example.com", "cms reader test password 123"
    with session_factory()() as db:
        db.execute(roles.insert().values(id=role_id, name=f"CMS Reader {suffix}", system=False))
        db.execute(users.insert().values(id=user_id, email=email, name="CMS Reader",
                                         password_hash=hasher.hash(password)))
        db.execute(user_roles.insert().values(user_id=user_id, role_id=role_id))
        for permission in permissions_to_grant:
            db.execute(role_permissions.insert().values(role_id=role_id, permission_id=permission))
        db.commit()
    from app.main import create_app
    reader = TestClient(create_app(), base_url=ORIGIN)
    response = reader.post("/api/dashboard/session", json={"email": email, "password": password,
                             "remember": False}, headers={"Origin": ORIGIN})
    assert response.status_code == 201
    return reader, {"Origin": ORIGIN, "X-CSRF-Token": response.json()["data"]["csrfToken"]}


def current_content(client):
    response = client.get(CMS)
    assert response.status_code == 200
    return response.json()["data"]


def replace_about(client, headers, lock_version, update_text):
    section_response = client.get(f"{CMS}/sections/home.about")
    section = section_response.json()["data"]["content"]
    section["heading"]["values"]["en"] = update_text
    return client.put(f"{CMS}/sections/home.about", headers=headers,
                      json={"lockVersion": lock_version, "content": section})


def test_authentication_permissions_csrf_and_uninitialized_state(client, admin):
    from app.main import create_app
    unauthenticated = TestClient(create_app(), base_url=ORIGIN)
    assert unauthenticated.get(CMS).status_code == 401
    unauthenticated.close()
    admin_id, headers = admin
    denied = client.get(CMS)
    assert denied.status_code == 503
    assert denied.json()["error"]["code"] == "CMS_NOT_INITIALIZED"
    seed_cms()
    assert client.get("/api/admin/content").status_code == 204
    session = client.get("/api/dashboard/session").json()["data"]
    expected = {"cms.content.read", "cms.drafts.edit", "cms.revisions.read", "cms.revisions.restore",
                "cms.revisions.delete", "cms.content.publish"}
    assert expected <= set(session["permissions"])
    with session_factory()() as db:
        granted = set(db.execute(select(role_permissions.c.role_id, role_permissions.c.permission_id)
                                 .where(role_permissions.c.permission_id.in_(expected))).all())
        assert granted == {("super-admin", permission) for permission in expected}
    assert client.put(f"{CMS}/sections/home.about", headers={"Origin": ORIGIN},
                      json={"lockVersion": 1, "content": {}}).status_code == 403
    assert client.put(f"{CMS}/sections/home.about", headers=headers | {"Origin": "https://outside.invalid"},
                      json={"lockVersion": 1, "content": {}}).status_code == 403

    reader, reader_headers = make_reader(headers, ["cms.content.read"])
    assert reader.get(CMS).status_code == 200
    assert reader.get(f"{CMS}/revisions").status_code == 403
    assert reader.post(f"{CMS}/revisions/not-a-revision/restore", headers=reader_headers,
                       json={"lockVersion": 1}).status_code == 403
    section = reader.get(f"{CMS}/sections/home.about").json()["data"]["content"]
    assert reader.put(f"{CMS}/sections/home.about", headers=reader_headers,
                      json={"lockVersion": 1, "content": section}).status_code == 403
    reader.close()
    assert admin_id


def test_content_and_section_retrieval_and_unknown_sections(client, admin):
    seed_cms()
    _, headers = admin
    data = current_content(client)
    assert len(data["draftContent"]["sections"]) == 13
    assert data["draft"]["id"] == data["published"]["id"]
    assert data["draftContent"] == data["publishedContent"]
    assert data["draft"]["isDraft"] is True
    assert data["published"]["isPublished"] is True
    listing = client.get(f"{CMS}/sections")
    assert listing.status_code == 200
    assert len(listing.json()["data"]["items"]) == 13
    assert client.get(f"{CMS}/sections/home.about").json()["data"]["content"] == (
        data["draftContent"]["sections"]["home.about"]
    )
    assert client.get(f"{CMS}/sections/home.unknown").status_code == 404
    assert client.get(f"{CMS}/status").json()["data"]["lockVersion"] == 1
    assert client.get(f"{CMS}/publish").status_code == 404


def test_locale_update_preserves_other_locales_shared_fields_and_published_revision(client, admin):
    seed_cms()
    _, headers = admin
    before = current_content(client)
    section = before["draftContent"]["sections"]["home.about"]
    response = client.patch(f"{CMS}/sections/home.about/locales/en", headers=headers,
                            json={"lockVersion": 1, "content": {"heading": "CMS English About"}})
    assert response.status_code == 200
    assert response.json()["data"]["changed"] is True
    after = current_content(client)
    updated = after["draftContent"]["sections"]["home.about"]
    assert updated["heading"]["values"]["en"] == "CMS English About"
    for locale in ("ar", "tr", "id"):
        assert updated["heading"]["values"][locale] == section["heading"]["values"][locale]
    assert updated["paragraphs"] == section["paragraphs"]
    assert after["draft"]["id"] != before["draft"]["id"]
    assert after["published"]["id"] == before["published"]["id"]
    assert after["publishedContent"] == before["publishedContent"]
    assert after["lockVersion"] == 2


def test_hero_locale_patch_and_rejects_shared_field_changes(client, admin):
    seed_cms()
    _, headers = admin
    data = current_content(client)
    slide = data["draftContent"]["sections"]["home.hero"]["slides"][0]
    result = client.patch(f"{CMS}/sections/home.hero/locales/tr", headers=headers, json={
        "lockVersion": 1,
        "content": {"slides": [{"id": slide["id"], "translations": {"heading": "Türkçe başlık"}}]},
    })
    assert result.status_code == 200
    updated = current_content(client)["draftContent"]["sections"]["home.hero"]["slides"][0]
    assert updated["translations"]["tr"]["heading"] == "Türkçe başlık"
    assert updated["translations"]["en"] == slide["translations"]["en"]
    assert updated["image"] == slide["image"]
    result = client.patch(f"{CMS}/sections/home.hero/locales/tr", headers=headers, json={
        "lockVersion": 2, "content": {"slides": [{"id": slide["id"], "enabled": False}]},
    })
    assert result.status_code == 422


def test_invalid_content_locales_unknown_fields_and_media_are_rejected(client, admin):
    seed_cms()
    _, headers = admin
    initial = current_content(client)
    section = deepcopy(initial["draftContent"]["sections"]["home.about"])
    section["unknown"] = "field"
    assert client.put(f"{CMS}/sections/home.about", headers=headers,
                      json={"lockVersion": 1, "content": section}).status_code == 422
    section = deepcopy(initial["draftContent"]["sections"]["home.about"])
    section["images"][0]["image"]["desktop"]["media_id"] = "media-" + "0" * 64
    assert client.put(f"{CMS}/sections/home.about", headers=headers,
                      json={"lockVersion": 1, "content": section}).status_code == 422
    section = deepcopy(initial["draftContent"]["sections"]["home.about"])
    section["images"][0]["image"]["desktop"]["src"] = "/images/services/ready-meals-desktop.webp"
    assert client.put(f"{CMS}/sections/home.about", headers=headers,
                      json={"lockVersion": 1, "content": section}).status_code == 422
    section = deepcopy(initial["draftContent"]["sections"]["home.about"])
    section["heading"]["values"]["en"] = "<script>alert(1)</script>"
    assert client.put(f"{CMS}/sections/home.about", headers=headers,
                      json={"lockVersion": 1, "content": section}).status_code == 422
    section["heading"]["values"]["en"] = "x" * 12001
    assert client.put(f"{CMS}/sections/home.about", headers=headers,
                      json={"lockVersion": 1, "content": section}).status_code == 422
    assert client.patch(f"{CMS}/sections/home.about/locales/fr", headers=headers,
                        json={"lockVersion": 1, "content": {"heading": "bad"}}).status_code == 422
    assert client.get(f"{CMS}/sections/home.unknown").status_code == 404


def test_section_update_revision_audit_and_noop(client, admin):
    seed_cms()
    actor_id, headers = admin
    before = current_content(client)
    response = replace_about(client, headers, 1, "Updated English heading")
    assert response.status_code == 200
    changed = response.json()["data"]
    assert changed["changed"] is True
    assert changed["status"]["published"]["id"] == before["published"]["id"]
    assert changed["status"]["draft"]["id"] == changed["revision"]["id"]
    with session_factory()() as db:
        revision_count = db.scalar(select(func.count()).select_from(cms_revisions))
        audit_event = db.execute(select(audit_logs).where(
            audit_logs.c.action == "cms.draft.section_updated"
        )).mappings().one()
        assert audit_event["actor_id"] == actor_id
        assert audit_event["entity_type"] == "cms_content"
        assert audit_event["details"]["sectionId"] == "home.about"
        assert "locale" not in audit_event["details"]
        assert audit_event["details"]["previousRevisionId"] == before["draft"]["id"]
        assert audit_event["details"]["newRevisionId"] == changed["revision"]["id"]
        assert "snapshot" not in audit_event["details"]

    current = current_content(client)
    noop = client.put(f"{CMS}/sections/home.about", headers=headers, json={
        "lockVersion": current["lockVersion"],
        "content": current["draftContent"]["sections"]["home.about"],
    })
    assert noop.status_code == 200
    assert noop.json()["data"]["changed"] is False
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(cms_revisions)) == revision_count
        assert db.scalar(select(func.count()).select_from(audit_logs).where(
            audit_logs.c.action == "cms.draft.section_updated"
        )) == 1


def test_revision_history_detail_and_restoration_are_immutable_and_unpublished(client, admin):
    seed_cms()
    _, headers = admin
    original = current_content(client)
    original_revision = original["draft"]["id"]
    first = replace_about(client, headers, original["lockVersion"], "First edit")
    second_version = first.json()["data"]["status"]["lockVersion"]
    second = replace_about(client, headers, second_version, "Second edit")
    current = second.json()["data"]["status"]
    history = client.get(f"{CMS}/revisions?page=1&pageSize=2").json()["data"]
    assert history["total"] == 3 and history["pageSize"] == 2 and len(history["items"]) == 2
    assert history["items"][0]["id"] == second.json()["data"]["revision"]["id"]
    assert client.get(f"{CMS}/revisions?page=2&pageSize=2").json()["data"]["items"][0]["id"] == original_revision
    detail = client.get(f"{CMS}/revisions/{original_revision}")
    assert detail.status_code == 200
    assert detail.json()["data"]["snapshot"]["sections"]["home.about"] == (
        original["draftContent"]["sections"]["home.about"]
    )

    restored = client.post(f"{CMS}/revisions/{original_revision}/restore", headers=headers,
                           json={"lockVersion": current["lockVersion"]})
    assert restored.status_code == 200
    result = restored.json()["data"]
    assert result["revision"]["source"] == "restore"
    assert result["revision"]["id"] != original_revision
    assert result["status"]["draft"]["id"] == result["revision"]["id"]
    assert result["status"]["published"]["id"] == original["published"]["id"]
    with session_factory()() as db:
        restored_row = db.execute(select(cms_revisions).where(
            cms_revisions.c.id == result["revision"]["id"]
        )).mappings().one()
        assert restored_row["snapshot"] == detail.json()["data"]["snapshot"]
        assert db.scalar(select(func.count()).select_from(cms_revision_media).where(
            cms_revision_media.c.revision_id == result["revision"]["id"]
        )) == 54
        assert db.scalar(select(func.count()).select_from(audit_logs).where(
            audit_logs.c.action == "cms.draft.revision_restored"
        )) == 1
        with pytest.raises(DBAPIError, match="CMS revisions are immutable"):
            db.execute(cms_revisions.update().where(cms_revisions.c.id == original_revision).values(source="editor"))


def test_stale_and_concurrent_section_updates_conflict(client, admin):
    seed_cms()
    _, headers = admin
    initial = current_content(client)
    stale = replace_about(client, headers, 1, "Current update")
    assert stale.status_code == 200
    conflict = replace_about(client, headers, 1, "Stale update")
    assert conflict.status_code == 409
    assert conflict.json()["error"]["code"] == "CMS_REVISION_CONFLICT"

    version = current_content(client)["lockVersion"]
    from app.main import create_app
    clients = [TestClient(create_app(), base_url=ORIGIN) for _ in range(2)]
    request_headers = []
    for candidate in clients:
        login = candidate.post("/api/dashboard/session", json={"email": "admin@example.com",
                               "password": "local test password 123", "remember": False},
                               headers={"Origin": ORIGIN})
        request_headers.append({"Origin": ORIGIN, "X-CSRF-Token": login.json()["data"]["csrfToken"]})
    barrier = Barrier(2)

    def submit(index):
        response = replace_about(clients[index], request_headers[index], version, f"Concurrent {index}")
        return response.status_code

    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=2) as executor:
        futures = [executor.submit(lambda i=i: (barrier.wait(), submit(i))[1]) for i in range(2)]
        results = [future.result(timeout=20) for future in futures]
    assert sorted(results) == [200, 409]
    for candidate in clients:
        candidate.close()


def test_write_transaction_rolls_back_revision_and_audit_on_failure(client, admin, monkeypatch):
    import app.modules.cms.service as cms_service

    seed_cms()
    _, headers = admin
    before = current_content(client)

    def fail_audit(*args, **kwargs):
        raise RuntimeError("simulated audit storage failure")

    monkeypatch.setattr(cms_service, "audit", fail_audit)
    response = replace_about(client, headers, before["lockVersion"], "Must roll back")
    assert response.status_code == 500
    after = current_content(client)
    assert after["lockVersion"] == before["lockVersion"]
    assert after["draft"]["id"] == before["draft"]["id"]
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(cms_revisions)) == 1
        assert db.scalar(select(func.count()).select_from(audit_logs).where(
            audit_logs.c.action.like("cms.%")
        )) == 0
