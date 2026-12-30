"""Candidate-only account, verification, session, and recovery endpoints."""
from datetime import timedelta
from hashlib import sha256
import hmac
import logging
import re
import unicodedata
from secrets import compare_digest, randbelow, token_hex
from typing import Annotated, Literal

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, EmailStr, Field, SecretStr, field_validator
from sqlalchemy import delete, or_, select, update
from sqlalchemy.dialects.postgresql import insert

from app.config import Settings, get_settings
from app.core import DB, Problem, advisory, audit, envelope, one, origin_guard
from app.database import new_id, now
from app.database_schema import candidate_accounts, candidate_email_tokens, candidate_enrollments, candidate_sessions
from app.compatibility.careers import siteverify
from app.modules.identity.access import limit, requester
from app.modules.identity import candidate_email

router = APIRouter(tags=["Candidate Authentication"])
log = logging.getLogger(__name__)
hasher = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=2)
dummy_hash = hasher.hash(token_hex(32))
PASSWORD_MIN_LENGTH = 8
PASSWORD_MAX_LENGTH = 256
ENROLLMENT_SECONDS = 7200
CandidatePassword = Annotated[SecretStr, Field(min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)]
PASSWORD_POLICY_MESSAGE = "Password must contain uppercase and lowercase letters, a number, and a special character"


def _validate_candidate_password(value):
    raw = value.get_secret_value() if isinstance(value, SecretStr) else value
    categories = [unicodedata.category(char) for char in raw] if isinstance(raw, str) else []
    valid = (isinstance(raw, str) and any(category == "Lu" for category in categories)
             and any(category == "Ll" for category in categories) and any(category == "Nd" for category in categories)
             and any(category[0] in {"P", "S"} for category in categories))
    if not valid:
        raise ValueError(PASSWORD_POLICY_MESSAGE)
    return value


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Registration(Body):
    email: EmailStr
    password: CandidatePassword
    locale: Literal["ar", "en"] = "en"
    turnstile_token: Annotated[str, Field(min_length=1, max_length=2048)] | None = None

    @field_validator("password", mode="before")
    @classmethod
    def strong_password(cls, value):
        return _validate_candidate_password(value)


class EmailRequest(Body):
    email: EmailStr


class Verification(EmailRequest):
    code: Annotated[str, Field(pattern=r"^[0-9]{6}$", min_length=6, max_length=6)]


class Login(EmailRequest):
    password: Annotated[SecretStr, Field(min_length=1, max_length=PASSWORD_MAX_LENGTH)]


class RecoveryConfirm(Body):
    token: Annotated[SecretStr, Field(min_length=64, max_length=64)]
    password: CandidatePassword

    @field_validator("token", mode="before")
    @classmethod
    def valid_token(cls, value):
        raw = value.get_secret_value() if isinstance(value, SecretStr) else value
        if not isinstance(raw, str) or not re.fullmatch(r"[a-f0-9]{64}", raw):
            raise ValueError("Invalid token")
        return raw

    @field_validator("password", mode="before")
    @classmethod
    def strong_password(cls, value):
        return _validate_candidate_password(value)



class CandidateSessionData(Body):
    email: EmailStr
    verifiedAt: int
    expiresAt: int
    csrfToken: str


class CandidateSessionEnvelope(Body):
    schemaVersion: int
    data: CandidateSessionData


def _key(settings: Settings) -> bytes:
    value = settings.candidate_token_hmac_key.get_secret_value()
    if len(value.encode()) < 32:
        raise Problem(503, "AUTHENTICATION_UNAVAILABLE")
    return value.encode()


def _mac(settings: Settings, value: str) -> str:
    return hmac.new(_key(settings), value.encode(), sha256).hexdigest()


def _cookie(settings: Settings) -> str:
    return "candidate_session" if settings.local else "__Host-candidate_session"


def _enrollment_cookie(settings: Settings) -> str:
    return "candidate_enrollment" if settings.local else "__Host-candidate_enrollment"


def _raw_cookie(request: Request, name: str) -> str | None:
    values = [pair.strip().split("=", 1)[1] for pair in request.headers.get("cookie", "").split(";")
              if pair.strip().startswith(name + "=")]
    if len(values) != 1 or len(values[0]) != 64 or any(char not in "0123456789abcdef" for char in values[0]):
        return None
    return values[0]


def _check_limit(db, key: str, maximum: int):
    if not limit(db, key, 900, maximum):
        db.commit()
        raise Problem(429, "RATE_LIMITED", {"Retry-After": "900"})


def _email_scope(settings: Settings, purpose: str, email: str) -> str:
    return f"candidate-{purpose}-email:{_mac(settings, 'rate-email:' + email)}"


def _account(db, email: str, *, lock=False):
    query = select(candidate_accounts).where(candidate_accounts.c.email == email)
    return one(db, query.with_for_update() if lock else query)


def lock_candidate_auth(db, *, shared=False):
    advisory(db, "candidate-auth-global", shared=shared)


def _session(request: Request, db, settings: Settings, *, exclusive=False):
    raw = _raw_cookie(request, _cookie(settings))
    if not raw:
        return None
    lock_candidate_auth(db, shared=not exclusive)
    row = one(db, select(
        candidate_sessions.c.id.label("session_id"), candidate_sessions.c.expires_at,
        candidate_accounts.c.id, candidate_accounts.c.email, candidate_accounts.c.email_verified_at,
        candidate_accounts.c.security_version, candidate_accounts.c.created_at, candidate_accounts.c.last_login_at,
        candidate_accounts.c.preferred_locale,
    ).join(candidate_accounts, candidate_accounts.c.id == candidate_sessions.c.account_id).where(
        candidate_sessions.c.token_hash == _mac(settings, "session:" + raw),
        candidate_sessions.c.revoked_at.is_(None), candidate_sessions.c.expires_at > now(),
        candidate_sessions.c.security_version == candidate_accounts.c.security_version,
        candidate_accounts.c.active, candidate_accounts.c.email_verified_at.is_not(None),
    ))
    if row:
        row["csrf"] = _mac(settings, "csrf:" + raw)
    return row


def candidate_current(request: Request, db: DB):
    return _require_candidate(request, db)


def _require_candidate(request: Request, db, *, exclusive=False):
    settings = get_settings()
    account = _session(request, db, settings, exclusive=exclusive)
    if not account:
        raise Problem(401, "UNAUTHENTICATED")
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        origin_guard(request, settings.candidate_origins)
        if not compare_digest(request.headers.get("x-csrf-token", "").encode(), account["csrf"].encode()):
            raise Problem(403, "FORBIDDEN")
    return account


Candidate = Annotated[dict, Depends(candidate_current)]


def revoke_candidate_sessions(db, account_id: str, instant, **account_updates):
    """Caller holds the exclusive auth lock for the transaction."""
    db.execute(update(candidate_accounts).where(candidate_accounts.c.id == account_id).values(
        security_version=candidate_accounts.c.security_version + 1, updated_at=instant, **account_updates,
    ))
    db.execute(update(candidate_sessions).where(
        candidate_sessions.c.account_id == account_id, candidate_sessions.c.revoked_at.is_(None),
    ).values(revoked_at=instant))


def invalidate_enrollment_and_recovery(db, account_id: str, instant):
    db.execute(update(candidate_email_tokens).where(
        candidate_email_tokens.c.account_id == account_id, candidate_email_tokens.c.consumed_at.is_(None),
        candidate_email_tokens.c.revoked_at.is_(None),
    ).values(revoked_at=instant))
    db.execute(delete(candidate_enrollments).where(candidate_enrollments.c.account_id == account_id))


def _session_result(account, raw, expires):
    return envelope({"email": account["email"], "verifiedAt": int(account["email_verified_at"].timestamp() * 1000),
                     "expiresAt": int(expires.timestamp() * 1000), "csrfToken": _mac(get_settings(), "csrf:" + raw)})


def _issue_token(db, account_id: str, purpose: str, raw: str, expires_at, settings: Settings):
    db.execute(update(candidate_email_tokens).where(
        candidate_email_tokens.c.account_id == account_id, candidate_email_tokens.c.purpose == purpose,
        candidate_email_tokens.c.consumed_at.is_(None), candidate_email_tokens.c.revoked_at.is_(None),
    ).values(revoked_at=now()))
    token_id = new_id()
    db.execute(candidate_email_tokens.insert().values(
        id=token_id, account_id=account_id, purpose=purpose, token_hash=_mac(settings, f"{purpose}:{raw}"),
        expires_at=expires_at,
    ))
    return token_id


def _enrollment_id(request: Request, settings: Settings) -> str | None:
    raw = _raw_cookie(request, _enrollment_cookie(settings))
    return _mac(settings, "enrollment:" + raw) if raw else None


def _pending_enrollment(db, account, request, settings):
    if not account or not account["active"] or account["email_verified_at"]:
        return None
    enrollment_id = _enrollment_id(request, settings)
    if enrollment_id is None:
        return None
    return one(db, select(candidate_enrollments).where(
        candidate_enrollments.c.id == enrollment_id,
        candidate_enrollments.c.account_id == account["id"],
        candidate_enrollments.c.expires_at > now(),
    ))


def _verification_hash(settings, account_id, code):
    return _mac(settings, f"enrollment-verification:{account_id}:{code}")


def _issue_verification(db, enrollment, settings):
    account_id, enrollment_id = enrollment["account_id"], enrollment["id"]
    instant = now()
    # Keep the email-wide cooldown even when a browser restarts enrollment or exhausts its attempts.
    last_sent = db.scalar(select(candidate_email_tokens.c.created_at).where(
        candidate_email_tokens.c.account_id == account_id,
        candidate_email_tokens.c.purpose == "verification",
        candidate_email_tokens.c.created_at > instant - timedelta(seconds=settings.candidate_otp_resend_cooldown_seconds),
    ).limit(1))
    if last_sent is not None:
        return None
    expires_at = min(enrollment["expires_at"], instant + timedelta(seconds=settings.candidate_otp_expiry_seconds))
    if expires_at <= instant + timedelta(seconds=1):
        return None
    # Do not recycle a code across enrollments of the same account.
    for _ in range(10):
        code = f"{randbelow(1_000_000):06d}"
        token_hash = _verification_hash(settings, account_id, code)
        token_id = db.scalar(insert(candidate_email_tokens).values(
            id=new_id(), account_id=account_id, enrollment_id=enrollment_id,
            purpose="verification", token_hash=token_hash, created_at=instant, expires_at=expires_at,
        ).on_conflict_do_nothing(index_elements=[candidate_email_tokens.c.token_hash])
          .returning(candidate_email_tokens.c.id))
        if token_id is not None:
            db.execute(update(candidate_email_tokens).where(
                candidate_email_tokens.c.enrollment_id == enrollment_id,
                candidate_email_tokens.c.id != token_id,
                candidate_email_tokens.c.consumed_at.is_(None), candidate_email_tokens.c.revoked_at.is_(None),
            ).values(revoked_at=instant))
            return code
    return None


def _mail(settings, email, kind, locale, value="", minutes=0):
    try:
        candidate_email.send(settings, email, kind, locale, value, minutes)
    except candidate_email.DeliveryError:
        # The token remains revocable/reissuable; do not log recipient or token.
        return False
    return True


def _verify_registration_challenge(token: str | None, request: Request, settings: Settings):
    if not settings.candidate_turnstile_site_key:
        return
    if not token:
        raise Problem(403, "verification")
    challenge_settings = settings.model_copy(update={
        "turnstile_site_key": settings.candidate_turnstile_site_key,
        "turnstile_secret_key": settings.candidate_turnstile_secret_key,
    })
    siteverify(token, requester(request), challenge_settings, request.url.hostname,
               action="candidate_register", mode="off")


@router.get("/api/candidate/auth/config")
def candidate_auth_config():
    settings = get_settings()
    return envelope({"turnstileRequired": bool(settings.candidate_turnstile_site_key),
                     "turnstileSiteKey": settings.candidate_turnstile_site_key})


@router.post("/api/candidate/accounts", status_code=202)
def register(body: Registration, request: Request, response: Response, db: DB):
    settings = get_settings()
    origin_guard(request, settings.candidate_origins)
    email = str(body.email).casefold()
    _check_limit(db, f"candidate-register-peer:{requester(request)}", 15)
    _check_limit(db, _email_scope(settings, "register", email), 5)
    _verify_registration_challenge(body.turnstile_token, request, settings)
    raw = token_hex(32)
    enrollment_id = _mac(settings, "enrollment:" + raw)
    password_hash = hasher.hash(body.password.get_secret_value())
    advisory(db, f"candidate-account:{email}")
    account = _account(db, email, lock=True)
    if not account:
        db.execute(insert(candidate_accounts).values(
            id=new_id(), email=email, password_hash="!", preferred_locale=body.locale,
        ).on_conflict_do_nothing(index_elements=[candidate_accounts.c.email]))
        account = _account(db, email, lock=True)
    code = None
    if account and not account["email_verified_at"] and account["active"]:
        previous_id = _enrollment_id(request, settings)
        db.execute(delete(candidate_enrollments).where(
            candidate_enrollments.c.account_id == account["id"],
            or_(candidate_enrollments.c.id == previous_id, candidate_enrollments.c.expires_at <= now()),
        ))
        enrollment = dict(id=enrollment_id, account_id=account["id"], password_hash=password_hash,
                          locale=body.locale, expires_at=now() + timedelta(seconds=ENROLLMENT_SECONDS))
        db.execute(insert(candidate_enrollments).values(**enrollment))
        code = _issue_verification(db, enrollment, settings)
    db.commit()
    # All accepted registrations have the same response shape, including the enrollment cookie.
    response.set_cookie(_enrollment_cookie(settings), raw, httponly=True, secure=not settings.local,
                        samesite="strict", max_age=ENROLLMENT_SECONDS, path="/")
    if code is not None:
        _mail(settings, email, "verification", body.locale, code, settings.candidate_otp_expiry_seconds // 60)
    return envelope({"accepted": True})


@router.post("/api/candidate/email-verification/request", status_code=202)
def verification_request(body: EmailRequest, request: Request, db: DB):
    settings = get_settings()
    origin_guard(request, settings.candidate_origins)
    email = str(body.email).casefold()
    _check_limit(db, f"candidate-verify-resend-peer:{requester(request)}", 12)
    _check_limit(db, _email_scope(settings, "verify-resend", email), 5)
    advisory(db, f"candidate-account:{email}")
    account = _account(db, email, lock=True)
    enrollment = _pending_enrollment(db, account, request, settings)
    code = _issue_verification(db, enrollment, settings) if enrollment else None
    db.commit()
    if code is not None:
        _mail(settings, email, "verification", enrollment["locale"], code,
              settings.candidate_otp_expiry_seconds // 60)
    return envelope({"accepted": True})


@router.post("/api/candidate/email-verification/confirm", status_code=204)
def verification_confirm(body: Verification, request: Request, db: DB):
    settings = get_settings()
    origin_guard(request, settings.candidate_origins)
    email = str(body.email).casefold()
    _check_limit(db, f"candidate-verify-peer:{requester(request)}", 20)
    _check_limit(db, _email_scope(settings, "verify", email), 10)
    advisory(db, f"candidate-account:{email}")
    account = _account(db, email, lock=True)
    enrollment = _pending_enrollment(db, account, request, settings)
    if not enrollment:
        db.commit()
        raise Problem(400, "INVALID_VERIFICATION_CODE")
    instant = now()
    token = one(db, select(candidate_email_tokens).where(
        candidate_email_tokens.c.account_id == account["id"],
        candidate_email_tokens.c.enrollment_id == enrollment["id"],
        candidate_email_tokens.c.purpose == "verification",
        candidate_email_tokens.c.consumed_at.is_(None),
        candidate_email_tokens.c.revoked_at.is_(None),
        candidate_email_tokens.c.expires_at > instant,
    ).with_for_update())
    if not token:
        db.commit()
        raise Problem(400, "INVALID_VERIFICATION_CODE")
    valid = compare_digest(token["token_hash"], _verification_hash(settings, account["id"], body.code))
    attempts = token["attempts"] + (0 if valid else 1)
    db.execute(update(candidate_email_tokens).where(candidate_email_tokens.c.id == token["id"]).values(
        attempts=attempts,
        consumed_at=instant if valid else None,
        revoked_at=instant if not valid and attempts >= settings.candidate_otp_max_attempts else None,
    ))
    if valid:
        db.execute(update(candidate_accounts).where(candidate_accounts.c.id == account["id"]).values(
            password_hash=enrollment["password_hash"], preferred_locale=enrollment["locale"],
            email_verified_at=instant, updated_at=instant,
        ))
        db.execute(update(candidate_email_tokens).where(
            candidate_email_tokens.c.account_id == account["id"], candidate_email_tokens.c.purpose == "verification",
            candidate_email_tokens.c.consumed_at.is_(None), candidate_email_tokens.c.revoked_at.is_(None),
        ).values(revoked_at=instant))
        db.execute(delete(candidate_enrollments).where(candidate_enrollments.c.account_id == account["id"]))
    db.commit()
    if not valid:
        raise Problem(400, "INVALID_VERIFICATION_CODE")
    response = Response(status_code=204)
    response.delete_cookie(_enrollment_cookie(settings), path="/", httponly=True,
                           secure=not settings.local, samesite="strict")
    return response


@router.post("/api/candidate/session", status_code=201, response_model=CandidateSessionEnvelope)
def login(body: Login, request: Request, response: Response, db: DB):
    settings = get_settings()
    origin_guard(request, settings.candidate_origins)
    email = str(body.email).casefold()
    _check_limit(db, f"candidate-login-peer:{requester(request)}", 24)
    _check_limit(db, _email_scope(settings, "login", email), 8)
    db.commit()
    account = _account(db, email)
    hashed = account["password_hash"] if account and account["email_verified_at"] else dummy_hash
    try:
        valid = hasher.verify(hashed, body.password.get_secret_value())
    except (VerificationError, InvalidHashError):
        valid = False
    if not valid or not account or not account["active"] or not account["email_verified_at"]:
        raise Problem(401, "UNAUTHENTICATED")
    version = account["security_version"]
    lock_candidate_auth(db)
    account = _account(db, email, lock=True)
    if (not account or not account["active"] or not account["email_verified_at"]
            or account["password_hash"] != hashed or account["security_version"] != version):
        raise Problem(401, "UNAUTHENTICATED")
    previous = _raw_cookie(request, _cookie(settings))
    if previous:
        db.execute(update(candidate_sessions).where(
            candidate_sessions.c.token_hash == _mac(settings, "session:" + previous),
            candidate_sessions.c.revoked_at.is_(None),
        ).values(revoked_at=now()))
    raw, session_id = token_hex(32), new_id()
    expires = now() + timedelta(hours=8)
    db.execute(candidate_sessions.insert().values(
        id=session_id, account_id=account["id"], token_hash=_mac(settings, "session:" + raw),
        security_version=account["security_version"], expires_at=expires,
    ))
    db.execute(update(candidate_accounts).where(candidate_accounts.c.id == account["id"]).values(
        last_login_at=now(), updated_at=now(),
        password_hash=hasher.hash(body.password.get_secret_value()) if hasher.check_needs_rehash(hashed) else hashed,
    ))
    db.commit()
    response.set_cookie(_cookie(settings), raw, httponly=True, secure=not settings.local,
                        samesite="strict", max_age=8 * 3600, path="/")
    return _session_result(account, raw, expires)


@router.get("/api/candidate/session", response_model=CandidateSessionEnvelope)
def session_read(account: Candidate):
    return envelope({"email": account["email"], "verifiedAt": int(account["email_verified_at"].timestamp() * 1000),
                     "expiresAt": int(account["expires_at"].timestamp() * 1000), "csrfToken": account["csrf"]})


@router.get("/api/candidate/account")
def account_information(request: Request, account: Candidate):
    if request.query_params:
        raise Problem(422, "INVALID_REQUEST")
    return envelope({
        "email": account["email"], "verification": "verified", "verifiedAt": account["email_verified_at"],
        "registeredAt": account["created_at"], "lastLoginAt": account["last_login_at"],
        "preferredLocale": account["preferred_locale"],
    })


@router.post("/api/candidate/account/revoke-sessions", status_code=204)
def revoke_own_sessions(request: Request, db: DB):
    # Reject invalid credentials before taking the exclusive lock. Recheck in a fresh transaction.
    _require_candidate(request, db)
    db.rollback()
    account = _require_candidate(request, db, exclusive=True)
    revoke_candidate_sessions(db, account["id"], now())
    audit(db, request, "candidate_account.sessions_revoked", "candidate_account", account["id"],
          initiatedBy="candidate", outcome="revoked")
    db.commit()
    return _signed_out_response(get_settings())



def _signed_out_response(settings):
    response = Response(status_code=204)
    response.delete_cookie(_cookie(settings), path="/", httponly=True, secure=not settings.local, samesite="strict")
    return response


@router.delete("/api/candidate/session", status_code=204)
def logout(request: Request, db: DB):
    settings = get_settings()
    origin_guard(request, settings.candidate_origins)
    account = _session(request, db, settings)
    if account:
        if not compare_digest(request.headers.get("x-csrf-token", "").encode(), account["csrf"].encode()):
            raise Problem(403, "FORBIDDEN")
        db.execute(update(candidate_sessions).where(candidate_sessions.c.id == account["session_id"])
                   .values(revoked_at=now()))
        db.commit()
    return _signed_out_response(settings)


def check_recovery_recipient_limit(db, settings, email):
    _check_limit(db, _email_scope(settings, "recovery", email), 3)


def issue_recovery(db, settings, account):
    """Issue a token for an eligible account already locked by the caller."""
    raw = token_hex(32)
    _issue_token(db, account["id"], "password_recovery", raw,
                 now() + timedelta(seconds=settings.candidate_password_reset_expiry_seconds), settings)
    return raw


def deliver_recovery(settings, account, raw):
    url = settings.candidate_portal_url.rstrip("/") + "/candidate/reset-password#token=" + raw
    return _mail(settings, account["email"], "recovery", account["preferred_locale"], url,
                 settings.candidate_password_reset_expiry_seconds // 60)


@router.post("/api/candidate/password-recovery", status_code=202)
def recovery_request(body: EmailRequest, request: Request, db: DB):
    settings = get_settings()
    origin_guard(request, settings.candidate_origins)
    email = str(body.email).casefold()
    _check_limit(db, f"candidate-recovery-peer:{requester(request)}", 12)
    check_recovery_recipient_limit(db, settings, email)
    advisory(db, f"candidate-account:{email}")
    account = _account(db, email, lock=True)
    if account and account["active"] and account["email_verified_at"]:
        raw = issue_recovery(db, settings, account)
        db.commit()
        deliver_recovery(settings, account, raw)
    else:
        db.commit()
    return envelope({"accepted": True})


@router.post("/api/candidate/password-recovery/confirm", status_code=204)
def recovery_confirm(body: RecoveryConfirm, request: Request, db: DB):
    settings = get_settings()
    origin_guard(request, settings.candidate_origins)
    _check_limit(db, f"candidate-recovery-confirm-peer:{requester(request)}", 12)
    db.commit()
    lock_candidate_auth(db)
    token_hash = _mac(settings, "password_recovery:" + body.token.get_secret_value())
    token_hint = one(db, select(candidate_email_tokens.c.account_id).where(
        candidate_email_tokens.c.token_hash == token_hash,
        candidate_email_tokens.c.purpose == "password_recovery",
        candidate_email_tokens.c.consumed_at.is_(None), candidate_email_tokens.c.revoked_at.is_(None),
        candidate_email_tokens.c.expires_at > now(),
    ))
    if not token_hint:
        raise Problem(400, "INVALID_RECOVERY_TOKEN")
    email = db.scalar(select(candidate_accounts.c.email).where(candidate_accounts.c.id == token_hint["account_id"]))
    advisory(db, f"candidate-account:{email}")
    account = _account(db, email, lock=True) if email else None
    if not account or not account["active"] or not account["email_verified_at"]:
        raise Problem(400, "INVALID_RECOVERY_TOKEN")
    token = one(db, select(candidate_email_tokens).where(
        candidate_email_tokens.c.token_hash == token_hash,
        candidate_email_tokens.c.account_id == account["id"],
        candidate_email_tokens.c.purpose == "password_recovery",
        candidate_email_tokens.c.consumed_at.is_(None), candidate_email_tokens.c.revoked_at.is_(None),
        candidate_email_tokens.c.expires_at > now(),
    ).with_for_update())
    if not token:
        raise Problem(400, "INVALID_RECOVERY_TOKEN")
    consumed_at = now()
    db.execute(update(candidate_email_tokens).where(
        candidate_email_tokens.c.account_id == account["id"], candidate_email_tokens.c.consumed_at.is_(None),
        candidate_email_tokens.c.revoked_at.is_(None),
    ).values(consumed_at=consumed_at))
    revoke_candidate_sessions(db, account["id"], consumed_at, password_hash=hasher.hash(body.password.get_secret_value()))
    db.commit()
    _mail(settings, account["email"], "changed", account["preferred_locale"])
    return Response(status_code=204)
