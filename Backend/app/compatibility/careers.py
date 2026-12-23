import base64
import binascii
import json
import logging
import re
from datetime import timedelta
from hashlib import sha256
from secrets import compare_digest, token_hex
from time import monotonic
from typing import Annotated, Literal, NoReturn

import httpx
from fastapi import APIRouter, Request
from pydantic import Field, ValidationError
from sqlalchemy import delete, select, text, update

from app.config import get_settings
from app.core import DB, Problem, advisory, digest, one, origin_guard
from app.database import new_id, now
from app.database_schema import applications, candidates, careers_permits, intake_receipts, jobs, rate_buckets, resumes
from app.modules.files.storage import MAX_PDF, free_storage_bytes, pdf_process, save
from app.modules.identity.access import Body, limit, requester
from app.modules.resume_ai.control import enqueue_intake

router = APIRouter(prefix="/api/careers", tags=["Careers"])
log = logging.getLogger(__name__)
MAX_BODY = 20_050_000
MAX_IMAGES = 10_000_000
VERIFY_BODY = 4096
SUBMISSION_ID = r"(?i)^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$"
HEX_DIGEST = r"^[a-f0-9]{64}$"
RETRY_BUSY = {"Retry-After": "10"}


class Application(Body):
    full_name: Annotated[str, Field(min_length=1, max_length=120)]
    email: Annotated[str, Field(max_length=254, pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")]
    phone: Annotated[str, Field(pattern=r"^\+[1-9][0-9]{6,14}$")]
    nationality: Annotated[str, Field(pattern=r"^(?:[A-Z]{2})?$")]
    country: Annotated[str, Field(pattern=r"^(?:[A-Z]{2})?$")]
    city: Annotated[str, Field(max_length=120)]
    preferred_field: Annotated[str, Field(max_length=120)]
    job_id: Annotated[str, Field(max_length=100)]
    locale: Literal["ar", "en", "tr", "id"]
    idempotency_key: Annotated[str, Field(pattern=SUBMISSION_ID)]
    consent: Literal[True]


class Intake(Body):
    application: Application
    file_name: Annotated[str, Field(min_length=5, max_length=255)]
    resume: Annotated[str, Field(max_length=MAX_BODY)]
    page_images: Annotated[list[str], Field(min_length=1, max_length=5)]


class Verification(Body):
    submission_id: Annotated[str, Field(pattern=SUBMISSION_ID)]
    body_sha256: Annotated[str, Field(pattern=HEX_DIGEST)]
    turnstile_token: Annotated[str, Field(min_length=1, max_length=2048)]


class UploadPermit(Body):
    permit: str


class Receipt(Body):
    success: Literal[True] = True
    application_id: str
    status: Literal["RECEIVED"] = "RECEIVED"


def ready(request):
    config = get_settings()
    if config.careers_mode == "off":
        raise Problem(503, "closed")
    if (not config.turnstile_site_key or not config.turnstile_secret_key.get_secret_value()
            or not config.privacy_notice_version or not config.careers_origin_allowed(str(request.base_url).rstrip("/"))):
        raise Problem(503, "not_configured")
    return config


def intake_origin(request):
    config = ready(request)
    try:
        origin_guard(request, config.careers_origins)
    except Problem as error:
        raise Problem(403, "origin") from error
    address = requester(request)
    if not address:
        raise Problem(403, "client_address")
    return config, address


@router.get("/config")
def config(request: Request):
    settings = ready(request)
    return {"siteKey": settings.turnstile_site_key, "mode": settings.careers_mode}


class PublicJob(Body):
    id: str
    title: str
    department: str | None
    location: str | None
    employmentType: str | None
    description: str | None


class PublicJobs(Body):
    items: list[PublicJob]


@router.get("/jobs", response_model=PublicJobs)
def public_jobs(db: DB):
    query = select(jobs.c.id, jobs.c.title, jobs.c.department, jobs.c.location,
                   jobs.c.employment_type.label("employmentType"), jobs.c.description).where(
        jobs.c.status == "OPEN", jobs.c.deleted_at.is_(None),
    ).order_by(jobs.c.updated_at.desc(), jobs.c.id)
    return {"items": [dict(row) for row in db.execute(query).mappings()]}


def reject_upload(request_id, stage, reason) -> NoReturn:
    log.warning("careers_apply_rejected request_id=%s stage=%s reason=%s", request_id, stage, reason)
    raise Problem(422, "invalid_application")


def decode(value, prefix, signature, maximum, *, request_id, stage):
    if not value.startswith(prefix):
        reject_upload(request_id, stage, "data_url_prefix")
    payload = value[len(prefix):]
    if len(payload) > ((maximum + 2) // 3) * 4:
        log.warning("careers_apply_rejected request_id=%s stage=%s reason=encoded_size_limit", request_id, stage)
        raise Problem(413, "too_large")
    try:
        data = base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError) as error:
        reject_upload(request_id, stage, "base64_decode")
    if len(data) > maximum:
        log.warning("careers_apply_rejected request_id=%s stage=%s reason=decoded_size_limit", request_id, stage)
        raise Problem(413, "too_large")
    if not data.startswith(signature):
        reject_upload(request_id, stage, "signature")
    return data


def request_fingerprint(body: Intake, request_id="unknown"):
    app = body.application
    values = app.model_dump(exclude={"consent"})
    if any(re.search(r"[\x00-\x1f\x7f]", value) for value in values.values()):
        reject_upload(request_id, "application_fields", "control_character")
    values = {name: value.strip() for name, value in values.items()}
    values["email"] = values["email"].lower()
    values["idempotency_key"] = values["idempotency_key"].lower()
    if len(values["full_name"]) < 3 or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,99}|", values["job_id"]):
        reject_upload(request_id, "application_fields", "name_or_job_id")
    file = body.file_name
    if not file.lower().endswith(".pdf") or re.search(r"[\x00-\x1f\x7f/\\]", file):
        reject_upload(request_id, "file_name", "invalid_pdf_filename")
    pdf = decode(body.resume, "data:application/pdf;base64,", b"%PDF-", MAX_PDF,
                 request_id=request_id, stage="pdf_payload")
    image_hashes, remaining = [], MAX_IMAGES
    for index, item in enumerate(body.page_images):
        image = decode(item, "data:image/png;base64,", b"\x89PNG\r\n\x1a\n", remaining,
                       request_id=request_id, stage=f"page_image_{index + 1}")
        remaining -= len(image)
        image_hashes.append(sha256(image).hexdigest())
    # The legacy request hash uses JavaScript key order and UTF-8 JSON.stringify bytes.
    legacy_name = file.encode("utf-16-le")[:400].decode("utf-16-le", errors="surrogatepass")
    payload = {"application": values, "file_name": legacy_name, "pdf_hash": sha256(pdf).hexdigest(),
               "image_hashes": image_hashes}
    canonical = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    fingerprint = sha256(canonical.encode("utf-8", errors="backslashreplace")).hexdigest()
    return values, pdf, payload["pdf_hash"], fingerprint


def valid_challenge(payload, token, config, hostname, *, action="careers_apply", mode=None):
    if not isinstance(payload, dict) or payload.get("success") is not True:
        return False
    if payload.get("hostname") == hostname and payload.get("action") == action:
        return True
    # Siteverify's published dummy response specifies example.com and omits action.
    # Only the official passing widgets on isolated local synthetic intake may use it.
    return (config.local and (mode or config.careers_mode) == "synthetic"
            and hostname in {"localhost", "127.0.0.1", "::1"}
            and re.fullmatch(r"1x0{20}(AA|BB)", config.turnstile_site_key) is not None
            and token == "XXXX.DUMMY.TOKEN.XXXX" and payload.get("hostname") == "example.com"
            and "action" not in payload)


def siteverify(token, ip, config, hostname, *, action="careers_apply", mode=None):
    deadline = monotonic() + 8
    try:
        with httpx.Client(timeout=httpx.Timeout(4, connect=3), follow_redirects=False, trust_env=False) as client:
            with client.stream("POST", "https://challenges.cloudflare.com/turnstile/v0/siteverify",
                               data={"secret": config.turnstile_secret_key.get_secret_value(),
                                     "response": token, "remoteip": ip}) as response:
                response.raise_for_status()
                data = bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data) > 32_768 or monotonic() >= deadline:
                        raise ValueError("Response size limit")
                payload = json.loads(data)
    except (httpx.HTTPError, ValueError) as error:
        raise Problem(503, "verification_unavailable") from error
    if not valid_challenge(payload, token, config, hostname, action=action, mode=mode):
        raise Problem(403, "verification")


def prune_expired(db, table, timestamp, cutoff):
    expired = select(table.c.id).where(timestamp < cutoff).order_by(timestamp).limit(64).with_for_update(skip_locked=True)
    db.execute(delete(table).where(table.c.id.in_(expired)))


@router.post("/verify", response_model=UploadPermit)
def verify(body: Verification, request: Request, db: DB):
    settings, address = intake_origin(request)
    permitted = limit(db, f"careers-verify:{address}", 60, settings.careers_verify_limit)
    prune_expired(db, rate_buckets, rate_buckets.c.window_at, now() - timedelta(days=1))
    db.commit()
    if not permitted:
        raise Problem(429, "rate_limit", {"Retry-After": "60"})
    siteverify(body.turnstile_token, address, settings, request.url.hostname)
    token = token_hex(32)
    issued_at = now()
    prune_expired(db, careers_permits, careers_permits.c.expires_at, issued_at)
    db.execute(careers_permits.insert().values(id=digest(token), submission_id=body.submission_id.lower(),
               body_hash=body.body_sha256, expires_at=issued_at + timedelta(seconds=settings.careers_permit_seconds)))
    db.commit()
    return UploadPermit(permit=token)


def claim_upload(db, token, address, config):
    instant = now()
    permit = one(db, update(careers_permits).where(careers_permits.c.id == digest(token),
                 careers_permits.c.expires_at > instant, careers_permits.c.used_at.is_(None))
                 .values(used_at=instant).returning(careers_permits.c.submission_id, careers_permits.c.body_hash))
    if not permit:
        raise Problem(403, "verification")
    permitted = limit(db, f"careers:{address}", 60, config.careers_limit)
    db.commit()
    if not permitted:
        raise Problem(429, "rate_limit", {"Retry-After": "60"})
    return permit


def intake_submission(db, settings, body, details, request_id="unknown"):
    values, pdf, pdf_hash, fingerprint = details
    key = values["idempotency_key"]
    advisory(db, f"intake:{key}")
    existing = one(db, select(intake_receipts).where(intake_receipts.c.id == key))
    if existing:
        if existing["request_hash"] != fingerprint:
                log.warning("careers_apply_rejected request_id=%s stage=idempotency reason=request_hash_mismatch",
                        request_id)
                raise Problem(409, "idempotency_conflict")
        if existing["status"] != "COMPLETED" or not existing["application_id"]:
            raise Problem(422, "ats_rejected")
        db.commit()
        return Receipt(application_id=existing["application_id"])
    try:
        free = free_storage_bytes()
    except OSError as error:
        raise Problem(503, "unavailable", RETRY_BUSY) from error
    if free < settings.careers_storage_min_free_mib * 1024**2 + settings.careers_upload_slots * MAX_PDF:
        raise Problem(503, "unavailable", RETRY_BUSY)
    try:
        pages, _ = pdf_process(pdf)
    except Problem as error:
        log.warning("careers_apply_rejected request_id=%s stage=pdf_security reason=%s",
                    request_id, error.code)
        raise Problem(422 if error.status == 422 else 503,
                      "invalid_application" if error.status == 422 else "unavailable") from error
    if pages != len(body.page_images):
        log.warning("careers_apply_rejected request_id=%s stage=page_consistency reason=page_count_mismatch pdf_pages=%d image_pages=%d",
                    request_id, pages, len(body.page_images))
        raise Problem(422, "invalid_application")
    job_id = values["job_id"]
    if job_id and not db.scalar(select(jobs.c.id).where(
        jobs.c.id == job_id, jobs.c.status == "OPEN", jobs.c.deleted_at.is_(None),
    ).with_for_update()):
        log.warning("careers_apply_rejected request_id=%s stage=job_intake reason=job_not_open", request_id)
        raise Problem(422, "ats_rejected")
    candidate_id, resume_id, application_id = new_id(), new_id(), new_id()
    storage_key = token_hex(32)
    instant = now()
    identity = {"name": values["full_name"], "email": values["email"], "phone": values["phone"],
                **{field: values[field] or None for field in ("city", "country", "nationality")}}
    # The advisory storage lock coordinates promotion and orphan reconciliation. A failed commit
    # leaves an unpublished, private object for the age-gated reconciler.
    advisory(db, f"object:{storage_key}")
    save(storage_key, pdf)
    db.execute(candidates.insert().values(id=candidate_id, **identity))
    db.execute(resumes.insert().values(id=resume_id, candidate_id=candidate_id, storage_key=storage_key,
               filename=body.file_name, mime_type="application/pdf", size=len(pdf), sha256=pdf_hash, pages=pages))
    db.execute(applications.insert().values(
        id=application_id, candidate_id=candidate_id, job_id=job_id or None, resume_id=resume_id,
        submitted_identity=identity, preferred_field=values["preferred_field"] or None, locale=values["locale"],
        consent_at=instant, privacy_notice_version=settings.privacy_notice_version,
        submitted_at=instant, source="WEBSITE", status="NEW",
    ))
    enqueue_intake(db, settings, resume_id, instant)
    db.execute(intake_receipts.insert().values(id=key, request_hash=fingerprint, application_id=application_id,
                                              status="COMPLETED"))
    db.commit()
    return Receipt(application_id=application_id)


upload_schema = Intake.model_json_schema()
upload_schema["properties"]["application"] = upload_schema.pop("$defs")["Application"]


@router.post("/apply", response_model=Receipt, openapi_extra={
    "parameters": [{"name": "X-Careers-Permit", "in": "header", "required": True,
                    "schema": {"type": "string", "pattern": HEX_DIGEST}}],
    "requestBody": {"required": True, "content": {"application/json": {"schema": upload_schema}}},
})
def apply(request: Request, db: DB):
    settings = get_settings()
    request_id = request.state.request_id
    raw, permit = request.state.careers_upload
    if not compare_digest(sha256(raw).hexdigest(), permit["body_hash"]):
        log.warning("careers_apply_rejected request_id=%s stage=upload_digest reason=permit_body_hash_mismatch", request_id)
        raise Problem(403, "verification")
    try:
        body = Intake.model_validate_json(raw)
    except ValidationError as error:
        fields = sorted({".".join(str(part) for part in item["loc"]) for item in error.errors()})
        error_types = sorted({item["type"] for item in error.errors()})
        log.warning("careers_apply_rejected request_id=%s stage=request_schema reason=validation_error fields=%s types=%s",
                    request_id, fields, error_types)
        raise Problem(422, "invalid_application") from error
    if body.application.idempotency_key.lower() != permit["submission_id"]:
        log.warning("careers_apply_rejected request_id=%s stage=idempotency reason=permit_submission_mismatch", request_id)
        raise Problem(403, "verification")
    if settings.careers_mode == "synthetic" and not body.application.email.lower().endswith("@example.test"):
        log.warning("careers_apply_rejected request_id=%s stage=synthetic_policy reason=non_synthetic_email", request_id)
        raise Problem(422, "synthetic_only")
    details = request_fingerprint(body, request_id)
    db.execute(text("SELECT set_config('transaction_timeout', :duration, true)"),
               {"duration": f"{settings.careers_processing_seconds}s"})
    db.execute(text("SET LOCAL lock_timeout = '5s'"))
    return intake_submission(db, settings, body, details, request_id)
