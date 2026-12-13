"""Run the real website, FastAPI, PostgreSQL and Admin in an isolated test schema."""
import os
import shutil
import socket
import subprocess
from contextlib import ExitStack, contextmanager
from pathlib import Path
from threading import Thread
from time import monotonic, sleep
from urllib.error import URLError
from urllib.request import urlopen

import pytest
from pydantic import SecretStr
from sqlalchemy import select
from uvicorn import Config, Server

from app.database import new_id, session_factory
from app.database_schema import applications, candidates, inquiries, role_permissions, roles, user_roles, users
from app.modules.identity.access import hasher
from scripts.bootstrap_admin import bootstrap


@contextmanager
def frontend(node, project, entry, env, health_path):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    with subprocess.Popen([node, entry], cwd=project, env={**env, "PORT": str(port), "NODE_ENV": "test"}) as app:
        try:
            deadline = monotonic() + 12
            while app.poll() is None and monotonic() < deadline:
                try:
                    with urlopen(origin + health_path, timeout=1) as response:
                        if response.status == 200:
                            break
                except (URLError, TimeoutError):
                    sleep(.1)
            else:
                pytest.fail(f"{project.name} failed to start. Build both frontends before running the browser suite.")
            yield origin
        finally:
            if app.poll() is None:
                app.terminate()
            app.wait(timeout=5)


@pytest.mark.skipif(os.getenv("FOODCOM_RUN_BROWSER_TESTS") != "1", reason="Opt-in connected browser suite")
def test_contact_browser(db_settings, monkeypatch, pdf, tmp_path):
    from app.main import create_app

    # Official Cloudflare test credentials still exercise the widget and Siteverify over HTTPS.
    monkeypatch.setattr(db_settings, "contact_turnstile_site_key", "1x00000000000000000000AA")
    monkeypatch.setattr(db_settings, "contact_turnstile_secret_key", SecretStr("1x0000000000000000000000000000000AA"))
    monkeypatch.setattr(db_settings, "turnstile_site_key", db_settings.contact_turnstile_site_key)
    monkeypatch.setattr(db_settings, "turnstile_secret_key", db_settings.contact_turnstile_secret_key)
    # Careers uses the production POSIX file store. Native Windows can still run the Contact flow.
    resume = None
    if hasattr(os, "fstatvfs") and hasattr(os, "O_DIRECTORY"):
        resume = tmp_path / "synthetic-browser-resume.pdf"
        resume.write_bytes(pdf)
    with session_factory()() as db:
        bootstrap(db, "browser-admin@example.com", "synthetic browser administrator", "Browser Admin")
        role_id, employee_id = new_id(), new_id()
        db.execute(roles.insert().values(id=role_id, name="Browser Inquiry Operator"))
        db.execute(role_permissions.insert(), [{"role_id": role_id, "permission_id": permission}
                   for permission in ("inquiries.read", "inquiries.manage", "admin.users.read")])
        db.execute(users.insert().values(id=employee_id, name="Browser Employee", email="browser-employee@example.com",
                                         password_hash=hasher.hash("synthetic browser employee")))
        db.execute(user_roles.insert().values(user_id=employee_id, role_id=role_id))
        db.commit()
    node = shutil.which("node")
    assert node, "Node.js is required for the connected browser suite"
    website = Path(__file__).resolve().parents[2] / "Foodcom_website"
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        origin = f"http://127.0.0.1:{listener.getsockname()[1]}"
        monkeypatch.setattr(db_settings, "careers_allowed_origin", origin)
        monkeypatch.setattr(db_settings, "dashboard_public_origin", origin)
        server = Server(Config(create_app(), log_level="warning", access_log=False))
        thread = Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        try:
            deadline = monotonic() + 10
            while not server.started and thread.is_alive() and monotonic() < deadline:
                sleep(.05)
            assert server.started, "The isolated FastAPI service failed to start"
            env = {**os.environ, "BACKEND_ORIGIN": origin}
            with ExitStack() as processes:
                public = processes.enter_context(frontend(node, website, "server/index.mjs", env, "/en/contact/"))
                admin = processes.enter_context(frontend(
                    node, website.parent / "ATS_system", "dist-server/index.js", env, "/login"))
                subprocess.run(
                    [node, "node_modules/@playwright/test/cli.js", "test", "--config", "playwright.contact.config.ts"],
                    cwd=website, env={**env, "FOODCOM_CONTACT_WEB_ORIGIN": public,
                                      "FOODCOM_CONTACT_ADMIN_ORIGIN": admin,
                                      **({"FOODCOM_CAREERS_TEST_PDF": str(resume)} if resume else {})},
                    timeout=220, check=True,
                )
        finally:
            server.should_exit = True
            thread.join(timeout=10)
            assert not thread.is_alive(), "The isolated FastAPI service failed to stop"
    with session_factory()() as db:
        inquiry = db.execute(select(inquiries).where(inquiries.c.email == "browser@example.com")).mappings().one()
        assert inquiry["status"] == "in_progress" and inquiry["assigned_to"] == employee_id
        assert inquiry["consent_at"] is None and inquiry["privacy_notice_version"] is None
        assert inquiry["message"] == "Please send information on event catering."
        assert inquiry["phone"] == "+966501234567"
        if resume:
            candidate = db.execute(
                select(candidates).where(candidates.c.email == "phone-browser@example.test")
            ).mappings().one()
            application = db.execute(
                select(applications.c.submitted_identity).where(applications.c.candidate_id == candidate["id"])
            ).scalar_one()
            assert candidate["phone"] == application["phone"] == "+442079460018"
