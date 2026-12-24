from hashlib import sha256
from datetime import timedelta
from pathlib import Path

from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import DBAPIError
import pytest

from app.database import now, session_factory
from app.config import get_settings
from app.database_schema import (
    ai_attempts, ai_jobs, application_documents, application_forms, application_form_versions,
    application_history, application_responses, applications, audit_logs, candidate_accounts,
    candidate_application_documents, candidate_application_drafts, candidate_email_tokens,
    candidate_notification_outbox, candidate_sessions, candidates, intake_receipts, interviews,
    permissions, resume_extractions, resumes, role_permissions,
)
from app.modules.files import storage

ORIGIN = "http://localhost:8000"


def _candidate(db, candidate_id, name):
    db.execute(candidates.insert().values(id=candidate_id, name=name, email=f"{candidate_id}@example.test"))


def _resume(db, candidate_id, resume_id, key):
    payload = b"synthetic-private-file"
    storage.save(key, payload)
    db.execute(resumes.insert().values(id=resume_id, candidate_id=candidate_id, storage_key=key,
        filename=f"{resume_id}.pdf", mime_type="application/pdf", sha256=sha256(payload).hexdigest(),
        size=len(payload), pages=1))


def test_permanent_candidate_deletion_is_authorized_complete_and_preserves_unrelated_data(client, admin):
    user_id, admin_headers = admin
    target, other = "delete-target", "delete-unrelated"
    account, other_account = "delete-account", "keep-account"
    target_resume, other_resume = "delete-resume", "keep-resume"
    app_id, other_app = "delete-application", "keep-application"
    form_id, version_id = "delete-form", "delete-version"
    keys = {
        "resume": "a" * 64, "target_doc": "b" * 64, "draft_doc": "c" * 64,
        "other_resume": "d" * 64, "shared": "e" * 64,
    }
    with session_factory()() as db:
        _candidate(db, target, "Synthetic Delete Target")
        _candidate(db, other, "Synthetic Unrelated Candidate")
        db.execute(candidate_accounts.insert().values(id=account, email="target@example.test", password_hash="x",
                   candidate_id=target, preferred_locale="en"))
        db.execute(candidate_accounts.insert().values(id=other_account, email="other@example.test", password_hash="x",
                   candidate_id=other, preferred_locale="en"))
        db.execute(candidate_sessions.insert().values(id="delete-session", account_id=account, token_hash="1" * 64,
                   security_version=0, expires_at=now() + timedelta(hours=1)))
        db.execute(candidate_email_tokens.insert().values(id="delete-token", account_id=account, purpose="verification",
                   token_hash="2" * 64, expires_at=now() + timedelta(minutes=10)))
        db.execute(application_forms.insert().values(id=form_id, form_key="candidate_application",
                   draft_configuration={"title": {"en": "Synthetic"}}, updated_by=user_id))
        db.execute(application_form_versions.insert().values(id=version_id, form_id=form_id, version_number=1,
                   configuration={"title": {"en": "Synthetic"}}, published_by=user_id))
        _resume(db, target, target_resume, keys["shared"])
        _resume(db, target, "delete-extra-resume", keys["resume"])
        _resume(db, other, other_resume, keys["other_resume"])
        db.execute(applications.insert().values(id=app_id, candidate_id=target, resume_id=target_resume,
                   source="candidate_portal", status="UNDER_REVIEW"))
        db.execute(applications.insert().values(id=other_app, candidate_id=other, resume_id=other_resume,
                   source="candidate_portal", status="UNDER_REVIEW"))
        db.execute(application_responses.insert().values(id="delete-response", application_id=app_id,
                   account_id=account, form_version_id=version_id, reference="DELETE-TEST-1", answers={"name": "Synthetic"}))
        payload = b"target attachment"
        storage.save(keys["target_doc"], payload)
        db.execute(application_documents.insert().values(id="delete-doc", application_id=app_id, field_id="id_doc",
                   field_key="identity_document", filename="identity.pdf", storage_key=keys["target_doc"],
                   media_type="application/pdf", size=len(payload), sha256=sha256(payload).hexdigest(), uploaded_at=now()))
        # A key shared across tables must survive deletion of the target's resume.
        shared = b"synthetic-private-file"
        db.execute(application_documents.insert().values(id="keep-shared-doc", application_id=other_app,
                   field_id="other", field_key="other_document", filename="other.pdf", storage_key=keys["shared"],
                   media_type="application/pdf", size=len(shared), sha256=sha256(shared).hexdigest(), uploaded_at=now()))
        db.execute(candidate_application_drafts.insert().values(id="delete-draft", account_id=account,
                   form_version_id=version_id, intent_type="general"))
        draft_payload = b"draft attachment"
        storage.save(keys["draft_doc"], draft_payload)
        db.execute(candidate_application_documents.insert().values(id="delete-draft-doc", draft_id="delete-draft",
                   field_id="other", original_filename="draft.png", storage_key=keys["draft_doc"],
                   media_type="image/png", size=len(draft_payload), sha256=sha256(draft_payload).hexdigest()))
        db.execute(ai_jobs.insert().values(id="delete-ai-job", resume_id=target_resume, status="processing"))
        db.execute(ai_attempts.insert().values(id="delete-ai-attempt", job_id="delete-ai-job", number=1, status="processing"))
        db.execute(resume_extractions.insert().values(id="delete-extraction", resume_id=target_resume,
                   job_id="delete-ai-job", provider="gemini", model="synthetic", prompt_version="test",
                   schema_version="test", data={}, warnings=[], requires_review=False))
        db.execute(application_history.insert().values(id="delete-history", application_id=app_id,
                   actor_id=user_id, action="status_changed", old_status="RECEIVED", new_status="UNDER_REVIEW"))
        db.execute(interviews.insert().values(id="delete-interview", application_id=app_id, interviewer_id=user_id,
                   status="requested"))
        db.execute(intake_receipts.insert().values(id="delete-intake", request_hash="3" * 64,
                   application_id=app_id, status="accepted"))
        db.execute(candidate_notification_outbox.insert().values(id="delete-notice", application_id=app_id,
                   account_id=account, event_type="application_submitted", dedupe_key="delete-notice-test",
                   recipient="target@example.test", locale="en"))
        db.commit()

    with session_factory()() as db:
        with pytest.raises(DBAPIError):
            db.execute(delete(application_responses).where(application_responses.c.application_id == app_id))
        db.rollback()

    request_headers = {**admin_headers, "Origin": ORIGIN}
    path = f"/api/v1/candidates/{target}"
    from fastapi.testclient import TestClient
    from app.main import create_app
    with TestClient(create_app(), base_url=ORIGIN) as anonymous:
        assert anonymous.request("DELETE", path, headers={"Origin": ORIGIN}, json={"confirm": True}).status_code == 401
    with session_factory()() as db:
        db.execute(delete(role_permissions).where(role_permissions.c.role_id == "super-admin",
                   role_permissions.c.permission_id == "ats.candidates.delete"))
        db.commit()
    assert client.request("DELETE", path, headers=request_headers, json={"confirm": True}).status_code == 403
    with session_factory()() as db:
        db.execute(insert(permissions).values(id="ats.candidates.delete", description="delete candidate")
                   .on_conflict_do_nothing(index_elements=[permissions.c.id]))
        db.execute(insert(role_permissions).values(role_id="super-admin", permission_id="ats.candidates.delete")
                   .on_conflict_do_nothing(index_elements=[role_permissions.c.role_id, role_permissions.c.permission_id]))
        db.commit()
    result = client.request("DELETE", path, headers=request_headers, json={"confirm": True})
    assert result.status_code == 204, result.text

    with session_factory()() as db:
        assert db.scalar(select(candidates.c.id).where(candidates.c.id == target)) is None
        assert db.scalar(select(candidate_accounts.c.id).where(candidate_accounts.c.id == account)) is None
        assert db.scalar(select(candidate_sessions.c.id).where(candidate_sessions.c.account_id == account)) is None
        assert db.scalar(select(candidate_email_tokens.c.id).where(candidate_email_tokens.c.account_id == account)) is None
        assert db.scalar(select(applications.c.id).where(applications.c.candidate_id == target)) is None
        assert db.scalar(select(application_responses.c.id).where(application_responses.c.account_id == account)) is None
        assert db.scalar(select(application_documents.c.id).where(application_documents.c.application_id == app_id)) is None
        assert db.scalar(select(application_history.c.id).where(application_history.c.application_id == app_id)) is None
        assert db.scalar(select(interviews.c.id).where(interviews.c.application_id == app_id)) is None
        assert db.scalar(select(intake_receipts.c.id).where(intake_receipts.c.application_id == app_id)) is None
        assert db.scalar(select(ai_jobs.c.id).where(ai_jobs.c.resume_id == target_resume)) is None
        assert db.scalar(select(ai_attempts.c.id).where(ai_attempts.c.job_id == "delete-ai-job")) is None
        assert db.scalar(select(resume_extractions.c.id).where(resume_extractions.c.resume_id == target_resume)) is None
        assert db.scalar(select(candidate_application_drafts.c.id).where(candidate_application_drafts.c.account_id == account)) is None
        assert db.scalar(select(candidate_application_documents.c.id).where(candidate_application_documents.c.draft_id == "delete-draft")) is None
        assert db.scalar(select(resumes.c.id).where(resumes.c.id == target_resume)) is None
        assert db.scalar(select(candidates.c.id).where(candidates.c.id == other)) == other
        assert db.scalar(select(candidate_accounts.c.id).where(candidate_accounts.c.id == other_account)) == other_account
        assert db.scalar(select(resumes.c.id).where(resumes.c.id == other_resume)) == other_resume
        assert db.scalar(select(applications.c.id).where(applications.c.id == other_app)) == other_app
        assert db.scalar(select(application_form_versions.c.id).where(application_form_versions.c.id == version_id)) == version_id
        assert db.scalar(select(candidate_notification_outbox.c.id).where(candidate_notification_outbox.c.id == "delete-notice")) is None
        event = db.execute(select(audit_logs.c.action, audit_logs.c.details).where(
            audit_logs.c.action == "candidate.permanently_deleted", audit_logs.c.entity_id == target)).mappings().one()
        assert event["details"]["applications"] == 1
        assert "target@example.test" not in str(event["details"])
    root = Path(get_settings().storage_root)
    assert not (root / keys["resume"]).exists()
    assert not (root / keys["target_doc"]).exists()
    assert not (root / keys["draft_doc"]).exists()
    assert (root / keys["shared"]).exists()
