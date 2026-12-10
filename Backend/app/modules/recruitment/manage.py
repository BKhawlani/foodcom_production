from typing import Annotated, Literal

from fastapi import APIRouter, Path, Request
from pydantic import EmailStr, Field
from sqlalchemy import select, update

from app.core import DB, ID_PATTERN, Problem, advisory, audit, envelope, require_record, rows
from app.database import new_id, now
from app.database_schema import ai_jobs, application_history, applications, candidates, jobs
from app.modules.identity.access import Actor, Body, allow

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


@router.get("/jobs")
def list_jobs(actor: Actor, db: DB):
    allow(actor, "ats.jobs.read")
    return envelope(rows(db, select(jobs).where(jobs.c.deleted_at.is_(None)).order_by(jobs.c.title, jobs.c.id)))


@router.get("/jobs/{job_id}")
def read_job(job_id: ID, actor: Actor, db: DB):
    allow(actor, "ats.jobs.read")
    item = require_record(db, jobs, job_id)
    if item["deleted_at"]:
        raise Problem(404, "NOT_FOUND")
    return envelope(item)


def commit_job(db, request, actor, job_id, action):
    audit(db, request, action, "job", job_id, actor["id"])
    item = require_record(db, jobs, job_id)
    db.commit()
    return envelope(item)


def clean_required(values, key):
    if key in values:
        values[key] = (values[key] or "").strip()
        if not values[key]:
            raise Problem(422, "INVALID_REQUEST")


@router.post("/jobs", status_code=201)
def create_job(body: JobCreate, request: Request, actor: Actor, db: DB):
    allow(actor, "ats.jobs.create")
    job_id = new_id()
    values = body.model_dump()
    clean_required(values, "title")
    db.execute(jobs.insert().values(id=job_id, status="CLOSED", **values))
    return commit_job(db, request, actor, job_id, "job.created")


@router.patch("/jobs/{job_id}")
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


@router.post("/jobs/{job_id}/activate")
def activate_job(job_id: ID, request: Request, actor: Actor, db: DB):
    return change_job_state(db, request, actor, job_id, "opened")


@router.post("/jobs/{job_id}/close")
def close_job(job_id: ID, request: Request, actor: Actor, db: DB):
    return change_job_state(db, request, actor, job_id, "closed")


@router.delete("/jobs/{job_id}")
def delete_job(job_id: ID, request: Request, actor: Actor, db: DB):
    return change_job_state(db, request, actor, job_id, "deleted")


@router.get("/candidates/{candidate_id}")
def operational_candidate(candidate_id: ID, actor: Actor, db: DB):
    allow(actor, "ats.candidates.read", "ats.candidates.update", scoped=True)
    item = require_record(db, candidates, candidate_id)
    return envelope({key: item[key] for key in ("id", "name", "email", "phone", "nationality", "country", "city")})


@router.get("/applications/{application_id}")
def read_application(application_id: ID, actor: Actor, db: DB):
    allow(actor, "ats.applications.read", scoped=True)
    item = require_record(db, applications, application_id)
    return envelope({key: item[key] for key in ("id", "candidate_id", "status", "notes")})


@router.patch("/candidates/{candidate_id}")
def correct_candidate(candidate_id: ID, body: CandidatePatch, request: Request, actor: Actor, db: DB):
    allow(actor, "ats.candidates.update")
    require_record(db, candidates, candidate_id, lock=True)
    data = body.model_dump(exclude_unset=True)
    clean_required(data, "name")
    if data.get("email"):
        data["email"] = data["email"].casefold()
    db.execute(update(candidates).where(candidates.c.id == candidate_id).values(**data, updated_at=now()))
    audit(db, request, "candidate.updated", "candidate", candidate_id, actor["id"], fields=sorted(data))
    result = require_record(db, candidates, candidate_id)
    db.commit()
    return envelope({key: value for key, value in result.items() if key != "legacy_profile"})


@router.patch("/applications/{application_id}")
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
    item = require_record(db, applications, application_id)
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
    job = require_record(db, ai_jobs, task_id, lock=True)
    if job["status"] != "failed":
        raise Problem(409, "TASK_NOT_RETRYABLE")
    advisory(db, f"retry:{job['resume_id']}")
    if db.scalar(select(ai_jobs.c.id).where(ai_jobs.c.resume_id == job["resume_id"],
                 ai_jobs.c.status.in_(["pending", "processing", "retrying"]))):
        raise Problem(409, "TASK_ALREADY_QUEUED")
    task = new_id()
    db.execute(ai_jobs.insert().values(id=task, resume_id=job["resume_id"], status="pending", next_retry_at=now()))
    audit(db, request, "ai.manual_retry", "ai_job", task, actor["id"], priorTask=task_id)
    db.commit()
    return envelope({"id": task, "status": "pending"})
