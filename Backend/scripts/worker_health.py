from sqlalchemy import text

from app.database import session_factory

with session_factory()() as db:
    db.execute(text("SELECT 1"))
