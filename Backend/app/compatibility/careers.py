import base64
import binascii
import json
import re
from hashlib import sha256
from secrets import token_hex
from typing import Annotated, Literal

import httpx
from fastapi import APIRouter, Request
from pydantic import Field

from app.config import get_settings
from app.core import DB, Problem, advisory, one
from app.database import new_id, now
from app.database_schema import ai_jobs, applications, candidates, intake_receipts, jobs, resumes
from app.modules.files.storage import MAX_PDF, pdf_process, save
from app.modules.identity.access import Body, requester
from sqlalchemy import select

router = APIRouter(prefix="/api/careers", tags=["Careers"])
MAX_BODY = 20_050_000
MAX_IMAGES = 10_000_000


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
    idempotency_key: Annotated[str, Field(pattern=r"(?i)^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$")]
    consent: Literal[True]


class Intake(Body):
    application: Application
    file_name: Annotated[str, Field(min_length=5, max_length=255)]
    resume: Annotated[str, Field(max_length=MAX_BODY)]
    page_images: Annotated[list[str], Field(min_length=1, max_length=5)]
    turnstile_token: Annotated[str, Field(min_length=1, max_length=2048)]


class Receipt(Body):
    success: Literal[True] = True
    application_id: str
    status: Literal["RECEIVED"] = "RECEIVED"


def ready(request):
    config = get_settings()
    if config.careers_mode == "off":
        raise Problem(503, "closed")
    if (not config.turnstile_site_key or not config.turnstile_secret_key.get_secret_value()
            or not config.privacy_notice_version or str(request.base_url).rstrip("/") != config.careers_allowed_origin):
        raise Problem(503, "not_configured")
    return config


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


def decode(value, prefix, signature, maximum):
    if not value.startswith(prefix):
        raise Problem(422, "invalid_application")
    payload = value[len(prefix):]
    if len(payload) > ((maximum + 2) // 3) * 4:
        raise Problem(413, "too_large")
    try:
        data = base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError) as error:
        raise Problem(422, "invalid_application") from error
    if len(data) > maximum:
        raise Problem(413, "too_large")
    if not data.startswith(signature):
        raise Problem(422, "invalid_application")
    return data


def request_fingerprint(body: Intake):
    app = body.application
    values = app.model_dump(exclude={"consent"})
    if any(re.search(r"[\x00-\x1f\x7f]", value) for value in values.values()):
        raise Problem(422, "invalid_application")
    values = {name: value.strip() for name, value in values.items()}
    values["email"] = values["email"].lower()
    values["idempotency_key"] = values["idempotency_key"].lower()
    if len(values["full_name"]) < 3 or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,99}|", values["job_id"]):
        raise Problem(422, "invalid_application")
    file = body.file_name
    if not file.lower().endswith(".pdf") or re.search(r"[\x00-\x1f\x7f/\\]", file):
        raise Problem(422, "invalid_application")
    pdf = decode(body.resume, "data:application/pdf;base64,", b"%PDF-", MAX_PDF)
    image_hashes, remaining = [], MAX_IMAGES
    for item in body.page_images:
        image = decode(item, "data:image/png;base64,", b"\x89PNG\r\n\x1a\n", remaining)
        remaining -= len(image)
        image_hashes.append(sha256(image).hexdigest())
    # The legacy request hash uses JavaScript key order and UTF-8 JSON.stringify bytes.
    legacy_name = file.encode("utf-16-le")[:400].decode("utf-16-le", errors="surrogatepass")
    payload = {"application": values, "file_name": legacy_name, "pdf_hash": sha256(pdf).hexdigest(),
               "image_hashes": image_hashes}
    canonical = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    fingerprint = sha256(canonical.encode("utf-8", errors="backslashreplace")).hexdigest()
    return values, pdf, payload["pdf_hash"], fingerprint


def valid_challenge(payload, token, config, hostname):
    if not isinstance(payload, dict) or payload.get("success") is not True:
        return False
    if payload.get("hostname") == hostname and payload.get("action") == "careers_apply":
        return True
    # Siteverify's published dummy response specifies example.com and omits action.
    # Only the official passing widgets on isolated local synthetic intake may use it.
    return (config.local and config.careers_mode == "synthetic"
            and hostname in {"localhost", "127.0.0.1", "::1"}
            and re.fullmatch(r"1x0{20}(AA|BB)", config.turnstile_site_key) is not None
            and token == "XXXX.DUMMY.TOKEN.XXXX" and payload.get("hostname") == "example.com"
            and "action" not in payload)


def siteverify(token, ip, config, hostname):
    try:
        with httpx.Client(timeout=httpx.Timeout(8, connect=3), follow_redirects=False, trust_env=False) as client:
            with client.stream("POST", "https://challenges.cloudflare.com/turnstile/v0/siteverify",
                               data={"secret": config.turnstile_secret_key.get_secret_value(),
                                     "response": token, "remoteip": ip}) as response:
                response.raise_for_status()
                data = bytearray()
                for chunk in response.iter_bytes():
                    data.extend(chunk)
                    if len(data) > 32_768:
                        raise ValueError("Response size limit")
                payload = json.loads(data)
    except (httpx.HTTPError, ValueError) as error:
        raise Problem(503, "verification_unavailable") from error
    if not valid_challenge(payload, token, config, hostname):
        raise Problem(403, "verification")


def intake_submission(db, settings, body, details):
    values, pdf, pdf_hash, fingerprint = details
    key = values["idempotency_key"]
    advisory(db, f"intake:{key}")
    existing = one(db, select(intake_receipts).where(intake_receipts.c.id == key))
    if existing:
        if existing["request_hash"] != fingerprint:
            raise Problem(409, "idempotency_conflict")
        if existing["status"] != "COMPLETED" or not existing["application_id"]:
            raise Problem(422, "ats_rejected")
        db.commit()
        return Receipt(application_id=existing["application_id"])
    job_id = values["job_id"]
    if job_id and not db.scalar(select(jobs.c.id).where(
        jobs.c.id == job_id, jobs.c.status == "OPEN", jobs.c.deleted_at.is_(None),
    ).with_for_update()):
        raise Problem(422, "ats_rejected")
    try:
        pages, _ = pdf_process(pdf)
    except Problem as error:
        raise Problem(422 if error.status == 422 else 503,
                      "invalid_application" if error.status == 422 else "unavailable") from error
    if pages != len(body.page_images):
        raise Problem(422, "invalid_application")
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
    db.execute(ai_jobs.insert().values(id=new_id(), resume_id=resume_id, status="pending", next_retry_at=instant))
    db.execute(intake_receipts.insert().values(id=key, request_hash=fingerprint, application_id=application_id,
                                              status="COMPLETED"))
    db.commit()
    return Receipt(application_id=application_id)


@router.post("/apply", response_model=Receipt)
def apply(body: Intake, request: Request, db: DB):
    settings = ready(request)
    if request.headers.get("origin") != settings.careers_allowed_origin:
        raise Problem(403, "origin")
    address = requester(request)
    if not address:
        raise Problem(403, "client_address")
    if settings.careers_mode == "synthetic" and not body.application.email.lower().endswith("@example.test"):
        raise Problem(422, "synthetic_only")
    details = request_fingerprint(body)
    siteverify(body.turnstile_token, address, settings, request.url.hostname)
    return intake_submission(db, settings, body, details)
