from copy import deepcopy
from uuid import uuid4

import pytest
from sqlalchemy import select, update

from app.database import session_factory
from app.database_schema import (ai_jobs, application_documents, application_responses, applications, candidate_accounts,
                                 candidate_application_drafts, candidate_notification_outbox, candidates, resume_extractions,
                                 resumes)
from app.compatibility.careers import jobs as jobs_table
from app.modules.identity import candidate_email

ORIGIN = "http://localhost:8000"


def signed_in_candidate(client, monkeypatch, email=None):
    delivered = []
    monkeypatch.setattr(candidate_email, "send", lambda _settings, recipient, kind, locale, value="", _minutes=0:
                        delivered.append((recipient, kind, locale, value)))
    address = email or f"candidate-{uuid4().hex[:12]}@example.com"
    headers = {"Origin": ORIGIN}
    assert client.post("/api/candidate/accounts", headers=headers,
                       json={"email": address, "password": "Candidate Test 123!", "locale": "en"}).status_code == 202
    code = delivered[-1][3]
    assert client.post("/api/candidate/email-verification/confirm", headers=headers,
                       json={"email": address, "code": code}).status_code == 204
    login = client.post("/api/candidate/session", headers=headers,
                        json={"email": address, "password": "Candidate Test 123!"})
    assert login.status_code == 201
    return {"Origin": ORIGIN, "X-CSRF-Token": login.json()["data"]["csrfToken"]}, address


def publish_default_form(client, admin):
    _, headers = admin
    response = client.get("/api/admin/application-form")
    assert response.status_code == 200
    published = client.post("/api/admin/application-form/publish", headers=headers, json={})
    assert published.status_code == 200
    return published.json()["data"]["version"], headers


def test_candidates_list_uses_submitted_experience_from_pinned_form_version(client, admin, monkeypatch, pdf):
    _, admin_headers = admin
    current = client.get("/api/admin/application-form", headers=admin_headers).json()["data"]
    configuration = deepcopy(current["draft"])
    experience_id = "custom_field_e9259978716142109bb68965917bd338"
    old_labels = {"ar": "من سنة إلى أقل من 3 سنوات", "en": "1 year to under 3 years"}
    experience_field = {
        "id": experience_id, "key": "years_of_experience", "type": "select",
        "label": {"ar": "إجمالي سنوات الخبرة المهنية", "en": "Total Years of Professional Experience"},
        "placeholder": {"ar": "", "en": ""}, "helpText": {"ar": "", "en": "", "tr": "تعليمات محفوظة", "id": "Instruksi tersimpan"},
        "required": False, "enabled": True, "order": 99, "validation": {},
        "options": [{"value": "range-1-under-3", "label": old_labels, "enabled": True}],
        "mapping": None, "protected": False,
    }
    configuration["sections"][0]["fields"].append(experience_field)
    saved = client.put("/api/admin/application-form/draft", headers=admin_headers,
                       json={"lockVersion": current["lockVersion"], "configuration": configuration})
    assert saved.status_code == 200, saved.text
    version_one = client.post("/api/admin/application-form/publish", headers=admin_headers, json={}).json()["data"]["version"]

    first_headers, _ = signed_in_candidate(client, monkeypatch, f"experience-present-{uuid4().hex[:8]}@example.com")
    first_draft = client.post("/api/candidate/application-drafts", headers=first_headers,
                              json={"type": "general", "jobId": None}).json()["data"]
    first_fields = {field["key"]: field for section in first_draft["form"]["sections"] for field in section["fields"]}
    assert first_draft["form"]["version"] == version_one
    first_answers = {
        first_fields["full_name"]["id"]: "Synthetic Experience Applicant",
        first_fields["nationality"]["id"]: "YE",
        first_fields["phone"]["id"]: "+967771234567",
        first_fields["country"]["id"]: "YE",
        first_fields["consent"]["id"]: True,
        experience_id: "range-1-under-3",
    }
    saved_draft = client.put("/api/candidate/application-drafts/current", headers=first_headers, json={
        "lockVersion": first_draft["draft"]["lockVersion"], "currentStep": len(first_draft["form"]["sections"]),
        "answers": first_answers,
    })
    assert saved_draft.status_code == 200, saved_draft.text
    primary_resume = first_fields["primary_resume"]
    uploaded = client.post("/api/candidate/application-drafts/current/documents", headers=first_headers,
                           data={"fieldId": primary_resume["id"]},
                           files={"file": ("synthetic-experience-resume.pdf", pdf, "application/pdf")})
    assert uploaded.status_code == 201, uploaded.text

    latest_form = client.get("/api/admin/application-form", headers=admin_headers).json()["data"]
    newer_configuration = deepcopy(latest_form["draft"])
    newer_experience = next(field for section in newer_configuration["sections"] for field in section["fields"]
                            if field["id"] == experience_id)
    newer_experience["options"][0]["label"] = {"ar": "تسمية جديدة", "en": "Updated label"}
    saved = client.put("/api/admin/application-form/draft", headers=admin_headers, json={
        "lockVersion": latest_form["lockVersion"], "configuration": newer_configuration,
    })
    assert saved.status_code == 200, saved.text
    version_two = client.post("/api/admin/application-form/publish", headers=admin_headers, json={}).json()["data"]["version"]
    assert version_two == version_one + 1
    assert client.get("/api/candidate/application-drafts/current", headers=first_headers).json()["data"]["form"]["version"] == version_one

    submitted = client.post("/api/candidate/application-drafts/current/submit", headers=first_headers)
    assert submitted.status_code == 200, submitted.text
    first_application = submitted.json()["data"]["application"]
    assert first_application["status"] == "under_review"

    # A different AI extraction must remain separate from the applicant-submitted answer.
    with session_factory()() as db:
        first_application_id = db.scalar(select(application_responses.c.application_id).where(
            application_responses.c.reference == first_application["reference"]))
        first_candidate_id = db.scalar(select(applications.c.candidate_id).where(
            applications.c.id == first_application_id))
        resume_id = db.scalar(select(applications.c.resume_id).where(applications.c.id == first_application_id))
        job_id = db.scalar(select(ai_jobs.c.id).where(ai_jobs.c.resume_id == resume_id))
        db.execute(resume_extractions.insert().values(
            id=f"synthetic-experience-extraction-{uuid4().hex}", resume_id=resume_id, job_id=job_id,
            provider="gemini", model="synthetic", prompt_version="test-v1", schema_version="1",
            language="en", data={"years_of_experience": 18}, warnings=[], requires_review=False,
        ))
        db.commit()

    second_headers, _ = signed_in_candidate(client, monkeypatch, f"experience-missing-{uuid4().hex[:8]}@example.com")
    second_draft = client.post("/api/candidate/application-drafts", headers=second_headers,
                               json={"type": "general", "jobId": None}).json()["data"]
    second_fields = {field["key"]: field for section in second_draft["form"]["sections"] for field in section["fields"]}
    second_answers = {second_fields["full_name"]["id"]: "Synthetic Missing Experience Applicant",
                      second_fields["nationality"]["id"]: "YE", second_fields["phone"]["id"]: "+967771234568",
                      second_fields["country"]["id"]: "YE", second_fields["consent"]["id"]: True}
    saved_draft = client.put("/api/candidate/application-drafts/current", headers=second_headers, json={
        "lockVersion": second_draft["draft"]["lockVersion"], "currentStep": len(second_draft["form"]["sections"]),
        "answers": second_answers,
    })
    assert saved_draft.status_code == 200, saved_draft.text
    second_resume = second_fields["primary_resume"]
    uploaded = client.post("/api/candidate/application-drafts/current/documents", headers=second_headers,
                           data={"fieldId": second_resume["id"]},
                           files={"file": ("synthetic-missing-experience.pdf", pdf, "application/pdf")})
    assert uploaded.status_code == 201, uploaded.text
    second_submission = client.post("/api/candidate/application-drafts/current/submit", headers=second_headers)
    assert second_submission.status_code == 200, second_submission.text
    with session_factory()() as db:
        second_application_id = db.scalar(select(application_responses.c.application_id).where(
            application_responses.c.reference == second_submission.json()["data"]["application"]["reference"]))
        second_candidate_id = db.scalar(select(applications.c.candidate_id).where(
            applications.c.id == second_application_id))

    response_ar = client.get("/api/dashboard/candidates?page=1&pageSize=25&locale=ar", headers=admin_headers)
    assert response_ar.status_code == 200, response_ar.text
    list_ar = response_ar.json()["data"]
    response_en = client.get("/api/dashboard/candidates?page=1&pageSize=25&locale=en", headers=admin_headers)
    assert response_en.status_code == 200, response_en.text
    list_en = response_en.json()["data"]
    ar_row = next(row for row in list_ar["items"] if row["id"] == first_candidate_id)
    en_row = next(row for row in list_en["items"] if row["id"] == first_candidate_id)
    missing_row = next(row for row in list_ar["items"] if row["id"] == second_candidate_id)
    assert ar_row["yearsOfExperience"] == old_labels["ar"]
    assert en_row["yearsOfExperience"] == old_labels["en"]
    assert missing_row["yearsOfExperience"] is None

    profile = client.get(f"/api/dashboard/candidates/{ar_row['id']}?applicationId={first_application_id}",
                         headers=admin_headers).json()["data"]
    response = profile["applications"][0]["dynamicResponse"]
    assert response["formVersion"] == version_one
    assert response["answers"][experience_id] == "range-1-under-3"
    field = next(field for section in response["configuration"]["sections"] for field in section["fields"]
                 if field["id"] == experience_id)
    option_label = next(option["label"]["ar"] for option in field["options"]
                        if option["value"] == response["answers"][experience_id])
    assert option_label == ar_row["yearsOfExperience"] == old_labels["ar"]
    assert profile["extraction"]["yearsOfExperience"] == 18


def test_draft_pins_published_version_and_optimistically_saves_incomplete_answers(client, admin, monkeypatch):
    version_one, admin_headers = publish_default_form(client, admin)
    headers, email = signed_in_candidate(client, monkeypatch)
    started = client.post("/api/candidate/application-drafts", headers=headers, json={"type": "general", "jobId": None})
    assert started.status_code == 201
    data = started.json()["data"]
    assert data["form"]["version"] == version_one
    assert data["draft"]["answers"] == {}
    assert data["draft"]["intent"] == {"type": "general", "jobId": None}
    full_name = next(field for section in data["form"]["sections"] for field in section["fields"] if field["key"] == "full_name")
    saved = client.put("/api/candidate/application-drafts/current", headers=headers, json={
        "lockVersion": data["draft"]["lockVersion"], "currentStep": 0,
        "answers": {full_name["id"]: "Synthetic Applicant", next(field["id"] for section in data["form"]["sections"]
            for field in section["fields"] if field["key"] == "verified_email"): email},
    })
    assert saved.status_code == 200
    assert email not in saved.json()["data"]["answers"].values()
    assert client.put("/api/candidate/application-drafts/current", headers=headers, json={
        "lockVersion": data["draft"]["lockVersion"], "currentStep": 0, "answers": {},
    }).status_code == 409

    current = client.get("/api/admin/application-form", headers=admin_headers).json()["data"]
    edited = deepcopy(current["draft"])
    edited["title"]["en"] = "New published application form"
    assert client.put("/api/admin/application-form/draft", headers=admin_headers,
                      json={"lockVersion": current["lockVersion"], "configuration": edited}).status_code == 200
    second = client.post("/api/admin/application-form/publish", headers=admin_headers, json={}).json()["data"]["version"]
    assert second == version_one + 1
    assert client.get("/api/candidate/application-drafts/current", headers=headers).json()["data"]["form"]["version"] == version_one

    with session_factory()() as db:
        assert db.scalar(select(candidate_accounts.c.candidate_id).where(candidate_accounts.c.email == email)) is None
        assert db.scalar(select(candidates.c.id).where(candidates.c.email == email)) is None
        assert db.scalar(select(applications.c.id)) is None
        assert db.scalar(select(resumes.c.id)) is None
        assert db.scalar(select(ai_jobs.c.id)) is None


def test_one_draft_per_candidate_ownership_and_confirmed_discard(client, admin, monkeypatch):
    publish_default_form(client, admin)
    first, _ = signed_in_candidate(client, monkeypatch)
    created = client.post("/api/candidate/application-drafts", headers=first, json={"type": "general", "jobId": None})
    assert created.status_code == 201
    from fastapi.testclient import TestClient
    from app.main import create_app
    with TestClient(create_app(), base_url=ORIGIN) as other_client:
        second, _ = signed_in_candidate(other_client, monkeypatch)
        assert other_client.get("/api/candidate/application-drafts/current", headers=second).status_code == 404
    assert client.post("/api/candidate/application-drafts", headers=first,
                       json={"type": "job", "jobId": "unavailable-job"}).status_code == 409
    assert client.request("DELETE", "/api/candidate/application-drafts/current", headers=first,
                          json={"confirm": False}).status_code == 422
    assert client.request("DELETE", "/api/candidate/application-drafts/current", headers=first,
                          json={"confirm": True}).status_code == 200
    assert client.get("/api/candidate/application-drafts/current", headers=first).status_code == 404


def test_answer_validation_rejects_unknown_protected_and_invalid_fields(client, admin, monkeypatch):
    publish_default_form(client, admin)
    headers, email = signed_in_candidate(client, monkeypatch)
    started = client.post("/api/candidate/application-drafts", headers=headers, json={"type": "general", "jobId": None}).json()["data"]
    version = started["draft"]["lockVersion"]
    assert client.put("/api/candidate/application-drafts/current", headers=headers, json={
        "lockVersion": version, "currentStep": 0, "answers": {"not-a-form-field": "answer"},
    }).status_code == 422
    email_field = next(field for section in started["form"]["sections"] for field in section["fields"] if field["key"] == "verified_email")
    assert client.put("/api/candidate/application-drafts/current", headers=headers, json={
        "lockVersion": version, "currentStep": 0, "answers": {email_field["id"]: "attacker@example.test"},
    }).status_code == 422
    with session_factory()() as db:
        assert db.scalar(select(candidate_application_drafts.c.answers).where(
            candidate_application_drafts.c.id == started["draft"]["id"])) == {}


def test_primary_resume_upload_retrieval_replacement_and_removal_are_private(client, admin, monkeypatch, pdf, tmp_path):
    publish_default_form(client, admin)
    headers, _ = signed_in_candidate(client, monkeypatch)
    draft = client.post("/api/candidate/application-drafts", headers=headers,
                        json={"type": "general", "jobId": None}).json()["data"]
    resume_field = next(field for section in draft["form"]["sections"] for field in section["fields"]
                        if field["key"] == "primary_resume")
    first = client.post("/api/candidate/application-drafts/current/documents", headers=headers,
                        data={"fieldId": resume_field["id"]}, files={"file": ("../synthetic-cv.pdf", pdf, "text/plain")})
    assert first.status_code == 201, first.text
    document = first.json()["data"]
    assert document["mediaType"] == "application/pdf" and document["filename"] == "_synthetic-cv.pdf"
    read = client.get("/api/candidate/application-drafts/current/documents/content", params={"documentId": document["id"]})
    assert read.status_code == 200 and read.content == pdf
    assert read.headers["cache-control"] == "private, no-store"
    rejected = client.post("/api/candidate/application-drafts/current/documents", headers=headers,
                           data={"fieldId": resume_field["id"], "replaceDocumentId": document["id"]},
                           files={"file": ("malicious.pdf", b"<script>not a PDF</script>", "application/pdf")})
    assert rejected.status_code == 415
    items = client.get("/api/candidate/application-drafts/current/documents", headers=headers).json()["data"]["items"]
    assert [item["id"] for item in items] == [document["id"]]
    replaced = client.post("/api/candidate/application-drafts/current/documents", headers=headers,
                           data={"fieldId": resume_field["id"], "replaceDocumentId": document["id"]},
                           files={"file": ("replacement.pdf", pdf, "application/pdf")})
    assert replaced.status_code == 201, replaced.text
    assert replaced.json()["data"]["id"] != document["id"]
    assert client.request("DELETE", "/api/candidate/application-drafts/current/documents", headers=headers,
                          json={"documentId": replaced.json()["data"]["id"]}).status_code == 200
    assert client.get("/api/candidate/application-drafts/current/documents", headers=headers).json()["data"]["items"] == []


def test_unavailable_job_keeps_existing_answers(client, admin, monkeypatch):
    publish_default_form(client, admin)
    headers, _ = signed_in_candidate(client, monkeypatch)
    job_id = f"test-job-{uuid4().hex}"
    with session_factory()() as db:
        db.execute(jobs_table.insert().values(id=job_id, title="Synthetic vacancy", status="OPEN"))
        db.commit()
    created = client.post("/api/candidate/application-drafts", headers=headers,
                          json={"type": "job", "jobId": job_id}).json()["data"]
    with session_factory()() as db:
        db.execute(update(jobs_table).where(jobs_table.c.id == job_id).values(status="CLOSED"))
        db.commit()
    current = client.get("/api/candidate/application-drafts/current", headers=headers).json()["data"]
    assert current["vacancyAvailable"] is False
    section = current["form"]["sections"][0]
    field = next(item for item in section["fields"] if item["key"] == "full_name")
    saved = client.put("/api/candidate/application-drafts/current", headers=headers, json={
        "lockVersion": current["draft"]["lockVersion"], "currentStep": 0,
        "answers": {field["id"]: "Keep my draft"},
    })
    assert saved.status_code == 200
    assert client.get("/api/candidate/application-drafts/current", headers=headers).json()["data"]["draft"]["answers"][field["id"]] == "Keep my draft"


@pytest.mark.parametrize("intent_type", ["general", "job"])
def test_submission_persists_once_keeps_documents_and_queues_only_primary_cv(client, admin, monkeypatch, pdf, intent_type):
    _, admin_headers = publish_default_form(client, admin)
    form = client.get("/api/admin/application-form", headers=admin_headers).json()["data"]
    configuration = deepcopy(form["draft"])
    preferred = next(field for section in configuration["sections"] for field in section["fields"]
                     if field.get("mapping") == "application.preferred_field")
    preferred.update(required=True, options=[{"value": "position-finance", "enabled": True,
                                               "label": {"ar": "المالية", "en": "Finance"}}])
    legacy_job = next(field for section in configuration["sections"] for field in section["fields"]
                      if field.get("key") == "job_selection")
    legacy_job["options"].append({"value": "legacy-closed-job", "enabled": True,
                                  "label": {"ar": "وظيفة سابقة", "en": "Historical vacancy"}})
    assert client.put("/api/admin/application-form/draft", headers=admin_headers,
                      json={"lockVersion": form["lockVersion"], "configuration": configuration}).status_code == 200
    assert client.post("/api/admin/application-form/publish", headers=admin_headers, json={}).status_code == 200
    headers, email = signed_in_candidate(client, monkeypatch)
    job_id = None
    if intent_type == "job":
        job_id = f"test-job-{uuid4().hex}"
        with session_factory()() as db:
            db.execute(jobs_table.insert().values(id=job_id, title="Synthetic vacancy", location="Local", status="OPEN"))
            db.commit()
    draft = client.post("/api/candidate/application-drafts", headers=headers,
                        json={"type": intent_type, "jobId": job_id}).json()["data"]
    answers = {}
    by_key = {field["key"]: field for section in draft["form"]["sections"] for field in section["fields"]}
    answers[by_key["full_name"]["id"]] = "Synthetic Candidate"
    answers[by_key["nationality"]["id"]] = "YE"
    answers[by_key["phone"]["id"]] = "+967771234567"
    answers[by_key["country"]["id"]] = "YE"
    answers[by_key["consent"]["id"]] = True
    answers[by_key["preferred_field"]["id"]] = "position-finance"
    if intent_type == "general":
        answers[by_key["job_selection"]["id"]] = "legacy-closed-job"
    rejected = client.post("/api/candidate/application-drafts/current/submit", headers=headers)
    assert rejected.status_code == 422
    assert client.get("/api/candidate/application-drafts/current", headers=headers).status_code == 200

    resume_field = by_key["primary_resume"]
    uploaded = client.post("/api/candidate/application-drafts/current/documents", headers=headers,
                           data={"fieldId": resume_field["id"]},
                           files={"file": ("synthetic-resume.pdf", pdf, "application/pdf")})
    assert uploaded.status_code == 201, uploaded.text
    initial = client.get("/api/candidate/application-drafts/current", headers=headers).json()["data"]
    if intent_type == "job":
        answers[by_key["job_selection"]["id"]] = "different-vacancy"
        conflict = client.put("/api/candidate/application-drafts/current", headers=headers, json={
            "lockVersion": initial["draft"]["lockVersion"], "currentStep": len(initial["form"]["sections"]),
            "answers": answers,
        })
        assert conflict.status_code == 422
        answers.pop(by_key["job_selection"]["id"])
    assert client.put("/api/candidate/application-drafts/current", headers=headers, json={
        "lockVersion": initial["draft"]["lockVersion"], "currentStep": len(initial["form"]["sections"]), "answers": answers,
    }).status_code == 200

    response = client.post("/api/candidate/application-drafts/current/submit", headers=headers)
    assert response.status_code == 200, response.text
    result = response.json()["data"]
    assert result["submitted"] is True and result["alreadySubmitted"] is False
    assert result["application"]["status"] == "under_review"
    assert (result["application"]["vacancy"] or {}).get("id") == job_id
    assert result["application"]["preferredPosition"]["id"] == "position-finance"
    reference = result["application"]["reference"]
    for term in (reference, reference[-6:].lower()):
        matches = client.get(f"/api/dashboard/candidates?page=1&pageSize=10&q={term}", headers=admin_headers).json()["data"]
        assert matches["total"] == 1 and len(matches["items"]) == 1
    filtered = client.get(f"/api/dashboard/candidates?page=1&pageSize=10&applicationStatus=received&q={reference[-6:].lower()}",
                          headers=admin_headers).json()["data"]
    assert filtered["total"] == 1 and filtered["items"][0]["applicationStatus"] == "received"
    assert client.get(f"/api/dashboard/candidates?page=1&pageSize=10&applicationStatus=accepted&q={reference}",
                      headers=admin_headers).json()["data"]["total"] == 0
    assert client.get("/api/candidate/application-drafts/current", headers=headers).status_code == 404
    repeated = client.post("/api/candidate/application-drafts/current/submit", headers=headers)
    assert repeated.status_code == 200 and repeated.json()["data"]["alreadySubmitted"] is True
    assert repeated.json()["data"]["application"]["reference"] == result["application"]["reference"]
    with session_factory()() as db:
        application_id = db.scalar(select(application_responses.c.application_id).where(
            application_responses.c.account_id == db.scalar(select(candidate_accounts.c.id).where(
                candidate_accounts.c.email == email))))
        resume_id = db.scalar(select(applications.c.resume_id).where(applications.c.id == application_id))
        assert len(db.scalars(select(ai_jobs.c.id).where(ai_jobs.c.resume_id == resume_id)).all()) == 1
    assert client.post("/api/candidate/application-drafts", headers=headers,
                       json={"type": "general", "jobId": None}).status_code == 409
    tracking = client.get("/api/candidate/application", headers=headers)
    assert tracking.status_code == 200 and tracking.headers["cache-control"] == "private, no-store"
    assert tracking.json()["data"]["candidate"]["name"] == "Synthetic Candidate"
    with session_factory()() as db:
        account_id = db.scalar(select(candidate_accounts.c.id).where(candidate_accounts.c.email == email))
        response_row = db.execute(select(application_responses.c.application_id).where(
            application_responses.c.account_id == account_id)).first()
        assert response_row
        application_id = response_row[0]
        assert db.scalar(select(applications.c.job_id).where(applications.c.id == application_id)) == job_id
        document_id = db.scalar(select(application_documents.c.id).where(application_documents.c.application_id == application_id))
        assert document_id
        assert db.scalar(select(candidate_application_drafts.c.id).where(candidate_application_drafts.c.account_id == account_id)) is None
        notice_id = db.scalar(select(candidate_notification_outbox.c.id).where(
            candidate_notification_outbox.c.application_id == application_id))
        assert notice_id
        notice = db.execute(select(candidate_notification_outbox.c.payload).where(
            candidate_notification_outbox.c.id == notice_id)).scalar_one()
        assert notice["reference"] == result["application"]["reference"]
        assert notice["preferredPosition"] == "Finance" and notice["status"] == "under_review"
        assert notice.get("vacancy") == ("Synthetic vacancy" if job_id else None)
        assert "statusLabel" not in notice
    staff_document = client.get(
        f"/api/dashboard/applications/{application_id}/documents/{document_id}/content", headers=admin_headers)
    assert staff_document.status_code == 200 and staff_document.content == pdf
    # Interview statuses cannot be exposed before the protected interview record exists.
    assert client.patch(f"/api/v1/applications/{application_id}", headers=admin_headers,
                        json={"status": "INTERVIEW_SCHEDULED"}).status_code == 409
    interview_url = f"/api/v1/applications/{application_id}/interview"
    requested = {"status": "requested", "interviewType": "Online", "timeZone": "Asia/Aden",
                 "location": "Online", "meetingLink": "https://meet.example.test/foodcom",
                 "instructions": "Join five minutes early."}
    assert client.put(interview_url, headers=admin_headers, json=requested).status_code == 200
    assert client.put(interview_url, headers=admin_headers, json=requested).status_code == 200
    tracked = client.get("/api/candidate/application", headers=headers).json()["data"]
    assert tracked["status"] == "interview_requested" and tracked["interview"]["status"] == "requested"
    scheduled = {**requested, "status": "scheduled", "scheduledAt": "2026-12-25T09:00:00+03:00"}
    scheduled_response = client.put(interview_url, headers=admin_headers, json=scheduled)
    assert scheduled_response.status_code == 200, scheduled_response.text
    tracked = client.get("/api/candidate/application", headers=headers).json()["data"]
    assert tracked["status"] == "interview_scheduled" and tracked["interview"]["location"] == "Online"
    assert client.put(interview_url, headers=admin_headers,
                      json={**scheduled, "status": "cancelled"}).status_code == 200
    tracked = client.get("/api/candidate/application", headers=headers).json()["data"]
    assert tracked["status"] == "under_review" and tracked["interview"]["status"] == "cancelled"
    with session_factory()() as db:
        events = db.scalars(select(candidate_notification_outbox.c.event_type).where(
            candidate_notification_outbox.c.application_id == application_id)).all()
        assert events.count("application_submitted") == 1
        assert events.count("interview_requested") == 1
        assert events.count("interview_scheduled") == 1
        assert events.count("interview_cancelled") == 1

    workflow_url = f"/api/v1/applications/{application_id}/workflow"
    with session_factory()() as db:
        baseline_events = db.scalars(select(candidate_notification_outbox.c.event_type).where(
            candidate_notification_outbox.c.application_id == application_id)).all()
    incomplete = client.put(workflow_url, headers=admin_headers, json={
        "status": "INTERVIEW_SCHEDULED", "notes": None,
        "interview": {"status": "scheduled", "interviewType": "online", "timeZone": "Asia/Riyadh"},
    })
    assert incomplete.status_code == 422
    with session_factory()() as db:
        assert db.scalars(select(candidate_notification_outbox.c.event_type).where(
            candidate_notification_outbox.c.application_id == application_id)).all() == baseline_events

    workflow_schedule = {"status": "INTERVIEW_SCHEDULED", "notes": None, "interview": {
        "status": "scheduled", "interviewType": "online", "scheduledAt": "2026-12-26T09:00:00+03:00",
        "timeZone": "Asia/Riyadh", "meetingLink": "https://meet.example.test/foodcom",
        "instructions": "Join five minutes early.",
    }}
    assert client.put(workflow_url, headers=admin_headers, json=workflow_schedule).status_code == 200
    tracking = client.get("/api/candidate/application", headers=headers).json()["data"]
    assert tracking["status"] == "interview_scheduled"
    assert tracking["interview"]["timeZone"] == "Asia/Riyadh"
    assert tracking["interview"]["meetingLink"] == "https://meet.example.test/foodcom"
    with session_factory()() as db:
        events = db.scalars(select(candidate_notification_outbox.c.event_type).where(
            candidate_notification_outbox.c.application_id == application_id)).all()
        assert events.count("interview_scheduled") == baseline_events.count("interview_scheduled") + 1
        after_schedule = list(events)
    assert client.put(workflow_url, headers=admin_headers, json=workflow_schedule).status_code == 200
    assert client.put(workflow_url, headers=admin_headers, json={
        "status": "INTERVIEW_SCHEDULED", "notes": "Private staff-only note.",
    }).status_code == 200
    with session_factory()() as db:
        events = db.scalars(select(candidate_notification_outbox.c.event_type).where(
            candidate_notification_outbox.c.application_id == application_id)).all()
        assert events == after_schedule
    from app.config import get_settings
    from app.workers.candidate_notification_worker import process_one
    sent = []
    assert process_one(session_factory(), get_settings(),
                       lambda _settings, recipient, locale, event, payload, url:
                       sent.append((recipient, locale, event, payload["reference"], url)))
    assert sent and sent[0][0] == email and sent[0][2] == "application_submitted"
    with session_factory()() as db:
        assert db.scalar(select(candidate_notification_outbox.c.status).where(
            candidate_notification_outbox.c.id == notice_id)) == "sent"
