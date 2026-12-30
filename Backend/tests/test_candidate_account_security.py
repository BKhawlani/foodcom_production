from concurrent.futures import ThreadPoolExecutor
from threading import Event
from urllib.parse import parse_qs, urlsplit

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.database import now, session_factory
from app.database_schema import (
    ai_jobs, application_documents, application_form_versions, application_forms, applications, audit_logs,
    candidate_accounts, candidate_application_drafts, candidate_email_tokens, candidate_enrollments,
    candidate_notification_outbox, candidate_sessions, candidates, interviews, module_access_revocations,
    resumes, role_permissions,
)
from app.modules.identity import candidate_auth, candidate_email
from tests.conftest import ORIGIN
from tests.test_candidate_auth import capture_delivery, payload, register, verify


EMAIL = "candidate-security@example.com"
ADMIN_PATH = "/api/admin/candidate-accounts"
HEADERS = {"Origin": ORIGIN}
GRANTS = ("candidate_accounts.status.manage", "candidate_accounts.sessions.revoke",
          "candidate_accounts.recovery.initiate")


def account_id():
    with session_factory()() as db:
        return db.scalar(select(candidate_accounts.c.id).where(candidate_accounts.c.email == EMAIL))


def account_row():
    with session_factory()() as db:
        return db.execute(select(candidate_accounts).where(candidate_accounts.c.email == EMAIL)).mappings().one()


def login(browser):
    return browser.post("/api/candidate/session", headers=HEADERS,
                        json={"email": EMAIL, "password": payload()["password"]})


@pytest.fixture
def delivery(monkeypatch):
    return capture_delivery(monkeypatch)


@pytest.fixture
def browser(client):
    with TestClient(client.app, base_url=ORIGIN) as candidate:
        yield candidate


def enroll(browser, delivery):
    assert register(browser, HEADERS, payload(EMAIL)).status_code == 202
    code = delivery[-1][3]
    assert verify(browser, HEADERS, EMAIL, code).status_code == 204


def status(client, headers, value):
    return client.put(f"{ADMIN_PATH}/{account_id()}/status", headers=headers, json={"status": value})


def recover(client, headers):
    return client.post(f"{ADMIN_PATH}/{account_id()}/password-recovery", headers=headers)


def recovery_token(delivery):
    return parse_qs(urlsplit(delivery[-1][3]).fragment)["token"][0]


def confirm_recovery(browser, token):
    return browser.post("/api/candidate/password-recovery/confirm", headers=HEADERS,
                        json={"token": token, "password": "Synthetic Recovery 789!"})


def test_suspension_revokes_authentication_and_preserves_recruitment(client, admin, browser, delivery):
    staff_id, headers = admin
    enroll(browser, delivery)
    assert login(browser).status_code == 201
    assert recover(client, headers).status_code == 202
    old_token = recovery_token(delivery)
    owner = account_id()
    with session_factory()() as db:
        db.execute(candidates.insert().values(id="profile", name="Fixture"))
        db.execute(candidate_accounts.update().where(candidate_accounts.c.id == owner).values(candidate_id="profile"))
        db.execute(resumes.insert().values(id="resume", candidate_id="profile", storage_key="a" * 64,
                   filename="fixture.pdf", mime_type="application/pdf", sha256="b" * 64, size=1, pages=1))
        db.execute(applications.insert().values(id="application", candidate_id="profile", resume_id="resume",
                                                source="candidate_portal", status="NEW"))
        db.execute(interviews.insert().values(id="interview", application_id="application"))
        db.execute(application_documents.insert().values(
            id="document", application_id="application", field_id="fixture", field_key="fixture",
            filename="fixture.pdf", storage_key="a" * 64, media_type="application/pdf", size=1,
            sha256="b" * 64, uploaded_at=now(),
        ))
        db.execute(ai_jobs.insert().values(id="task", resume_id="resume", status="pending"))
        db.execute(candidate_notification_outbox.insert().values(
            id="notice", application_id="application", account_id=owner, event_type="application_submitted",
            dedupe_key="notice", recipient=EMAIL, locale="en",
        ))
        db.execute(application_forms.insert().values(id="form", form_key="candidate_application", draft_configuration={}))
        db.execute(application_form_versions.insert().values(id="version", form_id="form", version_number=1,
                                                             configuration={}, published_by=staff_id))
        db.execute(candidate_application_drafts.insert().values(id="draft", account_id=owner,
                                                                 form_version_id="version", intent_type="general"))
        db.commit()
    before = account_row()
    assert status(client, headers, "suspended").status_code == 200
    assert status(client, headers, "suspended").status_code == 200
    suspended = account_row()
    assert not suspended["active"] and suspended["security_version"] == before["security_version"] + 1
    assert suspended["email_verified_at"] == before["email_verified_at"]
    assert suspended["password_hash"] == before["password_hash"]
    assert browser.get("/api/candidate/account").status_code == 401
    assert login(browser).status_code == 401
    assert recover(client, headers).status_code == 409
    assert status(client, headers, "active").status_code == 200
    assert browser.get("/api/candidate/session").status_code == 401
    assert confirm_recovery(browser, old_token).status_code == 400
    assert login(browser).status_code == 201
    with session_factory()() as db:
        for table in (candidates, resumes, applications, interviews, ai_jobs, application_documents,
                      candidate_application_drafts, candidate_notification_outbox):
            assert db.scalar(select(func.count()).select_from(table)) == 1
        events = db.execute(select(audit_logs).where(audit_logs.c.entity_id == owner)).mappings().all()
    suspended_event = next(event for event in events if event["action"] == "candidate_account.suspended")
    assert suspended_event["actor_id"] == staff_id and suspended_event["request_id"]
    assert suspended_event["details"] == {"oldStatus": "active", "newStatus": "suspended", "outcome": "changed"}
    assert [event["action"] for event in events].count("candidate_account.suspended") == 1
    assert all(EMAIL not in str(event["details"]) and old_token not in str(event["details"]) for event in events)


def test_unverified_suspension_requires_a_fresh_bound_enrollment(client, admin, browser, delivery):
    _, headers = admin
    assert register(browser, HEADERS, payload(EMAIL)).status_code == 202
    old_code = delivery[-1][3]
    assert status(client, headers, "suspended").status_code == 200
    assert register(browser, HEADERS, payload(EMAIL)).status_code == 202
    assert verify(browser, HEADERS, EMAIL, old_code).status_code == 400
    assert recover(client, headers).status_code == 409
    assert status(client, headers, "active").status_code == 200
    assert account_row()["email_verified_at"] is None
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(candidate_enrollments)) == 0
        assert db.scalar(select(candidate_email_tokens.c.revoked_at)) is not None
    # A fresh enrollment respects the existing recipient cooldown.
    with session_factory()() as db:
        from datetime import timedelta
        db.execute(candidate_email_tokens.update().values(created_at=now() - timedelta(minutes=2)))
        db.commit()
    assert register(browser, HEADERS, payload(EMAIL)).status_code == 202
    latest = delivery[-1][3]
    assert latest != old_code
    with TestClient(client.app, base_url=ORIGIN) as other:
        assert verify(other, HEADERS, EMAIL, latest).status_code == 400
    assert verify(browser, HEADERS, EMAIL, latest).status_code == 204


def test_staff_permissions_and_csrf(client, admin, browser, delivery):
    staff_id, headers = admin
    enroll(browser, delivery)
    assert login(browser).status_code == 201
    base = f"{ADMIN_PATH}/{account_id()}"
    for method, path, body in (("PUT", "status", {"status": "suspended"}),
                               ("POST", "revoke-sessions", None), ("POST", "password-recovery", None)):
        assert client.request(method, f"{base}/{path}", headers=HEADERS, json=body).status_code == 403
        assert client.request(method, f"{base}/{path}", headers={**headers, "Origin": "https://other.example"},
                              json=body).status_code == 403
        assert browser.request(method, f"{base}/{path}", headers=HEADERS, json=body).status_code == 401
    assert client.put(f"{base}/status", headers=headers, json={"status": "suspended", "email": EMAIL}).status_code == 422
    with session_factory()() as db:
        db.execute(role_permissions.delete().where(role_permissions.c.permission_id == GRANTS[0]))
        db.commit()
    assert status(client, headers, "suspended").status_code == 403
    assert client.post(f"{base}/revoke-sessions", headers=headers).status_code == 204
    with session_factory()() as db:
        db.execute(module_access_revocations.insert().values(user_id=staff_id, module="ats"))
        db.commit()
    assert client.post(f"{base}/revoke-sessions", headers=headers).status_code == 403
    assert recover(client, headers).status_code == 403
    with session_factory()() as db:
        db.execute(module_access_revocations.delete().where(module_access_revocations.c.user_id == staff_id))
        db.execute(role_permissions.delete().where(role_permissions.c.permission_id == "candidate_accounts.read"))
        db.commit()
    assert recover(client, headers).status_code == 403


def test_recovery_outcome_shared_limit_and_self_revocation(client, admin, browser, delivery, monkeypatch):
    _, headers = admin
    enroll(browser, delivery)
    response = login(browser)
    assert response.status_code == 201
    csrf = {**HEADERS, "X-CSRF-Token": response.json()["data"]["csrfToken"]}
    info = browser.get("/api/candidate/account")
    assert info.headers["cache-control"] == "private, no-store"
    assert set(info.json()["data"]) == {"email", "verification", "verifiedAt", "registeredAt", "lastLoginAt", "preferredLocale"}
    assert browser.get("/api/candidate/account?email=other%40example.com").status_code == 422
    assert browser.post("/api/candidate/account/revoke-sessions", headers=HEADERS).status_code == 403
    assert browser.post("/api/candidate/account/revoke-sessions",
                        headers={**csrf, "Origin": "https://other.example"}).status_code == 403
    assert recover(client, headers).json()["data"] == {"accepted": True, "delivery": "simulated"}
    token = recovery_token(delivery)
    with TestClient(client.app, base_url=ORIGIN) as second:
        assert login(second).status_code == 201
        result = browser.post("/api/candidate/account/revoke-sessions", headers=csrf)
        assert result.status_code == 204 and "Max-Age=0" in result.headers["set-cookie"]
        assert second.get("/api/candidate/session").status_code == 401
    assert browser.get("/api/candidate/account").status_code == 401
    assert confirm_recovery(browser, token).status_code == 204

    def fail(*args):
        raise candidate_email.DeliveryError("smtp_delivery_failed")

    monkeypatch.setattr(candidate_email, "send", fail)
    response = recover(client, headers)
    assert response.status_code == 202
    assert response.json()["data"] == {"accepted": True, "delivery": "failed"}
    public = browser.post("/api/candidate/password-recovery", headers=HEADERS, json={"email": EMAIL})
    assert public.json()["data"] == {"accepted": True}
    assert recover(client, headers).status_code == 429
    with session_factory()() as db:
        event = db.execute(select(audit_logs).where(audit_logs.c.entity_id == account_id(),
                           audit_logs.c.action == "candidate_account.sessions_revoked")).mappings().one()
    assert event["actor_id"] is None and event["details"] == {"initiatedBy": "candidate", "outcome": "revoked"}


@pytest.mark.parametrize("action", ["suspend", "revoke"])
def test_inflight_login_cannot_establish_session_after_security_change(client, admin, browser, delivery, monkeypatch, action):
    _, headers = admin
    enroll(browser, delivery)
    reached, resume = Event(), Event()
    hasher_type = type(candidate_auth.hasher)
    original = hasher_type.verify

    def paused(*args):
        valid = original(*args)
        reached.set()
        assert resume.wait(10)
        return valid

    monkeypatch.setattr(hasher_type, "verify", paused)
    with ThreadPoolExecutor() as executor:
        operation = executor.submit(login, browser)
        try:
            assert reached.wait(10)
            if action == "suspend":
                assert status(client, headers, "suspended").status_code == 200
            else:
                assert client.post(f"{ADMIN_PATH}/{account_id()}/revoke-sessions", headers=headers).status_code == 204
        finally:
            resume.set()
        assert operation.result().status_code == 401


@pytest.mark.parametrize("operation", ["verification", "recovery", "submission"])
def test_suspension_wins_before_protected_boundary(client, admin, browser, delivery, monkeypatch, operation):
    _, headers = admin
    if operation == "verification":
        assert register(browser, HEADERS, payload(EMAIL)).status_code == 202
        code = delivery[-1][3]
    else:
        enroll(browser, delivery)
    if operation == "submission":
        signed_in = login(browser).json()["data"]
        csrf = {**HEADERS, "X-CSRF-Token": signed_in["csrfToken"]}
    reached, resume = Event(), Event()
    original = candidate_auth.advisory

    def paused(db, key, *, shared=False):
        if (operation == "submission" and shared and key == "candidate-auth-global") or (
                operation != "submission" and key == f"candidate-account:{EMAIL}"):
            reached.set()
            assert resume.wait(10)
        return original(db, key, shared=shared)

    monkeypatch.setattr(candidate_auth, "advisory", paused)
    with ThreadPoolExecutor() as executor:
        if operation == "verification":
            pending = executor.submit(verify, browser, HEADERS, EMAIL, code)
        elif operation == "recovery":
            pending = executor.submit(browser.post, "/api/candidate/password-recovery", headers=HEADERS, json={"email": EMAIL})
        else:
            pending = executor.submit(browser.post, "/api/candidate/application-drafts/current/submit", headers=csrf)
        try:
            assert reached.wait(10)
            assert status(client, headers, "suspended").status_code == 200
        finally:
            resume.set()
        assert pending.result().status_code == {"verification": 400, "recovery": 202, "submission": 401}[operation]
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(applications)) == 0
        assert db.scalar(select(func.count()).select_from(candidate_email_tokens).where(
            candidate_email_tokens.c.purpose == "password_recovery",
        )) == 0


def test_security_migration_retains_read_permission(db_settings):
    config = Config("alembic.ini")
    command.downgrade(config, "0021_candidate_accounts_read")
    command.upgrade(config, "head")
    with session_factory()() as db:
        grants = db.execute(select(role_permissions.c.role_id, role_permissions.c.permission_id).where(
            role_permissions.c.permission_id.startswith("candidate_accounts."),
        )).all()
    assert set(grants) == {("super-admin", grant) for grant in (*GRANTS, "candidate_accounts.read")}


def test_staff_recovery_limit_spans_recipients_and_revocation_keeps_enrollment(client, admin, browser, delivery):
    _, headers = admin
    assert register(browser, HEADERS, payload(EMAIL)).status_code == 202
    code = delivery[-1][3]
    assert client.post(f"{ADMIN_PATH}/{account_id()}/revoke-sessions", headers=headers).status_code == 204
    assert verify(browser, HEADERS, EMAIL, code).status_code == 204
    with session_factory()() as db:
        db.execute(candidate_accounts.insert().values(id="other-account", email="other@example.com", password_hash="!",
                                                       email_verified_at=now()))
        db.commit()
    for index in range(12):
        assert recover(client, headers).status_code == (202 if index < 3 else 429)
    response = client.post(f"{ADMIN_PATH}/other-account/password-recovery", headers=headers)
    assert response.status_code == 429 and response.headers["retry-after"] == "900"
