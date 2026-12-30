"""Staff-only read access to candidate login accounts."""

from datetime import date, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import Date, case, cast, func, select, update

from app.config import get_settings
from app.core import DB, Problem, audit, envelope, one, require_record, rows
from app.database import now
from app.database_schema import candidate_accounts, candidate_sessions
from app.modules.identity import candidate_auth
from app.modules.identity.access import Body, limit, need
from app.modules.identity.admin import AdminEnvelope


router = APIRouter(prefix="/api/admin/candidate-accounts", tags=["Candidate accounts"])
Reader = Annotated[dict, Depends(need("candidate_accounts.read"))]
StatusManager = Annotated[dict, Depends(need("candidate_accounts.read", "candidate_accounts.status.manage"))]
SessionManager = Annotated[dict, Depends(need("candidate_accounts.read", "candidate_accounts.sessions.revoke"))]
RecoveryManager = Annotated[dict, Depends(need("candidate_accounts.read", "candidate_accounts.recovery.initiate"))]
AccountId = Annotated[str, Path(pattern=r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$")]
Verification = Literal["verified", "unverified"]
Status = Literal["active", "suspended"]


class AccountQuery(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    q: str | None = Field(default=None, min_length=1, max_length=254)
    verification: Verification | None = None
    status: Status | None = None
    registeredFrom: date | None = None
    registeredTo: date | None = None
    sort: Literal["registeredAt", "email", "lastLoginAt"] = "registeredAt"
    direction: Literal["asc", "desc"] = "desc"
    page: int = Field(default=1, ge=1, le=99999)
    pageSize: int = Field(default=25, ge=1, le=100)

    @model_validator(mode="after")
    def validate_range(self):
        if self.registeredFrom and self.registeredTo and self.registeredFrom > self.registeredTo:
            raise ValueError("registeredFrom must be on or before registeredTo")
        return self


class AccountData(BaseModel):
    id: str
    email: str
    verification: Verification
    verifiedAt: datetime | None
    status: Status
    registeredAt: datetime
    lastLoginAt: datetime | None
    preferredLocale: Literal["ar", "en", "tr", "id"]


class AccountDetail(AccountData):
    validSessions: int


class AccountStats(BaseModel):
    total: int
    verified: int
    unverified: int
    active: int
    suspended: int


class AccountPage(BaseModel):
    items: list[AccountData]
    page: int
    pageSize: int
    total: int
    globalStats: AccountStats


class StatusChange(Body):
    status: Status


class StatusResult(Body):
    status: Status


class RecoveryResult(Body):
    accepted: Literal[True]
    delivery: Literal["accepted_by_smtp", "failed", "simulated"]


accounts = candidate_accounts.c
sessions = candidate_sessions.c
verified = accounts.email_verified_at.is_not(None)
projection = (
    accounts.id, accounts.email,
    case((verified, "verified"), else_="unverified").label("verification"),
    accounts.email_verified_at.label("verifiedAt"),
    case((accounts.active, "active"), else_="suspended").label("status"),
    accounts.created_at.label("registeredAt"), accounts.last_login_at.label("lastLoginAt"),
    accounts.preferred_locale.label("preferredLocale"),
)


@router.get("", response_model=AdminEnvelope[AccountPage])
def list_accounts(query: Annotated[AccountQuery, Query()], actor: Reader, db: DB):
    conditions = []
    if query.q:
        conditions.append(accounts.email.icontains(query.q, autoescape=True))
    if query.verification is not None:
        conditions.append(verified if query.verification == "verified" else ~verified)
    if query.status is not None:
        conditions.append(accounts.active.is_(query.status == "active"))
    if query.registeredFrom or query.registeredTo:
        registered_date = cast(func.timezone("UTC", accounts.created_at), Date)
        if query.registeredFrom:
            conditions.append(registered_date >= query.registeredFrom)
        if query.registeredTo:
            conditions.append(registered_date <= query.registeredTo)

    count = func.count()
    stats = one(db, select(
        count.label("total"), count.filter(verified).label("verified"),
        count.filter(~verified).label("unverified"), count.filter(accounts.active).label("active"),
        count.filter(~accounts.active).label("suspended"), count.filter(*conditions).label("filtered"),
    ).select_from(candidate_accounts))
    total = stats.pop("filtered")
    sort_column = {"registeredAt": accounts.created_at, "email": accounts.email,
                   "lastLoginAt": accounts.last_login_at}[query.sort]
    order = sort_column.asc() if query.direction == "asc" else sort_column.desc()
    items = rows(db, select(*projection).where(*conditions)
                 .order_by(order.nulls_last(), accounts.id.asc())
                 .offset((query.page - 1) * query.pageSize).limit(query.pageSize))
    return envelope({"items": items, "page": query.page, "pageSize": query.pageSize,
                     "total": total, "globalStats": stats})


@router.get("/{account_id}", response_model=AdminEnvelope[AccountDetail])
def account_detail(account_id: AccountId, actor: Reader, db: DB):
    valid_sessions = select(func.count()).where(
        sessions.account_id == accounts.id, sessions.revoked_at.is_(None),
        sessions.expires_at > now(), sessions.security_version == accounts.security_version,
        accounts.active, verified,
    ).correlate(candidate_accounts).scalar_subquery()
    result = one(db, select(*projection, valid_sessions.label("validSessions")).where(accounts.id == account_id))
    if result is None:
        raise Problem(404, "NOT_FOUND")
    return envelope(result)


@router.put("/{account_id}/status", response_model=AdminEnvelope[StatusResult])
def change_status(account_id: AccountId, body: StatusChange, request: Request, actor: StatusManager, db: DB):
    candidate_auth.lock_candidate_auth(db)
    account = require_record(db, candidate_accounts, account_id, lock=True)
    old_status = "active" if account["active"] else "suspended"
    if body.status != old_status:
        instant = now()
        if body.status == "suspended":
            candidate_auth.revoke_candidate_sessions(db, account_id, instant, active=False)
            candidate_auth.invalidate_enrollment_and_recovery(db, account_id, instant)
            action = "candidate_account.suspended"
        else:
            db.execute(update(candidate_accounts).where(accounts.id == account_id).values(
                active=True, updated_at=instant,
            ))
            action = "candidate_account.reactivated"
        audit(db, request, action, "candidate_account", account_id, actor["id"],
              outcome="changed", oldStatus=old_status, newStatus=body.status)
    db.commit()
    return envelope({"status": body.status})


@router.post("/{account_id}/revoke-sessions", status_code=204)
def revoke_sessions(account_id: AccountId, request: Request, actor: SessionManager, db: DB):
    candidate_auth.lock_candidate_auth(db)
    require_record(db, candidate_accounts, account_id, lock=True)
    candidate_auth.revoke_candidate_sessions(db, account_id, now())
    audit(db, request, "candidate_account.sessions_revoked", "candidate_account", account_id, actor["id"],
          initiatedBy="staff", outcome="revoked")
    db.commit()
    return Response(status_code=204)


@router.post("/{account_id}/password-recovery", status_code=202, response_model=AdminEnvelope[RecoveryResult])
def request_recovery(account_id: AccountId, request: Request, actor: RecoveryManager, db: DB):
    settings = get_settings()
    if not limit(db, f"candidate-staff-recovery:{actor['id']}", 900, 12):
        db.commit()
        raise Problem(429, "RATE_LIMITED", {"Retry-After": "900"})
    # Acquire the shared recipient rate bucket before the account row, as public recovery does.
    account = require_record(db, candidate_accounts, account_id)
    candidate_auth.check_recovery_recipient_limit(db, settings, account["email"])
    locked = require_record(db, candidate_accounts, account_id, lock=True)
    if not locked["active"] or not locked["email_verified_at"] or locked["email"] != account["email"]:
        db.commit()
        raise Problem(409, "RECOVERY_INELIGIBLE")
    raw = candidate_auth.issue_recovery(db, settings, locked)
    audit(db, request, "candidate_account.recovery_requested", "candidate_account", account_id, actor["id"],
          outcome="accepted")
    db.commit()
    sent = candidate_auth.deliver_recovery(settings, locked, raw)
    delivery = "failed" if not sent else "simulated" if settings.email_provider == "mock" else "accepted_by_smtp"
    return envelope({"accepted": True, "delivery": delivery})
