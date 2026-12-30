from datetime import datetime, timedelta, timezone

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import select, text

from app.database import now, session_factory
from app.database_schema import (
    candidate_accounts, candidate_enrollments, candidate_sessions, module_access_revocations, role_permissions,
)
from app.modules.identity import candidate_auth
from tests.conftest import ORIGIN


PATH = "/api/admin/candidate-accounts"
FIELDS = {"id", "email", "verification", "verifiedAt", "status", "registeredAt", "lastLoginAt", "preferredLocale"}


@pytest.fixture
def accounts(db_settings):
    first = datetime(2026, 1, 1, 12, tzinfo=timezone.utc)
    with session_factory()() as db:
        for key, email, active, verified, day, last_login in (
            ("account-a", "alpha@example.com", True, True, 0, first),
            ("account-b", "beta@example.com", True, False, 1, None),
            ("account-c", "charlie@example.com", False, True, 1, first + timedelta(days=1)),
            ("account-d", "delta@example.com", False, False, 2, None),
        ):
            db.execute(candidate_accounts.insert().values(
                id=key, email=email, active=active, email_verified_at=first if verified else None,
                last_login_at=last_login, created_at=first + timedelta(days=day), password_hash="fixture",
                security_version=2, preferred_locale="ar",
            ))
        instant = now()
        for index, (owner, version, expires, revoked) in enumerate((
            ("account-a", 2, instant + timedelta(hours=1), None),
            ("account-a", 2, instant - timedelta(hours=1), None),
            ("account-a", 2, instant + timedelta(hours=1), instant),
            ("account-a", 1, instant + timedelta(hours=1), None),
            ("account-b", 2, instant + timedelta(hours=1), None),
            ("account-c", 2, instant + timedelta(hours=1), None),
        )):
            raw = f"{index:064x}"
            db.execute(candidate_sessions.insert().values(
                id=f"session-{index}", account_id=owner, token_hash=candidate_auth._mac(db_settings, "session:" + raw),
                security_version=version, expires_at=expires, revoked_at=revoked,
                created_at=instant - timedelta(hours=2),
            ))
        db.commit()


def test_list_projects_only_accounts_and_returns_global_stats(client, admin, accounts):
    response = client.get(PATH)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    result = response.json()["data"]
    assert [account["id"] for account in result["items"]] == ["account-d", "account-b", "account-c", "account-a"]
    assert all(set(account) == FIELDS for account in result["items"])
    assert result["total"] == 4
    assert result["globalStats"] == {"total": 4, "verified": 2, "unverified": 2, "active": 2, "suspended": 2}
    pending = result["items"][1]
    assert (pending["verification"], pending["status"], pending["lastLoginAt"]) == ("unverified", "active", None)


def test_filter_search_date_sort_and_pagination(client, admin, accounts):
    response = client.get(PATH, params={
        "q": "BETA@", "verification": "unverified", "status": "active",
        "registeredFrom": "2026-01-02", "registeredTo": "2026-01-02",
    })
    assert response.status_code == 200, response.text
    result = response.json()["data"]
    assert [account["id"] for account in result["items"]] == ["account-b"]
    assert result["total"] == 1 and result["globalStats"]["total"] == 4
    assert client.get(PATH, params={"q": "%"}).json()["data"]["total"] == 0
    for direction, expected in (("asc", ["account-a", "account-c"]), ("desc", ["account-c", "account-a"])):
        query = {"sort": "lastLoginAt", "direction": direction, "pageSize": 2}
        first = client.get(PATH, params=query).json()["data"]
        second = client.get(PATH, params={**query, "page": 2}).json()["data"]
        assert [item["id"] for item in first["items"]] == expected
        assert [item["id"] for item in second["items"]] == ["account-b", "account-d"]
    result = client.get(PATH, params={"sort": "email", "direction": "asc", "pageSize": 1, "page": 3}).json()["data"]
    assert result["items"][0]["id"] == "account-c" and result["total"] == 4


@pytest.mark.parametrize("query", [
    {"unknown": "x"}, {"page": 0}, {"pageSize": 101}, {"sort": "password_hash"},
    {"registeredFrom": "2026-01-03", "registeredTo": "2026-01-01"},
])
def test_invalid_query(client, admin, query):
    assert client.get(PATH, params=query).status_code == 422


def test_detail_counts_only_current_eligible_sessions(client, admin, accounts):
    for key, count in (("account-a", 1), ("account-b", 0), ("account-c", 0)):
        response = client.get(f"{PATH}/{key}")
        assert response.status_code == 200, response.text
        assert response.headers["cache-control"] == "private, no-store"
        result = response.json()["data"]
        assert set(result) == FIELDS | {"validSessions"}
        assert result["validSessions"] == count
    assert client.get(f"{PATH}/missing").status_code == 404
    assert client.get(f"{PATH}/invalid!").status_code == 422


def test_staff_and_recruitment_access_controls(client, admin, accounts):
    staff_id, _ = admin
    with TestClient(client.app, base_url=ORIGIN) as other:
        assert other.get(PATH).status_code == 401
        other.cookies.set("candidate_session", "0" * 64)
        assert other.get("/api/candidate/session").status_code == 200
        assert other.get(PATH).status_code == 401
        assert other.get(f"{PATH}/account-a").status_code == 401
    with session_factory()() as db:
        db.execute(role_permissions.delete().where(role_permissions.c.permission_id == "candidate_accounts.read"))
        db.commit()
    assert client.get(PATH).status_code == 403
    assert client.get(f"{PATH}/account-a").status_code == 403
    with session_factory()() as db:
        db.execute(role_permissions.insert().values(role_id="super-admin", permission_id="candidate_accounts.read"))
        db.execute(module_access_revocations.insert().values(user_id=staff_id, module="ats"))
        db.commit()
    assert client.get(PATH).status_code == 403
    assert client.get(f"{PATH}/account-a").status_code == 403
    session = client.get("/api/dashboard/session").json()["data"]
    assert "candidate_accounts.read" not in session["permissions"]


def test_permission_migration_preserves_enrollment(db_settings):
    config = Config("alembic.ini")
    command.downgrade(config, "0020_candidate_enrollment")
    with session_factory()() as db:
        db.execute(candidate_accounts.insert().values(id="pending", email="pending@example.com", password_hash="!"))
        db.execute(candidate_enrollments.insert().values(
            id="enrollment", account_id="pending", password_hash="fixture", locale="en",
            expires_at=now() + timedelta(hours=1),
        ))
        db.commit()
    command.upgrade(config, "0021_candidate_accounts_read")
    with session_factory()() as db:
        assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0021_candidate_accounts_read"
        assert db.scalar(select(candidate_enrollments.c.account_id)) == "pending"
        assert list(db.scalars(select(role_permissions.c.role_id).where(
            role_permissions.c.permission_id == "candidate_accounts.read"))) == ["super-admin"]


def test_authorized_role_management_can_delegate_account_reading(client, admin, accounts):
    staff_id, headers = admin
    role = client.post("/api/admin/roles", headers=headers, json={
        "name": "Candidate account reader", "permissionIds": ["candidate_accounts.read"],
    })
    assert role.status_code == 201, role.text
    user = client.post("/api/admin/users", headers=headers, json={
        "name": "Candidate Account Reader", "email": "account-reader@example.com",
        "password": "Synthetic account reader 12!", "roleIds": [role.json()["data"]["id"]],
    })
    assert user.status_code == 201, user.text
    reader_id = user.json()["data"]["id"]
    assert reader_id != staff_id
    with TestClient(client.app, base_url=ORIGIN) as reader:
        result = reader.post("/api/dashboard/session", headers={"Origin": ORIGIN}, json={
            "email": "account-reader@example.com", "password": "Synthetic account reader 12!",
            "remember": False,
        })
        assert result.status_code == 201
        assert result.json()["data"]["permissions"] == ["candidate_accounts.read"]
        assert reader.get(PATH).status_code == 200
        assert reader.get(f"{PATH}/account-a").status_code == 200
        with session_factory()() as db:
            db.execute(module_access_revocations.insert().values(user_id=reader_id, module="ats"))
            db.commit()
        assert reader.get(PATH).status_code == 403
