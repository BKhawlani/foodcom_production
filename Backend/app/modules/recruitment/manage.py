from datetime import datetime, timezone
from typing import Annotated, Literal
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Path, Request
from pydantic import EmailStr, Field, field_validator, model_validator
from sqlalchemy import select, update

from app.config import get_settings
from app.core import DB, ID_PATTERN, Problem, audit, envelope, one, require_record, rows
from app.database import new_id, now
from app.database_schema import ai_jobs, application_history, applications, candidates, interviews, jobs, resume_extractions, resumes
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
    status: Literal["RECEIVED", "UNDER_REVIEW", "INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED",
                    "ACCEPTED", "NOT_SELECTED", "CLOSED"] | None = None
    notes: Annotated[str | None, Field(max_length=10000)] = None


class InterviewChange(Body):
    status: Literal["requested", "scheduled", "cancelled"]
    interviewType: Annotated[str | None, Field(max_length=80)] = None
    scheduledAt: datetime | None = None
    timeZone: Annotated[str | None, Field(max_length=64)] = None
    location: Annotated[str | None, Field(max_length=500)] = None
    meetingLink: Annotated[str | None, Field(max_length=1000)] = None
    instructions: Annotated[str | None, Field(max_length=2000)] = None

    @field_validator("scheduledAt", mode="before")
    @classmethod
    def parse_schedule_time(cls, value):
        if isinstance(value, str):
            try:
                return datetime.fromisoformat(value.replace("Z", "+00:00"))
            except ValueError:
                return value
        return value

    @model_validator(mode="after")
    def validate_schedule(self):
        if self.meetingLink:
            parsed = urlsplit(self.meetingLink)
            if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
                raise ValueError("meetingLink must be an HTTPS URL")
        if self.status == "scheduled" and (not self.scheduledAt or not self.timeZone or
                                                (not self.location and not self.meetingLink)):
            raise ValueError("scheduled interviews require time, time zone, and location or link")
        if self.scheduledAt and self.scheduledAt.tzinfo is None:
            raise ValueError("scheduledAt must include a time zone")
        if self.timeZone:
            try:
                ZoneInfo(self.timeZone)
            except ZoneInfoNotFoundError as error:
                raise ValueError("timeZone must be a recognized IANA time zone") from error
        return self


class ApplicationWorkflowChange(Body):
    status: Literal["RECEIVED", "UNDER_REVIEW", "INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED",
                    "ACCEPTED", "NOT_SELECTED", "CLOSED"]
    notes: Annotated[str | None, Field(max_length=10000)] = None
    interview: InterviewChange | None = None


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


@router.get("/applications/{application_id}/interview")
def read_interview(application_id: ID, actor: Actor, db: DB):
    allow(actor, "ats.applications.read", scoped=True)
    require_record(db, applications, application_id)
    item = one(db, select(interviews).where(interviews.c.application_id == application_id)
               .order_by(interviews.c.updated_at.desc(), interviews.c.id.desc()).limit(1))
    return envelope(item)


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
        if new in {"INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED"}:
            interview = one(db, select(interviews.c.status, interviews.c.scheduled_at).where(
                interviews.c.application_id == application_id,
            ).order_by(interviews.c.updated_at.desc(), interviews.c.id.desc()).limit(1))
            expected = "requested" if new == "INTERVIEW_REQUESTED" else "scheduled"
            if not interview or interview["status"] != expected or (
                    expected == "scheduled" and not interview["scheduled_at"]):
                raise Problem(409, "INTERVIEW_DETAILS_REQUIRED")
        transitions = {
            "NEW": {"RECEIVED", "UNDER_REVIEW", "INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED", "ACCEPTED", "NOT_SELECTED", "CLOSED"},
            "RECEIVED": {"RECEIVED", "UNDER_REVIEW", "INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED", "ACCEPTED", "NOT_SELECTED", "CLOSED"},
            "UNDER_REVIEW": {"UNDER_REVIEW", "INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED", "ACCEPTED", "NOT_SELECTED", "CLOSED"},
            "INTERVIEW_REQUESTED": {"INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED", "UNDER_REVIEW", "ACCEPTED", "NOT_SELECTED", "CLOSED"},
            "INTERVIEW_SCHEDULED": {"INTERVIEW_SCHEDULED", "INTERVIEW_REQUESTED", "UNDER_REVIEW", "ACCEPTED", "NOT_SELECTED", "CLOSED"},
            "ACCEPTED": {"ACCEPTED"}, "NOT_SELECTED": {"NOT_SELECTED"}, "CLOSED": {"CLOSED"},
        }
        if new not in transitions.get(old, set()):
            raise Problem(409, "INVALID_STATUS_TRANSITION")
        if new != old:
            history_id = new_id()
            db.execute(application_history.insert().values(
                id=history_id, application_id=application_id, actor_id=actor["id"], action="status_changed",
                old_status=old, new_status=new,
            ))
            audit(db, request, "application.status_changed", "application", application_id,
                  actor["id"], oldStatus=old, newStatus=new)
            public = {"NEW": "under_review", "RECEIVED": "under_review", "UNDER_REVIEW": "under_review",
                      "CLOSED": "under_review", "INTERVIEW_REQUESTED": "interview_requested",
                      "INTERVIEW_SCHEDULED": "interview_scheduled", "ACCEPTED": "accepted",
                      "NOT_SELECTED": "not_selected"}
            event = {"INTERVIEW_REQUESTED": "interview_requested", "INTERVIEW_SCHEDULED": "interview_scheduled",
                     "ACCEPTED": "application_accepted", "NOT_SELECTED": "application_not_selected"}.get(new)
            if event and public.get(old) != public.get(new):
                from app.modules.candidate_recruitment import queue_application_notification
                queue_application_notification(db, application_id, event,
                                               f"application-status:{application_id}:{history_id}")
    if "notes" in values:
        db.execute(application_history.insert().values(id=new_id(), application_id=application_id,
                   actor_id=actor["id"], action="notes_updated"))
        audit(db, request, "application.notes_updated", "application", application_id, actor["id"])
    db.execute(update(applications).where(applications.c.id == application_id).values(**values, updated_at=now()))
    item = readable_result(db, actor, application_id, applications, ApplicationData, "ats.applications.read")
    db.commit()
    return envelope(item)


@router.put("/applications/{application_id}/interview", response_model=AdminEnvelope[MutationReceipt])
def update_interview(application_id: ID, body: InterviewChange, request: Request, actor: Actor, db: DB):
    allow(actor, "ats.applications.update")
    application = require_record(db, applications, application_id, lock=True)
    previous = one(db, select(interviews).where(interviews.c.application_id == application_id)
                   .order_by(interviews.c.updated_at.desc(), interviews.c.id.desc()).limit(1).with_for_update())
    values = {
        "status": body.status, "interview_type": body.interviewType,
        "scheduled_at": body.scheduledAt.astimezone(timezone.utc) if body.scheduledAt else None,
        "timezone": body.timeZone, "location": body.location, "meeting_link": body.meetingLink,
        "instructions": body.instructions, "interviewer_id": actor["id"], "updated_at": now(),
    }
    if previous:
        old_public = {key: previous.get(column) for key, column in (
            ("status", "status"), ("scheduledAt", "scheduled_at"), ("timeZone", "timezone"),
            ("type", "interview_type"), ("location", "location"), ("meetingLink", "meeting_link"),
            ("instructions", "instructions"))}
        db.execute(update(interviews).where(interviews.c.id == previous["id"]).values(**values))
        interview_id = previous["id"]
    else:
        interview_id = new_id()
        old_public = None
        db.execute(interviews.insert().values(id=interview_id, application_id=application_id, **values))

    if body.status == "scheduled":
        app_status = "INTERVIEW_SCHEDULED"
    elif body.status == "requested":
        app_status = "INTERVIEW_REQUESTED"
    else:
        app_status = "UNDER_REVIEW"
    old_status = application["status"]
    if app_status != old_status:
        db.execute(update(applications).where(applications.c.id == application_id)
                   .values(status=app_status, updated_at=now()))
        db.execute(application_history.insert().values(id=new_id(), application_id=application_id,
                   actor_id=actor["id"], action="status_changed", old_status=old_status, new_status=app_status))
    unchanged = previous and old_public == {
        "status": body.status, "scheduledAt": values["scheduled_at"], "timeZone": body.timeZone,
        "type": body.interviewType, "location": body.location, "meetingLink": body.meetingLink,
        "instructions": body.instructions,
    }
    if not unchanged:
        if body.status == "cancelled":
            event = "interview_cancelled"
        elif previous and previous["status"] == "scheduled" and body.status == "scheduled":
            event = "interview_rescheduled"
        elif body.status == "scheduled":
            event = "interview_scheduled"
        else:
            event = "interview_requested"
        from app.modules.candidate_recruitment import queue_application_notification
        queue_application_notification(db, application_id, event,
                                       f"interview:{interview_id}:{new_id()}",
                                       {"scheduledAt": values["scheduled_at"].isoformat() if values["scheduled_at"] else None,
                                        "timeZone": body.timeZone, "interviewType": body.interviewType,
                                        "location": body.location, "meetingLink": body.meetingLink,
                                        "instructions": body.instructions})
    audit(db, request, "application.interview_updated", "application", application_id, actor["id"],
          interviewStatus=body.status)
    db.commit()
    return envelope({"id": interview_id})


@router.put("/applications/{application_id}/workflow", response_model=AdminEnvelope[MutationReceipt])
def update_application_workflow(application_id: ID, body: ApplicationWorkflowChange,
                                request: Request, actor: Actor, db: DB):
    """Commit a staff-selected status, interview, and private notes as one decision."""
    allow(actor, "ats.applications.update")
    application = require_record(db, applications, application_id, lock=True)
    previous = one(db, select(interviews).where(interviews.c.application_id == application_id)
                   .order_by(interviews.c.updated_at.desc(), interviews.c.id.desc()).limit(1).with_for_update())
    transitions = {
        "NEW": {"RECEIVED", "UNDER_REVIEW", "INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED", "ACCEPTED", "NOT_SELECTED", "CLOSED"},
        "RECEIVED": {"RECEIVED", "UNDER_REVIEW", "INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED", "ACCEPTED", "NOT_SELECTED", "CLOSED"},
        "UNDER_REVIEW": {"UNDER_REVIEW", "INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED", "ACCEPTED", "NOT_SELECTED", "CLOSED"},
        "INTERVIEW_REQUESTED": {"INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED", "UNDER_REVIEW", "ACCEPTED", "NOT_SELECTED", "CLOSED"},
        "INTERVIEW_SCHEDULED": {"INTERVIEW_SCHEDULED", "INTERVIEW_REQUESTED", "UNDER_REVIEW", "ACCEPTED", "NOT_SELECTED", "CLOSED"},
        "ACCEPTED": {"ACCEPTED"}, "NOT_SELECTED": {"NOT_SELECTED"}, "CLOSED": {"CLOSED"},
    }
    cancelling_to_review = body.interview is not None and body.interview.status == "cancelled" and body.status == "UNDER_REVIEW"
    if body.status != application["status"] and body.status not in transitions.get(application["status"], set()) and not cancelling_to_review:
        raise Problem(409, "INVALID_STATUS_TRANSITION")

    current_interview = previous
    interview_changed = False
    interview_id = previous["id"] if previous else None
    if body.interview is not None:
        expected_interview = {"INTERVIEW_REQUESTED": "requested", "INTERVIEW_SCHEDULED": "scheduled"}.get(body.status)
        if expected_interview and body.interview.status != expected_interview:
            raise Problem(422, "INTERVIEW_DETAILS_REQUIRED")
        if body.interview.status == "cancelled":
            if not previous or previous["status"] == "cancelled":
                raise Problem(409, "INTERVIEW_NOT_ACTIVE")
            if body.status not in {"UNDER_REVIEW", "RECEIVED", "CLOSED"}:
                raise Problem(422, "INTERVIEW_CANCELLATION_STATUS_INVALID")
        elif body.interview.status != "scheduled":
            raise Problem(422, "INTERVIEW_DETAILS_REQUIRED")

        scheduled_at = body.interview.scheduledAt.astimezone(timezone.utc) if body.interview.scheduledAt else None
        if body.interview.status == "scheduled" and (
                not scheduled_at or not body.interview.timeZone or
                (not body.interview.location and not body.interview.meetingLink)):
            raise Problem(422, "INTERVIEW_DETAILS_REQUIRED")
        values = {
            "status": body.interview.status, "interview_type": body.interview.interviewType,
            "scheduled_at": scheduled_at, "timezone": body.interview.timeZone,
            "location": body.interview.location, "meeting_link": body.interview.meetingLink,
            "instructions": body.interview.instructions, "interviewer_id": actor["id"], "updated_at": now(),
        }
        old_public = ({"status": previous["status"], "scheduledAt": previous["scheduled_at"],
                       "timeZone": previous["timezone"], "type": previous["interview_type"],
                       "location": previous["location"], "meetingLink": previous["meeting_link"],
                       "instructions": previous["instructions"]} if previous else None)
        next_public = {"status": body.interview.status, "scheduledAt": scheduled_at,
                       "timeZone": body.interview.timeZone, "type": body.interview.interviewType,
                       "location": body.interview.location, "meetingLink": body.interview.meetingLink,
                       "instructions": body.interview.instructions}
        interview_changed = old_public != next_public
        if interview_changed:
            if previous:
                db.execute(update(interviews).where(interviews.c.id == previous["id"]).values(**values))
            else:
                interview_id = new_id()
                db.execute(interviews.insert().values(id=interview_id, application_id=application_id, **values))
            current_interview = {**(dict(previous) if previous else {}), **values, "id": interview_id}

    if body.status in {"INTERVIEW_REQUESTED", "INTERVIEW_SCHEDULED"}:
        expected = "requested" if body.status == "INTERVIEW_REQUESTED" else "scheduled"
        if body.interview is not None and body.interview.status != expected:
            raise Problem(422, "INTERVIEW_DETAILS_REQUIRED")
        if not current_interview or current_interview["status"] != expected or (
                expected == "scheduled" and (not current_interview["scheduled_at"] or
                    not current_interview["timezone"] or
                    (not current_interview["location"] and not current_interview["meeting_link"]))):
            raise Problem(422, "INTERVIEW_DETAILS_REQUIRED")

    values = {}
    if body.status != application["status"]:
        values["status"] = body.status
        history_id = new_id()
        db.execute(application_history.insert().values(
            id=history_id, application_id=application_id, actor_id=actor["id"], action="status_changed",
            old_status=application["status"], new_status=body.status,
        ))
        audit(db, request, "application.status_changed", "application", application_id,
              actor["id"], oldStatus=application["status"], newStatus=body.status)
        if body.status in {"ACCEPTED", "NOT_SELECTED"}:
            from app.modules.candidate_recruitment import queue_application_notification
            event = "application_accepted" if body.status == "ACCEPTED" else "application_not_selected"
            queue_application_notification(db, application_id, event,
                                           f"application-status:{application_id}:{history_id}")

    supplied = body.model_fields_set
    if "notes" in supplied and body.notes != application["notes"]:
        values["notes"] = body.notes
        db.execute(application_history.insert().values(id=new_id(), application_id=application_id,
                   actor_id=actor["id"], action="notes_updated"))
        audit(db, request, "application.notes_updated", "application", application_id, actor["id"])

    if values:
        db.execute(update(applications).where(applications.c.id == application_id).values(**values, updated_at=now()))

    if interview_changed:
        from app.modules.candidate_recruitment import queue_application_notification
        event = ("interview_cancelled" if body.interview and body.interview.status == "cancelled" else
                 "interview_rescheduled" if previous and previous["status"] == "scheduled" else
                 "interview_scheduled")
        queue_application_notification(db, application_id, event,
                                       f"interview:{interview_id}:{new_id()}",
                                       {"scheduledAt": current_interview["scheduled_at"].isoformat()
                                        if current_interview.get("scheduled_at") else None,
                                        "timeZone": current_interview.get("timezone"),
                                        "interviewType": current_interview.get("interview_type"),
                                        "location": current_interview.get("location"),
                                        "meetingLink": current_interview.get("meeting_link"),
                                        "instructions": current_interview.get("instructions")})
    elif body.status == "INTERVIEW_SCHEDULED" and application["status"] != body.status:
        # A previously committed interview may be selected again after a status correction.
        from app.modules.candidate_recruitment import queue_application_notification
        queue_application_notification(db, application_id, "interview_scheduled",
                                       f"workflow-interview-scheduled:{application_id}:{new_id()}",
                                       {"scheduledAt": current_interview["scheduled_at"].isoformat(),
                                        "timeZone": current_interview["timezone"],
                                        "interviewType": current_interview["interview_type"],
                                        "location": current_interview["location"],
                                        "meetingLink": current_interview["meeting_link"],
                                        "instructions": current_interview["instructions"]})

    audit(db, request, "application.workflow_updated", "application", application_id, actor["id"],
          statusChanged=body.status != application["status"], interviewChanged=interview_changed,
          notesChanged="notes" in values)
    db.commit()
    return envelope({"id": application_id})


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
