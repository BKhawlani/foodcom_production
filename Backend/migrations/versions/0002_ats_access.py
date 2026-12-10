"""Add ATS user management and module-level access revocations."""
from alembic import op
import sqlalchemy as sa

revision = "0002_ats_access"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "module_access_revocations",
        sa.Column("user_id", sa.String(128), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("module", sa.String(64), primary_key=True),
    )
    op.execute("""
        INSERT INTO permissions (id, description)
        VALUES ('ats.users.manage', 'Manage ATS users and recruitment access')
    """)
    op.execute("""
        INSERT INTO role_permissions (role_id, permission_id)
        VALUES ('super-admin', 'ats.users.manage'), ('hr-manager', 'ats.users.manage')
    """)


def downgrade():
    op.execute("DELETE FROM role_permissions WHERE permission_id = 'ats.users.manage'")
    op.execute("DELETE FROM permissions WHERE id = 'ats.users.manage'")
    op.drop_table("module_access_revocations")
