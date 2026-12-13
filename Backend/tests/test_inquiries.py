from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.core import Problem
from app.database import session_factory
from app.database_schema import audit_logs, inquiries, inquiry_notes, inquiry_reads, role_permissions, user_roles
from app.modules.inquiries import intake
from tests.conftest import ORIGIN

PUBLIC = "/api/contact/submit"
INBOX = "/api/admin/inquiries"
ORIGIN_HEADER = {"Origin": ORIGIN}


def payload(**extras):
    return {
        "full_name": "  Fixture Sender  ", "company": "Fixture Kitchens", "email": "sender@example.com",
        "phone": "+٩٦٦ (٥٠) ١٢٣-٤٥٦٧", "category": "catering", "message": "Please send the catering details.",
        "language": "ar", "consent": True, "notice_version": "contact-v1", "idempotency_key": str(uuid4()),
        "turnstile_token": f"fixture-{uuid4()}",
        **extras,
    }


@pytest.fixture
def verification(monkeypatch):
    seen = []

    def verify(token, ip, config, hostname, *, action, mode):
        seen.append((token, hostname, action))
        if token == "invalid":
            raise Problem(403, "verification")

    monkeypatch.setattr(intake, "siteverify", verify)
    return seen


def submit(client, body):
    return client.post(PUBLIC, json=body, headers=ORIGIN_HEADER)


def get_data(response):
    assert response.is_success, response.text
    return response.json()["data"]


def new_account(client, headers, name, permissions):
    role = get_data(client.post("/api/admin/roles", headers=headers,
                                json={"name": name, "permissionIds": permissions}))
    login = {"email": f"{name.lower()}@example.com", "password": "synthetic account password"}
    user = get_data(client.post("/api/admin/users", headers=headers,
                                json={**login, "name": name, "roleIds": [role["id"]]}))
    return user["id"], login


def signed_in(client, login):
    other = TestClient(client.app, base_url=ORIGIN)
    result = get_data(other.post("/api/dashboard/session", json={**login, "remember": False}, headers=ORIGIN_HEADER))
    return other, {**ORIGIN_HEADER, "X-CSRF-Token": result["csrfToken"]}


def test_contact_intake_validation_and_durable_replay(client, verification, parallel):
    config = client.get("/api/contact/config")
    assert config.json() == {"siteKey": "local-fixture-site", "noticeVersion": "contact-v1"}
    assert client.get(PUBLIC).status_code == 405
    assert client.get(INBOX).status_code == 401
    assert client.post(PUBLIC, json=payload(), headers={"Origin": "https://outside.invalid"}).status_code == 403
    assert client.post(PUBLIC, content=b"x" * (intake.MAX_BODY + 1), headers={
        **ORIGIN_HEADER, "Content-Type": "application/json",
    }).status_code == 413

    invalid = submit(client, payload(
        full_name=" ", message="Short", status="resolved", assigned_to="staff", email="invalid",
        phone="12345", category="other", consent=1,
    ))
    assert invalid.status_code == 422
    assert set(invalid.json()["fields"]) == {"full_name", "message", "email", "phone", "category", "consent"}
    assert not verification
    assert submit(client, payload(notice_version="obsolete")).status_code == 409
    assert submit(client, payload(turnstile_token="invalid")).status_code == 403

    form = payload()
    first, second = list(parallel.map(lambda _: submit(client, form), range(2)))
    assert sorted((first.status_code, second.status_code)) == [200, 201]
    receipt = first.json()
    assert receipt == second.json() and receipt["reference"].startswith("FC-")
    assert verification[-1] == (form["turnstile_token"], "localhost", "contact_submit")
    assert submit(client, {**form, "turnstile_token": "invalid"}).json() == receipt
    assert submit(client, {**form, "message": "A different message with the same key."}).status_code == 409
    assert submit(client, {**form, "idempotency_key": str(uuid4())}).status_code == 409
    with session_factory()() as db:
        row = db.execute(select(inquiries)).mappings().one()
        assert row["status"] == "new" and row["source"] == "website" and row["assigned_to"] is None
        assert row["phone"] == "+966501234567" and row["full_name"] == "Fixture Sender"
        assert row["language"] == "ar" and row["privacy_notice_version"] == "contact-v1" and row["consent_at"]


def test_contact_rate_limit(client, db_settings, monkeypatch, verification):
    monkeypatch.setattr(db_settings, "contact_limit", 2)
    for _ in range(2):
        assert submit(client, payload(turnstile_token="invalid")).status_code == 403
    blocked = submit(client, payload())
    assert blocked.status_code == 429 and blocked.headers["retry-after"] == "60"
    assert len(verification) == 2


def test_contact_without_consent_and_live_approval_gate(client, db_settings, monkeypatch, verification):
    form = payload()
    del form["consent"], form["notice_version"]
    response = submit(client, form)
    assert response.status_code == 201
    assert submit(client, form).status_code == 200
    assert submit(client, {**form, "consent": True}).status_code == 422
    assert submit(client, {**form, "notice_version": "contact-v1"}).status_code == 422
    with session_factory()() as db:
        inquiry = db.execute(select(inquiries.c.consent_at, inquiries.c.privacy_notice_version)).one()
        assert tuple(inquiry) == (None, None)
    monkeypatch.setattr(db_settings, "contact_mode", "live")
    assert client.get("/api/contact/config").status_code == 503
    assert submit(client, form).status_code == 503
    assert len(verification) == 1


def test_inquiry_workflow_permissions_folders_and_audit(client, admin, verification):
    admin_id, headers = admin
    assert submit(client, payload()).status_code == 201
    assert submit(client, payload(full_name="Second Sender", category="general")).status_code == 201
    reader_id, reader_login = new_account(client, headers, "Reader", ["inquiries.read"])
    _, other_login = new_account(client, headers, "Unrelated", ["ats.jobs.read"])
    reader, reader_headers = signed_in(client, reader_login)
    other, _ = signed_in(client, other_login)
    assert other.get(INBOX).status_code == 403
    assert other.get(f"{INBOX}/unread-count").status_code == 403
    unread = get_data(reader.get(f"{INBOX}/unread-count"))
    assert unread["count"] == 2 and unread["latestReceivedAt"]

    first = get_data(client.get(INBOX, params={"q": "Fixture Kitchens", "category": "catering", "pageSize": 1}))
    assert first["total"] == 1
    entry = first["items"][0]
    url = f"{INBOX}/{entry['id']}"
    assert get_data(client.get(INBOX, params={"q": entry["reference"]}))["total"] == 1
    assert get_data(client.get(INBOX, params={"page": 2, "pageSize": 1, "sort": "sender", "direction": "asc"}))["items"][0]["full_name"] == "Second Sender"
    assert client.get(INBOX, params={"fromDate": "2026-03-01", "toDate": "2026-02-01"}).status_code == 422
    assert client.get(url).json()["data"]["message"] == "Please send the catering details."
    assert client.patch(f"{url}/status", headers=ORIGIN_HEADER, json={"status": "resolved"}).status_code == 403
    assert reader.patch(f"{url}/status", headers=reader_headers, json={"status": "resolved"}).status_code == 403
    assert reader.delete(url, headers=reader_headers).status_code == 403
    assert reader.get(INBOX, params={"folder": "trash"}).status_code == 403

    assignees = get_data(client.get(f"{INBOX}/assignees"))
    assert {employee["id"] for employee in assignees} == {reader_id, admin_id}
    get_data(client.put(f"{url}/assignment", headers=headers, json={"assigned_to": reader_id}))
    assert get_data(client.get(INBOX, params={"assignee": reader_id}))["total"] == 1
    get_data(client.put(f"{url}/read", headers=headers, json={"read": True}))
    assert get_data(client.get(f"{INBOX}/unread-count"))["count"] == 1
    assert get_data(reader.get(f"{INBOX}/unread-count")) == unread
    assert get_data(client.get(INBOX, params={"read": True}))["items"][0]["id"] == entry["id"]
    get_data(reader.put(f"{url}/read", headers=reader_headers, json={"read": True}))
    get_data(reader.put(f"{url}/read", headers=reader_headers, json={"read": False}))
    assert get_data(reader.get(f"{INBOX}/unread-count")) == unread

    get_data(client.patch(f"{url}/status", headers=headers, json={"status": "resolved"}))
    get_data(client.post(f"{url}/notes", headers=headers, json={"content": "Internal fixture note."}))
    assert get_data(client.get(f"{url}/notes"))["items"][0]["content"] == "Internal fixture note."
    history = get_data(reader.get(f"{url}/history", params={"pageSize": 2}))
    assert history["items"][0]["action"] == "inquiries.note_added"
    assert history["items"][0]["actor"] == "Fixture Administrator"
    assert len(history["items"]) == 2 and history["total"] > 2
    assert "details" not in history["items"][0]
    assert get_data(client.get(f"{INBOX}/stats"))["resolved"] == 1
    get_data(client.put(f"{url}/archive", headers=headers))
    assert get_data(client.get(INBOX, params={"folder": "archive"}))["total"] == 1
    assert get_data(client.get(INBOX))["total"] == 1
    assert client.delete(f"{url}/permanent", headers=headers).status_code == 409

    missing = client.post(f"{INBOX}/bulk-delete", headers=headers, json={"ids": [entry["id"], str(uuid4())]})
    assert missing.status_code == 404 and get_data(client.get(url))["deleted_at"] is None
    assert get_data(client.post(f"{INBOX}/bulk-delete", headers=headers, json={"ids": [entry["id"]]})) == {"count": 1}
    assert reader.get(url).status_code == 404 and reader.get(f"{url}/notes").status_code == 404
    assert reader.get(f"{url}/history").status_code == 404
    assert get_data(client.get(f"{INBOX}/stats")) == {"total": 1, "new": 1, "in_progress": 0, "resolved": 0, "closed": 0}
    get_data(client.post(f"{url}/restore", headers=headers))
    assert get_data(client.get(url))["archived_at"] is not None
    get_data(client.delete(f"{url}/archive", headers=headers))
    assert get_data(client.get(INBOX))["total"] == 2
    get_data(client.delete(url, headers=headers))
    get_data(client.delete(f"{url}/permanent", headers=headers))
    assert client.get(url).status_code == 404

    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(inquiry_notes)) == 0
        assert db.scalar(select(func.count()).select_from(inquiry_reads)) == 0
        audit = list(db.execute(select(audit_logs.c.action, audit_logs.c.details)
                                .where(audit_logs.c.entity_id == entry["id"])).mappings())
        assert {log["action"] for log in audit} >= {
            "inquiries.received", "inquiries.viewed", "inquiries.assigned", "inquiries.status_changed",
            "inquiries.note_added", "inquiries.archived", "inquiries.deleted", "inquiries.restored", "inquiries.purged",
        }
        assert all("Internal fixture note." not in str(log["details"]) for log in audit)


def test_legacy_trash_grants_do_not_authorize_non_super_admin(client, admin, verification):
    _, headers = admin
    submit(client, payload())
    inquiry_id = get_data(client.get(INBOX))["items"][0]["id"]
    url = f"{INBOX}/{inquiry_id}"
    assert client.post("/api/admin/roles", headers=headers, json={
        "name": "Detrimental custom role", "permissionIds": ["inquiries.delete"],
    }).status_code == 422
    employee_id, login = new_account(client, headers, "Operator", [
        "inquiries.read", "inquiries.manage", "admin.users.read", "admin.roles.manage",
    ])
    with session_factory()() as db:
        role = db.scalar(select(user_roles.c.role_id).where(user_roles.c.user_id == employee_id))
        db.execute(role_permissions.insert(), [{"role_id": role, "permission_id": permission}
                   for permission in ("inquiries.delete", "inquiries.purge")])
        db.commit()
    operator, operator_headers = signed_in(client, login)
    session = get_data(operator.get("/api/dashboard/session"))
    assert "inquiries.manage" in session["permissions"]
    assert {"inquiries.delete", "inquiries.purge"}.isdisjoint(session["permissions"])
    assert operator.patch(f"{url}/status", headers=operator_headers, json={"status": "in_progress"}).status_code == 200
    for method, path, body in [
        ("GET", f"{INBOX}?folder=trash", None), ("DELETE", url, None),
        ("POST", f"{INBOX}/bulk-delete", {"ids": [inquiry_id]}), ("POST", f"{url}/restore", None),
        ("DELETE", f"{url}/permanent", None),
    ]:
        assert operator.request(method, path, headers=operator_headers, json=body).status_code == 403
    get_data(client.delete(url, headers=headers))
    assert operator.get(url).status_code == 404
    get_data(client.post(f"{url}/restore", headers=headers))
    get_data(client.delete(url, headers=headers))
    get_data(client.delete(f"{url}/permanent", headers=headers))
