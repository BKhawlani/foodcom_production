from datetime import timedelta
from threading import Event

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update

from app.database import now, session_factory
from app.database_schema import applications, candidates, password_reset_tokens, resumes
from app.main import create_app
from app.modules.identity import access, admin as administration
from tests.conftest import ORIGIN
from tests.test_identity import login, user

OLD_PASSWORD = "test local password 123"
NEW_PASSWORD = "synthetic replacement password"
ORIGIN_HEADERS = {"Origin": ORIGIN}
USER = "/api/admin/users/"
ROLE = "/api/admin/roles"
ATS = "/api/v1/ats-users"
SESSION = "/api/dashboard/session"


def subject():
    return TestClient(create_app(), base_url=ORIGIN)


def sign_in(client, email, password=OLD_PASSWORD):
    reply = login(client, email, password)
    assert reply.status_code == 201
    return ORIGIN_HEADERS | {"X-CSRF-Token": reply.json()["data"]["csrfToken"]}


def role(client, headers, name, *permissions):
    reply = client.post(ROLE, headers=headers, json={"name": name, "permissionIds": list(permissions)})
    assert reply.status_code == 201
    return reply.json()["data"]["id"]


def account(client, headers, email, *roles):
    reply = user(client, headers, email, roles)
    assert reply.status_code == 201
    return reply.json()["data"]["id"]


def issue(client, headers, uid):
    reply = client.post(USER + uid + "/reset-password", headers=headers)
    assert reply.status_code == 200
    return reply.json()["data"]["resetToken"]


def redeem(client, token):
    return client.post("/api/account/reset-password", headers=ORIGIN_HEADERS, json={"token": token, "password": NEW_PASSWORD})


@pytest.mark.parametrize("change", ["upgrade", "remove-role", "email", "password", "deactivate", "delete"])
def test_security_change_invalidates_reset_and_sessions(client, admin, change):
    _, headers = admin
    email = "batch-target@example.com"
    uid = account(client, headers, email, "viewer")
    path = USER + uid
    token = issue(client, headers, uid)

    with subject() as target, subject() as recovery:
        target_headers = sign_in(target, email)
        if change == "upgrade":
            assert client.put(path + "/roles/hr-manager", headers=headers).status_code == 204
        elif change == "remove-role":
            assert client.delete(path + "/roles/viewer", headers=headers).status_code == 204
        elif change == "email":
            assert client.patch(path, headers=headers, json={"email": "batch-renamed@example.com"}).status_code == 200
        elif change == "password":
            assert target.post("/api/account/password", headers=target_headers,
                               json={"current": OLD_PASSWORD, "password": "synthetic changed"}).status_code == 204
        elif change == "deactivate":
            assert client.post(path + "/deactivate", headers=headers).status_code == 200
            assert client.post(path + "/activate", headers=headers).status_code == 200
        else:
            assert client.delete(path, headers=headers).status_code == 200

        assert target.get(SESSION).status_code == 401
        assert target.patch("/api/v1/jobs/missing", headers=target_headers, json={"title": "Synthetic"}).status_code == 401
        assert redeem(recovery, token).status_code == 400
        with session_factory()() as db:
            assert db.scalar(select(password_reset_tokens.c.revoked_at).where(password_reset_tokens.c.user_id == uid))
        if change == "upgrade":
            sign_in(target, email)
            assert "ats.users.manage" in target.get(SESSION).json()["data"]["permissions"]
        if change == "remove-role":
            sign_in(target, email)
            assert target.get("/api/dashboard/candidates").status_code == 403


def test_shared_role_change_revokes_all_members(client, admin):
    _, headers = admin
    role_id = role(client, headers, "Batch Shared", "ats.jobs.read")
    first_uid = account(client, headers, "batch-first@example.com", role_id)
    second_uid = account(client, headers, "batch-second@example.com", role_id)
    first_token = issue(client, headers, first_uid)
    second_token = issue(client, headers, second_uid)
    with subject() as first, subject() as second, subject() as recovery:
        sign_in(first, "batch-first@example.com")
        sign_in(second, "batch-second@example.com")
        url = ROLE + "/" + role_id
        assert client.patch(url, headers=headers, json={"name": "Batch Renamed", "permissionIds": ["ats.jobs.read"]}).status_code == 200
        assert first.get(SESSION).status_code == second.get(SESSION).status_code == 200
        assert client.patch(url, headers=headers, json={"name": "Batch Renamed", "permissionIds": ["ats.ai.read"]}).status_code == 200
        assert first.get(SESSION).status_code == second.get(SESSION).status_code == 401
        assert redeem(recovery, first_token).status_code == redeem(recovery, second_token).status_code == 400
        sign_in(first, "batch-first@example.com")
        assert first.get("/api/v1/jobs").status_code == 403
        assert first.get("/api/dashboard/ai-tasks").status_code == 200


@pytest.mark.parametrize("event", ["role", "disable"])
def test_reset_issuer_must_still_be_authorized(client, admin, event):
    _, headers = admin
    grants = role(client, headers, "Batch Reset Operators", "admin.users.update")
    issuer = account(client, headers, "batch-issuer@example.com", grants)
    target = account(client, headers, "batch-unassigned@example.com")
    with subject() as operator, subject() as recovery:
        operator_headers = sign_in(operator, "batch-issuer@example.com")
        token = issue(operator, operator_headers, target)
        if event == "role":
            assert client.delete(USER + issuer + "/roles/" + grants, headers=headers).status_code == 204
        else:
            assert client.post(USER + issuer + "/deactivate", headers=headers).status_code == 200
        assert redeem(recovery, token).status_code == 400
        sign_in(recovery, "batch-unassigned@example.com")


def test_authorized_super_admin_recovery_and_token_lifetime(client, admin):
    uid, headers = admin
    backup = account(client, headers, "batch-recovery-admin@example.com", "super-admin")
    with subject() as recovery:
        expired = issue(client, headers, backup)
        with session_factory()() as db:
            db.execute(update(password_reset_tokens).where(password_reset_tokens.c.user_id == backup)
                       .values(expires_at=now() - timedelta(seconds=1)))
            db.commit()
        assert redeem(recovery, expired).status_code == 400
        token = issue(client, headers, backup)
        assert redeem(recovery, token).status_code == 204
        assert redeem(recovery, token).status_code == 400
        recovery_headers = sign_in(recovery, "batch-recovery-admin@example.com", NEW_PASSWORD)
        assert recovery.get("/api/admin/content").status_code == 204
        assert recovery.post(USER + uid + "/deactivate", headers=recovery_headers).status_code == 200
        assert recovery.delete(USER + backup + "/roles/super-admin", headers=recovery_headers).status_code == 409
        assert recovery.get(SESSION).status_code == 200


def test_concurrent_reset_waits_for_role_change(client, admin, parallel, monkeypatch):
    _, headers = admin
    uid = account(client, headers, "batch-concurrent@example.com", "viewer")
    token = issue(client, headers, uid)
    changing = Event()
    redeeming = Event()
    finish = Event()
    invalidate = administration.invalidate_security
    lock = access.advisory

    def pause_change(db, affected):
        invalidate(db, affected)
        changing.set()
        assert finish.wait(8)

    def observe_lock(db, key, *, shared=False):
        if key == access.IDENTITY_LOCK and not shared:
            redeeming.set()
        return lock(db, key, shared=shared)

    monkeypatch.setattr(administration, "invalidate_security", pause_change)
    monkeypatch.setattr(access, "advisory", observe_lock)
    with subject() as recovery:
        upgrade = parallel.submit(client.put, USER + uid + "/roles/super-admin", headers=headers)
        try:
            assert changing.wait(8)
            reset = parallel.submit(redeem, recovery, token)
            assert redeeming.wait(8)
            assert not reset.done()
        finally:
            finish.set()
        assert upgrade.result(8).status_code == 204
        assert reset.result(8).status_code == 400
        sign_in(recovery, "batch-concurrent@example.com")


def test_ats_scope_linking_and_module_revocation(client, admin):
    uid, headers = admin
    email = "batch-shared@example.com"
    unrelated_grants = role(client, headers, "Batch Audit Reader", "admin.audit.read")
    target = account(client, headers, email, unrelated_grants)
    scoped_target = account(client, headers, "batch-scoped@example.com", "viewer")
    manager_email = "batch-ats-operator@example.com"
    account(client, headers, manager_email, "hr-manager")
    with subject() as manager, subject() as shared, subject() as recovery:
        manager_headers = sign_in(manager, manager_email)
        sign_in(shared, email)
        for query in (email, "batch-missing@example.com", "batch-shared"):
            lookup = manager.get(ATS, params={"q": query}).json()["data"]
            assert lookup["items"] == [] and lookup["total"] == 0
        assert manager.put(f"{ATS}/{target}/roles/viewer", headers=manager_headers).status_code == 404
        assert manager.patch(f"{ATS}/{target}", headers=manager_headers, json={"name": "Synthetic"}).status_code == 404
        assert manager.post(ATS, headers=manager_headers, json={
            "name": "Synthetic", "email": email, "password": OLD_PASSWORD, "roleIds": ["viewer"],
        }).status_code == 403
        link = {"email": email, "roleId": "viewer"}
        assert manager.post(ATS + "/link", headers=manager_headers, json=link).status_code == 403
        assert client.post(ATS + "/link", headers=headers, json=link | {"roleId": "super-admin"}).status_code == 403
        assert client.post(ATS + "/link", headers=headers, json=link | {"email": "admin@example.com"}).status_code == 403
        assert client.put(f"{ATS}/{uid}/roles/viewer", headers=headers).status_code == 403

        linked = client.post(ATS + "/link", headers=headers, json=link)
        assert linked.status_code == 204 and not linked.content
        assert shared.get(SESSION).status_code == 401
        sign_in(shared, email)
        assert shared.get("/api/dashboard/overview").status_code == 200
        assert manager.get(ATS, params={"q": email}).json()["data"]["items"][0]["id"] == target
        assert manager.put(f"{ATS}/{target}/roles/{unrelated_grants}", headers=manager_headers).status_code == 403
        assert manager.patch(f"{ATS}/{scoped_target}", headers=manager_headers,
                             json={"name": "Synthetic ATS correction"}).status_code == 200
        for address in ("admin@example.com", "batch-missing@example.com"):
            assert manager.patch(f"{ATS}/{scoped_target}", headers=manager_headers,
                                 json={"email": address}).status_code == 403

        token = issue(client, headers, target)
        url = f"{ATS}/{target}/access"
        assert manager.put(url, headers=manager_headers, json={"enabled": False}).status_code == 200
        assert redeem(recovery, token).status_code == 400
        assert shared.get(SESSION).status_code == 401
        sign_in(shared, email)
        assert shared.get("/api/dashboard/overview").status_code == 403
        assert shared.get("/api/admin/audit-logs").status_code == 200
        token = issue(client, headers, target)
        assert manager.put(url, headers=manager_headers, json={"enabled": True}).status_code == 200
        assert shared.get(SESSION).status_code == 401
        assert redeem(recovery, token).status_code == 400
        removed = manager.delete(f"{ATS}/{target}/roles/viewer", headers=manager_headers)
        assert removed.status_code == 200 and removed.json()["data"] == {"id": target}
        assert manager.get(ATS, params={"q": email}).json()["data"]["items"] == []


def test_mutation_results_obey_read_permissions(client, admin):
    _, headers = admin
    reads = ["ats.candidates.read", "ats.applications.read", "ats.jobs.read", "admin.users.read", "admin.roles.read"]
    writes = ["ats.candidates.update", "ats.applications.update", "ats.jobs.update", "admin.users.update", "admin.roles.manage"]
    for suffix, grants in (("writer", writes), ("reader", reads), ("both", reads + writes)):
        access_role = role(client, headers, "Batch Access " + suffix, *grants)
        account(client, headers, f"batch-{suffix}@example.com", access_role)
    target = account(client, headers, "batch-profile@example.com")
    target_role = role(client, headers, "Batch Role Target")
    job = client.post("/api/v1/jobs", headers=headers, json={"title": "Synthetic Job"}).json()["data"]["id"]
    with session_factory()() as db:
        db.execute(candidates.insert().values(id="batch-candidate", name="Synthetic Candidate", email="candidate@example.com"))
        db.execute(resumes.insert().values(id="batch-resume", candidate_id="batch-candidate", storage_key="filesystem-placeholder",
                                          filename="synthetic.pdf", mime_type="application/pdf", sha256="0" * 64, size=1, pages=1))
        db.execute(applications.insert().values(id="batch-application", candidate_id="batch-candidate", resume_id="batch-resume",
                                               submitted_identity={"email": "private@example.com"}, source="test", status="RECEIVED"))
        db.commit()

    cases = [
        ("/api/v1/candidates/", "batch-candidate", {"name": "Updated candidate"}, "email"),
        ("/api/v1/applications/", "batch-application", {"notes": "Synthetic note"}, "notes"),
        ("/api/v1/jobs/", job, {"title": "Updated job"}, "title"),
        (USER, target, {"name": "Updated user"}, "email"),
        (ROLE + "/", target_role, {"name": "Updated role", "permissionIds": []}, "permissionIds"),
    ]
    with subject() as writer, subject() as reader, subject() as both:
        writer_headers = sign_in(writer, "batch-writer@example.com")
        reader_headers = sign_in(reader, "batch-reader@example.com")
        both_headers = sign_in(both, "batch-both@example.com")
        for prefix, object_id, values, protected in cases:
            url = prefix + object_id
            assert reader.patch(url, headers=reader_headers, json=values).status_code == 403
            receipt = writer.patch(url, headers=writer_headers, json=values)
            assert receipt.status_code == 200 and receipt.json()["data"] == {"id": object_id}
            reply = both.patch(url, headers=both_headers, json=values)
            assert reply.status_code == 200 and protected in reply.json()["data"]
            assert "submitted_identity" not in reply.json()["data"]
        assert writer.get(ROLE + "/" + target_role).status_code == 403
        assert reader.get(ROLE + "/" + target_role).status_code == 200
