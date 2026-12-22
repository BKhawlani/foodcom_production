"""Seed and verify synthetic records in the disposable connected intake stack."""
import sys
import shutil
from hashlib import sha256
from pathlib import Path

from sqlalchemy import delete, select, text

from app.config import get_settings
from app.database import new_id, session_factory
from app.database_schema import (
    ai_jobs,
    applications,
    candidates,
    inquiries,
    role_permissions,
    roles,
    resumes,
    user_roles,
    users,
)
from app.modules.files.storage import verified_pdf
from app.modules.identity.access import hasher
from scripts.bootstrap_admin import bootstrap

ADMIN_EMAIL = "browser-admin@example.com"
EMPLOYEE_EMAIL = "browser-employee@example.com"
ADMIN_PASSWORD = "synthetic browser administrator"
EMPLOYEE_PASSWORD = "synthetic browser employee"


def require_isolated_test_mode():
    settings = get_settings()
    if settings.app_env != "test" or settings.careers_mode != "synthetic" or settings.contact_mode != "synthetic":
        raise SystemExit("Fixture operations require APP_ENV=test and synthetic Careers/Contact modes.")
    with session_factory()() as db:
        if db.execute(text("SELECT current_database()")).scalar_one() != "intake_e2e":
            raise SystemExit("Fixture operations require the isolated intake_e2e database.")


def reset():
    require_isolated_test_mode()
    settings = get_settings()
    private = Path(settings.storage_root)
    if private.is_symlink() or private.resolve(strict=True) != Path("/data/private"):
        raise SystemExit("Refusing to reset files outside isolated private storage.")
    with session_factory()() as db:
        fixture_roles = db.scalars(select(roles.c.id).where(roles.c.name == "Browser Inquiry Operator")).all()
        if fixture_roles:
            db.execute(delete(user_roles).where(user_roles.c.role_id.in_(fixture_roles)))
            db.execute(delete(role_permissions).where(role_permissions.c.role_id.in_(fixture_roles)))
            db.execute(delete(roles).where(roles.c.id.in_(fixture_roles)))
        names = db.execute(text(
            "SELECT tablename FROM pg_tables WHERE schemaname='public' "
            "AND tablename NOT IN ('alembic_version', 'roles', 'permissions', 'role_permissions')"
        )).scalars().all()
        quote = db.get_bind().dialect.identifier_preparer.quote
        if names:
            db.execute(text("TRUNCATE TABLE " + ", ".join(quote(name) for name in names) + " RESTART IDENTITY CASCADE"))
        db.commit()
    for child in private.iterdir():
        if child.is_symlink():
            child.unlink()
        elif child.is_dir():
            if child.resolve(strict=True).parent != private.resolve(strict=True):
                raise SystemExit("Refusing to remove a file outside isolated private storage.")
            shutil.rmtree(child)
        elif child.is_file():
            if child.resolve(strict=True).parent != private.resolve(strict=True):
                raise SystemExit("Refusing to remove a file outside isolated private storage.")
            child.unlink()


def seed():
    reset()
    require_isolated_test_mode()
    with session_factory()() as db:
        bootstrap(db, ADMIN_EMAIL, ADMIN_PASSWORD, "Browser Admin")
        role_id, employee_id = new_id(), new_id()
        db.execute(roles.insert().values(id=role_id, name="Browser Inquiry Operator"))
        db.execute(
            role_permissions.insert(),
            [
                {"role_id": role_id, "permission_id": permission}
                for permission in ("inquiries.read", "inquiries.manage", "admin.users.read")
            ],
        )
        db.execute(
            users.insert().values(
                id=employee_id,
                name="Browser Employee",
                email=EMPLOYEE_EMAIL,
                password_hash=hasher.hash(EMPLOYEE_PASSWORD),
            )
        )
        db.execute(user_roles.insert().values(user_id=employee_id, role_id=role_id))
        db.commit()
    print("synthetic_admin_and_inquiry_operator_seeded")


def verify(scope="all"):
    require_isolated_test_mode()
    with session_factory()() as db:
        if scope in {"all", "contact"}:
            inquiry = db.execute(
                select(inquiries).where(inquiries.c.email == "browser@example.com")
            ).mappings().one()
            employee_id = db.scalar(select(users.c.id).where(users.c.email == EMPLOYEE_EMAIL))
            if inquiry["status"] != "in_progress" or inquiry["assigned_to"] != employee_id:
                raise SystemExit("The synthetic inquiry was not persisted with the expected status and assignment.")
            print("verified inquiry=1 unread-count-was-asserted-by-Playwright")

        if scope in {"all", "careers"}:
            candidate = db.execute(
                select(candidates).where(candidates.c.email == "phone-browser@example.test")
            ).mappings().one()
            application = db.execute(
                select(applications).where(applications.c.candidate_id == candidate["id"])
            ).mappings().one()
            resume = db.execute(select(resumes).where(resumes.c.id == application["resume_id"])).mappings().one()
            jobs = db.execute(select(ai_jobs).where(ai_jobs.c.resume_id == resume["id"])).mappings().all()
            if application["status"] != "NEW" or len(jobs) != 1 or jobs[0]["status"] != "pending":
                raise SystemExit("The synthetic Careers application or AI queue row was not persisted as expected.")
            pdf = verified_pdf(resume)
            if sha256(pdf).hexdigest() != resume["sha256"]:
                raise SystemExit("The privately stored PDF failed checksum verification.")
            print(
                f"verified application=1 ai_queue_pending=1 private_pdf_bytes={len(pdf)} "
                f"private_pdf_sha256={resume['sha256']}"
            )


if __name__ == "__main__":
    if len(sys.argv) < 2 or sys.argv[1] not in {"seed", "reset", "verify"}:
        raise SystemExit("Usage: connected_intake_fixture.py seed|reset|verify [all|careers|contact]")
    if sys.argv[1] == "seed":
        seed()
    elif sys.argv[1] == "reset":
        reset()
    else:
        scope = sys.argv[2] if len(sys.argv) == 3 else "all"
        if scope not in {"all", "careers", "contact"}:
            raise SystemExit("Verification scope must be all, careers, or contact.")
        verify(scope)
