from datetime import UTC, datetime
from functools import lru_cache
from uuid import uuid4

from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session, sessionmaker

from app.config import get_settings


def now():
    return datetime.now(UTC)


def new_id():
    return str(uuid4())


@lru_cache
def session_factory() -> sessionmaker[Session]:
    settings = get_settings()
    url = make_url(settings.database_url.get_secret_value())
    if "options" not in url.query:
        url = url.update_query_dict({"options": "-c timezone=UTC"})
    engine = create_engine(
        url, pool_pre_ping=True, pool_size=5,
        max_overflow=2, pool_timeout=5, hide_parameters=True,
        connect_args={"connect_timeout": 5},
    )
    return sessionmaker(engine, expire_on_commit=False)


def db_session():
    with session_factory()() as db:
        yield db
