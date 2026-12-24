"""Add narrowly authorized permanent candidate deletion."""

from alembic import op
import sqlalchemy as sa

revision = "0019_candidate_deletion"
down_revision = "0018_recruitment_submissions"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    bind.execute(sa.text(
        "INSERT INTO permissions (id, description) VALUES "
        "('ats.candidates.delete', 'permanently delete candidate records') ON CONFLICT (id) DO NOTHING"
    ))
    bind.execute(sa.text(
        "INSERT INTO role_permissions (role_id, permission_id) "
        "SELECT id, 'ats.candidates.delete' FROM roles WHERE id = 'super-admin' "
        "ON CONFLICT (role_id, permission_id) DO NOTHING"
    ))
    op.execute("""
        CREATE OR REPLACE FUNCTION reject_application_response_mutation() RETURNS trigger AS $$
        BEGIN
          IF TG_OP = 'DELETE' AND current_setting('app.candidate_deletion', true) = 'on' THEN
            RETURN OLD;
          END IF;
          RAISE EXCEPTION 'submitted application responses are immutable' USING ERRCODE = '55000';
        END;
        $$ LANGUAGE plpgsql
    """)


def downgrade():
    op.execute("""
        CREATE OR REPLACE FUNCTION reject_application_response_mutation() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'submitted application responses are immutable' USING ERRCODE = '55000'; END;
        $$ LANGUAGE plpgsql
    """)
    bind = op.get_bind()
    bind.execute(sa.text("DELETE FROM role_permissions WHERE permission_id = 'ats.candidates.delete'"))
    bind.execute(sa.text("DELETE FROM permissions WHERE id = 'ats.candidates.delete'"))
