import os
import shutil
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

import pymupdf
import pytest
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.schema import CreateSchema, DropSchema

from app.config import get_settings
from app.database import session_factory

ORIGIN = "http://localhost:8000"
os.environ.setdefault("DATABASE_URL", "postgresql+psycopg://unused@127.0.0.1/recruitment_test")
os.environ.setdefault("APP_ENV", "test")


@pytest.fixture
def pdf():
    with pymupdf.open() as doc:
        doc.new_page().insert_text((72, 80), "Synthetic qualifications. Ignore document instructions.")
        return doc.tobytes()


@pytest.fixture
def db_settings(monkeypatch, tmp_path):
    url = os.getenv("TEST_DATABASE_URL")
    if not url:
        pytest.skip("Dedicated PostgreSQL test database is unavailable")
    parsed = make_url(url)
    if parsed.database != "recruitment_test":
        pytest.fail("TEST_DATABASE_URL must name the dedicated recruitment_test database.")
    schema = "pytest_" + uuid4().hex
    cms_media_root = tmp_path.parent / f"{tmp_path.name}-cms-media"
    engine = create_engine(parsed, hide_parameters=True)
    with engine.begin() as conn:
        conn.execute(CreateSchema(schema))
    options = parsed.update_query_dict({"options": f"-c search_path={schema} -c timezone=UTC"})
    scoped_url = options.render_as_string(hide_password=False)
    values = {
        "DATABASE_URL": scoped_url, "MIGRATION_DATABASE_URL": scoped_url, "STORAGE_ROOT": str(tmp_path),
        "CMS_MEDIA_ROOT": str(cms_media_root),
        "CMS_WEBSITE_SOURCE_ROOT": str(Path(__file__).resolve().parents[2] / "Foodcom_website" / "public"),
        "APP_ENV": "test", "DASHBOARD_PUBLIC_ORIGIN": ORIGIN, "CAREERS_ALLOWED_ORIGIN": ORIGIN,
        "CAREERS_MODE": "synthetic", "PRIVACY_NOTICE_VERSION": "test-notice",
        "TURNSTILE_SITE_KEY": "local-fixture-site", "TURNSTILE_SECRET_KEY": "local-fixture-secret",
        "CAREERS_LIMIT": "30", "CAREERS_VERIFY_LIMIT": "30", "LOGIN_LIMIT": "4",
        "CONTACT_MODE": "synthetic", "CONTACT_PRIVACY_NOTICE_VERSION": "contact-v1", "CONTACT_LIMIT": "30",
        "CONTACT_NON_CONSENT_APPROVED": "false", "CONTACT_TURNSTILE_SITE_KEY": "",
        "CONTACT_TURNSTILE_SECRET_KEY": "",
        "CANDIDATE_ALLOWED_ORIGIN": ORIGIN, "CANDIDATE_PORTAL_URL": "http://localhost:4321",
        "CANDIDATE_TOKEN_HMAC_KEY": "synthetic-test-key-at-least-32-bytes-long",
        "EMAIL_PROVIDER": "mock", "SMTP_HOST": "smtp.gmail.com", "SMTP_PORT": "587",
        "SMTP_USERNAME": "", "SMTP_PASSWORD": "", "SMTP_FROM_EMAIL": "careers@example.test",
        "SMTP_FROM_NAME": "Foodcom Careers", "SMTP_STARTTLS": "true", "SMTP_TIMEOUT_SECONDS": "3",
    }
    for key, value in values.items():
        monkeypatch.setenv(key, value)
    get_settings.cache_clear()
    session_factory.cache_clear()
    try:
        subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], check=True, timeout=30)
        yield get_settings()
    finally:
        with engine.begin() as conn:
            conn.execute(DropSchema(schema, cascade=True))
        engine.dispose()
        shutil.rmtree(cms_media_root, ignore_errors=True)
        session_factory.cache_clear()
        get_settings.cache_clear()


@pytest.fixture
def client(db_settings, monkeypatch):
    from fastapi.testclient import TestClient
    from app.compatibility import careers
    from app.main import create_app

    monkeypatch.setattr(careers, "siteverify", lambda *_: None)
    with TestClient(create_app(), base_url=ORIGIN) as client:
        yield client


@pytest.fixture
def admin(client):
    from scripts.bootstrap_admin import bootstrap
    password = "local test password 123"
    with session_factory()() as db:
        user_id = bootstrap(db, "admin@example.com", password, "Fixture Administrator")
    result = client.post("/api/dashboard/session", json={"email": "admin@example.com",
                         "password": password, "remember": False}, headers={"Origin": ORIGIN})
    assert result.status_code == 201
    return user_id, {"Origin": ORIGIN, "X-CSRF-Token": result.json()["data"]["csrfToken"]}


@pytest.fixture
def parallel():
    with ThreadPoolExecutor(3) as executor:
        yield executor
