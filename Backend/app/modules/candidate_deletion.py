"""Staff-only, transactional permanent candidate deletion."""
from typing import Annotated, Literal

from fastapi import APIRouter, Path, Request, Response
from sqlalchemy import delete, select, text
from sqlalchemy.dialects.postgresql import insert

from app.core import DB, Problem, audit
from app.database import new_id
from app.database_schema import (
    ai_attempts, ai_jobs, application_documents, application_history,
    application_responses, applications, candidate_accounts, candidate_application_documents,
    candidate_application_drafts, candidate_document_cleanup, candidate_email_tokens,
    candidate_notification_outbox, candidate_sessions, candidates, intake_receipts, interviews,
    resume_extractions, resumes,
)
from app.modules.identity.access import Actor, Body, allow

router = APIRouter(prefix="/api/v1", tags=["Candidate management"])
ID = Annotated[str, Path(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")]


class DeleteCandidate(Body):
    confirm: Literal[True]


def _referenced(db, key: str) -> bool:
    return any(db.scalar(select(table.c.id).where(table.c.storage_key == key).limit(1)) is not None
               for table in (resumes, application_documents, candidate_application_documents))


def _queue_unreferenced_file(db, key: str) -> None:
    if not _referenced(db, key):
        db.execute(insert(candidate_document_cleanup).values(id=new_id(), storage_key=key)
                   .on_conflict_do_nothing(index_elements=[candidate_document_cleanup.c.storage_key]))


@router.delete("/candidates/{candidate_id}", status_code=204)
def permanently_delete_candidate(candidate_id: ID, body: DeleteCandidate, request: Request, actor: Actor, db: DB):
    allow(actor, "ats.candidates.delete")
    candidate = db.execute(select(candidates).where(candidates.c.id == candidate_id).with_for_update()).mappings().first()
    if not candidate:
        raise Problem(404, "NOT_FOUND")

    application_rows = db.execute(select(applications).where(applications.c.candidate_id == candidate_id)
                                  .with_for_update()).mappings().all()
    application_ids = [item["id"] for item in application_rows]
    resume_rows = db.execute(select(resumes).where(resumes.c.candidate_id == candidate_id)
                             .with_for_update()).mappings().all()
    resume_ids = [item["id"] for item in resume_rows]

    directly_linked = list(db.scalars(select(candidate_accounts.c.id).where(
        candidate_accounts.c.candidate_id == candidate_id).with_for_update()))
    response_accounts = list(db.scalars(select(application_responses.c.account_id).where(
        application_responses.c.application_id.in_(application_ids)))) if application_ids else []
    account_ids = sorted(set(directly_linked) | set(response_accounts))
    account_rows = db.execute(select(candidate_accounts).where(candidate_accounts.c.id.in_(account_ids))
                              .with_for_update()).mappings().all() if account_ids else []
    # A response is an explicit relationship, but never delete an account explicitly linked elsewhere.
    deletable_accounts = [item["id"] for item in account_rows
                          if item["candidate_id"] in {None, candidate_id}]

    draft_rows = db.execute(select(candidate_application_drafts).where(
        candidate_application_drafts.c.account_id.in_(deletable_accounts)).with_for_update()).mappings().all() if deletable_accounts else []
    draft_ids = [item["id"] for item in draft_rows]
    file_keys = {item["storage_key"] for item in resume_rows}
    if application_ids:
        file_keys.update(db.scalars(select(application_documents.c.storage_key).where(
            application_documents.c.application_id.in_(application_ids))))
    if draft_ids:
        file_keys.update(db.scalars(select(candidate_application_documents.c.storage_key).where(
            candidate_application_documents.c.draft_id.in_(draft_ids))))

    if application_ids or deletable_accounts:
        db.execute(delete(candidate_notification_outbox).where(
            (candidate_notification_outbox.c.application_id.in_(application_ids) if application_ids else text("false")) |
            (candidate_notification_outbox.c.account_id.in_(deletable_accounts) if deletable_accounts else text("false"))))
    if application_ids:
        db.execute(delete(application_documents).where(application_documents.c.application_id.in_(application_ids)))
        db.execute(delete(application_history).where(application_history.c.application_id.in_(application_ids)))
        db.execute(delete(interviews).where(interviews.c.application_id.in_(application_ids)))
        db.execute(delete(intake_receipts).where(intake_receipts.c.application_id.in_(application_ids)))
        db.execute(text("SELECT set_config('app.candidate_deletion', 'on', true)"))
        db.execute(delete(application_responses).where(application_responses.c.application_id.in_(application_ids)))
        db.execute(delete(applications).where(applications.c.id.in_(application_ids)))

    if resume_ids:
        task_ids = list(db.scalars(select(ai_jobs.c.id).where(ai_jobs.c.resume_id.in_(resume_ids)).with_for_update()))
        db.execute(delete(resume_extractions).where(resume_extractions.c.resume_id.in_(resume_ids)))
        if task_ids:
            db.execute(delete(ai_attempts).where(ai_attempts.c.job_id.in_(task_ids)))
            db.execute(delete(ai_jobs).where(ai_jobs.c.id.in_(task_ids)))
        db.execute(delete(resumes).where(resumes.c.id.in_(resume_ids)))

    if draft_ids:
        db.execute(delete(candidate_application_documents).where(candidate_application_documents.c.draft_id.in_(draft_ids)))
        db.execute(delete(candidate_application_drafts).where(candidate_application_drafts.c.id.in_(draft_ids)))
    if deletable_accounts:
        db.execute(delete(candidate_sessions).where(candidate_sessions.c.account_id.in_(deletable_accounts)))
        db.execute(delete(candidate_email_tokens).where(candidate_email_tokens.c.account_id.in_(deletable_accounts)))
        db.execute(delete(candidate_accounts).where(candidate_accounts.c.id.in_(deletable_accounts)))

    db.execute(delete(candidates).where(candidates.c.id == candidate_id))
    for key in sorted(file_keys):
        _queue_unreferenced_file(db, key)
    audit(db, request, "candidate.permanently_deleted", "candidate", candidate_id, actor["id"],
          applications=len(application_ids), resumes=len(resume_ids), documents=len(file_keys),
          accounts=len(deletable_accounts))
    db.commit()

    # Files are removed only after commit; any failure leaves its durable queue item for retry.
    from app.modules.candidate_applications import drain_document_cleanup
    drain_document_cleanup(db)
    return Response(status_code=204)
