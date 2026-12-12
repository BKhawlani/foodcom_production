from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Path, Request
from pydantic import EmailStr, Field
from sqlalchemy import select, update

from app.config import get_settings
from app.core import DB, ID_PATTERN, Problem, audit, envelope, require_record, rows
from app.database import new_id, now
from app.database_schema import ai_jobs, application_history, applications, candidates, jobs, resume_extractions, resumes
from app.modules.identity.access import Actor, Body, MutationReceipt, allow
from app.modules.identity.admin import AdminEnvelope
from app.modules.resume_ai.control import ACTIVE, attempts_used, available_queue_slots

router = APIRouter(prefix="/api/v1", tags=["Recruitment management"])
ID = Annotated[str, Path(pattern=ID_PATTERN)]


class JobCreate(Body):
    title: Annotated[str, Field(min_length=1, max_length=200)]
    department: Annotated[str | None, Field(max_length=150)] = None
    location: Annotated[str | None, Field(max_length=150)] = None
    employment_type: Annotated[str | None, Field(max_length=100)] = None
    description: Annotated[str | None, Field(max_length=12000)] = None
    requirements: Annotated[str | None, Field(max_length=12000)] = None


class JobPatch(Body):
    title: Annotated[str | None, Field(min_length=1, max_length=200)] = None
    department: Annotated[str | None, Field(max_length=150)] = None
    location: Annotated[str | None, Field(max_length=150)] = None
    employment_type: Annotated[str | None, Field(max_length=100)] = None
    description: Annotated[str | None, Field(max_length=12000)] = None
    requirements: Annotated[str | None, Field(max_length=12000)] = None


class CandidatePatch(Body):
    name: Annotated[str | None, Field(min_length=1, max_length=150)] = None
    email: EmailStr | None = None
    phone: Annotated[str | None, Field(pattern=r"^\+[1-9][0-9]{6,14}$")] = None
    nationality: Annotated[str | None, Field(max_length=120)] = None
    country: Annotated[str | None, Field(max_length=120)] = None
    city: Annotated[str | None, Field(max_length=120)] = None


class ApplicationChange(Body):
    status: Literal["RECEIVED", "UNDER_REVIEW", "CLOSED"] | None = None
    notes: Annotated[str | None, Field(max_length=10000)] = None


class JobData(Body):
    id: str
    title: str
    department: str | None
    location: str | None
    employment_type: str | None
    description: str | None
    requirements: str | None
    status: str
    deleted_at: datetime | None
    created_at: datetime
    updated_at: datetime


class CandidateData(Body):
    id: str
    name: str
    email: str | None
    phone: str | None
    nationality: str | None
    country: str | None
    city: str | None


class ApplicationData(Body):
    id: str
    candidate_id: str
    status: str
    notes: str | None


def projected(table, schema):
    return select(*(table.c[field] for field in schema.model_fields))


def readable_result(db, actor, entity_id, table, schema, permission):
    if permission in actor["permissions"]:
        return dict(db.execute(projected(table, schema).where(table.c.id == entity_id)).mappings().one())
    return {"id": entity_id}


@router.get("/jobs", response_model=AdminEnvelope[list[JobData]])
def list_jobs(actor: Actor, db: DB):
    allow(actor, "ats.jobs.read")
    return envelope(rows(db, projected(jobs, JobData).where(jobs.c.deleted_at.is_(None)).order_by(jobs.c.title, jobs.c.id)))


@router.get("/jobs/{job_id}", response_model=AdminEnvelope[JobData])
def read_job(job_id: ID, actor: Actor, db: DB):
    allow(actor, "ats.jobs.read")
    item = require_record(db, jobs, job_id)
    if item["deleted_at"]:
        raise Problem(404, "NOT_FOUND")
    return envelope({key: item[key] for key in JobData.model_fields})


def commit_job(db, request, actor, job_id, action):
    audit(db, request, action, "job", job_id, actor["id"])
    item = readable_result(db, actor, job_id, jobs, JobData, "ats.jobs.read")
    db.commit()
    return envelope(item)


def clean_required(values, key):
    if key in values:
        values[key] = (values[key] or "").strip()
        if not values[key]:
            raise Problem(422, "INVALID_REQUEST")


@router.post("/jobs", status_code=201, response_model=AdminEnvelope[JobData | MutationReceipt])
def create_job(body: JobCreate, request: Request, actor: Actor, db: DB):
    allow(actor, "ats.jobs.create")
    job_id = new_id()
    values = body.model_dump()
    clean_required(values, "title")
    db.execute(jobs.insert().values(id=job_id, status="CLOSED", **values))
    return commit_job(db, request, actor, job_id, "job.created")


@router.patch("/jobs/{job_id}", response_model=AdminEnvelope[JobData | MutationReceipt])
def patch_job(job_id: ID, body: JobPatch, request: Request, actor: Actor, db: DB):
    allow(actor, "ats.jobs.update")
    item = require_record(db, jobs, job_id, lock=True)
    if item["deleted_at"]:
        raise Problem(404, "NOT_FOUND")
    values = body.model_dump(exclude_unset=True)
    clean_required(values, "title")
    db.execute(update(jobs).where(jobs.c.id == job_id).values(**values, updated_at=now()))
    return commit_job(db, request, actor, job_id, "job.updated")


def change_job_state(db, request, actor, job_id, state):
    allow(actor, "ats.jobs.delete" if state == "deleted" else "ats.jobs.update")
    if require_record(db, jobs, job_id, lock=True)["deleted_at"]:
        raise Problem(404, "NOT_FOUND")
    values = {"status": "OPEN" if state == "opened" else "CLOSED", "updated_at": now()}
    if state == "deleted":
        values["deleted_at"] = now()
    db.execute(update(jobs).where(jobs.c.id == job_id).values(**values))
    return commit_job(db, request, actor, job_id, f"job.{state}")


@router.post("/jobs/{job_id}/activate", response_model=AdminEnvelope[JobData | MutationReceipt])
def activate_job(job_id: ID, request: Request, actor: Actor, db: DB):
    return change_job_state(db, request, actor, job_id, "opened")


@router.post("/jobs/{job_id}/close", response_model=AdminEnvelope[JobData | MutationReceipt])
def close_job(job_id: ID, request: Request, actor: Actor, db: DB):
    return change_job_state(db, request, actor, job_id, "closed")


@router.delete("/jobs/{job_id}", response_model=AdminEnvelope[JobData | MutationReceipt])
def delete_job(job_id: ID, request: Request, actor: Actor, db: DB):
    return change_job_state(db, request, actor, job_id, "deleted")


@router.get("/candidates/{candidate_id}", response_model=AdminEnvelope[CandidateData])
def operational_candidate(candidate_id: ID, actor: Actor, db: DB):
    allow(actor, "ats.candidates.read", "ats.candidates.update", scoped=True)
    item = require_record(db, candidates, candidate_id)
    return envelope({key: item[key] for key in CandidateData.model_fields})


@router.get("/applications/{application_id}", response_model=AdminEnvelope[ApplicationData])
def read_application(application_id: ID, actor: Actor, db: DB):
    allow(actor, "ats.applications.read", scoped=True)
    item = require_record(db, applications, application_id)
    return envelope({key: item[key] for key in ApplicationData.model_fields})


@router.patch("/candidates/{candidate_id}", response_model=AdminEnvelope[CandidateData | MutationReceipt])
def correct_candidate(candidate_id: ID, body: CandidatePatch, request: Request, actor: Actor, db: DB):
    allow(actor, "ats.candidates.update")
    require_record(db, candidates, candidate_id, lock=True)
    data = body.model_dump(exclude_unset=True)
    clean_required(data, "name")
    if data.get("email"):
        data["email"] = data["email"].casefold()
    db.execute(update(candidates).where(candidates.c.id == candidate_id).values(**data, updated_at=now()))
    audit(db, request, "candidate.updated", "candidate", candidate_id, actor["id"], fields=sorted(data))
    result = readable_result(db, actor, candidate_id, candidates, CandidateData, "ats.candidates.read")
    db.commit()
    return envelope(result)


@router.patch("/applications/{application_id}", response_model=AdminEnvelope[ApplicationData | MutationReceipt])
def update_application(application_id: ID, body: ApplicationChange, request: Request, actor: Actor, db: DB):
    allow(actor, "ats.applications.update")
    current = require_record(db, applications, application_id, lock=True)
    values = body.model_dump(exclude_unset=True)
    if "status" in values:
        old = current["status"]
        new = values["status"]
        transitions = {"NEW": {"RECEIVED", "UNDER_REVIEW", "CLOSED"},
                       "RECEIVED": {"RECEIVED", "UNDER_REVIEW", "CLOSED"},
                       "UNDER_REVIEW": {"UNDER_REVIEW", "CLOSED"}, "CLOSED": {"CLOSED"}}
        if new not in transitions.get(old, set()):
            raise Problem(409, "INVALID_STATUS_TRANSITION")
        if new != old:
            db.execute(application_history.insert().values(
                id=new_id(), application_id=application_id, actor_id=actor["id"], action="status_changed",
                old_status=old, new_status=new,
            ))
            audit(db, request, "application.status_changed", "application", application_id,
                  actor["id"], oldStatus=old, newStatus=new)
    if "notes" in values:
        db.execute(application_history.insert().values(id=new_id(), application_id=application_id,
                   actor_id=actor["id"], action="notes_updated"))
        audit(db, request, "application.notes_updated", "application", application_id, actor["id"])
    db.execute(update(applications).where(applications.c.id == application_id).values(**values, updated_at=now()))
    item = readable_result(db, actor, application_id, applications, ApplicationData, "ats.applications.read")
    db.commit()
    return envelope(item)


@router.get("/applications/{application_id}/history")
def get_history(application_id: ID, actor: Actor, db: DB):
    allow(actor, "ats.applications.read", scoped=True)
    require_record(db, applications, application_id)
    return envelope(rows(db, select(application_history).where(application_history.c.application_id == application_id)
                         .order_by(application_history.c.created_at.desc(), application_history.c.id)))


@router.post("/ai-tasks/{task_id}/retry", status_code=201)
def ai_retry(task_id: ID, request: Request, actor: Actor, db: DB):
    allow(actor, "ats.ai.retry")
    config = get_settings()
    capacity = available_queue_slots(db, config)
    job = require_record(db, ai_jobs, task_id, lock=True)
    if job["status"] != "failed":
        raise Problem(409, "TASK_NOT_RETRYABLE")
    resume = require_record(db, resumes, job["resume_id"])
    if resume["ai_waiting_at"] or db.scalar(select(ai_jobs.c.id).where(ai_jobs.c.resume_id == resume["id"],
                                                        ai_jobs.c.status.in_(ACTIVE))):
        raise Problem(409, "TASK_ALREADY_QUEUED")
    if db.scalar(select(resume_extractions.c.id).where(resume_extractions.c.resume_id == resume["id"]).limit(1)):
        raise Problem(409, "TASK_NOT_RETRYABLE")
    if (attempts_used(db, resume["id"]) >= config.ai_max_runs_per_resume
            or resume["ai_requests"] >= config.ai_max_requests_per_resume):
        raise Problem(409, "ATTEMPTS_EXHAUSTED")
    if not capacity:
        raise Problem(503, "AI_QUEUE_FULL", {"Retry-After": "30"})
    task = new_id()
    db.execute(ai_jobs.insert().values(id=task, resume_id=job["resume_id"], status="pending", next_retry_at=now()))
    audit(db, request, "ai.manual_retry", "ai_job", task, actor["id"], priorTask=task_id)
    db.commit()
    return envelope({"id": task, "status": "pending"})
