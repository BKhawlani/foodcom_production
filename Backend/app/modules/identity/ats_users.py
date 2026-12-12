"""Manage recruitment access for shared accounts."""
from typing import Annotated

from fastapi import APIRouter, Query, Request
from pydantic import EmailStr
from sqlalchemy import delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert

from app.core import DB, Problem, audit, envelope, filter_text, one, require_record, rows
from app.database_schema import module_access_revocations, role_permissions, roles, user_roles, users
from app.modules.identity.access import SUPER, Actor, Body, MutationReceipt, allow, invalidate_security, rights
from app.modules.identity.admin import (
    AdminEnvelope, AdminPage, Page, Size, UserCreate, UserData, UserPatch, change_membership,
    create_account, role_grants, update_account, writer,
)

router = APIRouter(prefix="/api/v1/ats-users", tags=["ATS user management"])
PERMISSION = "ats.users.manage"


class AtsUser(UserData):
    atsAccess: bool
    canManageAts: bool
    canEdit: bool
    canReset: bool


class AccessChange(Body):
    enabled: bool


class AccountLink(Body):
    email: EmailStr
    roleId: str


def ats_grants(grants):
    return {grant for grant in grants if grant.startswith("ats.")}


def ats_roles(db):
    grants = select(role_permissions.c.permission_id).where(role_permissions.c.role_id == roles.c.id)
    return rows(db, select(roles.c.id, roles.c.name).where(
        grants.where(role_permissions.c.permission_id.startswith("ats.")).exists(),
        ~grants.where(~role_permissions.c.permission_id.startswith("ats.")).exists(),
    ).order_by(roles.c.name, roles.c.id))


def assert_ats_role(db, actor, role_id):
    require_record(db, roles, role_id)
    grants = role_grants(db, role_id)
    if role_id == SUPER or not grants or grants != ats_grants(grants) or not grants <= actor["permissions"]:
        raise Problem(403, "FORBIDDEN")


def controls(actor, user_id, assigned, grants):
    manage = actor["id"] != user_id and SUPER not in assigned and ats_grants(grants) <= actor["permissions"]
    account_admin = "admin.users.update" in actor["permissions"] and (
        SUPER in actor["roles"] or grants <= actor["permissions"]
    )
    edit = manage and bool(ats_grants(grants)) and (grants == ats_grants(grants) or account_admin)
    return manage, edit, manage and account_admin


def ats_revocation(user_id):
    return (module_access_revocations.c.user_id == user_id, module_access_revocations.c.module == "ats")


def ats_scope(user_id):
    assigned = select(user_roles.c.user_id).join(role_permissions, role_permissions.c.role_id == user_roles.c.role_id)
    return or_(assigned.where(user_roles.c.user_id == user_id,
               role_permissions.c.permission_id.startswith("ats.")).exists(),
               select(module_access_revocations.c.module).where(*ats_revocation(user_id)).exists())


def wrap_ats_user(db, actor, user, visible_roles):
    user_id = user["id"]
    assigned, raw = rights(db, user_id, effective=False)
    manage, edit, reset = controls(actor, user_id, assigned, raw)
    revoked = db.scalar(select(module_access_revocations.c.module).where(*ats_revocation(user_id))) is not None
    grants = ats_grants(raw) if user["active"] and not revoked else set()
    return {"id": user_id, "name": user["name"], "email": user["email"], "active": user["active"],
            "deletedAt": user["deleted_at"], "lastLoginAt": user["last_login_at"],
            "roleIds": sorted(assigned & visible_roles), "permissions": sorted(grants), "atsAccess": bool(grants),
            "canManageAts": manage, "canEdit": edit, "canReset": reset and user["active"]}


def account(db, user_id):
    user = require_record(db, users, user_id)
    if user["deleted_at"]:
        raise Problem(404, "NOT_FOUND")
    return user


def mutation_target(db, actor, user_id, *, edit=False):
    user = account(db, user_id)
    if not db.scalar(select(ats_scope(user_id))):
        raise Problem(404, "NOT_FOUND")
    assigned, grants = rights(db, user_id, effective=False)
    manage, can_edit, _ = controls(actor, user_id, assigned, grants)
    if not (can_edit if edit else manage):
        raise Problem(403, "FORBIDDEN")
    return user, grants


def commit(db, request, actor, user_id, action, **details):
    audit(db, request, action, "user", user_id, actor["id"], **details)
    result = {"id": user_id}
    if "admin.users.read" in actor["permissions"] or db.scalar(select(ats_scope(user_id))):
        result = wrap_ats_user(db, actor, account(db, user_id), {item["id"] for item in ats_roles(db)})
    db.commit()
    return envelope(result)


@router.get("", response_model=AdminEnvelope[AdminPage[AtsUser]])
def list_users(db: DB, actor: Actor, page: Page = 1, pageSize: Size = 25,
               q: Annotated[str | None, Query(max_length=254)] = None):
    allow(actor, PERMISSION)
    query = (q or "").strip()
    stmt = select(users).where(users.c.deleted_at.is_(None), ats_scope(users.c.id))
    if "admin.users.read" not in actor["permissions"]:
        stmt = stmt.where(~select(user_roles.c.user_id).where(user_roles.c.user_id == users.c.id,
                          user_roles.c.role_id == SUPER).exists())
    if query:
        stmt = stmt.where(filter_text([users.c.name, users.c.email], query))
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    entries = rows(db, stmt.order_by(users.c.name, users.c.id).offset((page - 1) * pageSize).limit(pageSize))
    visible = {item["id"] for item in ats_roles(db)}
    return envelope({"items": [wrap_ats_user(db, actor, entry, visible) for entry in entries],
                     "page": page, "pageSize": pageSize, "total": total})


@router.get("/role-options")
def role_options(db: DB, actor: Actor):
    allow(actor, PERMISSION)
    return envelope([item for item in ats_roles(db) if role_grants(db, item["id"]) <= actor["permissions"]])


@router.post("", status_code=201, response_model=AdminEnvelope[AtsUser])
def create_user(body: UserCreate, request: Request, db: DB):
    actor = writer(request, db, PERMISSION)
    # Successful provisioning and a uniqueness conflict reveal different facts about a global address.
    allow(actor, "admin.users.read")
    if not body.roleIds:
        raise Problem(422, "ATS_ROLE_REQUIRED")
    for role_id in set(body.roleIds):
        assert_ats_role(db, actor, role_id)
    user_id = create_account(db, request, actor, body, scope="ats")
    return commit(db, request, actor, user_id, "ats.user_created")


@router.post("/link", status_code=204)
def link_account(body: AccountLink, request: Request, db: DB):
    actor = writer(request, db, PERMISSION)
    allow(actor, "admin.users.read")
    assert_ats_role(db, actor, body.roleId)
    target = one(db, select(users.c.id).where(users.c.email == body.email.casefold(), users.c.active,
                                             users.c.deleted_at.is_(None)))
    if not target:
        raise Problem(404, "NOT_FOUND")
    user_id = target["id"]
    assigned, grants = rights(db, user_id, effective=False)
    manage, _, _ = controls(actor, user_id, assigned, grants)
    if not manage:
        raise Problem(403, "FORBIDDEN")
    change_membership(db, user_id, body.roleId, True)
    audit(db, request, "ats.account_linked", "user", user_id, actor["id"], roleId=body.roleId)
    db.commit()


@router.patch("/{user_id}", response_model=AdminEnvelope[AtsUser])
def edit_user(user_id: str, body: UserPatch, request: Request, db: DB):
    actor = writer(request, db, PERMISSION)
    user, _ = mutation_target(db, actor, user_id, edit=True)
    if body.email is not None and body.email.casefold() != user["email"]:
        allow(actor, "admin.users.read")
    update_account(db, user_id, body)
    return commit(db, request, actor, user_id, "ats.user_updated")


def change_role(user_id, role_id, request, db, assign):
    actor = writer(request, db, PERMISSION)
    mutation_target(db, actor, user_id)
    assert_ats_role(db, actor, role_id)
    change_membership(db, user_id, role_id, assign)
    action = "ats.role_assigned" if assign else "ats.role_removed"
    return commit(db, request, actor, user_id, action, roleId=role_id)


@router.put("/{user_id}/roles/{role_id}", response_model=AdminEnvelope[AtsUser])
def assign_role(user_id: str, role_id: str, request: Request, db: DB):
    return change_role(user_id, role_id, request, db, True)


@router.delete("/{user_id}/roles/{role_id}", response_model=AdminEnvelope[AtsUser | MutationReceipt])
def remove_role(user_id: str, role_id: str, request: Request, db: DB):
    return change_role(user_id, role_id, request, db, False)


@router.put("/{user_id}/access", response_model=AdminEnvelope[AtsUser])
def set_access(user_id: str, body: AccessChange, request: Request, db: DB):
    actor = writer(request, db, PERMISSION)
    user, grants = mutation_target(db, actor, user_id)
    if not ats_grants(grants):
        raise Problem(409, "ATS_ROLE_REQUIRED")
    if body.enabled:
        if not user["active"]:
            raise Problem(409, "ACCOUNT_DISABLED")
        result = db.execute(delete(module_access_revocations).where(*ats_revocation(user_id)))
    else:
        result = db.execute(insert(module_access_revocations).values(user_id=user_id, module="ats").on_conflict_do_nothing())
    if result.rowcount:
        invalidate_security(db, [user_id])
    return commit(db, request, actor, user_id, "ats.access_granted" if body.enabled else "ats.access_revoked")
