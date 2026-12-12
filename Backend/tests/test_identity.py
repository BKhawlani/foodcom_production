from datetime import timedelta

from fastapi.testclient import TestClient
from sqlalchemy import update

from app.database import now, session_factory
from app.database_schema import sessions
from tests.conftest import ORIGIN


def login(client, email, pw):
    return client.post("/api/dashboard/session", json={"email": email, "password": pw, "remember": True},
                       headers={"Origin": ORIGIN})


def user(client, headers, email="viewer@example.com", roles=("viewer",)):
    payload = {"email": email, "name": "Test User", "password": "test local password 123", "roleIds": list(roles)}
    return client.post("/api/admin/users", json=payload, headers=headers)


def test_identity_csrf_privileges_and_revocation(client, admin):
    from app.main import create_app
    user_id, headers = admin
    assert client.get("/api/dashboard/session").status_code == 200
    assert client.post("/api/admin/users", json={"name": "User", "email": "bad@example.com",
                       "password": "test local password 123"}, headers={"Origin": ORIGIN}).status_code == 403
    target = user(client, headers)
    assert target.status_code == 201
    uid = target.json()["data"]["id"]
    assert client.get("/api/admin/users?q=viewer").json()["data"]["total"] == 1
    assert client.delete(f"/api/admin/users/{user_id}/roles/super-admin", headers=headers).status_code == 409
    assert client.post(f"/api/admin/users/{user_id}/deactivate", headers=headers).status_code == 409
    with TestClient(create_app(), base_url=ORIGIN) as viewer:
        sign_in = login(viewer, "viewer@example.com", "test local password 123")
        assert sign_in.status_code == 201 and "Max-Age" in sign_in.headers["Set-Cookie"]
        assert viewer.get("/api/dashboard/candidates").status_code == 200
        assert viewer.get("/api/admin/users").status_code == 403
        v_headers = {"Origin": ORIGIN, "X-CSRF-Token": sign_in.json()["data"]["csrfToken"]}
        assert viewer.put(f"/api/admin/users/{uid}/roles/super-admin", headers=v_headers).status_code == 403
        assert client.delete(f"/api/admin/users/{uid}/roles/viewer", headers=headers).status_code == 204
        assert viewer.get("/api/dashboard/candidates").status_code == 401
        assert client.get(f"/api/admin/users/{uid}/sessions").json()["data"] == []
        assert login(viewer, "viewer@example.com", "test local password 123").status_code == 201
        assert viewer.get("/api/dashboard/candidates").status_code == 403
        active = client.get(f"/api/admin/users/{uid}/sessions").json()["data"]
        assert len(active) == 1 and "token_hash" not in active[0]
        assert client.delete(f"/api/admin/users/{uid}/sessions/{active[0]['id']}", headers=headers).status_code == 204
        assert viewer.get("/api/dashboard/session").status_code == 401
    assert client.post(f"/api/admin/users/{uid}/deactivate", headers=headers).status_code == 200


def test_reset_tokens_expiry_and_login_limits(client, admin):
    from app.main import create_app
    _, headers = admin
    uid = user(client, headers).json()["data"]["id"]
    secret = client.post(f"/api/admin/users/{uid}/reset-password", headers=headers).json()["data"]["resetToken"]
    with TestClient(create_app(), base_url=ORIGIN) as viewer:
        data = {"token": secret, "password": "new local password 456"}
        assert viewer.post("/api/account/reset-password", json=data, headers={"Origin": ORIGIN}).status_code == 204
        assert viewer.post("/api/account/reset-password", json=data, headers={"Origin": ORIGIN}).status_code == 400
        assert login(viewer, "viewer@example.com", "new local password 456").status_code == 201
        with session_factory()() as db:
            db.execute(update(sessions).where(sessions.c.user_id == uid).values(expires_at=now()-timedelta(seconds=1)))
            db.commit()
        assert viewer.get("/api/dashboard/session").status_code == 401
        assert client.post(f"/api/admin/users/{uid}/deactivate", headers=headers).status_code == 200
        assert login(viewer, "viewer@example.com", "new local password 456").status_code == 401
    for _ in range(4):
        assert login(client, "missing@example.com", "invalid p").status_code == 401
    assert login(client, "missing@example.com", "invalid p").status_code == 429


def test_custom_role_grants_take_effect(client, admin):
    _, headers = admin
    role = client.post("/api/admin/roles", headers=headers,
                       json={"name": "Audit Reader", "permissionIds": ["admin.audit.read"]})
    assert role.status_code == 201
    role_id = role.json()["data"]["id"]
    uid = user(client, headers, "custom@example.com", (role_id,)).json()["data"]["id"]
    changed = client.patch(f"/api/admin/roles/{role_id}", headers=headers,
                           json={"name": "Audit Reader", "permissionIds": []})
    assert changed.status_code == 200
    assert client.get(f"/api/admin/users/{uid}").json()["data"]["permissions"] == []
