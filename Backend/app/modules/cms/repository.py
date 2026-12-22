"""Small transactional CMS operations shared by future API handlers."""
from __future__ import annotations

from typing import Any

from sqlalchemy import Connection, func, update

from app.database_schema import cms_content

_UNCHANGED = object()


def advance_content_revision(
    connection: Connection,
    content_key: str,
    expected_lock_version: int,
    *,
    draft_revision_id: str | None | Any = _UNCHANGED,
    published_revision_id: str | None | Any = _UNCHANGED,
    updated_by: str | None | Any = _UNCHANGED,
) -> bool:
    """Atomically change revision pointers if the caller still holds the current version.

    Call inside the transaction that creates the immutable revision. The deferred composite
    foreign keys then validate the new pointers at commit, while a stale version returns False.
    """
    if expected_lock_version < 1:
        raise ValueError("expected_lock_version must be positive")

    values: dict[str, Any] = {"lock_version": cms_content.c.lock_version + 1, "updated_at": func.now()}
    changed_pointer = False
    if draft_revision_id is not _UNCHANGED:
        values["draft_revision_id"] = draft_revision_id
        changed_pointer = True
    if published_revision_id is not _UNCHANGED:
        values["published_revision_id"] = published_revision_id
        changed_pointer = True
    if updated_by is not _UNCHANGED:
        values["updated_by"] = updated_by
    if not changed_pointer:
        raise ValueError("at least one revision pointer must be supplied")

    result = connection.execute(
        update(cms_content)
        .where(
            cms_content.c.content_key == content_key,
            cms_content.c.lock_version == expected_lock_version,
        )
        .values(**values)
    )
    return result.rowcount == 1
