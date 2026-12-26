"""Final submission and candidate-owned tracking for dynamic ATS applications."""
from __future__ import annotations

import hashlib
import json
import re
from secrets import token_hex

from fastapi import APIRouter, Path, Response
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert

from app.config import get_settings
from app.compatibility.careers import jobs
from app.core import DB, Problem, advisory, envelope, one, rows
from app.database import new_id, now
from app.database_schema import (
    application_documents, application_form_versions, application_responses, applications,
    application_history,
    candidate_accounts, candidate_application_documents, candidate_application_drafts,
    candidate_document_cleanup, candidate_notification_outbox, candidates, interviews, resumes,
)
from app.modules.application_field_ids import JOB_SELECTION_FIELD_ID, PREFERRED_FIELD_MAPPING
from app.modules.candidate_applications import _draft, _field_map, _normalize_answers, _public_form
from app.modules.files import storage
from app.modules.identity.candidate_auth import Candidate
from app.modules.resume_ai.control import enqueue_intake

router = APIRouter(tags=["Candidate Recruitment"])
PUBLIC_STATUS = {
    "NEW": "under_review", "RECEIVED": "under_review", "UNDER_REVIEW": "under_review",
    "INTERVIEW_REQUESTED": "interview_requested", "INTERVIEW_SCHEDULED": "interview_scheduled",
    "ACCEPTED": "accepted", "NOT_SELECTED": "not_selected", "CLOSED": "under_review",
}


def _queue_notification(db, account, application_id: str, event_type: str, dedupe_key: str, payload=None):
    locale = account.get("preferred_locale")
    locale = locale if locale in {"ar", "en"} else "en"
    db.execute(insert(candidate_notification_outbox).values(
        id=new_id(), application_id=application_id, account_id=account["id"], event_type=event_type,
        dedupe_key=dedupe_key, recipient=account["email"], locale=locale, payload=payload or {},
        status="queued", attempts=0, next_attempt_at=now(),
    ).on_conflict_do_nothing(index_elements=[candidate_notification_outbox.c.dedupe_key]))


def queue_application_notification(db, application_id: str, event_type: str, dedupe_key: str,
                                   extra: dict | None = None):
    context = one(db, select(application_responses.c.reference, application_responses.c.answers,
                             candidate_accounts, candidates.c.name, applications.c.preferred_field,
                             applications.c.status, applications.c.submitted_identity,
                             application_form_versions.c.configuration, jobs.c.title.label("vacancy_title"))
                  .join(candidate_accounts, candidate_accounts.c.id == application_responses.c.account_id)
                  .join(applications, applications.c.id == application_responses.c.application_id)
                  .outerjoin(jobs, jobs.c.id == applications.c.job_id)
                  .join(candidates, candidates.c.id == applications.c.candidate_id)
                  .join(application_form_versions, application_form_versions.c.id == application_responses.c.form_version_id)
                  .where(application_responses.c.application_id == application_id))
    if not context:
        return False
    locale = context["preferred_locale"] if context["preferred_locale"] in {"ar", "en"} else "en"
    preferred_position = None
    position = context["preferred_field"]
    for field_id, field in _field_map(context["configuration"]).items():
        if field.get("mapping") == PREFERRED_FIELD_MAPPING:
            option = next((item for item in field.get("options", []) if item.get("value") == position), None)
            if option:
                labels = option.get("label", {})
                label = labels.get(locale) or labels.get("en")
                preferred_position = label if isinstance(label, str) and label.strip() else None
            break
    status_labels = {
        "under_review": "قيد المراجعة" if locale == "ar" else "Under Review",
        "interview_requested": "طُلبت مقابلة" if locale == "ar" else "Interview Requested",
        "interview_scheduled": "تم تحديد موعد المقابلة" if locale == "ar" else "Interview Scheduled",
        "accepted": "تم قبول الطلب" if locale == "ar" else "Accepted",
        "not_selected": "لم يتم اختيار الطلب" if locale == "ar" else "Not Selected",
    }
    status_key = PUBLIC_STATUS.get(context["status"], "under_review")
    interview_details = {key: value for key, value in (extra or {}).items()
                         if key in {"scheduledAt", "timeZone", "interviewType", "location", "meetingLink", "instructions"}}
    payload = {**interview_details, "name": context["submitted_identity"].get("name") or context["name"],
               "reference": context["reference"], "preferredPosition": preferred_position,
               "vacancy": context["vacancy_title"], "status": status_key}
    _queue_notification(db, context, application_id, event_type, dedupe_key, payload)
    return True


def _application_result(db, response: dict) -> dict:
    item = one(db, select(application_responses, applications.c.candidate_id, applications.c.job_id,
                         applications.c.preferred_field, applications.c.status, applications.c.updated_at,
                         applications.c.submitted_identity,
                         candidates.c.name, candidates.c.email, candidates.c.phone, candidates.c.country,
                         candidates.c.nationality, candidates.c.city, application_form_versions.c.version_number,
                         application_form_versions.c.configuration)
                 .join(applications, applications.c.id == application_responses.c.application_id)
                 .join(candidates, candidates.c.id == applications.c.candidate_id)
                 .join(application_form_versions, application_form_versions.c.id == application_responses.c.form_version_id)
                 .where(application_responses.c.id == response["id"]))
    if not item:
        raise Problem(404, "APPLICATION_NOT_FOUND")
    vacancy = None
    if item["job_id"]:
        vacancy = one(db, select(jobs.c.id, jobs.c.title, jobs.c.location).where(jobs.c.id == item["job_id"]))
    config, answers = item["configuration"], item["answers"]
    field_map = _field_map(config)
    preferred = None
    for field_id, field in field_map.items():
        if field.get("mapping") == PREFERRED_FIELD_MAPPING:
            selected = answers.get(field_id)
            option = next((option for option in field.get("options", []) if option.get("value") == selected), None)
            if option:
                preferred = {"id": selected, "label": option.get("label", {})}
            break
    form = _public_form(item["version_number"], config)
    submitted_fields = []
    for section in form["sections"]:
        fields = []
        for field in section["fields"]:
            value = answers.get(field["id"])
            if field["key"] == "verified_email":
                value = item["email"]
            files = rows(db, select(application_documents.c.id, application_documents.c.field_id,
                                    application_documents.c.filename, application_documents.c.media_type,
                                    application_documents.c.size, application_documents.c.uploaded_at)
                         .where(application_documents.c.application_id == item["application_id"],
                                application_documents.c.field_id == field["id"])
                         .order_by(application_documents.c.uploaded_at, application_documents.c.id))
            fields.append({"id": field["id"], "key": field["key"], "type": field["type"],
                           "label": field["label"], "options": field["options"], "value": value,
                           "documents": [{"id": doc["id"], "fieldId": doc["field_id"],
                                          "filename": doc["filename"], "mediaType": doc["media_type"],
                                          "size": doc["size"], "uploadedAt": doc["uploaded_at"],
                                          "downloadUrl": f"/api/candidate/application/documents/{doc['id']}"}
                                         for doc in files]})
        submitted_fields.append({"id": section["id"], "title": section["title"], "fields": fields})
    interview = one(db, select(interviews).where(
        interviews.c.application_id == item["application_id"],
        interviews.c.status.in_(["requested", "scheduled", "cancelled"]),
    ).order_by(interviews.c.updated_at.desc(), interviews.c.id.desc()).limit(1))
    interview_data = None
    if interview:
        interview_data = {"status": interview["status"], "scheduledAt": interview["scheduled_at"],
                          "timeZone": interview["timezone"], "type": interview["interview_type"],
                          "location": interview["location"], "meetingLink": interview["meeting_link"],
                          "instructions": interview["instructions"]}
    updates = [{"status": "under_review", "createdAt": response["submitted_at"]}]
    last_visible_status = "under_review"
    for change in rows(db, select(application_history.c.created_at, application_history.c.new_status).where(
            application_history.c.application_id == item["application_id"],
            application_history.c.action == "status_changed",
    ).order_by(application_history.c.created_at, application_history.c.id)):
        visible_status = PUBLIC_STATUS.get(change["new_status"], "under_review")
        if visible_status != last_visible_status:
            updates.append({"status": visible_status, "createdAt": change["created_at"]})
            last_visible_status = visible_status
    status_update = one(db, select(application_history.c.created_at).where(
        application_history.c.application_id == item["application_id"],
        application_history.c.action == "status_changed",
    ).order_by(application_history.c.created_at.desc(), application_history.c.id.desc()).limit(1))
    public_updates = [response["submitted_at"]]
    if status_update:
        public_updates.append(status_update["created_at"])
    if interview:
        public_updates.append(interview["updated_at"])
    return {
        "reference": item["reference"],
        "submittedAt": item["submitted_at"], "status": PUBLIC_STATUS.get(item["status"], "under_review"),
        "lastStatusUpdate": max(public_updates), "formVersion": item["version_number"],
        "candidate": {"name": item["submitted_identity"].get("name") or item["name"]},
        "preferredPosition": preferred, "vacancy": vacancy, "sections": submitted_fields,
        "interview": interview_data, "updates": updates,
    }


def _required_errors(form: dict, answers: dict, docs: list[dict], intent_type: str) -> list[dict]:
    errors = []
    for section in form.get("sections", []):
        if not section.get("enabled"):
            continue
        for field in section.get("fields", []):
            if not field.get("enabled"):
                continue
            field_id, key = field["id"], field["key"]
            value = answers.get(field_id)
            if field["type"] == "file":
                field_docs = [item for item in docs if item["field_id"] == field_id]
                minimum = int(field.get("validation", {}).get("minFiles", 0))
                if field.get("required"):
                    minimum = max(1, minimum)
                if len(field_docs) < minimum:
                    errors.append({"fieldId": field_id, "code": "REQUIRED_DOCUMENT"})
                continue
            if key == "verified_email":
                continue
            # A specific vacancy comes from the immutable application intent; a general
            # application may omit a vacancy entirely. The legacy field is validated
            # separately and never replaces a specific intent.
            if key == JOB_SELECTION_FIELD_ID:
                continue
            missing = value is None or value == "" or value == [] or (field["type"] == "checkbox" and value is not True)
            if field.get("required") and missing:
                errors.append({"fieldId": field_id, "code": "REQUIRED"})
    return errors


def _verify_files(docs: list[dict], fields: dict[str, dict]):
    counts: dict[str, int] = {}
    primary_pdf = None
    for document in docs:
        field = fields.get(document["field_id"])
        if not field or field.get("type") != "file":
            raise Problem(422, "APPLICATION_DOCUMENT_CONFIGURATION_CHANGED")
        rules = field.get("validation", {})
        allowed = rules.get("allowedTypes", [])
        maximum = min(int(rules.get("maxBytes", 10 * 1024 * 1024)), 10 * 1024 * 1024)
        counts[document["field_id"]] = counts.get(document["field_id"], 0) + 1
        if document["media_type"] not in allowed or document["size"] > maximum:
            raise Problem(422, "APPLICATION_DOCUMENT_INVALID")
        try:
            with storage.open_object(document["storage_key"], document["size"]) as stream:
                data = stream.read(maximum + 1)
        except Exception as error:
            raise Problem(422, "APPLICATION_DOCUMENT_UNAVAILABLE") from error
        if len(data) != document["size"] or hashlib.sha256(data).hexdigest() != document["sha256"]:
            raise Problem(422, "APPLICATION_DOCUMENT_INTEGRITY_FAILED")
        if field.get("key") == "primary_resume":
            if document["media_type"] != "application/pdf":
                raise Problem(422, "PRIMARY_RESUME_MUST_BE_PDF")
            storage.pdf_process(data, render=False)
            primary_pdf = document
    for field_id, count in counts.items():
        if count > min(int(fields[field_id].get("validation", {}).get("maxFiles", 1)), 5):
            raise Problem(422, "APPLICATION_DOCUMENT_COUNT_INVALID")
    if not primary_pdf:
        raise Problem(422, "PRIMARY_RESUME_REQUIRED")
    return primary_pdf


@router.post("/api/candidate/application-drafts/current/submit")
def submit_application(db: DB, account: Candidate):
    advisory(db, "candidate-application-draft:" + account["id"])
    locked_account = one(db, select(candidate_accounts).where(candidate_accounts.c.id == account["id"]).with_for_update())
    if not locked_account or not locked_account["email_verified_at"] or not locked_account["active"]:
        raise Problem(403, "VERIFIED_ACCOUNT_REQUIRED")
    existing = one(db, select(application_responses).where(application_responses.c.account_id == account["id"]))
    if existing:
        result = _application_result(db, existing)
        db.commit()
        return envelope({"submitted": True, "alreadySubmitted": True, "application": result})
    draft = _draft(db, account["id"], lock=True)
    if not draft:
        raise Problem(404, "DRAFT_NOT_FOUND")
    vacancy = None
    if draft["intent_type"] == "job":
        from app.compatibility.careers import jobs
        vacancy = one(db, select(jobs.c.id).where(
            jobs.c.id == draft["job_id"], jobs.c.status == "OPEN", jobs.c.deleted_at.is_(None)))
        if not vacancy:
            raise Problem(409, "VACANCY_UNAVAILABLE")
    fields = _field_map(draft["configuration"])
    answers = _normalize_answers(draft["answers"], draft["configuration"], draft["intent_type"],
                                 draft["job_id"], locked_account["email"], db)
    docs = rows(db, select(candidate_application_documents).where(
        candidate_application_documents.c.draft_id == draft["id"]).order_by(
        candidate_application_documents.c.uploaded_at, candidate_application_documents.c.id))
    errors = _required_errors(draft["configuration"], answers, docs, draft["intent_type"])
    if errors:
        raise Problem(422, "APPLICATION_VALIDATION_FAILED", details={"fields": errors})
    primary = _verify_files(docs, fields)
    canonical = {"name": None, "email": locked_account["email"], "phone": None, "country": None,
                 "nationality": None, "city": None}
    preferred_field = None
    selected_job_id = draft["job_id"]
    consent_at = None
    for field_id, field in fields.items():
        value = answers.get(field_id)
        if field.get("key") == "verified_email":
            value = locked_account["email"]
            answers[field_id] = value
        mapping = field.get("mapping")
        if mapping and mapping.startswith("candidate."):
            canonical[mapping.split(".", 1)[1]] = value
        elif mapping == PREFERRED_FIELD_MAPPING and isinstance(value, str) and value:
            preferred_field = value
        elif mapping == "application.consent" and value is True:
            consent_at = now()
    if not canonical["name"] or not consent_at:
        missing = [{"fieldId": field["id"], "code": "REQUIRED"} for field in fields.values()
                   if (field.get("key") == "full_name" and not canonical["name"]) or
                      (field.get("key") == "consent" and not consent_at)]
        raise Problem(422, "APPLICATION_VALIDATION_FAILED", details={"fields": missing})
    if selected_job_id:
        from app.compatibility.careers import jobs
        if not one(db, select(jobs.c.id).where(jobs.c.id == selected_job_id,
                                               jobs.c.status == "OPEN", jobs.c.deleted_at.is_(None))):
            raise Problem(409, "VACANCY_UNAVAILABLE")
    existing_candidate = locked_account.get("candidate_id")
    if existing_candidate:
        candidate = one(db, select(candidates).where(candidates.c.id == existing_candidate).with_for_update())
        if not candidate:
            raise Problem(409, "CANDIDATE_LINK_UNAVAILABLE")
        db.execute(update(candidates).where(candidates.c.id == existing_candidate).values(
            name=canonical["name"], email=canonical["email"], phone=canonical["phone"],
            country=canonical["country"], nationality=canonical["nationality"], city=canonical["city"], updated_at=now()))
        candidate_id = existing_candidate
    else:
        candidate_id = new_id()
        db.execute(candidates.insert().values(id=candidate_id, **canonical))
    resume_id = new_id()
    pages, _ = storage.pdf_process(storage.verified_pdf(primary), render=False)
    db.execute(resumes.insert().values(
        id=resume_id, candidate_id=candidate_id, storage_key=primary["storage_key"], filename=primary["original_filename"],
        mime_type="application/pdf", sha256=primary["sha256"], size=primary["size"], pages=pages,
        storage_state="ready", uploaded_at=primary["uploaded_at"],
    ))
    application_id = new_id()
    instant = now()
    db.execute(applications.insert().values(
        id=application_id, candidate_id=candidate_id, job_id=selected_job_id, resume_id=resume_id,
        submitted_identity=canonical, preferred_field=preferred_field, locale=locked_account["preferred_locale"],
        source="candidate_portal", status="NEW", consent_at=consent_at,
        privacy_notice_version=f"application-form-{draft['version_number']}", submitted_at=instant, updated_at=instant,
    ))
    reference = f"FC-{instant.year}-{token_hex(6).upper()}"
    response_id = new_id()
    db.execute(application_responses.insert().values(
        id=response_id, application_id=application_id, account_id=account["id"],
        form_version_id=draft["form_version_id"], reference=reference, answers=answers, submitted_at=instant,
    ))
    for document in docs:
        db.execute(application_documents.insert().values(
            id=new_id(), application_id=application_id, field_id=document["field_id"],
            field_key=fields[document["field_id"]]["key"], filename=document["original_filename"],
            storage_key=document["storage_key"], media_type=document["media_type"], size=document["size"],
            sha256=document["sha256"], uploaded_at=document["uploaded_at"],
        ))
    db.execute(delete(candidate_document_cleanup).where(
        candidate_document_cleanup.c.storage_key.in_([document["storage_key"] for document in docs])))
    db.execute(update(candidate_accounts).where(candidate_accounts.c.id == account["id"]).values(candidate_id=candidate_id))
    db.execute(delete(candidate_application_drafts).where(
        candidate_application_drafts.c.id == draft["id"], candidate_application_drafts.c.account_id == account["id"]))
    enqueue_intake(db, get_settings(), resume_id, instant)
    db.execute(insert(application_history).values(
        id=new_id(), application_id=application_id, action="application_submitted", old_status=None, new_status="NEW"))
    response = one(db, select(application_responses).where(application_responses.c.id == response_id))
    result = _application_result(db, response)
    preferred_label = ""
    if result.get("preferredPosition"):
        preferred_label = result["preferredPosition"]["label"].get(
            locked_account["preferred_locale"] if locked_account["preferred_locale"] in {"ar", "en"} else "en", "")
    queue_application_notification(db, application_id, "application_submitted",
                                   f"application-submitted:{application_id}",
                                   {"name": result["candidate"]["name"], "reference": reference,
                                    "position": preferred_label or (result["vacancy"] or {}).get("title", ""),
                                    "statusLabel": "قيد المراجعة" if locked_account["preferred_locale"] == "ar" else "Under Review"})
    db.commit()
    return envelope({"submitted": True, "alreadySubmitted": False, "application": result})


@router.get("/api/candidate/application")
def candidate_application(db: DB, account: Candidate):
    response = one(db, select(application_responses).where(application_responses.c.account_id == account["id"]))
    if not response:
        raise Problem(404, "APPLICATION_NOT_FOUND")
    return Response(content=json.dumps(envelope(_application_result(db, response)), default=str),
                    media_type="application/json", headers={"Cache-Control": "private, no-store"})


@router.get("/api/candidate/application/documents/{document_id}")
def candidate_application_document(document_id: str, db: DB, account: Candidate):
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}", document_id):
        raise Problem(404, "DOCUMENT_NOT_FOUND")
    response = one(db, select(application_responses.c.application_id).where(application_responses.c.account_id == account["id"]))
    document = one(db, select(application_documents).where(
        application_documents.c.id == document_id,
        application_documents.c.application_id == (response["application_id"] if response else "")))
    if not document:
        raise Problem(404, "DOCUMENT_NOT_FOUND")
    with storage.open_object(document["storage_key"], document["size"]) as stream:
        data = stream.read(10 * 1024 * 1024 + 1)
    if len(data) != document["size"] or hashlib.sha256(data).hexdigest() != document["sha256"]:
        raise Problem(404, "DOCUMENT_NOT_FOUND")
    safe = re.sub(r"[^A-Za-z0-9._-]", "_", document["filename"]) or "document"
    return Response(data, media_type=document["media_type"], headers={
        "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox",
        "Content-Disposition": f'attachment; filename="{safe}"', "Cache-Control": "private, no-store",
    })
