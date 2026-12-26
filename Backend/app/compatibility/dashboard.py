from collections import Counter
from datetime import UTC, timedelta
from math import ceil
import re
from typing import Annotated, Literal
from urllib.parse import quote
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Path, Query, Request
from fastapi.responses import Response, StreamingResponse
from sqlalchemy import func, or_, select
from starlette.background import BackgroundTask

from app.config import get_settings
from app.core import DB, ID_PATTERN, Problem, audit, envelope, filter_text, one, require_record, rows
from app.database import now, session_factory
from app.database_schema import (ai_jobs, application_documents, application_form_versions, application_forms,
                                 application_responses, applications, candidates, jobs, resume_extractions, resumes)
from app.modules.application_field_ids import PREFERRED_FIELD_ID, PREFERRED_FIELD_MAPPING, TOTAL_EXPERIENCE_FIELD_KEY
from app.modules.recruitment.statuses import (DATABASE_TO_CANDIDATE_STATUS,
                                              CandidateApplicationFilterStatus)
from app.modules.files.storage import MAX_PDF, byte_range, open_object

MAX_APPLICATION_DOCUMENT_BYTES = 10 * 1024 * 1024
from app.modules.identity.access import Actor, allow

router = APIRouter(prefix="/api/dashboard", tags=["Dashboard compatibility"])
ID = Annotated[str, Path(pattern=ID_PATTERN)]
States = Literal["pending", "processing", "retrying", "completed", "failed"]
Providers = Literal["gemini", "nvidia", "unassigned"]
Range = Literal["7", "30", "90", "all"]
STATES = ["pending", "processing", "completed", "retrying", "failed"]
PROVIDERS = ["gemini", "nvidia", "unassigned"]
IDENTITY = ("name", "email", "phone", "country", "nationality", "city")
FIELDS = {"operations", "quality", "logistics", "sales", "finance", "maintenance"}
ISSUES = {"PROVIDER_TIMEOUT", "DOCUMENT_UNREADABLE"}


def query_args(request, *allowed):
    query = request.query_params
    if set(query) - set(allowed) or any(len(query.getlist(key)) > 1 for key in query):
        raise Problem(400, "INVALID_REQUEST")
    if "page" in query and not re.fullmatch(r"[1-9][0-9]{0,4}", query['page']):
        raise Problem(400, "INVALID_REQUEST")
    if "q" in query and not query['q'].strip():
        raise Problem(400, "INVALID_REQUEST")


def instant(value):
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z") if value is not None else None


def locale(value):
    return value if value in ("ar", "en") else None


def status(value):
    return DATABASE_TO_CANDIDATE_STATUS.get(value)


def localized_field_label(value, language):
    if isinstance(value, dict):
        value = value.get(language) or value.get("en") or value.get("ar")
    return value.strip() if isinstance(value, str) and value.strip() else None


def configured_preferred_options(configuration, language, *, enabled_only):
    if not isinstance(configuration, dict):
        return {}
    result = {}
    sections = configuration.get("sections")
    if not isinstance(sections, list):
        return result
    for section in sections:
        if not isinstance(section, dict) or (enabled_only and section.get("enabled") is False):
            continue
        fields = section.get("fields")
        if not isinstance(fields, list):
            continue
        for field in fields:
            if not isinstance(field, dict) or not (
                    field.get("id") == PREFERRED_FIELD_ID or field.get("mapping") == PREFERRED_FIELD_MAPPING):
                continue
            if enabled_only and field.get("enabled") is False:
                continue
            field_options = field.get("options")
            if not isinstance(field_options, list):
                return result
            for option in field_options:
                if not isinstance(option, dict) or (enabled_only and option.get("enabled") is False):
                    continue
                value = option.get("value")
                if isinstance(value, str) and value:
                    result[value] = localized_field_label(option.get("label"), language) or value
            return result
    return result


def submitted_professional_experience(answers, configuration, language):
    """Resolve submitted experience by its stable field key and pinned field ID."""
    sections = configuration.get("sections") if isinstance(configuration, dict) else None
    field = None
    if isinstance(sections, list):
        for section in sections:
            if not isinstance(section, dict) or not isinstance(section.get("fields"), list):
                continue
            field = next((item for item in section["fields"] if isinstance(item, dict)
                          and (item.get("key") == TOTAL_EXPERIENCE_FIELD_KEY
                               or item.get("id") == TOTAL_EXPERIENCE_FIELD_KEY)), None)
            if field:
                break
    if not field or not isinstance(field.get("id"), str) or not isinstance(answers, dict):
        return None

    value = answers.get(field["id"])
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, str):
        raw = value.strip()
    elif isinstance(value, (int, float)):
        raw = str(value)
    else:
        return None
    if not raw:
        return None
    if field:
        options = field.get("options")
        if isinstance(options, list):
            option = next((option for option in options if isinstance(option, dict)
                           and (option.get("value") == value or str(option.get("value")) == raw)), None)
            if option:
                return localized_field_label(option.get("label"), language) or raw
            if field.get("type") in {"select", "radio", "multi_select"}:
                return None
        if field.get("type") == "number":
            if isinstance(value, (int, float)):
                return value
            try:
                number = float(raw)
            except ValueError:
                return raw
            if number.is_integer():
                return int(number)
            return number
    return value if isinstance(value, (int, float)) else raw


def professional_field_options(db, language, as_of):
    options = {}
    published = one(db, select(application_forms.c.published_version_id).where(
        application_forms.c.form_key == "candidate_application"))
    if published and published["published_version_id"]:
        current = one(db, select(application_form_versions.c.configuration).where(
            application_form_versions.c.id == published["published_version_id"]))
        if current:
            options.update(configured_preferred_options(current["configuration"], language, enabled_only=True))

    history = rows(db, select(
        applications.c.preferred_field, application_responses.c.answers, application_form_versions.c.configuration,
    ).select_from(applications.outerjoin(
        application_responses, application_responses.c.application_id == applications.c.id,
    ).outerjoin(
        application_form_versions, application_form_versions.c.id == application_responses.c.form_version_id,
    )).where(
        applications.c.submitted_at <= as_of,
    ).order_by(applications.c.submitted_at.desc(), applications.c.id))
    for item in history:
        answers = item["answers"] if isinstance(item["answers"], dict) else {}
        value = item["preferred_field"] or answers.get(PREFERRED_FIELD_ID)
        if not isinstance(value, str) or not value:
            continue
        historical = configured_preferred_options(item["configuration"], language, enabled_only=False)
        options.setdefault(value, historical.get(value) or value)
    return [{"value": value, "label": label} for value, label in sorted(
        options.items(), key=lambda option: (option[1].casefold(), option[0]))]


def last_for(table, resume_id):
    return table.select().where(table.c.resume_id == resume_id).order_by(
        table.c.created_at.desc(), table.c.id,
    ).limit(1)


def latest_resume(db, resume_id):
    return one(db, last_for(resume_extractions, resume_id)), one(db, last_for(ai_jobs, resume_id))


def state(extraction, task, waiting_at=None):
    return "completed" if extraction else (task["status"] if task else "pending" if waiting_at else None)


def submitted(candidate, application=None):
    data = (application or {}).get("submitted_identity") or candidate
    return {key: data.get(key) for key in IDENTITY} | {"name": data.get("name") or candidate["name"]}


def task_data(task, who=None, application=None, extraction=None):
    return {
        "id": task["id"], "resumeId": task["resume_id"], "candidateId": who["id"] if who else None,
        "candidateName": who["name"] if who else None, "candidateLanguage": None,
        "applicationId": application["id"] if application else None, "status": task["status"],
        "provider": extraction["provider"] if extraction else None, "model": extraction["model"] if extraction else None,
        "attempts": task["attempts"], "queuedAt": instant(task["created_at"]),
        "startedAt": instant(task["started_at"]), "finishedAt": instant(task["completed_at"]),
        "retryAt": instant(task["next_retry_at"]),
        "lastErrorCode": (task["error_code"] if task["error_code"] in ISSUES else "UNKNOWN_PROCESSING_ISSUE")
        if task["error_code"] else None,
    }


def page_query(stmt, db, page, size):
    return (db.scalar(select(func.count()).select_from(stmt.order_by(None).subquery())),
            rows(db, stmt.offset((page - 1) * size).limit(size)))


def page_data(items, total, page, size, as_of, **extra):
    return envelope({"items": items, "total": total, "page": page, "pageSize": size,
                     "totalPages": ceil(total / size), "asOf": instant(as_of), **extra})


def date_query(statement, column, sort_key):
    return statement.order_by(column.desc(), sort_key)


def app_history_for(db, candidate_id):
    statement = select(applications, jobs.c.title.label("job_title")).select_from(
        applications.outerjoin(jobs, jobs.c.id == applications.c.job_id)
    ).where(applications.c.candidate_id == candidate_id)
    return rows(db, date_query(statement, applications.c.submitted_at, applications.c.id))


def resume_summary(resume, extraction, task):
    return {
        "id": resume["id"], "fileName": resume["filename"],
        "language": locale(extraction["language"]) if extraction else None,
        "status": state(extraction, task, resume["ai_waiting_at"]),
        "provider": extraction["provider"] if extraction else None,
        "analyzedAt": instant(extraction["created_at"]) if extraction else None,
        "contentAvailable": resume["storage_state"] == "ready",
    }


def detail_extraction(extraction):
    data = extraction["data"]
    exp, edu = data.get("experience"), data.get("education")
    skills, cert, langs = (data.get(key) for key in ("skills", "certifications", "languages"))
    return {
        "resumeId": extraction["resume_id"], "language": locale(extraction["language"]),
        "currentTitle": data.get("current_job_title"), "summary": data.get("professional_summary"),
        "requiresReview": extraction["requires_review"],
        "provider": extraction["provider"], "model": extraction["model"],
        "yearsOfExperience": data.get("years_of_experience"),
        "experience": None if exp is None else [
            {"title": x["job_title"], "employer": x.get("company"), "start": x.get("start_date"),
             "end": x.get("end_date"), "description": "\n".join(x.get("responsibilities") or []) or None}
            for x in exp if x.get("job_title")],
        "education": None if edu is None else [
            {"qualification": x["degree"], "specialization": x.get("field"), "institution": x.get("institution"),
             "completionYear": x.get("graduation_year")} for x in edu if x.get("degree")],
        "skills": None if skills is None else [{"name": name} for name in skills],
        "certifications": None if cert is None else [
            {"name": x["name"], "issuer": x.get("issuer"), "issuedOn": x.get("date")}
            for x in cert if x.get("name")],
        "languages": None if langs is None else [
            {"name": x["language"], "proficiency": x.get("proficiency")} for x in langs if x.get("language")],
    }


@router.get("/candidates")
def candidate_list(request: Request, actor: Actor, db: DB,
                   page: Annotated[int, Query(ge=1, le=99999)] = 1, pageSize: Literal["10", "25", "50"] = "10",
                   q: Annotated[str | None, Query(min_length=1, max_length=200)] = None,
                   field: Annotated[str | None, Query(min_length=1, max_length=120)] = None,
                   applicationStatus: CandidateApplicationFilterStatus | None = None,
                   displayLocale: Literal["ar", "en"] = Query("en", alias="locale")):
    allow(actor, "ats.candidates.read", "ats.applications.read")
    query_args(request, "page", "pageSize", "q", "field", "applicationStatus", "locale")
    as_of, size = now(), int(pageSize)
    latest = select(applications.c.id).where(
        applications.c.candidate_id == candidates.c.id, applications.c.submitted_at <= as_of,
    ).order_by(applications.c.submitted_at.desc(), applications.c.id).limit(1).correlate(candidates).scalar_subquery()
    current = applications.alias("current_application")
    response_preferred_field = select(
        application_responses.c.answers[PREFERRED_FIELD_ID].astext,
    ).where(application_responses.c.application_id == current.c.id).scalar_subquery()
    response_answers = select(application_responses.c.answers).where(
        application_responses.c.application_id == current.c.id,
    ).scalar_subquery()
    response_configuration = select(application_form_versions.c.configuration).select_from(
        application_responses.join(
            application_form_versions, application_form_versions.c.id == application_responses.c.form_version_id,
        )
    ).where(application_responses.c.application_id == current.c.id).scalar_subquery()
    stmt = select(candidates, current.c.id.label("app_id"), current.c.resume_id, current.c.preferred_field,
                  response_preferred_field.label("response_preferred_field"), current.c.submitted_at,
                  current.c.submitted_identity, current.c.status, resumes.c.ai_waiting_at,
                  response_answers.label("response_answers"),
                  response_configuration.label("response_configuration")).select_from(candidates).outerjoin(
        current, current.c.id == latest,
    ).outerjoin(resumes, resumes.c.id == current.c.resume_id)
    if q:
        term = q.strip()
        matching_reference = select(1).select_from(
            applications.join(application_responses, application_responses.c.application_id == applications.c.id)
        ).where(
            applications.c.candidate_id == candidates.c.id,
            application_responses.c.reference.icontains(term, autoescape=True),
        ).exists()
        stmt = stmt.where(or_(filter_text([candidates.c.name, candidates.c.email, candidates.c.phone, candidates.c.city], term),
                              matching_reference))
    if field:
        matching_professional_field = select(1).select_from(applications.outerjoin(
            application_responses, application_responses.c.application_id == applications.c.id,
        )).where(
            applications.c.candidate_id == candidates.c.id,
            or_(applications.c.preferred_field == field,
                application_responses.c.answers[PREFERRED_FIELD_ID].astext == field),
        ).exists()
        stmt = stmt.where(matching_professional_field)
    if applicationStatus:
        raw_statuses = tuple(raw for raw, public in DATABASE_TO_CANDIDATE_STATUS.items()
                             if public == applicationStatus)
        stmt = stmt.where(current.c.status.in_(raw_statuses))
    stmt = stmt.order_by(current.c.submitted_at.desc().nullslast(), candidates.c.id)
    total, entries = page_query(stmt, db, page, size)
    result = []
    for row in entries:
        resume_id = row["resume_id"]
        extraction, task = latest_resume(db, resume_id) if resume_id else (None, None)
        data = extraction["data"] if extraction else {}
        count = db.scalar(select(func.count()).select_from(applications).where(applications.c.candidate_id == row["id"]))
        result.append({
            **submitted(row), "id": row["id"], "language": None,
            "currentTitle": data.get("current_job_title"),
            "preferredField": row["preferred_field"] or row["response_preferred_field"],
            "yearsOfExperience": submitted_professional_experience(
                row["response_answers"], row["response_configuration"], displayLocale,
            ), "education": data.get("highest_education"),
            "specialization": data.get("specialization"), "skills": data.get("skills"),
            "applicationCount": count, "latestApplicationId": row["app_id"], "resumeId": resume_id,
            "appliedAt": instant(row["submitted_at"]), "analysisStatus": state(extraction, task, row["ai_waiting_at"]),
            "applicationStatus": status(row["status"]) if row["app_id"] else None,
        })
    return page_data(result, total, page, size, as_of,
                     professionalFieldOptions=professional_field_options(db, displayLocale, as_of))


@router.get("/candidates/facets", include_in_schema=False)
def retired_facets():
    raise Problem(404, "NOT_FOUND")


@router.get("/candidates/{candidate_id}")
def candidate_detail(candidate_id: ID, request: Request, actor: Actor, db: DB,
                     applicationId: Annotated[str | None, Query(pattern=ID_PATTERN)] = None,
                     displayLocale: Literal["ar", "en"] = Query("en", alias="locale")):
    allow(actor, "ats.candidates.read", "ats.applications.read", scoped=True)
    query_args(request, "applicationId", "locale")
    candidate = require_record(db, candidates, candidate_id)
    applications_data = app_history_for(db, candidate_id)
    newest = next((item for item in applications_data if item["submitted_at"] <= now()), None)
    selected = next((item for item in applications_data if item["id"] == applicationId), None) if applicationId else (
        applications_data[0] if len(applications_data) == 1 else None)
    history, selected_extraction, analysis = [], None, None
    for item in applications_data:
        resume = require_record(db, resumes, item["resume_id"])
        extraction, task = latest_resume(db, resume["id"])
        response = one(db, select(application_responses, application_form_versions.c.version_number,
                                  application_form_versions.c.configuration)
                       .join(application_form_versions, application_form_versions.c.id == application_responses.c.form_version_id)
                       .where(application_responses.c.application_id == item["id"]))
        dynamic = None
        professional_experience = None
        if response:
            professional_experience = submitted_professional_experience(
                response["answers"], response["configuration"], displayLocale,
            )
            docs = rows(db, select(application_documents.c.id, application_documents.c.field_id,
                                   application_documents.c.field_key, application_documents.c.filename,
                                   application_documents.c.media_type, application_documents.c.size,
                                   application_documents.c.uploaded_at)
                        .where(application_documents.c.application_id == item["id"])
                        .order_by(application_documents.c.uploaded_at, application_documents.c.id))
            may_read_documents = "ats.applications.documents.read" in actor["permissions"]
            dynamic = {"reference": response["reference"], "formVersion": response["version_number"],
                       "submittedAt": instant(response["submitted_at"]), "answers": response["answers"],
                       "configuration": response["configuration"],
                       "documents": [{"id": doc["id"], "fieldId": doc["field_id"], "fieldKey": doc["field_key"],
                                      "filename": doc["filename"], "mediaType": doc["media_type"], "size": doc["size"],
                                      "uploadedAt": instant(doc["uploaded_at"]),
                                      "downloadUrl": f"/api/dashboard/applications/{item['id']}/documents/{doc['id']}/content"
                                      if may_read_documents else None} for doc in docs]}
        history.append({"id": item["id"], "candidateId": candidate_id, "submittedAt": instant(item["submitted_at"]),
                        "preferredField": item["preferred_field"], "jobId": item["job_id"], "jobTitle": item["job_title"],
                        "yearsOfExperience": professional_experience,
                        "status": status(item["status"]),
                        "resume": resume_summary(resume, extraction, task), "dynamicResponse": dynamic})
        if item is selected:
            selected_extraction = detail_extraction(extraction) if extraction else None
            if task and "ats.ai.read" in actor["permissions"]:
                analysis = task_data(task, candidate, item, extraction if extraction and extraction["job_id"] == task["id"] else None)
    return envelope({
        "candidate": {"id": candidate_id, "language": None, "submitted": submitted(candidate, selected)},
        "totalApplications": len(history), "applications": history,
        "selectedApplicationId": selected["id"] if selected else None,
        "latestApplicationId": newest["id"] if newest else None,
        "extraction": selected_extraction, "analysis": analysis, "navigation": None,
    })


@router.get("/applications/{application_id}/documents/{document_id}/content")
def application_document_content(application_id: ID, document_id: ID, request: Request, actor: Actor, db: DB,
                                 disposition: Literal["inline", "attachment"] = Query("inline")):
    query_args(request, "disposition")
    allow(actor, "ats.applications.documents.read", scoped=True)
    require_record(db, applications, application_id)
    document = one(db, select(application_documents).where(
        application_documents.c.id == document_id, application_documents.c.application_id == application_id))
    if not document:
        raise Problem(404, "NOT_FOUND")
    if document["size"] > MAX_APPLICATION_DOCUMENT_BYTES:
        raise Problem(404, "NOT_FOUND")
    with open_object(document["storage_key"], document["size"]) as stream:
        content = stream.read(MAX_APPLICATION_DOCUMENT_BYTES + 1)
    import hashlib
    if len(content) != document["size"] or hashlib.sha256(content).hexdigest() != document["sha256"]:
        raise Problem(404, "NOT_FOUND")
    filename = re.sub(r"[^A-Za-z0-9._-]", "_", document["filename"]) or "document"
    return Response(content=content, media_type=document["media_type"], headers={
        "Content-Disposition": f'{disposition}; filename="{filename}"; filename*=UTF-8\'\'{quote(document["filename"], safe="")}', "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store", "Content-Security-Policy": "sandbox",
    })


def task_count(db, stmt):
    scope = stmt.order_by(None).subquery()
    counts = dict(db.execute(select(scope.c.status, func.count()).group_by(scope.c.status)).all())
    providers = dict(db.execute(select(scope.c.provider, func.count()).group_by(scope.c.provider)).all())
    return {k: counts.get(k, 0) for k in STATES}, {k: providers.get(None if k == "unassigned" else k, 0) for k in PROVIDERS}


def task_stmt():
    return select(ai_jobs, candidates.c.id.label("candidate_id"), candidates.c.name.label("candidate_name"),
                  resume_extractions.c.provider, resume_extractions.c.model).join(
        resumes, resumes.c.id == ai_jobs.c.resume_id,
    ).join(candidates, candidates.c.id == resumes.c.candidate_id).outerjoin(
        resume_extractions, resume_extractions.c.job_id == ai_jobs.c.id,
    )


def serialize_task(db, task):
    application = one(db, date_query(select(applications.c.id).where(applications.c.resume_id == task["resume_id"]),
                                     applications.c.submitted_at, applications.c.id).limit(1))
    return task_data(task, {"id": task["candidate_id"], "name": task["candidate_name"]}, application,
                     task if task["provider"] else None)


@router.get("/ai-tasks")
def task_list(request: Request, actor: Actor, db: DB, page: Annotated[int, Query(ge=1, le=99999)] = 1,
              pageSize: Literal["10", "25", "50"] = "10", q: Annotated[str | None, Query(min_length=1, max_length=200)] = None,
              status: States | None = None, provider: Providers | None = None):
    allow(actor, "ats.ai.read")
    query_args(request, "page", "pageSize", "q", "status", "provider")
    stmt = task_stmt()
    if q:
        stmt = stmt.where(filter_text([ai_jobs.c.id, resumes.c.id, candidates.c.name], q.strip()))
    if status:
        stmt = stmt.where(ai_jobs.c.status == status)
    if provider:
        stmt = stmt.where(resume_extractions.c.provider.is_(None) if provider == "unassigned"
                          else resume_extractions.c.provider == provider)
    states, providers = task_count(db, stmt)
    size = int(pageSize)
    total, entries = page_query(stmt.order_by(ai_jobs.c.created_at.desc(), ai_jobs.c.id), db, page, size)
    return page_data([serialize_task(db, x) for x in entries], total, page, size, now(),
                     statusCounts=states, providerCounts=providers)


@router.get("/ai-tasks/{task_id}")
def task_detail(task_id: ID, request: Request, actor: Actor, db: DB):
    allow(actor, "ats.ai.read", scoped=True)
    query_args(request)
    task = one(db, task_stmt().where(ai_jobs.c.id == task_id))
    if not task:
        raise Problem(404, "NOT_FOUND")
    return envelope(serialize_task(db, task))


def stream_bytes(stream, count):
    try:
        while count:
            data = stream.read(min(count, 65536))
            if not data:
                break
            count -= len(data)
            yield data
    finally:
        stream.close()


@router.get("/resumes/{resume_id}/content")
def resume_content(resume_id: ID, request: Request, actor: Actor, db: DB,
                   disposition: Literal["inline", "attachment"] = "inline"):
    allow(actor, "ats.resumes.download" if disposition == "attachment" else "ats.resumes.view", scoped=True)
    query_args(request, "disposition")
    resume = require_record(db, resumes, resume_id)
    if resume["storage_state"] != "ready" or resume["mime_type"] != "application/pdf":
        raise Problem(404, "PDF_UNAVAILABLE")
    size = resume["size"]
    if not 1 <= size <= MAX_PDF:
        raise Problem(413, "PDF_TOO_LARGE")
    part = byte_range(request.headers.get("range"), size)
    first, last = part or (0, size - 1)
    length = last - first + 1
    stream = open_object(resume["storage_key"], size)
    try:
        stream.seek(first)
        audit(db, request, f"resume.{disposition}", "resume", resume_id, actor["id"])
        db.commit()
    except BaseException:
        stream.close()
        raise
    headers = {"Accept-Ranges": "bytes", "Content-Length": str(length),
               "Content-Disposition": f"{disposition}; filename=\"resume.pdf\"; filename*=UTF-8''{quote(resume['filename'], safe='')}"}
    if part:
        headers["Content-Range"] = f"bytes {first}-{last}/{size}"
    return StreamingResponse(stream_bytes(stream, length), status_code=206 if part else 200,
                             media_type="application/pdf", headers=headers, background=BackgroundTask(stream.close))


@router.get("/integration")
def integration(request: Request, actor: Actor, db: DB):
    allow(actor, "ats.reports.read")
    query_args(request)
    db.execute(select(1))
    return envelope({"appsScript": None, "drive": None, "database": "connected", "storage": "private-filesystem",
                     "aiProcessing": get_settings().ai_mode})


@router.get("/overview")
def overview(request: Request, actor: Actor, range: Range = "all"):
    allow(actor, "ats.reports.read")
    query_args(request, "range")
    with session_factory()() as db:
        db.connection(execution_options={"isolation_level": "REPEATABLE READ"})
        return overview_data(db, range)


def overview_data(db, period):
    config = get_settings()
    as_of, zone = now(), ZoneInfo(config.reporting_timezone)
    end = as_of.astimezone(zone).date()
    day = func.date(func.timezone(config.reporting_timezone, applications.c.submitted_at))
    where = [applications.c.submitted_at <= as_of]
    first = end - timedelta(days=int(period) - 1) if period != "all" else db.scalar(
        select(func.min(day)).where(*where)) or end
    where.append(day >= first)
    bucket_days = 7 if period in ("90", "all") else 1
    day_counts = db.execute(select(day, func.count()).where(*where).group_by(day)).all()
    activity = Counter()
    for date, count in day_counts:
        activity[(date - first).days // bucket_days] += count
    labels = []
    for index in range((end-first).days // bucket_days + 1):
        labels.append({"date": (first+timedelta(days=index*bucket_days)).isoformat(), "count": activity[index]})
    groups = Counter()
    for field, count in db.execute(select(applications.c.preferred_field, func.count()).where(*where)
                                  .group_by(applications.c.preferred_field)):
        value = field.lower() if field else "unspecified"
        groups[value if value in FIELDS or value == "unspecified" else "other"] += count
    active_resume = select(applications.c.resume_id).where(*where).distinct().subquery()
    latest_state = select(ai_jobs.c.status).where(ai_jobs.c.resume_id == active_resume.c.resume_id).order_by(
        ai_jobs.c.created_at.desc(), ai_jobs.c.id,
    ).limit(1).correlate(active_resume).scalar_subquery()
    has_extraction = select(resume_extractions.c.id).where(
        resume_extractions.c.resume_id == active_resume.c.resume_id).correlate(active_resume).exists()
    analyzed = db.scalar(select(func.count()).select_from(active_resume).where(
        or_(latest_state == "completed", has_extraction)))
    waiting = select(resumes.c.id).where(resumes.c.id == active_resume.c.resume_id,
                                         resumes.c.ai_waiting_at.is_not(None)).correlate(active_resume).exists()
    awaiting = db.scalar(select(func.count()).select_from(active_resume).where(
        or_(latest_state.in_(["pending", "retrying"]), waiting), ~has_extraction))
    recent = []
    recent_apps = rows(db, date_query(select(applications, candidates.c.name, resumes.c.ai_waiting_at)
                                     .join(candidates, candidates.c.id == applications.c.candidate_id)
                                     .join(resumes, resumes.c.id == applications.c.resume_id)
                                     .where(*where), applications.c.submitted_at, applications.c.id).limit(6))
    for item in recent_apps:
        extracted, task = latest_resume(db, item["resume_id"])
        recent.append({"candidateId": item["candidate_id"], "candidateName": item["name"],
                       "candidateLanguage": None, "applicationId": item["id"],
                       "submittedAt": instant(item["submitted_at"]), "preferredField": item["preferred_field"],
                       "currentTitle": extracted["data"].get("current_job_title") if extracted else None,
                       "resumeId": item["resume_id"], "resumeLanguage": locale(extracted["language"]) if extracted else None,
                       "analysisStatus": state(extracted, task, item["ai_waiting_at"])})
    counts = dict(db.execute(select(ai_jobs.c.status, func.count()).group_by(ai_jobs.c.status)).all())
    return envelope({
        "asOf": instant(as_of), "reportingTimeZone": config.reporting_timezone, "range": period,
        "bucketDays": bucket_days, "totalCandidates": db.scalar(select(func.count()).select_from(candidates)),
        "newApplications": sum(count for _, count in day_counts), "analyzedResumes": analyzed,
        "awaitingResumes": awaiting, "activity": labels, "fields": [{"field": k, "count": n} for k, n in sorted(groups.items())],
        "statusCounts": {key: counts.get(key, 0) for key in STATES}, "recent": recent,
    })
