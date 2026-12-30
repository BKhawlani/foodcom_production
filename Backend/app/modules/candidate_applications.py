"""Candidate-owned application drafts and private draft documents."""
from __future__ import annotations

import hashlib
import json
import math
import re
import unicodedata
from datetime import date
from secrets import token_hex
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import APIRouter, File, Form, Request, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert
from starlette.concurrency import run_in_threadpool

from app.compatibility.careers import jobs
from app.core import DB, Problem, advisory, envelope, one, rows
from app.database import new_id, now
from app.database_schema import (
    application_documents, application_form_versions, application_forms, application_responses,
    candidate_application_documents,
    candidate_application_drafts, candidate_document_cleanup,
    resumes,
)
from app.modules.application_field_ids import JOB_SELECTION_FIELD_ID
from app.modules.files import storage
from app.modules.identity.access import limit, requester
from app.modules.identity.candidate_auth import Candidate, candidate_current

router = APIRouter(tags=["Candidate Applications"])
FORM_KEY = "candidate_application"
MAX_DRAFT_BYTES = 100_000
MAX_DOCUMENT_BYTES = 10 * 1024 * 1024
SAFE_TYPES = {"application/pdf", "image/jpeg", "image/png"}
FIELD_ID = re.compile(r"^[a-z][a-z0-9_-]{0,63}$")
EMAIL = re.compile(r"^[^\s@]{1,64}@[^\s@.]+(?:\.[^\s@.]+)+$")
PHONE = re.compile(r"^[+0-9().\-\s]{7,30}$")


class StrictBody(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class DraftIntent(StrictBody):
    type: Literal["job", "general"]
    jobId: str | None = Field(default=None, min_length=1, max_length=128)


class DraftUpdate(StrictBody):
    lockVersion: int = Field(ge=1)
    answers: dict[str, Any] = Field(max_length=80)
    currentStep: int = Field(ge=0, le=12)


class DiscardRequest(StrictBody):
    confirm: Literal[True]


class DocumentRemoval(StrictBody):
    documentId: str = Field(min_length=1, max_length=128)


def _field_map(configuration: dict) -> dict[str, dict]:
    result = {}
    for section in configuration.get("sections", []):
        if section.get("enabled"):
            for field in section.get("fields", []):
                if field.get("enabled"):
                    result[field["id"]] = field
    return result


def _public_form(version_number: int, configuration: dict) -> dict:
    sections = []
    for section in configuration.get("sections", []):
        if not section.get("enabled"):
            continue
        fields = [{key: ( [option for option in field.get("options", []) if option.get("enabled", True)]
                         if key == "options" else field.get(key)) for key in (
            "id", "key", "type", "label", "placeholder", "helpText", "required", "order", "validation", "options",
        )} for field in section.get("fields", []) if field.get("enabled")]
        sections.append({"id": section["id"], "title": section["title"],
                         "description": section.get("description", {}), "order": section["order"], "fields": fields})
    return {"version": version_number, "title": configuration["title"], "sections": sections}


def _latest_form(db):
    row = one(db, select(application_forms.c.published_version_id).where(application_forms.c.form_key == FORM_KEY))
    if not row or not row["published_version_id"]:
        raise Problem(409, "APPLICATION_FORM_UNAVAILABLE")
    version = one(db, select(application_form_versions.c.id, application_form_versions.c.version_number,
                             application_form_versions.c.configuration).where(
        application_form_versions.c.id == row["published_version_id"]))
    if not version:
        raise Problem(503, "APPLICATION_FORM_UNAVAILABLE")
    return version


def _draft(db, account_id: str, *, lock: bool = False):
    query = (select(candidate_application_drafts, application_form_versions.c.version_number,
                    application_form_versions.c.configuration)
             .join(application_form_versions,
                   application_form_versions.c.id == candidate_application_drafts.c.form_version_id)
             .where(candidate_application_drafts.c.account_id == account_id))
    return one(db, query.with_for_update(of=candidate_application_drafts) if lock else query)


def _document_metadata(row: dict) -> dict:
    return {"id": row["id"], "fieldId": row["field_id"], "filename": row["original_filename"],
            "mediaType": row["media_type"], "size": row["size"], "uploadedAt": row["uploaded_at"],
            "validationStatus": row["validation_status"]}


def _documents(db, draft_id: str) -> list[dict]:
    return [_document_metadata(row) for row in rows(db, select(candidate_application_documents).where(
        candidate_application_documents.c.draft_id == draft_id).order_by(
            candidate_application_documents.c.uploaded_at, candidate_application_documents.c.id))]


def _vacancy(db, job_id: str | None):
    if not job_id:
        return None
    return one(db, select(jobs.c.id, jobs.c.title, jobs.c.location, jobs.c.status, jobs.c.deleted_at).where(
        jobs.c.id == job_id))


def _payload(db, draft: dict) -> dict:
    vacancy = _vacancy(db, draft["job_id"])
    return {
        "draft": {"id": draft["id"], "intent": {"type": draft["intent_type"], "jobId": draft["job_id"]},
                  "answers": draft["answers"], "currentStep": draft["current_step"],
                  "lockVersion": draft["lock_version"], "createdAt": draft["created_at"], "updatedAt": draft["updated_at"]},
        "form": _public_form(draft["version_number"], draft["configuration"]),
        "documents": _documents(db, draft["id"]),
        "vacancyAvailable": draft["intent_type"] != "job" or bool(vacancy and vacancy["status"] == "OPEN" and vacancy["deleted_at"] is None),
        "vacancy": ({"id": vacancy["id"], "title": vacancy["title"], "location": vacancy["location"]}
                    if vacancy else None),
    }


def _queue_cleanup(db, key: str) -> None:
    if not re.fullmatch(r"[a-f0-9]{64}", key):
        raise ValueError("Invalid private storage key")
    db.execute(insert(candidate_document_cleanup).values(id=new_id(), storage_key=key).on_conflict_do_nothing(
        index_elements=[candidate_document_cleanup.c.storage_key]))


def drain_document_cleanup(db, maximum: int = 32) -> int:
    """Retry committed file removals; every queued object is unreferenced or reserved for an upload."""
    pending = rows(db, select(candidate_document_cleanup).order_by(candidate_document_cleanup.c.created_at)
                   .limit(maximum).with_for_update(skip_locked=True))
    removed = 0
    for item in pending:
        still_referenced = any(db.scalar(select(table.c.id).where(
            table.c.storage_key == item["storage_key"]).limit(1)) is not None for table in (
                resumes, application_documents, candidate_application_documents,
            ))
        if still_referenced:
            continue
        try:
            storage.remove_private_key(item["storage_key"])
        except OSError:
            continue
        db.execute(delete(candidate_document_cleanup).where(candidate_document_cleanup.c.id == item["id"]))
        removed += 1
    db.commit()
    return removed


def _normalize_answers(raw: dict, form: dict, intent_type: str, job_id: str | None, verified_email: str, db) -> dict:
    try:
        if len(json.dumps(raw, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > MAX_DRAFT_BYTES:
            raise Problem(413, "DRAFT_TOO_LARGE")
    except (TypeError, ValueError, RecursionError) as error:
        raise Problem(422, "INVALID_DRAFT_ANSWERS") from error
    fields = _field_map(form)
    normalized: dict[str, Any] = {}
    for field_id, value in raw.items():
        if not isinstance(field_id, str) or not FIELD_ID.fullmatch(field_id) or field_id not in fields:
            raise Problem(422, "UNKNOWN_FORM_FIELD")
        field = fields[field_id]
        kind, key, rules = field["type"], field["key"], field.get("validation") or {}
        if kind == "file":
            raise Problem(422, "DOCUMENTS_USE_UPLOAD_ENDPOINT")
        if key == "verified_email":
            if not isinstance(value, str) or value.strip().casefold() not in {"", verified_email.casefold()}:
                # The authoritative address is provided from the account, never persisted from client JSON.
                raise Problem(422, "PROTECTED_FIELD")
            continue
        if key == JOB_SELECTION_FIELD_ID:
            if intent_type == "job":
                if value not in {None, "", job_id}:
                    raise Problem(422, "PROTECTED_FIELD")
                continue
            if value in (None, ""):
                continue
            allowed = {option.get("value") for option in field.get("options", []) if option.get("enabled", True)}
            if not isinstance(value, str) or value not in allowed:
                raise Problem(422, "INVALID_FIELD_VALUE")
            # Legacy job-selection answers in a general application remain pinned
            # draft data, but they never assert a live vacancy relationship.
            normalized[field_id] = value
            continue
        if kind == "checkbox":
            if not isinstance(value, bool):
                raise Problem(422, "INVALID_FIELD_VALUE")
        elif kind == "multi_select":
            allowed = {option.get("value") for option in field.get("options", []) if option.get("enabled", True)}
            if not isinstance(value, list) or len(value) > 40 or any(not isinstance(item, str) or item not in allowed for item in value) or len(set(value)) != len(value):
                raise Problem(422, "INVALID_FIELD_VALUE")
        elif kind in {"select", "radio"}:
            allowed = {option.get("value") for option in field.get("options", []) if option.get("enabled", True)}
            if not isinstance(value, str) or (value and value not in allowed):
                raise Problem(422, "INVALID_FIELD_VALUE")
        elif kind == "number":
            if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
                raise Problem(422, "INVALID_FIELD_VALUE")
            if (isinstance(rules.get("min"), (int, float)) and value < rules["min"]) or (isinstance(rules.get("max"), (int, float)) and value > rules["max"]):
                raise Problem(422, "INVALID_FIELD_VALUE")
        elif kind == "date":
            if not isinstance(value, str) or not value:
                value = ""
            elif not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                raise Problem(422, "INVALID_FIELD_VALUE")
            else:
                try:
                    parsed = date.fromisoformat(value)
                except ValueError as error:
                    raise Problem(422, "INVALID_FIELD_VALUE") from error
                if (rules.get("minDate") and value < rules["minDate"]) or (rules.get("maxDate") and value > rules["maxDate"]):
                    raise Problem(422, "INVALID_FIELD_VALUE")
        elif kind in {"country", "nationality"}:
            if not isinstance(value, str) or (value and not re.fullmatch(r"[A-Z]{2,3}", value)):
                raise Problem(422, "INVALID_FIELD_VALUE")
        else:
            if not isinstance(value, str):
                raise Problem(422, "INVALID_FIELD_VALUE")
            value = value.strip()
            if value and ((len(value) < rules.get("minLength", 0)) or len(value) > rules.get("maxLength", 10_000)):
                raise Problem(422, "INVALID_FIELD_VALUE")
            if value and kind == "email" and not EMAIL.fullmatch(value):
                raise Problem(422, "INVALID_FIELD_VALUE")
            if value and kind == "phone" and not PHONE.fullmatch(value):
                raise Problem(422, "INVALID_FIELD_VALUE")
        if kind == "number" and value is None:
            continue
        if value not in ("", [], None):
            normalized[field_id] = value
    if len(json.dumps(normalized, ensure_ascii=False, separators=(",", ":")).encode("utf-8")) > MAX_DRAFT_BYTES:
        raise Problem(413, "DRAFT_TOO_LARGE")
    return normalized


def _safe_filename(value: str | None) -> str:
    raw = unicodedata.normalize("NFC", value or "document")
    raw = "".join("_" if unicodedata.category(char).startswith("C") or char in "/\\" else char for char in raw)
    raw = raw.strip(" .")[:200]
    return raw or "document"


def _active_field(draft: dict, field_id: str) -> dict:
    field = _field_map(draft["configuration"]).get(field_id)
    if not field or field.get("type") != "file":
        raise Problem(404, "DOCUMENT_FIELD_UNAVAILABLE")
    return field


def _allowed_file(field: dict, data: bytes) -> str:
    configured = field.get("validation", {}).get("allowedTypes", [])
    if data.startswith(b"%PDF-"):
        if len(data) > storage.MAX_PDF:
            raise Problem(413, "DOCUMENT_TOO_LARGE")
        storage.pdf_process(data, render=False)
        detected = "application/pdf"
    elif data.startswith(b"\x89PNG\r\n\x1a\n") or data.startswith(b"\xff\xd8\xff"):
        detected = "image/png" if data.startswith(b"\x89PNG\r\n\x1a\n") else "image/jpeg"
        if detected not in SAFE_TYPES:
            raise Problem(415, "DOCUMENT_TYPE_NOT_ALLOWED")
    else:
        raise Problem(415, "DOCUMENT_TYPE_NOT_ALLOWED")
    if detected not in SAFE_TYPES or detected not in configured:
        raise Problem(415, "DOCUMENT_TYPE_NOT_ALLOWED")
    return detected


@router.post("/api/candidate/application-drafts", status_code=201)
def start_draft(body: DraftIntent, request: Request, db: DB, account: Candidate):
    drain_document_cleanup(db)
    account = candidate_current(request, db)
    advisory(db, "candidate-application-draft:" + account["id"])
    if db.scalar(select(application_responses.c.id).where(application_responses.c.account_id == account["id"]).limit(1)):
        db.rollback()
        raise Problem(409, "APPLICATION_ALREADY_SUBMITTED")
    existing = _draft(db, account["id"], lock=True)
    if existing:
        if existing["intent_type"] == body.type and existing["job_id"] == body.jobId:
            result = envelope(_payload(db, existing))
            db.commit()
            return Response(content=json.dumps(result, default=str), media_type="application/json", status_code=200,
                            headers={"Cache-Control": "private, no-store"})
        db.rollback()
        raise Problem(409, "ACTIVE_DRAFT_EXISTS")
    if (body.type == "job") != bool(body.jobId):
        raise Problem(422, "INVALID_APPLICATION_INTENT")
    if body.jobId and not _field_key_safe(body.jobId):
        raise Problem(422, "INVALID_APPLICATION_INTENT")
    if body.jobId:
        vacancy = _vacancy(db, body.jobId)
        if not vacancy or vacancy["status"] != "OPEN" or vacancy["deleted_at"] is not None:
            raise Problem(409, "VACANCY_UNAVAILABLE")
    version = _latest_form(db)
    draft_id = new_id()
    db.execute(candidate_application_drafts.insert().values(
        id=draft_id, account_id=account["id"], form_version_id=version["id"], intent_type=body.type,
        job_id=body.jobId, answers={}, current_step=0, lock_version=1,
    ))
    db.commit()
    draft = _draft(db, account["id"])
    return envelope(_payload(db, draft))


def _field_key_safe(value: str) -> bool:
    return bool(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,127}", value))


@router.get("/api/candidate/application-drafts/current")
def get_current_draft(request: Request, db: DB, account: Candidate):
    drain_document_cleanup(db)
    account = candidate_current(request, db)
    draft = _draft(db, account["id"])
    if not draft:
        raise Problem(404, "DRAFT_NOT_FOUND")
    return envelope(_payload(db, draft))


@router.put("/api/candidate/application-drafts/current")
def save_draft(body: DraftUpdate, request: Request, db: DB, account: Candidate):
    draft = _draft(db, account["id"], lock=True)
    if not draft:
        raise Problem(404, "DRAFT_NOT_FOUND")
    if draft["lock_version"] != body.lockVersion:
        db.rollback()
        raise Problem(409, "DRAFT_CONCURRENT_MODIFICATION")
    sections = [item for item in draft["configuration"].get("sections", []) if item.get("enabled")]
    if body.currentStep > len(sections):
        raise Problem(422, "INVALID_DRAFT_STEP")
    answers = _normalize_answers(body.answers, draft["configuration"], draft["intent_type"], draft["job_id"], account["email"], db)
    updated = db.execute(update(candidate_application_drafts).where(
        candidate_application_drafts.c.id == draft["id"], candidate_application_drafts.c.account_id == account["id"],
        candidate_application_drafts.c.lock_version == body.lockVersion,
    ).values(answers=answers, current_step=body.currentStep, lock_version=body.lockVersion + 1, updated_at=now())
      .returning(candidate_application_drafts.c.lock_version, candidate_application_drafts.c.updated_at)).mappings().first()
    if not updated:
        db.rollback()
        raise Problem(409, "DRAFT_CONCURRENT_MODIFICATION")
    db.commit()
    return envelope({"lockVersion": updated["lock_version"], "updatedAt": updated["updated_at"], "answers": answers,
                     "currentStep": body.currentStep})


@router.delete("/api/candidate/application-drafts/current")
def discard_draft(body: DiscardRequest, db: DB, account: Candidate):
    advisory(db, "candidate-application-draft:" + account["id"])
    draft = _draft(db, account["id"], lock=True)
    if not draft:
        raise Problem(404, "DRAFT_NOT_FOUND")
    keys = rows(db, select(candidate_application_documents.c.storage_key).where(
        candidate_application_documents.c.draft_id == draft["id"]))
    for item in keys:
        _queue_cleanup(db, item["storage_key"])
    db.execute(delete(candidate_application_drafts).where(
        candidate_application_drafts.c.id == draft["id"], candidate_application_drafts.c.account_id == account["id"]))
    db.commit()
    removed = drain_document_cleanup(db)
    return envelope({"discarded": True, "cleanupPending": len(keys) - removed})


@router.get("/api/candidate/application-drafts/current/documents")
def list_documents(db: DB, account: Candidate):
    draft = _draft(db, account["id"])
    if not draft:
        raise Problem(404, "DRAFT_NOT_FOUND")
    return envelope({"items": _documents(db, draft["id"])})


@router.post("/api/candidate/application-drafts/current/documents", status_code=201)
async def upload_document(request: Request, db: DB, account: Candidate, fieldId: Annotated[str, Form()],
                          file: Annotated[UploadFile, File()], replaceDocumentId: Annotated[str | None, Form()] = None):
    drain_document_cleanup(db)
    account = candidate_current(request, db)
    draft = _draft(db, account["id"])
    if not draft:
        raise Problem(404, "DRAFT_NOT_FOUND")
    field = _active_field(draft, fieldId)
    rules = field.get("validation", {})
    max_bytes = min(int(rules.get("maxBytes", MAX_DOCUMENT_BYTES)), MAX_DOCUMENT_BYTES)
    max_files = min(int(rules.get("maxFiles", 1)), 5)
    data = await file.read(max_bytes + 1)
    if not data or len(data) > max_bytes:
        raise Problem(413, "DOCUMENT_TOO_LARGE")
    media_type = await run_in_threadpool(_allowed_file, field, data)
    address = requester(request) or "unknown"
    if not limit(db, f"candidate-document:{account['id']}:{address}", 3600, 60):
        db.commit()
        raise Problem(429, "RATE_LIMITED", {"Retry-After": "3600"})
    db.commit()
    account = candidate_current(request, db)
    key = token_hex(32)
    _queue_cleanup(db, key)
    db.commit()
    try:
        account = candidate_current(request, db)
        await run_in_threadpool(storage.save, key, data)
        if media_type in {"image/jpeg", "image/png"}:
            from app.modules.cms.image_processing import validate_image
            await run_in_threadpool(validate_image, get_settings_storage_path(key), media_type)
        checksum = hashlib.sha256(data).hexdigest()
        advisory(db, "candidate-application-draft:" + account["id"])
        current = _draft(db, account["id"], lock=True)
        if not current or current["id"] != draft["id"]:
            raise Problem(409, "DRAFT_CHANGED")
        current_field = _active_field(current, fieldId)
        old_rows = rows(db, select(candidate_application_documents).where(
            candidate_application_documents.c.draft_id == current["id"],
            candidate_application_documents.c.field_id == fieldId).order_by(candidate_application_documents.c.uploaded_at))
        replace_row = None
        if replaceDocumentId:
            replace_row = next((item for item in old_rows if item["id"] == replaceDocumentId), None)
            if not replace_row:
                raise Problem(404, "DOCUMENT_NOT_FOUND")
        elif len(old_rows) >= max_files:
            raise Problem(409, "DOCUMENT_COUNT_LIMIT")
        elif current_field.get("required") and int(current_field.get("validation", {}).get("maxFiles", 1)) == 1 and old_rows:
            raise Problem(409, "DOCUMENT_REPLACEMENT_REQUIRED")
        if replace_row:
            _queue_cleanup(db, replace_row["storage_key"])
            db.execute(delete(candidate_application_documents).where(candidate_application_documents.c.id == replace_row["id"]))
        document_id = new_id()
        db.execute(candidate_application_documents.insert().values(
            id=document_id, draft_id=current["id"], field_id=fieldId, original_filename=_safe_filename(file.filename),
            storage_key=key, media_type=media_type, size=len(data), sha256=checksum,
            validation_status="validated", uploaded_at=now(),
        ))
        db.execute(delete(candidate_document_cleanup).where(candidate_document_cleanup.c.storage_key == key))
        db.commit()
    except BaseException:
        db.rollback()
        try:
            drain_document_cleanup(db)
        except Exception:
            db.rollback()
        raise
    drain_document_cleanup(db)
    saved = one(db, select(candidate_application_documents).where(candidate_application_documents.c.id == document_id))
    return envelope(_document_metadata(saved))


def get_settings_storage_path(key: str):
    from pathlib import Path
    from app.config import get_settings
    if not re.fullmatch(r"[a-f0-9]{64}", key):
        raise Problem(404, "DOCUMENT_NOT_FOUND")
    return get_settings().storage_root / key


@router.delete("/api/candidate/application-drafts/current/documents")
def remove_document(body: DocumentRemoval, db: DB, account: Candidate):
    advisory(db, "candidate-application-draft:" + account["id"])
    draft = _draft(db, account["id"], lock=True)
    if not draft:
        raise Problem(404, "DRAFT_NOT_FOUND")
    document = one(db, select(candidate_application_documents).where(
        candidate_application_documents.c.id == body.documentId,
        candidate_application_documents.c.draft_id == draft["id"]))
    if not document:
        raise Problem(404, "DOCUMENT_NOT_FOUND")
    _queue_cleanup(db, document["storage_key"])
    db.execute(delete(candidate_application_documents).where(candidate_application_documents.c.id == document["id"]))
    db.commit()
    removed = drain_document_cleanup(db)
    return envelope({"removed": True, "cleanupPending": removed == 0})


@router.get("/api/candidate/application-drafts/current/documents/content")
def read_document(documentId: str, db: DB, account: Candidate):
    draft = _draft(db, account["id"])
    if not draft:
        raise Problem(404, "DOCUMENT_NOT_FOUND")
    row = one(db, select(candidate_application_documents).where(
        candidate_application_documents.c.id == documentId,
        candidate_application_documents.c.draft_id == draft["id"]))
    if not row:
        raise Problem(404, "DOCUMENT_NOT_FOUND")
    with storage.open_object(row["storage_key"], row["size"]) as stream:
        data = stream.read(MAX_DOCUMENT_BYTES + 1)
    if len(data) != row["size"] or hashlib.sha256(data).hexdigest() != row["sha256"]:
        raise Problem(404, "DOCUMENT_NOT_FOUND")
    filename = row["original_filename"]
    fallback = re.sub(r"[^A-Za-z0-9._-]", "_", filename) or "document"
    return Response(data, media_type=row["media_type"], headers={
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "sandbox", "Content-Disposition": f"attachment; filename=\"{fallback}\"; filename*=UTF-8''{quote(filename)}",
    })
