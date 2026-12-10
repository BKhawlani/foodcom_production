from tests.conftest import ORIGIN
from tests.test_intake_dashboard import submit, upload


def test_public_jobs_expose_only_open_public_fields(client, admin):
    _, headers = admin
    created = client.post("/api/v1/jobs", headers=headers, json={"title": "Synthetic vacancy"}).json()["data"]
    path = f"/api/v1/jobs/{created['id']}"
    assert client.get("/api/careers/jobs").json() == {"items": []}
    assert client.post(path + "/activate", headers=headers).status_code == 200
    items = client.get("/api/careers/jobs").json()["items"]
    assert items == [{"id": created["id"], "title": "Synthetic vacancy", "department": None,
                      "location": None, "employmentType": None, "description": None}]
    assert client.post(path + "/close", headers=headers).status_code == 200
    assert client.get("/api/careers/jobs").json() == {"items": []}


def test_current_session_effective_grants_and_application_reads(client, admin, pdf):
    actor, headers = admin
    data = client.get("/api/dashboard/session").json()["data"]
    assert data["userId"] == actor and "admin.roles.manage" in data["permissions"]
    assert "super-admin" in data["roleIds"]
    assert len(client.get("/api/admin/role-options").json()["data"]) == 5
    application = submit(client, upload(pdf)).json()["application_id"]
    detail = client.get(f"/api/v1/applications/{application}").json()["data"]
    assert detail["id"] == application and detail["notes"] is None
    candidate = client.get(f"/api/v1/candidates/{detail['candidate_id']}").json()["data"]
    assert candidate["phone"] == "+966500000000"
    assert client.delete("/api/dashboard/session", headers=headers | {"Origin": ORIGIN}).status_code == 204
    assert client.get(f"/api/v1/applications/{application}").status_code == 401
