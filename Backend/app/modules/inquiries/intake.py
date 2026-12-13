"""Public, write-only contact form."""
import json
import re
import unicodedata
from datetime import timedelta
from typing import Annotated, Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Request, Response
from pydantic import EmailStr, Field, field_validator, model_validator
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from app.compatibility.careers import prune_expired, siteverify
from app.config import get_settings
from app.core import DB, Problem, audit, digest, one, origin_guard
from app.database import new_id, now
from app.database_schema import inquiries, rate_buckets
from app.modules.identity.access import Body, limit, requester

router = APIRouter(prefix="/api/contact", tags=["Contact"])
MAX_BODY = 32 * 1024
Category = Literal["quotation", "catering", "partnership", "feedback", "general"]
Language = Literal["ar", "en", "tr", "id"]


def clean_text(value: str, *, multiline=False):
    value = value.strip()
    if any(unicodedata.category(char) in {"Cc", "Cs"} and not (multiline and char in "\r\n\t")
           for char in value):
        raise ValueError("Invalid characters")
    return value.replace("\r\n", "\n").replace("\r", "\n") if multiline else value


class ContactSubmission(Body):
    full_name: Annotated[str, Field(min_length=2, max_length=150)]
    company: Annotated[str, Field(max_length=150)] | None = None
    email: EmailStr
    phone: Annotated[str, Field(pattern=r"^\+[1-9][0-9]{7,14}$")]
    category: Category
    message: Annotated[str, Field(min_length=10, max_length=4000)]
    language: Language
    consent: Literal[True] | None = None
    notice_version: Annotated[str, Field(pattern=r"^[A-Za-z0-9._-]{1,64}$")] | None = None
    idempotency_key: Annotated[str, Field(pattern=r"^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$")]
    turnstile_token: Annotated[str, Field(min_length=1, max_length=2048)]

    @field_validator("full_name", "company", "message", mode="before")
    @classmethod
    def normalize_text(cls, value, info):
        if not isinstance(value, str):
            return value
        result = clean_text(value, multiline=info.field_name == "message")
        return (result or None) if info.field_name == "company" else result

    @field_validator("email", mode="before")
    @classmethod
    def normalize_email(cls, value):
        if not isinstance(value, str):
            return value
        value = clean_text(value)
        if len(value) > 254 or "<" in value or ">" in value:
            raise ValueError("Invalid email")
        return value

    @field_validator("phone", mode="before")
    @classmethod
    def normalize_phone(cls, value):
        if not isinstance(value, str):
            return value
        if len(value) > 40:
            raise ValueError("Invalid phone")
        digits = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")
        return re.sub(r"[ ().-]", "", value.strip().translate(digits))

    @field_validator("consent", mode="before")
    @classmethod
    def explicit_consent(cls, value):
        if value is not None and value is not True:
            raise ValueError("Consent is required")
        return value

    @model_validator(mode="after")
    def consent_pair(self):
        if (self.consent is True) != (self.notice_version is not None):
            raise ValueError("Explicit consent requires a notice version")
        return self


def ready(request):
    config = get_settings()
    if config.contact_mode == "off" or (config.contact_mode == "live" and not config.contact_non_consent_approved):
        raise Problem(503, "closed")
    if config.contact_turnstile_site_key or config.contact_turnstile_secret_key.get_secret_value():
        config = config.model_copy(update={"turnstile_site_key": config.contact_turnstile_site_key,
                                           "turnstile_secret_key": config.contact_turnstile_secret_key})
    if (str(request.base_url).rstrip("/") != config.careers_allowed_origin or not config.turnstile_site_key
            or not config.turnstile_secret_key.get_secret_value()):
        raise Problem(503, "unavailable")
    return config


def contact_origin(request):
    config = ready(request)
    origin_guard(request, config.careers_allowed_origin)
    address = requester(request)
    if not address:
        raise Problem(403, "forbidden")
    return config, address


@router.get("/config")
def public_config(request: Request):
    config = ready(request)
    return {"siteKey": config.turnstile_site_key, "noticeVersion": config.contact_privacy_notice_version}


def previous_receipt(db, key, fingerprint):
    existing = one(db, select(inquiries.c.reference, inquiries.c.submission_hash)
                   .where(inquiries.c.submission_key == key))
    if existing and existing["submission_hash"] != fingerprint:
        raise Problem(409, "idempotency_conflict")
    return existing and {"success": True, "reference": existing["reference"]}


@router.post("/submit", status_code=201)
def submit(body: ContactSubmission, request: Request, response: Response, db: DB):
    config, address = contact_origin(request)
    allowed = limit(db, f"contact:{address}", 60, config.contact_limit)
    prune_expired(db, rate_buckets, rate_buckets.c.window_at, now() - timedelta(days=1))
    db.commit()
    if not allowed:
        raise Problem(429, "rate_limit", {"Retry-After": "60"})

    values = body.model_dump(exclude={"turnstile_token", "idempotency_key", "consent", "notice_version"})
    key = digest(body.idempotency_key)
    fingerprint = digest(json.dumps({**values, "notice_version": body.notice_version}, sort_keys=True))
    existing = previous_receipt(db, key, fingerprint)
    db.commit()
    if existing:
        response.status_code = 200
        return existing
    if body.consent is True and body.notice_version != config.contact_privacy_notice_version:
        raise Problem(409, "notice_changed")

    try:
        siteverify(body.turnstile_token, address, config, urlsplit(config.careers_allowed_origin).hostname,
                   action="contact_submit", mode=config.contact_mode)
    except Problem:
        if replay := previous_receipt(db, key, fingerprint):
            response.status_code = 200
            return replay
        raise
    inquiry_id, received = new_id(), now()
    reference = f"FC-{received:%Y%m%d}-{inquiry_id.replace('-', '').upper()[:16]}"
    token = body.turnstile_token
    # Cloudflare's official local testing widget issues a fixed dummy token.
    token_hash = digest(f"{token}:{key}" if config.contact_mode == "synthetic" and token == "XXXX.DUMMY.TOKEN.XXXX" else token)
    statement = insert(inquiries).values(
        **values, id=inquiry_id, reference=reference, consent_at=received if body.consent is True else None,
        privacy_notice_version=body.notice_version, submission_key=key,
        submission_hash=fingerprint, verification_hash=token_hash,
    ).on_conflict_do_nothing().returning(inquiries.c.id)
    if db.scalar(statement) is None:
        if replay := previous_receipt(db, key, fingerprint):
            response.status_code = 200
            return replay
        raise Problem(409, "verification")
    audit(db, request, "inquiries.received", "inquiry", inquiry_id)
    db.commit()
    return {"success": True, "reference": reference}
