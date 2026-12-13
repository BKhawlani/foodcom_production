from datetime import datetime, timedelta
from re import fullmatch
from secrets import token_hex
from typing import Annotated, Generic, TypeVar

from fastapi import APIRouter, Depends, Query, Request
from pydantic import EmailStr, Field, StringConstraints
from sqlalchemy import case, delete, func, select, update
from sqlalchemy.dialects.postgresql import insert

from app.config import get_settings
from app.core import DB, Problem, advisory, audit, digest, envelope, filter_text, require_record, rows
from app.database import new_id, now
from app.database_schema import audit_logs, password_reset_tokens, permissions, role_permissions
from app.database_schema import roles, sessions, settings, user_roles, users
from app.modules.identity.access import (
    IDENTITY_LOCK, INQUIRY_TRASH_GRANTS, ROLES, SUPER, Actor, Body, MutationReceipt, NewPassword, allow, can_manage_target,
    current, hasher, invalidate_security, need, revoke_all, rights,
)

router = APIRouter(prefix="/api/admin", tags=["Administration"])
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=150)]
Page = Annotated[int, Query(ge=1, le=99999)]
Size = Annotated[int, Query(ge=1, le=100)]


class UserCreate(Body):
    name: Name
    email: EmailStr
    password: NewPassword
    roleIds: list[str] = Field(default_factory=list, max_length=25)


class UserPatch(Body):
    name: Name | None = None
    email: EmailStr | None = None


class RoleWrite(Body):
    name: Annotated[str, Field(min_length=1, max_length=100)]
    permissionIds: list[str] = Field(max_length=100)


class SettingWrite(Body):
    value: Annotated[str, Field(max_length=1000)]


class UserData(Body):
    id: str
    name: str
    email: EmailStr
    active: bool
    deletedAt: datetime | None
    lastLoginAt: datetime | None
    roleIds: list[str]
    permissions: list[str]


class UserEnvelope(Body):
    schemaVersion: int
    data: UserData


class UserPageData(Body):
    items: list[UserData]
    page: int
    pageSize: int
    total: int


class UserPage(Body):
    schemaVersion: int
    data: UserPageData


Result = TypeVar("Result")


class AdminEnvelope(Body, Generic[Result]):
    schemaVersion: int
    data: Result


class AdminPage(Body, Generic[Result]):
    items: list[Result]
    page: int
    pageSize: int
    total: int


class RoleData(Body):
    id: str
    name: str
    system: bool
    created_at: datetime
    updated_at: datetime
    permissionIds: list[str]


class SessionData(Body):
    id: str
    createdAt: datetime
    expiresAt: datetime


class ResetData(Body):
    resetToken: str
    expiresAt: datetime


class PermissionData(Body):
    id: str
    description: str


class AuditData(Body):
    id: str
    actor_id: str | None
    action: str
    entity_type: str
    entity_id: str | None
    request_id: str
    details: dict
    created_at: datetime


class SettingData(Body):
    id: str
    value: str | None


def wrap_user(db, user):
    role_ids, grants = rights(db, user["id"])
    return {"id": user["id"], "name": user["name"], "email": user["email"], "active": user["active"],
            "deletedAt": user["deleted_at"], "lastLoginAt": user["last_login_at"],
            "roleIds": sorted(role_ids), "permissions": sorted(grants) if user["active"] else []}


def guard_target(db, actor, user_id):
    if not can_manage_target(db, actor, user_id):
        raise Problem(403, "FORBIDDEN")


def assert_admin_remains(db):
    if not db.scalar(select(func.count()).select_from(users.join(user_roles)).where(
        user_roles.c.role_id == SUPER, users.c.active, users.c.deleted_at.is_(None),
    )):
        raise Problem(409, "LAST_ADMINISTRATOR")


def role_grants(db, role_id):
    return set(db.scalars(select(role_permissions.c.permission_id).where(role_permissions.c.role_id == role_id)))


def assert_role_assignment(db, actor, role_id):
    require_record(db, roles, role_id)
    if SUPER not in actor["roles"] and (role_id == SUPER or not role_grants(db, role_id) <= actor["permissions"]):
        raise Problem(403, "FORBIDDEN")


def writer(request, db, permission):
    advisory(db, IDENTITY_LOCK)
    actor = current(request, db)
    allow(actor, permission)
    return actor


def commit_user(db, request, actor, user_id, action):
    audit(db, request, action, "user", user_id, actor["id"])
    result = {"id": user_id}
    if "admin.users.read" in actor["permissions"]:
        result = wrap_user(db, require_record(db, users, user_id))
    db.commit()
    return envelope(result)


@router.get("/content", status_code=204)
def content_access(actor: Actor):
    if SUPER not in actor["roles"]:
        raise Problem(403, "FORBIDDEN")


@router.get("/users", response_model=UserPage)
def users_list(db: DB, actor: Annotated[dict, Depends(need("admin.users.read"))],
               page: Page = 1, pageSize: Size = 25, q: Annotated[str | None, Query(max_length=200)] = None):
    stmt = select(users).where(users.c.deleted_at.is_(None))
    if q:
        stmt = stmt.where(filter_text([users.c.name, users.c.email], q))
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    entries = rows(db, stmt.order_by(users.c.name, users.c.id).offset((page - 1) * pageSize).limit(pageSize))
    return envelope({"items": [wrap_user(db, row) for row in entries], "page": page,
                     "pageSize": pageSize, "total": total})


@router.post("/users", status_code=201, response_model=AdminEnvelope[UserData | MutationReceipt])
def user_create(body: UserCreate, request: Request, db: DB):
    actor = writer(request, db, "admin.users.create")
    if body.roleIds:
        allow(actor, "admin.roles.manage")
    for role_id in set(body.roleIds):
        assert_role_assignment(db, actor, role_id)
    user_id = create_account(db, request, actor, body)
    return commit_user(db, request, actor, user_id, "admin.user_created")


def create_account(db, request, actor, body, *, scope="admin"):
    user_id = new_id()
    created = db.scalar(insert(users).values(id=user_id, name=body.name.strip(), email=body.email.casefold(),
                        password_hash=hasher.hash(body.password.get_secret_value()))
                        .on_conflict_do_nothing(index_elements=[users.c.email]).returning(users.c.id))
    if not created:
        raise Problem(409, "EMAIL_IN_USE")
    for role_id in set(body.roleIds):
        db.execute(user_roles.insert().values(user_id=user_id, role_id=role_id))
        audit(db, request, f"{scope}.role_assigned", "user", user_id, actor["id"], roleId=role_id)
    return user_id


@router.get("/users/{user_id}", response_model=UserEnvelope)
def user_detail(user_id: str, db: DB, actor: Annotated[dict, Depends(need("admin.users.read"))]):
    return envelope(wrap_user(db, require_record(db, users, user_id)))


@router.patch("/users/{user_id}", response_model=AdminEnvelope[UserData | MutationReceipt])
def user_update(user_id: str, body: UserPatch, request: Request, db: DB):
    actor = writer(request, db, "admin.users.update")
    guard_target(db, actor, user_id)
    update_account(db, user_id, body)
    return commit_user(db, request, actor, user_id, "admin.user_updated")


def update_account(db, user_id, body):
    user = require_record(db, users, user_id)
    if user["deleted_at"]:
        raise Problem(404, "NOT_FOUND")
    fields = body.model_dump(exclude_none=True)
    if fields.get("name"):
        fields["name"] = fields["name"].strip()
        if not fields["name"]:
            raise Problem(422, "INVALID_REQUEST")
    if "email" in fields:
        fields["email"] = fields["email"].casefold()
        if db.scalar(select(users.c.id).where(users.c.email == fields["email"], users.c.id != user_id)):
            raise Problem(409, "EMAIL_IN_USE")
        if fields["email"] != user["email"]:
            invalidate_security(db, [user_id])
    db.execute(update(users).where(users.c.id == user_id).values(**fields, updated_at=now()))


def change_state(request, db, user_id, action):
    actor = writer(request, db, "admin.users.disable")
    guard_target(db, actor, user_id)
    user = require_record(db, users, user_id)
    if user["deleted_at"]:
        raise Problem(404, "NOT_FOUND")
    values = {"active": action == "activated", "updated_at": now()}
    if action == "deleted":
        values["deleted_at"] = now()
    db.execute(update(users).where(users.c.id == user_id).values(**values))
    assert_admin_remains(db)
    if user["active"] != values["active"] or action == "deleted":
        invalidate_security(db, [user_id])
    return commit_user(db, request, actor, user_id, f"admin.user_{action}")


@router.post("/users/{user_id}/activate", response_model=AdminEnvelope[UserData | MutationReceipt])
def activate(user_id: str, request: Request, db: DB):
    return change_state(request, db, user_id, "activated")


@router.post("/users/{user_id}/deactivate", response_model=AdminEnvelope[UserData | MutationReceipt])
def deactivate(user_id: str, request: Request, db: DB):
    return change_state(request, db, user_id, "deactivated")


@router.delete("/users/{user_id}", response_model=AdminEnvelope[UserData | MutationReceipt])
def soft_delete(user_id: str, request: Request, db: DB):
    return change_state(request, db, user_id, "deleted")


@router.post("/users/{user_id}/reset-password", response_model=AdminEnvelope[ResetData])
def reset_password(user_id: str, request: Request, db: DB):
    actor = writer(request, db, "admin.users.update")
    guard_target(db, actor, user_id)
    user = require_record(db, users, user_id)
    if not user["active"] or user["deleted_at"]:
        raise Problem(409, "ACCOUNT_DISABLED")
    token, expiry = token_hex(32), now() + timedelta(minutes=15)
    db.execute(update(password_reset_tokens).where(password_reset_tokens.c.user_id == user_id,
               password_reset_tokens.c.revoked_at.is_(None)).values(revoked_at=now()))
    db.execute(password_reset_tokens.insert().values(
        id=new_id(), user_id=user_id, token_hash=digest(token), expires_at=expiry,
        issuer_id=actor["id"], security_version=user["security_version"], issuer_security_version=actor["security_version"],
    ))
    audit(db, request, "admin.password_reset_issued", "user", user_id, actor["id"])
    db.commit()
    return envelope({"resetToken": token, "expiresAt": expiry})


@router.delete("/users/{user_id}/reset-password", status_code=204)
def revoke_reset(user_id: str, request: Request, db: DB):
    actor = writer(request, db, "admin.users.update")
    guard_target(db, actor, user_id)
    require_record(db, users, user_id)
    db.execute(update(password_reset_tokens).where(password_reset_tokens.c.user_id == user_id,
               password_reset_tokens.c.used_at.is_(None)).values(revoked_at=now()))
    audit(db, request, "admin.password_reset_revoked", "user", user_id, actor["id"])
    db.commit()


@router.get("/users/{user_id}/sessions", response_model=AdminEnvelope[list[SessionData]])
def active_sessions(user_id: str, db: DB, actor: Annotated[dict, Depends(need("admin.sessions.manage"))]):
    guard_target(db, actor, user_id)
    require_record(db, users, user_id)
    return envelope(rows(db, select(sessions.c.id, sessions.c.created_at.label("createdAt"),
                                   sessions.c.expires_at.label("expiresAt"))
                         .where(sessions.c.user_id == user_id, sessions.c.revoked_at.is_(None),
                                sessions.c.expires_at > now()).order_by(sessions.c.created_at.desc()).limit(200)))


@router.post("/users/{user_id}/revoke-sessions", status_code=204)
def revoke_sessions(user_id: str, request: Request, db: DB):
    actor = writer(request, db, "admin.sessions.manage")
    guard_target(db, actor, user_id)
    require_record(db, users, user_id)
    revoke_all(db, user_id)
    audit(db, request, "admin.sessions_revoked", "user", user_id, actor["id"])
    db.commit()


@router.delete("/users/{user_id}/sessions/{session_id}", status_code=204)
def revoke_session(user_id: str, session_id: str, request: Request, db: DB):
    actor = writer(request, db, "admin.sessions.manage")
    guard_target(db, actor, user_id)
    if not db.execute(update(sessions).where(sessions.c.id == session_id, sessions.c.user_id == user_id)
                      .values(revoked_at=now())).rowcount:
        raise Problem(404, "NOT_FOUND")
    audit(db, request, "admin.session_revoked", "session", session_id, actor["id"])
    db.commit()


def alter_user_role(user_id, role_id, request, db, assign):
    actor = writer(request, db, "admin.roles.manage")
    guard_target(db, actor, user_id)
    if require_record(db, users, user_id)["deleted_at"]:
        raise Problem(404, "NOT_FOUND")
    assert_role_assignment(db, actor, role_id)
    change_membership(db, user_id, role_id, assign)
    assert_admin_remains(db)
    audit(db, request, "admin.role_assigned" if assign else "admin.role_removed",
          "user", user_id, actor["id"], roleId=role_id)
    db.commit()


def change_membership(db, user_id, role_id, assign):
    statement = (insert(user_roles).values(user_id=user_id, role_id=role_id).on_conflict_do_nothing() if assign
                 else delete(user_roles).where(user_roles.c.user_id == user_id, user_roles.c.role_id == role_id))
    if db.execute(statement).rowcount:
        invalidate_security(db, [user_id])


@router.put("/users/{user_id}/roles/{role_id}", status_code=204)
def assign_role(user_id: str, role_id: str, request: Request, db: DB):
    alter_user_role(user_id, role_id, request, db, True)


@router.delete("/users/{user_id}/roles/{role_id}", status_code=204)
def remove_role(user_id: str, role_id: str, request: Request, db: DB):
    alter_user_role(user_id, role_id, request, db, False)


def wrap_role(db, row):
    return {key: row[key] for key in ("id", "name", "system", "created_at", "updated_at")} | {
        "permissionIds": sorted(role_grants(db, row["id"])),
    }


def role_order():
    return case({role_id: index for index, role_id in enumerate(ROLES)},
                value=roles.c.id, else_=len(ROLES)), roles.c.name, roles.c.id


@router.get("/role-options")
def role_options(db: DB, actor: Actor, assignedOnly: bool = False):
    stmt = select(roles.c.id, roles.c.name)
    if assignedOnly:
        stmt = stmt.where(roles.c.id.in_(actor["roles"]))
    elif not actor["permissions"].intersection({"admin.users.read", "admin.roles.read"}):
        raise Problem(403, "FORBIDDEN")
    return envelope(rows(db, stmt.order_by(*role_order())))


@router.get("/roles", response_model=AdminEnvelope[AdminPage[RoleData]])
def list_roles(db: DB, actor: Annotated[dict, Depends(need("admin.roles.read"))],
               page: Page = 1, pageSize: Size = 25, q: Annotated[str | None, Query(max_length=200)] = None):
    stmt = select(roles)
    if q:
        stmt = stmt.where(roles.c.name.icontains(q, autoescape=True))
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    result = rows(db, stmt.order_by(*role_order()).offset((page-1)*pageSize).limit(pageSize))
    return envelope({"items": [wrap_role(db, item) for item in result],
                     "page": page, "pageSize": pageSize, "total": total})


@router.get("/roles/{role_id}", response_model=AdminEnvelope[RoleData])
def role_detail(role_id: str, db: DB, actor: Annotated[dict, Depends(need("admin.roles.read"))]):
    return envelope(wrap_role(db, require_record(db, roles, role_id)))


def write_role(body, request, db, role_id=None):
    actor = writer(request, db, "admin.roles.manage")
    grants = set(body.permissionIds)
    if grants & INQUIRY_TRASH_GRANTS:
        raise Problem(422, "INVALID_PERMISSION")
    if len(grants) != db.scalar(select(func.count()).select_from(permissions).where(permissions.c.id.in_(grants))):
        raise Problem(422, "INVALID_PERMISSION")
    if not grants <= actor["permissions"]:
        raise Problem(403, "FORBIDDEN")
    name = body.name.strip()
    if not name:
        raise Problem(422, "INVALID_REQUEST")
    if db.scalar(select(roles.c.id).where(roles.c.name == name, roles.c.id != (role_id or ""))):
        raise Problem(409, "ROLE_NAME_IN_USE")
    if role_id:
        existing = require_record(db, roles, role_id)
        previous = role_grants(db, role_id)
        if existing["system"] or not previous <= actor["permissions"]:
            raise Problem(403, "FORBIDDEN")
        db.execute(update(roles).where(roles.c.id == role_id).values(name=name, updated_at=now()))
        if grants != previous:
            invalidate_security(db, select(user_roles.c.user_id).where(user_roles.c.role_id == role_id))
            db.execute(delete(role_permissions).where(role_permissions.c.role_id == role_id,
                                                    role_permissions.c.permission_id.in_(previous - grants)))
    else:
        role_id = new_id()
        previous = set()
        db.execute(roles.insert().values(id=role_id, name=name))
    for grant in sorted(grants - previous):
        db.execute(role_permissions.insert().values(role_id=role_id, permission_id=grant))
    audit(db, request, "admin.role_permissions_changed", "role", role_id, actor["id"])
    result = {"id": role_id}
    if "admin.roles.read" in actor["permissions"]:
        result = wrap_role(db, require_record(db, roles, role_id))
    db.commit()
    return envelope(result)


@router.post("/roles", status_code=201, response_model=AdminEnvelope[RoleData | MutationReceipt])
def create_role(body: RoleWrite, request: Request, db: DB):
    return write_role(body, request, db)


@router.patch("/roles/{role_id}", response_model=AdminEnvelope[RoleData | MutationReceipt])
def update_role(role_id: str, body: RoleWrite, request: Request, db: DB):
    return write_role(body, request, db, role_id)


@router.delete("/test-roles/{role_id}", status_code=204, include_in_schema=False)
def delete_test_role(role_id: str, request: Request, db: DB):
    if not get_settings().local:
        raise Problem(404, "NOT_FOUND")
    actor = writer(request, db, "admin.roles.manage")
    if SUPER not in actor["roles"]:
        raise Problem(403, "FORBIDDEN")

    role = require_record(db, roles, role_id, lock=True)
    fixture = fullmatch(r"Synthetic (Role|Portal Audit) ([0-9a-f]{8})", role["name"])
    if role["system"] or not fixture:
        raise Problem(409, "NOT_TEST_ROLE")
    creator = db.scalar(select(audit_logs.c.actor_id).where(
        audit_logs.c.entity_type == "role", audit_logs.c.entity_id == role_id,
        audit_logs.c.action == "admin.role_permissions_changed",
    ).order_by(audit_logs.c.created_at, audit_logs.c.id).limit(1))
    if creator != actor["id"]:
        raise Problem(409, "NOT_TEST_ROLE")

    kind, suffix = fixture.groups()
    address = f"{'viewer' if kind == 'Role' else 'ats-onboard'}-{suffix}@example.com"
    expected_grants = {"ats.jobs.read"} if kind == "Role" else {"ats.jobs.read", "admin.audit.read"}
    grants = role_grants(db, role_id)
    if grants and grants != expected_grants:
        raise Problem(409, "NOT_TEST_ROLE")
    assignments = rows(db, select(users.c.email, users.c.active, users.c.deleted_at)
                       .join(user_roles, user_roles.c.user_id == users.c.id)
                       .where(user_roles.c.role_id == role_id))
    if any(item["email"] != address or item["active"] or not item["deleted_at"] for item in assignments):
        raise Problem(409, "ROLE_IN_USE")

    invalidate_security(db, select(user_roles.c.user_id).where(user_roles.c.role_id == role_id))
    db.execute(delete(user_roles).where(user_roles.c.role_id == role_id))
    db.execute(delete(role_permissions).where(role_permissions.c.role_id == role_id))
    db.execute(delete(roles).where(roles.c.id == role_id))
    audit(db, request, "admin.test_role_deleted", "role", role_id, actor["id"], name=role["name"])
    db.commit()


@router.get("/permissions", response_model=AdminEnvelope[list[PermissionData]])
def permission_list(db: DB, actor: Annotated[dict, Depends(need("admin.roles.manage"))]):
    return envelope(rows(db, select(permissions).where(permissions.c.id.not_in(INQUIRY_TRASH_GRANTS))
                         .order_by(permissions.c.id)))


@router.get("/audit-logs", response_model=AdminEnvelope[AdminPage[AuditData]])
def audit_list(db: DB, actor: Annotated[dict, Depends(need("admin.audit.read"))],
               page: Page = 1, pageSize: Size = 25):
    return envelope({"items": rows(db, select(audit_logs).order_by(audit_logs.c.created_at.desc(), audit_logs.c.id)
                                  .offset((page - 1) * pageSize).limit(pageSize)),
                     "page": page, "pageSize": pageSize,
                     "total": db.scalar(select(func.count()).select_from(audit_logs))})


@router.get("/settings", response_model=AdminEnvelope[list[SettingData]])
def get_admin_settings(db: DB, actor: Annotated[dict, Depends(need("admin.settings.manage"))]):
    return envelope(rows(db, select(settings.c.id, settings.c.value).order_by(settings.c.id)))


@router.put("/settings/{key}", response_model=AdminEnvelope[SettingData])
def change_setting(key: str, body: SettingWrite, request: Request, db: DB):
    actor = writer(request, db, "admin.settings.manage")
    if key != "operator_note":
        raise Problem(404, "NOT_FOUND")
    stmt = insert(settings).values(id=key, value=body.value)
    db.execute(stmt.on_conflict_do_update(index_elements=[settings.c.id],
               set_={"value": body.value, "updated_at": now()}))
    audit(db, request, "admin.settings_changed", "setting", key, actor["id"])
    db.commit()
    return envelope({"id": key, "value": body.value})
