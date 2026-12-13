"""Authenticated inbox and inquiry workflow."""
from datetime import date, datetime, time, timedelta
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query, Request
from pydantic import Field, field_validator
from sqlalchemy import delete, exists, func, literal_column, select, update
from sqlalchemy.dialects.postgresql import insert

from app.config import get_settings
from app.core import DB, ID_PATTERN, Problem, audit, envelope, one, rows
from app.database import new_id, now
from app.database_schema import (
    audit_logs, inquiry_notes, inquiry_reads, inquiries, module_access_revocations, role_permissions, user_roles, users,
)
from app.modules.identity.access import SUPER, Body, allow, need, rights
from app.modules.inquiries.intake import Category, clean_text

router = APIRouter(prefix="/api/admin/inquiries", tags=["Inquiries"])
READER = "inquiries.read"
MANAGER = "inquiries.manage"
DELETER = "inquiries.delete"
PURGER = "inquiries.purge"
Reader = Annotated[dict, Depends(need(READER))]
Status = Literal["new", "in_progress", "resolved", "closed"]
Folder = Literal["inbox", "archive", "trash"]
Sort = Literal["date", "reference", "sender", "company", "category", "status", "assignee", "read"]
Key = Annotated[str, Field(pattern=ID_PATTERN)]
Page = Annotated[int, Query(ge=1, le=100000)]
Size = Annotated[int, Query(ge=1, le=100)]
Q = inquiries.c
N = inquiry_notes.c
R = inquiry_reads.c
U = users.c
A = audit_logs.c
HISTORY_ACTIONS = (
    "inquiries.received", "inquiries.status_changed", "inquiries.assigned", "inquiries.note_added",
    "inquiries.archived", "inquiries.unarchived", "inquiries.deleted", "inquiries.restored",
    "inquiries.viewed", "inquiries.read", "inquiries.unread",
)
LIST_COLUMNS = (Q.id, Q.reference, Q.full_name, Q.company, Q.category, Q.status, Q.assigned_to,
                Q.created_at, Q.archived_at, Q.deleted_at)


class StatusChange(Body):
    status: Status


class Assignment(Body):
    assigned_to: Key | None


class ReadChange(Body):
    read: bool


class Note(Body):
    content: Annotated[str, Field(min_length=1, max_length=4000)]

    @field_validator("content", mode="before")
    @classmethod
    def normalize(cls, value):
        return clean_text(value, multiline=True) if isinstance(value, str) else value


class BulkDelete(Body):
    ids: Annotated[list[Key], Field(min_length=1, max_length=100)]


def folder_filter(folder):
    if folder == "trash":
        return Q.deleted_at.is_not(None)
    return Q.deleted_at.is_(None) & (Q.archived_at.is_not(None) if folder == "archive" else Q.archived_at.is_(None))


def read_flag(actor):
    return exists(select(R.inquiry_id).where(R.inquiry_id == Q.id, R.user_id == actor["id"]))


def projection(actor, *, detail=False):
    columns = LIST_COLUMNS
    if detail:
        columns += (Q.email, Q.phone, Q.message, Q.language, Q.source, Q.consent_at,
                    Q.privacy_notice_version, Q.updated_at, Q.archived_by, Q.deleted_by)
    return select(*columns, U.name.label("assignee"), read_flag(actor).label("read")).select_from(
        inquiries.outerjoin(users, Q.assigned_to == U.id))


def accessible(row, actor):
    if row is None:
        raise Problem(404, "NOT_FOUND")
    if row["deleted_at"] is not None:
        require_trash(actor, scoped=True)
    return row


def can_access_trash(actor):
    return SUPER in actor["roles"] and DELETER in actor["permissions"]


def require_trash(actor, *, scoped=False):
    if not can_access_trash(actor):
        raise Problem(404 if scoped else 403, "NOT_FOUND" if scoped else "FORBIDDEN")


def target(db, inquiry_id, actor, *, locked=False):
    stmt = select(Q.id, Q.status, Q.assigned_to, Q.deleted_at, Q.archived_at).where(Q.id == inquiry_id)
    return accessible(one(db, stmt.with_for_update() if locked else stmt), actor)


def active(row):
    if row["deleted_at"] is not None:
        raise Problem(409, "INQUIRY_IN_TRASH")


def saved(db, request, actor, action, inquiry_id, **details):
    audit(db, request, f"inquiries.{action}", "inquiry", inquiry_id, actor["id"], **details)
    db.commit()
    return envelope({"id": inquiry_id})


def edit(db, inquiry_id, **values):
    db.execute(update(inquiries).where(Q.id == inquiry_id).values(**values, updated_at=now()))


def day_start(day):
    if day.year < 1900 or day.year > 9998:
        raise Problem(422, "INVALID_DATE_RANGE")
    return datetime.combine(day, time.min, ZoneInfo(get_settings().reporting_timezone))


@router.get("")
def listing(
    db: DB, actor: Reader, page: Page = 1, pageSize: Size = 25,
    q: Annotated[str, Query(max_length=160)] = "", status: Status | None = None, category: Category | None = None,
    assignee: Annotated[str | None, Query(pattern=ID_PATTERN)] = None, fromDate: date | None = None,
    toDate: date | None = None, read: bool | None = None, folder: Folder = "inbox",
    sort: Sort = "date", direction: Literal["asc", "desc"] = "desc",
):
    if folder == "trash":
        require_trash(actor)
    if fromDate and toDate and fromDate > toDate:
        raise Problem(422, "INVALID_DATE_RANGE")
    conditions = [folder_filter(folder)]
    if q.strip():
        conditions.append(Q.search_text.op("@@")(func.websearch_to_tsquery(literal_column("'simple'"), q.strip())))
    if status:
        conditions.append(Q.status == status)
    if category:
        conditions.append(Q.category == category)
    if assignee:
        conditions.append(Q.assigned_to.is_(None) if assignee == "unassigned" else Q.assigned_to == assignee)
    if fromDate:
        conditions.append(Q.created_at >= day_start(fromDate))
    if toDate:
        conditions.append(Q.created_at < day_start(toDate) + timedelta(days=1))
    if read is not None:
        flag = read_flag(actor)
        conditions.append(flag if read else ~flag)
    ordered = {"date": Q.created_at, "reference": Q.reference, "sender": Q.full_name, "company": Q.company,
               "category": Q.category, "status": Q.status, "assignee": U.name, "read": read_flag(actor)}[sort]
    order = ordered.asc() if direction == "asc" else ordered.desc()
    statement = projection(actor).where(*conditions).order_by(order.nulls_last(), Q.id)
    total = db.scalar(select(func.count()).select_from(inquiries).where(*conditions))
    return envelope({"items": rows(db, statement.limit(pageSize).offset((page - 1) * pageSize)),
                     "page": page, "pageSize": pageSize, "total": total})


@router.get("/stats")
def statistics(db: DB, actor: Reader):
    counts = dict(db.execute(select(Q.status, func.count())
                             .where(Q.deleted_at.is_(None)).group_by(Q.status)).tuples().all())
    return envelope({"total": sum(counts.values()), **{
        status: counts.get(status, 0) for status in ("new", "in_progress", "resolved", "closed")}})


@router.get("/unread-count")
def unread_count(db: DB, actor: Reader):
    latest = (select(A.created_at).where(A.entity_type == "inquiry", A.action == "inquiries.received")
              .order_by(A.created_at.desc()).limit(1))
    return envelope(one(db, select(func.count().label("count"),
                                   latest.scalar_subquery().label("latestReceivedAt"))
                        .select_from(inquiries).where(folder_filter("inbox"), ~read_flag(actor))))


@router.get("/assignees")
def assignees(db: DB, actor: Reader):
    membership, grants, revoked = user_roles.c, role_permissions.c, module_access_revocations.c
    has_access = exists(select(grants.role_id).join(user_roles, membership.role_id == grants.role_id)
                        .where(membership.user_id == U.id, grants.permission_id == READER))
    revoked_access = exists(select(revoked.user_id).where(revoked.user_id == U.id, revoked.module == "inquiries"))
    eligible = U.active & U.deleted_at.is_(None) & has_access & ~revoked_access
    assigned = select(Q.id).where(Q.assigned_to == U.id)
    if not can_access_trash(actor):
        assigned = assigned.where(Q.deleted_at.is_(None))
    return envelope(rows(db, select(U.id, U.name, eligible.label("eligible"))
                         .where(eligible | exists(assigned)).order_by(U.name, U.id)))


def move_to_trash(db, request, actor, ids):
    require_trash(actor)
    # Lock the batch in ID order so overlapping requests serialize consistently.
    matches = rows(db, select(Q.id, Q.deleted_at).where(Q.id.in_(ids)).order_by(Q.id).with_for_update())
    if len(matches) != len(ids):
        raise Problem(404, "NOT_FOUND")
    timestamp = now()
    changed = [row["id"] for row in matches if row["deleted_at"] is None]
    if changed:
        db.execute(update(inquiries).where(Q.id.in_(changed)).values(
            deleted_at=timestamp, deleted_by=actor["id"], updated_at=timestamp))
        for inquiry_id in changed:
            audit(db, request, "inquiries.deleted", "inquiry", inquiry_id, actor["id"])
    db.commit()
    return len(changed)


@router.post("/bulk-delete")
def bulk_delete(body: BulkDelete, request: Request, db: DB, actor: Reader):
    return envelope({"count": move_to_trash(db, request, actor, sorted(set(body.ids)))})


@router.get("/{inquiry_id}")
def detail(inquiry_id: str, request: Request, db: DB, actor: Reader):
    item = accessible(one(db, projection(actor, detail=True).where(Q.id == inquiry_id)), actor)
    audit(db, request, "inquiries.viewed", "inquiry", inquiry_id, actor["id"])
    db.commit()
    return envelope(item)


@router.get("/{inquiry_id}/history")
def history(inquiry_id: str, db: DB, actor: Reader, page: Page = 1, pageSize: Size = 15):
    target(db, inquiry_id, actor)
    scope = (A.entity_type == "inquiry", A.entity_id == inquiry_id, A.action.in_(HISTORY_ACTIONS))
    total = db.scalar(select(func.count()).select_from(audit_logs).where(*scope))
    items = rows(db, select(A.id, A.action, A.created_at, U.name.label("actor"))
                 .select_from(audit_logs.outerjoin(users, A.actor_id == U.id)).where(*scope)
                 .order_by(A.created_at.desc(), A.id.desc()).offset((page - 1) * pageSize).limit(pageSize))
    return envelope({"items": items, "total": total, "page": page, "pageSize": pageSize})


@router.get("/{inquiry_id}/notes")
def notes(inquiry_id: str, db: DB, actor: Reader, page: Page = 1, pageSize: Size = 25):
    target(db, inquiry_id, actor)
    where = N.inquiry_id == inquiry_id
    total = db.scalar(select(func.count()).select_from(inquiry_notes).where(where))
    statement = select(N.id, N.content, N.created_at, U.name.label("author")).join(users, N.author_id == U.id)
    items = rows(db, statement.where(where).order_by(N.created_at.desc(), N.id)
                 .offset((page - 1) * pageSize).limit(pageSize))
    return envelope({"items": items, "total": total, "page": page, "pageSize": pageSize})


@router.post("/{inquiry_id}/notes", status_code=201)
def add_note(inquiry_id: str, body: Note, request: Request, db: DB, actor: Reader):
    allow(actor, MANAGER)
    active(target(db, inquiry_id, actor, locked=True))
    note_id = new_id()
    db.execute(insert(inquiry_notes).values(id=note_id, inquiry_id=inquiry_id, author_id=actor["id"],
                                            content=body.content))
    edit(db, inquiry_id)
    return saved(db, request, actor, "note_added", inquiry_id, note_id=note_id)


@router.patch("/{inquiry_id}/status")
def set_status(inquiry_id: str, body: StatusChange, request: Request, db: DB, actor: Reader):
    allow(actor, MANAGER)
    row = target(db, inquiry_id, actor, locked=True)
    active(row)
    if row["status"] == body.status:
        return envelope({"id": inquiry_id})
    edit(db, inquiry_id, status=body.status)
    return saved(db, request, actor, "status_changed", inquiry_id, previous=row["status"], status=body.status)


@router.put("/{inquiry_id}/assignment")
def assign(inquiry_id: str, body: Assignment, request: Request, db: DB, actor: Reader):
    allow(actor, MANAGER)
    row = target(db, inquiry_id, actor, locked=True)
    active(row)
    owner = body.assigned_to
    if row["assigned_to"] == owner:
        return envelope({"id": inquiry_id})
    if owner is not None and (
        not db.scalar(select(U.id).where(U.id == owner, U.active, U.deleted_at.is_(None)))
        or READER not in rights(db, owner)[1]
    ):
        raise Problem(422, "INELIGIBLE_ASSIGNEE")
    edit(db, inquiry_id, assigned_to=owner)
    return saved(db, request, actor, "assigned", inquiry_id, previous=row["assigned_to"], assignee=owner)


@router.put("/{inquiry_id}/read")
def mark_read(inquiry_id: str, body: ReadChange, request: Request, db: DB, actor: Reader):
    target(db, inquiry_id, actor, locked=True)
    if body.read:
        db.execute(insert(inquiry_reads).values(inquiry_id=inquiry_id, user_id=actor["id"],
                                                read_at=now()).on_conflict_do_nothing())
    else:
        db.execute(delete(inquiry_reads).where(R.inquiry_id == inquiry_id, R.user_id == actor["id"]))
    return saved(db, request, actor, "read" if body.read else "unread", inquiry_id)


@router.put("/{inquiry_id}/archive")
@router.delete("/{inquiry_id}/archive")
def archive(inquiry_id: str, request: Request, db: DB, actor: Reader):
    allow(actor, MANAGER)
    row = target(db, inquiry_id, actor, locked=True)
    active(row)
    archived = request.method == "PUT"
    if bool(row["archived_at"]) == archived:
        return envelope({"id": inquiry_id})
    edit(db, inquiry_id, archived_at=now() if archived else None, archived_by=actor["id"] if archived else None)
    return saved(db, request, actor, "archived" if archived else "unarchived", inquiry_id)


@router.delete("/{inquiry_id}")
def soft_delete(inquiry_id: str, request: Request, db: DB, actor: Reader):
    move_to_trash(db, request, actor, [inquiry_id])
    return envelope({"id": inquiry_id})


@router.post("/{inquiry_id}/restore")
def restore(inquiry_id: str, request: Request, db: DB, actor: Reader):
    require_trash(actor)
    if target(db, inquiry_id, actor, locked=True)["deleted_at"] is None:
        return envelope({"id": inquiry_id})
    edit(db, inquiry_id, deleted_at=None, deleted_by=None)
    return saved(db, request, actor, "restored", inquiry_id)


@router.delete("/{inquiry_id}/permanent")
def permanent_delete(inquiry_id: str, request: Request, db: DB, actor: Reader):
    require_trash(actor)
    allow(actor, PURGER)
    if target(db, inquiry_id, actor, locked=True)["deleted_at"] is None:
        raise Problem(409, "INQUIRY_NOT_IN_TRASH")
    db.execute(delete(inquiries).where(Q.id == inquiry_id))
    return saved(db, request, actor, "purged", inquiry_id)
