import base64
import json
from copy import deepcopy
from hashlib import sha256
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from app.database import session_factory
from app.database_schema import ai_jobs, applications, candidates, intake_receipts, resumes
from app.modules.files.storage import MAX_PDF, pdf_process
from tests.conftest import ORIGIN


def upload(pdf, key=None):
    _, images = pdf_process(pdf, True)
    return {
        "application": {"full_name": "Synthetic Candidate", "email": "sample@example.test", "phone": "+966500000000",
                        "city": "Riyadh", "nationality": "SA", "country": "SA", "preferred_field": "operations",
                        "job_id": "", "locale": "ar", "idempotency_key": key or str(uuid4()), "consent": True},
        "file_name": "synthetic.pdf", "resume": "data:application/pdf;base64," + base64.b64encode(pdf).decode(),
        "page_images": ["data:image/png;base64," + base64.b64encode(image).decode() for image in images],
    }


def authorize(client, payload):
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    reply = client.post("/api/careers/verify", json={"submission_id": payload["application"]["idempotency_key"],
                        "body_sha256": sha256(body).hexdigest(), "turnstile_token": "fixture"}, headers={"Origin": ORIGIN})
    assert reply.status_code == 200
    return body, {"Origin": ORIGIN, "Content-Type": "application/json", "X-Careers-Permit": reply.json()["permit"]}


def submit(client, payload):
    body, headers = authorize(client, payload)
    return client.post("/api/careers/apply", content=body, headers=headers)


def test_health_openapi_and_private_endpoints(client):
    assert client.get("/").status_code == 200
    assert client.get("/health").json() == {"status": "ok"}
    assert client.get("/health/database").json() == {"status": "ok", "database": "connected"}
    assert client.get("/docs").status_code == 200
    assert "/api/careers/apply" in client.get("/openapi.json").json()["paths"]
    assert client.get("/api/dashboard/resumes/missing/content").status_code == 401
    assert client.get("/api/admin/users").json()["error"]["code"] == "UNAUTHENTICATED"


def test_idempotency_and_concurrent_duplicate(client, pdf, parallel):
    payload = upload(pdf)
    results = list(parallel.map(lambda _: submit(client, payload), range(2)))
    assert all(response.status_code == 200 for response in results)
    receipt = results[0].json()
    assert receipt == {"success": True, "application_id": receipt["application_id"], "status": "RECEIVED"}
    assert all(response.json() == receipt for response in results)
    with session_factory()() as db:
        for table in (applications, candidates, intake_receipts, resumes, ai_jobs):
            assert db.scalar(select(func.count()).select_from(table)) == 1
    changed = deepcopy(payload)
    changed["application"]["preferred_field"] = "other"
    assert submit(client, changed).status_code == 409


def test_invalid_pdf_upload_limits_and_origin(client, pdf):
    payload = upload(pdf)
    bad = deepcopy(payload)
    bad["resume"] = "data:application/pdf;base64," + base64.b64encode(b"%PDF-broken").decode()
    assert submit(client, bad).status_code == 422
    bad["resume"] = "data:application/pdf;base64," + base64.b64encode(b"%PDF-" + b"a" * MAX_PDF).decode()
    assert submit(client, bad).status_code == 413
    assert client.post("/api/careers/apply", json=payload, headers={"Origin": "http://invalid.example"}).status_code == 403
    payload["application"]["consent"] = "true"
    assert submit(client, payload).status_code == 422


def test_transaction_rollback_and_job_open_guard(client, pdf, admin, monkeypatch):
    from app.compatibility import careers
    _, headers = admin
    job = client.post("/api/v1/jobs", json={"title": "Synthetic opening"}, headers=headers).json()["data"]
    payload = upload(pdf)
    payload["application"]["job_id"] = job["id"]
    assert submit(client, payload).status_code == 422
    assert client.post(f"/api/v1/jobs/{job['id']}/activate", headers=headers).status_code == 200
    original = careers.save

    def fail(*_):
        raise OSError()

    monkeypatch.setattr(careers, "save", fail)
    assert submit(client, payload).status_code == 500
    monkeypatch.setattr(careers, "save", original)
    with session_factory()() as db:
        assert db.scalar(select(func.count()).select_from(applications)) == 0
        assert db.scalar(select(func.count()).select_from(intake_receipts)) == 0
    assert submit(client, payload).status_code == 200


def test_dashboard_statistics_detail_and_pdf(client, pdf, admin, db_settings):
    _, headers = admin
    receipt = submit(client, upload(pdf)).json()
    result = client.get("/api/dashboard/candidates?pageSize=10&q=synthetic&field=operations")
    assert result.status_code == 200
    data = result.json()["data"]
    assert data["total"] == 1 and data["items"][0]["phone"] == "+966500000000"
    row = data["items"][0]
    assert row["analysisStatus"] == "pending"
    assert client.get("/api/dashboard/candidates?pageSize=25&page=2").json()["data"]["items"] == []
    candidate, resume = row["id"], row["resumeId"]
    profile = client.get(f"/api/dashboard/candidates/{candidate}?applicationId={receipt['application_id']}").json()
    assert profile["schemaVersion"] == 1
    assert profile["data"]["applications"][0]["resume"]["id"] == resume
    assert profile["data"]["extraction"] is None
    assert len(list(db_settings.storage_root.iterdir())) == 1
    path = f"/api/dashboard/resumes/{resume}/content"
    assert client.get(path).content == pdf
    part = client.get(path, headers={"Range": "bytes=0-4"})
    assert part.status_code == 206 and part.content == b"%PDF-"
    assert part.headers["Content-Range"] == f"bytes 0-4/{len(pdf)}"
    assert client.get(path, headers={"Range": "bytes=9999999-"}).status_code == 416
    assert client.get(path+"?disposition=attachment").headers["content-disposition"].startswith("attachment")
    stats = client.get("/api/dashboard/overview?range=7").json()["data"]
    assert stats["newApplications"] == stats["totalCandidates"] == stats["awaitingResumes"] == 1
    assert len(stats["activity"]) == 7
    assert client.get("/api/dashboard/ai-tasks?status=pending&provider=unassigned").json()["data"]["total"] == 1
    assert client.get("/api/dashboard/integration").json()["data"]["database"] == "connected"
    assert client.delete("/api/dashboard/session", headers=headers).status_code == 204
    assert client.get(path).status_code == 401


def test_db_enforces_application_ownership(client, pdf):
    from sqlalchemy.exc import IntegrityError
    from app.database import new_id
    receipt = submit(client, upload(pdf)).json()
    with session_factory()() as db:
        db.execute(candidates.insert().values(id="other-person", name="Other synthetic person"))
        resume_id = db.scalar(select(applications.c.resume_id).where(applications.c.id == receipt["application_id"]))
        with pytest.raises(IntegrityError):
            db.execute(applications.insert().values(id=new_id(), candidate_id="other-person",
                       resume_id=resume_id, source="TEST", status="NEW"))
