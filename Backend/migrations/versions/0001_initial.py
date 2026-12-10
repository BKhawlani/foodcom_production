"""Initial PostgreSQL schema and built-in role grants."""
from alembic import op
from sqlalchemy import insert
from sqlalchemy.dialects import postgresql
from sqlalchemy.schema import CreateIndex, CreateTable, DropTable

from migrations import schema_0001 as frozen


revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None

READ = (
    "ats.candidates.read", "ats.applications.read", "ats.jobs.read", "ats.resumes.view",
    "ats.ai.read", "ats.reports.read",
)
ATS = (*READ, "ats.candidates.update", "ats.applications.update", "ats.jobs.create", "ats.jobs.update",
       "ats.jobs.delete", "ats.resumes.download", "ats.ai.retry")
ADMIN = (
    "admin.users.read", "admin.users.create", "admin.users.update", "admin.users.disable",
    "admin.roles.manage", "admin.sessions.manage", "admin.audit.read", "admin.settings.manage",
)
DEFAULT_ROLES = {
    "super-admin": ("Super Admin", (*ATS, *ADMIN)),
    "hr-manager": ("HR Manager", ATS),
    "recruiter": ("Recruiter", (*READ, "ats.candidates.update", "ats.applications.update")),
    "interviewer": ("Interviewer", ("ats.jobs.read",)),
    "viewer": ("Viewer", READ),
}


def hit(statement):
    op.execute(str(statement.compile(dialect=postgresql.dialect(),
                                     compile_kwargs={"literal_binds": True})))


def upgrade():
    for table in frozen.metadata.sorted_tables:
        hit(CreateTable(table))
        for index in sorted(table.indexes, key=lambda entry: entry.name):
            hit(CreateIndex(index))
    for permission in sorted(set(ATS + ADMIN)):
        hit(insert(frozen.permissions).values(id=permission, description=permission.replace(".", " ")))
    for role_id, (name, grants) in DEFAULT_ROLES.items():
        hit(insert(frozen.roles).values(id=role_id, name=name, system=True))
        for permission in grants:
            hit(insert(frozen.role_permissions).values(role_id=role_id, permission_id=permission))
    op.execute("""
        CREATE FUNCTION protect_intake_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF ROW(NEW.submitted_identity, NEW.consent_at, NEW.privacy_notice_version, NEW.submitted_at,
                   NEW.candidate_id, NEW.resume_id)
               IS DISTINCT FROM
               ROW(OLD.submitted_identity, OLD.consent_at, OLD.privacy_notice_version, OLD.submitted_at,
                   OLD.candidate_id, OLD.resume_id) THEN
                RAISE EXCEPTION 'Submitted evidence is immutable';
            END IF;
            RETURN NEW;
        END
        $$
    """)
    op.execute("""
        CREATE TRIGGER protect_application_intake_evidence BEFORE UPDATE ON applications
        FOR EACH ROW EXECUTE FUNCTION protect_intake_evidence()
    """)


def downgrade():
    op.execute("DROP TRIGGER protect_application_intake_evidence ON applications")
    op.execute("DROP FUNCTION protect_intake_evidence()")
    for table in reversed(frozen.metadata.sorted_tables):
        hit(DropTable(table))
