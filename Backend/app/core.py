from hashlib import sha256
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy import Select, select, text
from sqlalchemy.orm import Session

from app.database import db_session, new_id
from app.database_schema import audit_logs

DB = Annotated[Session, Depends(db_session)]
ID_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$"


class Problem(Exception):
    def __init__(self, status: int, code: str, headers: dict | None = None, details: dict | None = None):
        self.status, self.code, self.headers, self.details = status, code, headers, details


def envelope(data):
    return {"schemaVersion": 1, "data": data}


def digest(value: str) -> str:
    return sha256(value.encode()).hexdigest()


def rows(db, statement: Select):
    return [dict(row) for row in db.execute(statement).mappings()]


def one(db, statement: Select):
    row = db.execute(statement).mappings().first()
    return dict(row) if row else None


def record(db, table, entity_id, *, lock=False):
    stmt = select(table).where(table.c.id == entity_id)
    return one(db, stmt.with_for_update() if lock else stmt)


def require_record(db, table, entity_id, *, lock=False):
    result = record(db, table, entity_id, lock=lock)
    if result is None:
        raise Problem(404, "NOT_FOUND")
    return result


def advisory(db, key: str, *, shared=False):
    statement = ("SELECT pg_advisory_xact_lock_shared(hashtextextended(:key, 0))" if shared
                 else "SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))")
    db.execute(text(statement), {"key": key})


def audit(db, request: Request, action: str, entity: str, entity_id=None, actor=None, **details):
    db.execute(audit_logs.insert().values(
        id=new_id(), request_id=request.state.request_id, actor_id=actor,
        action=action, entity_type=entity, entity_id=entity_id, details=details,
    ))


def origin_guard(request, expected):
    allowed = expected if isinstance(expected, (set, frozenset, tuple, list)) else (expected,)
    if request.headers.get("origin") not in allowed or request.headers.get("sec-fetch-site") == "cross-site":
        raise Problem(403, "FORBIDDEN")


def filter_text(columns, query):
    from sqlalchemy import or_
    return or_(*(column.icontains(query, autoescape=True) for column in columns))
