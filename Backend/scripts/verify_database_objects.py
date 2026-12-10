from sqlalchemy import select

from app.core import Problem
from app.database import session_factory
from app.database_schema import resumes
from app.modules.files.storage import verified_pdf

checked, failed = 0, 0
with session_factory()() as db:
    for row in db.execute(select(resumes).where(resumes.c.storage_state == "ready")).mappings().yield_per(50):
        checked += 1
        try:
            verified_pdf(row)
        except Problem:
            failed += 1
print({"referencesChecked": checked, "invalidObjects": failed})
raise SystemExit(1 if failed else 0)
