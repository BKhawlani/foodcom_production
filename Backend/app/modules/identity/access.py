from datetime import datetime, timedelta
from secrets import compare_digest, token_hex
from typing import Annotated

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, ConfigDict, EmailStr, Field, SecretStr
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert

from app.config import get_settings
from app.core import DB, Problem, advisory, audit, digest, envelope, one, origin_guard
from app.database import new_id, now
from app.database_schema import (
    module_access_revocations, password_reset_tokens, rate_buckets, role_permissions, sessions, user_roles, users,
)

router = APIRouter(tags=["Sessions"])
hasher = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=2)
dummy_hash = hasher.hash(token_hex(32))
SUPER = "super-admin"
INQUIRY_TRASH_GRANTS = frozenset({"inquiries.delete", "inquiries.purge"})
IDENTITY_LOCK = "identity-admin"
PASSWORD_MIN_LENGTH = 8
PASSWORD_MAX_LENGTH = 256
NewPassword = Annotated[SecretStr, Field(min_length=PASSWORD_MIN_LENGTH, max_length=PASSWORD_MAX_LENGTH)]

CATALOG = {
    "ats.candidates.read", "ats.candidates.update", "ats.candidates.delete", "ats.applications.read", "ats.applications.update",
    "ats.applications.documents.read",
    "ats.jobs.read", "ats.jobs.create", "ats.jobs.update", "ats.jobs.delete",
    "ats.resumes.view", "ats.resumes.download", "ats.ai.read", "ats.ai.retry", "ats.reports.read", "ats.users.manage",
    "admin.users.read", "admin.users.create", "admin.users.update", "admin.users.disable",
    "admin.roles.read", "admin.roles.manage", "admin.sessions.manage", "admin.audit.read", "admin.settings.manage",
    "inquiries.read", "inquiries.manage", "inquiries.delete", "inquiries.purge",
    "cms.content.read", "cms.drafts.edit", "cms.revisions.read", "cms.revisions.restore", "cms.revisions.delete",
    "cms.content.publish", "cms.releases.rollback", "cms.media.read", "cms.media.preview", "cms.media.upload",
    "cms.media.variants.generate",
    "cms.preview.create",
    "application_form.read", "application_form.edit", "application_form.publish",
    "candidate_accounts.read",
    "candidate_accounts.status.manage", "candidate_accounts.sessions.revoke",
    "candidate_accounts.recovery.initiate",
}
VIEWER = {"ats.candidates.read", "ats.applications.read", "ats.jobs.read",
          "ats.resumes.view", "ats.ai.read", "ats.reports.read"}
ROLES = {
    SUPER: ("Super Admin", CATALOG),
    "hr-manager": ("HR Manager", {item for item in CATALOG if item.startswith("ats.")}),
    "recruiter": ("Recruiter", VIEWER | {"ats.candidates.update", "ats.applications.update"}),
    "interviewer": ("Interviewer", {"ats.jobs.read"}),
    "viewer": ("Viewer", VIEWER),
}


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class MutationReceipt(Body):
    id: str


class Login(Body):
    email: EmailStr
    password: Annotated[SecretStr, Field(min_length=1, max_length=PASSWORD_MAX_LENGTH)]
    remember: bool


class PasswordChange(Body):
    current: Annotated[SecretStr, Field(min_length=1, max_length=PASSWORD_MAX_LENGTH)]
    password: NewPassword


class PasswordReset(Body):
    token: Annotated[SecretStr, Field(min_length=64, max_length=64)]
    password: NewPassword


def verify(value: SecretStr, hashed: str):
    try:
        return hasher.verify(hashed, value.get_secret_value())
    except (VerificationError, InvalidHashError):
        return False


def rights(db, user_id, *, effective=True):
    role_ids = set(db.scalars(select(user_roles.c.role_id).where(user_roles.c.user_id == user_id)))
    values = set(db.scalars(select(role_permissions.c.permission_id)
                           .where(role_permissions.c.role_id.in_(role_ids))))
    if effective and values:
        if SUPER not in role_ids:
            values.difference_update(INQUIRY_TRASH_GRANTS)
        revoked = set(db.scalars(select(module_access_revocations.c.module)
                                 .where(module_access_revocations.c.user_id == user_id)))
        values = {grant for grant in values if grant.partition('.')[0] not in revoked}
        if "ats" in revoked:
            values = {grant for grant in values if not grant.startswith("candidate_accounts.")}
    return role_ids, values


def can_manage_target(db, actor, user_id):
    assigned, grants = rights(db, user_id, effective=False)
    return SUPER in actor["roles"] or (SUPER not in assigned and grants <= actor["permissions"])


def token_for(request):
    key = get_settings().cookie
    raw = [pair.strip().split("=", 1)[1] for pair in request.headers.get("cookie", "").split(";")
           if pair.strip().startswith(key + "=")]
    if len(raw) != 1 or len(raw[0]) != 64 or any(c not in "0123456789abcdef" for c in raw[0]):
        return None
    return raw[0]


def csrf(raw):
    return digest("csrf:" + raw)


def identity(request, db):
    raw = token_for(request)
    if not raw:
        return None
    # Hold a consistent authorization view through the protected database operation.
    advisory(db, IDENTITY_LOCK, shared=True)
    row = one(db, select(
        sessions.c.id.label("session_id"), sessions.c.expires_at, users.c.id, users.c.email, users.c.name,
        users.c.security_version,
    ).join(users, sessions.c.user_id == users.c.id).where(
        sessions.c.token_hash == digest(raw), sessions.c.revoked_at.is_(None),
        sessions.c.security_version == users.c.security_version,
        sessions.c.expires_at > now(), users.c.active, users.c.deleted_at.is_(None),
    ))
    if row:
        row["roles"], row["permissions"] = rights(db, row["id"])
        row["csrf"] = csrf(raw)
    return row


def current(request: Request, db: DB):
    actor = identity(request, db)
    if not actor:
        raise Problem(401, "UNAUTHENTICATED")
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        origin_guard(request, get_settings().dashboard_public_origin)
        if not compare_digest(request.headers.get("x-csrf-token", "").encode(), actor["csrf"].encode()):
            raise Problem(403, "FORBIDDEN")
    return actor


Actor = Annotated[dict, Depends(current)]


def allow(actor, *required, scoped=False):
    if not set(required) <= actor["permissions"]:
        raise Problem(404 if scoped else 403, "NOT_FOUND" if scoped else "FORBIDDEN")


def need(*permissions):
    def dependency(actor: Actor):
        allow(actor, *permissions)
        return actor
    return dependency


def limit(db, key, duration, maximum):
    epoch = int(now().timestamp())
    start = datetime.fromtimestamp(epoch - epoch % duration, tz=now().tzinfo)
    stmt = insert(rate_buckets).values(id=digest(key), window_at=start, hits=1)
    from sqlalchemy import case
    hits = db.scalar(stmt.on_conflict_do_update(
        index_elements=[rate_buckets.c.id],
        set_={"window_at": start, "hits": case(
            (rate_buckets.c.window_at == start, rate_buckets.c.hits + 1), else_=1)},
    ).returning(rate_buckets.c.hits))
    return hits <= maximum


def requester(request):
    return request.client.host if request.client else None


class SessionData(Body):
    email: EmailStr
    expiresAt: int
    csrfToken: str
    userId: str
    name: str
    roleIds: list[str]
    permissions: list[str]


class SessionEnvelope(Body):
    schemaVersion: int
    data: SessionData


def session_data(user, expires_at, security, role_ids, grants):
    return envelope({"email": user["email"], "expiresAt": int(expires_at.timestamp() * 1000),
                     "csrfToken": security, "userId": user["id"], "name": user["name"],
                     "roleIds": sorted(role_ids), "permissions": sorted(grants)})


@router.get("/api/dashboard/session", response_model=SessionEnvelope)
def session_read(actor: Actor):
    return session_data(actor, actor["expires_at"], actor["csrf"], actor["roles"], actor["permissions"])


@router.post("/api/dashboard/session", status_code=201, response_model=SessionEnvelope)
def login(body: Login, request: Request, response: Response, db: DB):
    config = get_settings()
    origin_guard(request, config.dashboard_public_origin)
    email = body.email.casefold()
    if not limit(db, f"login-peer:{requester(request)}", 900, config.login_limit * 3):
        db.commit()
        raise Problem(429, "RATE_LIMITED", {"Retry-After": "900"})
    if not limit(db, f"login-account:{email}", 900, config.login_limit):
        db.commit()
        raise Problem(429, "RATE_LIMITED", {"Retry-After": "900"})
    db.commit()
    user = one(db, select(users).where(users.c.email == email))
    hashed = user["password_hash"] if user else dummy_hash
    valid = verify(body.password, hashed)
    if not valid or not user or not user["active"] or user["deleted_at"]:
        audit(db, request, "auth.login_failed", "user", user["id"] if user else None)
        db.commit()
        raise Problem(401, "UNAUTHENTICATED")
    advisory(db, IDENTITY_LOCK, shared=True)
    active = one(db, select(users).where(users.c.id == user["id"]).with_for_update())
    if (not active or not active["active"] or active["deleted_at"] or active["password_hash"] != hashed
            or active["security_version"] != user["security_version"]):
        raise Problem(401, "UNAUTHENTICATED")
    previous = token_for(request)
    if previous:
        db.execute(update(sessions).where(sessions.c.token_hash == digest(previous)).values(revoked_at=now()))
    raw, session_id = token_hex(32), new_id()
    seconds = 8 * 3600
    expires = now() + timedelta(seconds=seconds)
    db.execute(sessions.insert().values(id=session_id, user_id=user["id"], token_hash=digest(raw), expires_at=expires,
                                        security_version=active["security_version"]))
    values = {"last_login_at": now()}
    if hasher.check_needs_rehash(hashed):
        values["password_hash"] = hasher.hash(body.password.get_secret_value())
    db.execute(update(users).where(users.c.id == user["id"]).values(**values))
    audit(db, request, "auth.login", "session", session_id, user["id"])
    role_ids, grants = rights(db, user["id"])
    db.commit()
    response.set_cookie(config.cookie, raw, httponly=True, secure=not config.local,
                        samesite="strict", max_age=seconds if body.remember else None, path="/")
    return session_data(active, expires, csrf(raw), role_ids, grants)


@router.delete("/api/dashboard/session", status_code=204)
def logout(request: Request, db: DB):
    config = get_settings()
    origin_guard(request, config.dashboard_public_origin)
    actor = identity(request, db)
    if actor:
        current(request, db)
        db.execute(update(sessions).where(sessions.c.id == actor["session_id"]).values(revoked_at=now()))
        audit(db, request, "auth.logout", "session", actor["session_id"], actor["id"])
        db.commit()
    response = Response(status_code=204)
    response.delete_cookie(config.cookie, path="/", httponly=True, secure=not config.local, samesite="strict")
    return response


def revoke_all(db, user_id):
    db.execute(update(sessions).where(sessions.c.user_id == user_id, sessions.c.revoked_at.is_(None))
               .values(revoked_at=now()))


def invalidate_security(db, affected_users):
    """Advance the security version and revoke credentials under the identity write lock."""
    db.execute(update(users).where(users.c.id.in_(affected_users))
               .values(security_version=users.c.security_version + 1))
    revoked_at = now()
    db.execute(update(sessions).where(sessions.c.user_id.in_(affected_users), sessions.c.revoked_at.is_(None))
               .values(revoked_at=revoked_at))
    db.execute(update(password_reset_tokens).where(password_reset_tokens.c.user_id.in_(affected_users),
               password_reset_tokens.c.used_at.is_(None), password_reset_tokens.c.revoked_at.is_(None))
               .values(revoked_at=revoked_at))


def set_password(db, user_id, password):
    db.execute(update(users).where(users.c.id == user_id)
               .values(password_hash=hasher.hash(password.get_secret_value()), updated_at=now()))
    invalidate_security(db, [user_id])


@router.post("/api/account/password", status_code=204)
def change_password(body: PasswordChange, request: Request, db: DB):
    advisory(db, IDENTITY_LOCK)
    actor = current(request, db)
    user = one(db, select(users).where(users.c.id == actor["id"], users.c.active).with_for_update())
    if not user or not verify(body.current, user["password_hash"]):
        raise Problem(401, "UNAUTHENTICATED")
    set_password(db, actor["id"], body.password)
    audit(db, request, "auth.password_changed", "user", actor["id"], actor["id"])
    db.commit()


@router.post("/api/account/reset-password", status_code=204)
def redeem_reset(body: PasswordReset, request: Request, db: DB):
    origin_guard(request, get_settings().dashboard_public_origin)
    if not limit(db, f"reset:{requester(request)}", 900, 15):
        db.commit()
        raise Problem(429, "RATE_LIMITED")
    db.commit()
    advisory(db, IDENTITY_LOCK)
    token = one(db, select(password_reset_tokens).join(users, password_reset_tokens.c.user_id == users.c.id).where(
        password_reset_tokens.c.token_hash == digest(body.token.get_secret_value()),
        password_reset_tokens.c.expires_at > now(), password_reset_tokens.c.used_at.is_(None),
        password_reset_tokens.c.revoked_at.is_(None), users.c.active, users.c.deleted_at.is_(None),
        password_reset_tokens.c.security_version == users.c.security_version,
    ).with_for_update(of=password_reset_tokens))
    if not token or not reset_issuer_authorized(db, token):
        raise Problem(400, "INVALID_RESET_TOKEN")
    db.execute(update(password_reset_tokens).where(password_reset_tokens.c.id == token["id"]).values(used_at=now()))
    set_password(db, token["user_id"], body.password)
    audit(db, request, "auth.password_reset", "user", token["user_id"], token["user_id"], issuerId=token["issuer_id"])
    db.commit()


def reset_issuer_authorized(db, token):
    issuer_id = token["issuer_id"]
    issuer = db.scalar(select(users.c.id).where(users.c.id == issuer_id, users.c.active,
                       users.c.deleted_at.is_(None), users.c.security_version == token["issuer_security_version"]))
    if not issuer:
        return False
    role_ids, grants = rights(db, issuer)
    return "admin.users.update" in grants and can_manage_target(
        db, {"roles": role_ids, "permissions": grants}, token["user_id"],
    )
