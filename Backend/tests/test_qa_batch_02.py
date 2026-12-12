from types import SimpleNamespace

from fastapi.testclient import TestClient

from app.main import create_app
from app.modules.identity import admin as administration
from tests.conftest import ORIGIN
from tests.test_identity import login, user


def test_role_order_and_personal_role_options(client, admin):
    _, headers = admin
    response = client.post("/api/admin/roles", headers=headers, json={"name": "A custom role", "permissionIds": []})
    assert response.status_code == 201
    custom_id = response.json()["data"]["id"]
    expected = ["super-admin", "hr-manager", "recruiter", "interviewer", "viewer", custom_id]
    assert [row["id"] for row in client.get("/api/admin/role-options").json()["data"]] == expected
    assert [row["id"] for row in client.get("/api/admin/roles").json()["data"]["items"]] == expected
    assert user(client, headers, "qa-viewer@example.com", ("viewer", custom_id)).status_code == 201
    with TestClient(create_app(), base_url=ORIGIN) as viewer:
        assert login(viewer, "qa-viewer@example.com", "test local password 123").status_code == 201
        assert viewer.get("/api/admin/role-options").status_code == 403
        own = viewer.get("/api/admin/role-options?assignedOnly=true")
        assert own.status_code == 200
        assert [row["id"] for row in own.json()["data"]] == ["viewer", custom_id]


def test_test_role_cleanup_preserves_other_roles_and_rejects_active_assignments(client, admin, monkeypatch):
    _, headers = admin

    response = client.post("/api/admin/roles", headers=headers, json={
        "name": "Synthetic Role 1234abcd", "permissionIds": ["ats.jobs.read"],
    })
    assert response.status_code == 201
    role_id = response.json()["data"]["id"]
    user_response = user(client, headers, "viewer-1234abcd@example.com", ("viewer", role_id))
    assert user_response.status_code == 201
    user_id = user_response.json()["data"]["id"]
    cleanup = f"/api/admin/test-roles/{role_id}"

    with monkeypatch.context() as environment:
        environment.setattr(administration, "get_settings", lambda: SimpleNamespace(local=False))
        assert client.delete(cleanup, headers=headers).status_code == 404
    assert client.delete("/api/admin/test-roles/viewer", headers=headers).status_code == 409
    assert client.delete(cleanup, headers=headers).status_code == 409
    assert client.get(f"/api/admin/roles/{role_id}").json()["data"]["permissionIds"] == ["ats.jobs.read"]
    assert client.delete(f"/api/admin/users/{user_id}", headers=headers).status_code == 200
    assert client.delete(cleanup, headers=headers).status_code == 204
    assert client.get(f"/api/admin/roles/{role_id}").status_code == 404
    assert client.get("/api/admin/roles/viewer").status_code == 200
    assert any(row["action"] == "admin.test_role_deleted" and row["entity_id"] == role_id
               for row in client.get("/api/admin/audit-logs").json()["data"]["items"])
