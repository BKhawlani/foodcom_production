import pytest
from pydantic import ValidationError

from app.database import session_factory
from app.modules.identity.access import PasswordChange, PasswordReset
from app.modules.identity.admin import UserCreate
from scripts.bootstrap_admin import bootstrap
from tests.conftest import ORIGIN
from tests.test_identity import login, user


@pytest.mark.parametrize(("model", "fields"), [
    (UserCreate, {"name": "QA User", "email": "qa@example.com"}),
    (PasswordChange, {"current": "existing password"}),
    (PasswordReset, {"token": "0" * 64}),
])
def test_password_schema_limits(model, fields):
    schema = model.model_json_schema()["properties"]["password"]
    assert schema["minLength"] == 8
    assert schema["maxLength"] == 256
    for length in (7, 257):
        with pytest.raises(ValidationError):
            model.model_validate({**fields, "password": "x" * length})
    assert model.model_validate({**fields, "password": "x" * 8}).password.get_secret_value() == "x" * 8


def test_eight_character_password_flows(client):
    email = "qa-admin@example.com"
    with session_factory()() as db:
        with pytest.raises(ValueError, match="8 to 256 characters"):
            bootstrap(db, email, "Test123", "QA Admin")
        bootstrap(db, email, "Test1234", "QA Admin")

    def sign_in(address, password):
        response = login(client, address, password)
        assert response.status_code == 201
        return {"Origin": ORIGIN, "X-CSRF-Token": response.json()["data"]["csrfToken"]}

    admin_headers = sign_in(email, "Test1234")
    target_email = "qa-user@example.com"
    payload = {"email": target_email, "name": "QA User", "roleIds": ["viewer"]}
    path = "/api/admin/users"
    assert client.post(path, headers=admin_headers, json={**payload, "password": "Test123"}).status_code == 422
    created = client.post(path, headers=admin_headers, json={**payload, "password": "Test1234"})
    assert created.status_code == 201
    user_id = created.json()["data"]["id"]

    user_headers = sign_in(target_email, "Test1234")
    change = "/api/account/password"
    assert client.post(change, headers=user_headers, json={"current": "Test1234", "password": "Next123"}).status_code == 422
    assert client.post(change, headers=user_headers,
                       json={"current": "Test1234", "password": "Next1234"}).status_code == 204
    sign_in(target_email, "Next1234")

    admin_headers = sign_in(email, "Test1234")
    issued = client.post(f"{path}/{user_id}/reset-password", headers=admin_headers)
    assert issued.status_code == 200
    reset = {"token": issued.json()["data"]["resetToken"]}
    reset_path = "/api/account/reset-password"
    assert client.post(reset_path, headers={"Origin": ORIGIN},
                       json={**reset, "password": "Last123"}).status_code == 422
    assert client.post(reset_path, headers={"Origin": ORIGIN},
                       json={**reset, "password": "Last1234"}).status_code == 204
    sign_in(target_email, "Last1234")


def test_content_requires_builtin_super_admin(client, admin):
    path = "/api/admin/content"
    _, headers = admin
    assert client.get(path).status_code == 204
    created = client.post("/api/admin/roles", headers=headers, json={
        "name": "QA Custom Admin", "permissionIds": ["admin.users.read", "admin.roles.manage"],
    })
    assert created.status_code == 201
    test_roles = ["hr-manager", "recruiter", "interviewer", "viewer", created.json()["data"]["id"]]
    for index, role in enumerate(test_roles):
        assert user(client, headers, f"qa-{index}@example.com", (role,)).status_code == 201
    for index in range(len(test_roles)):
        assert login(client, f"qa-{index}@example.com", "test local password 123").status_code == 201
        assert client.get(path).status_code == 403
    client.cookies.clear()
    assert client.get(path).status_code == 401
