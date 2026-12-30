"""Grant access to read-only candidate account management."""

from alembic import op

revision = "0021_candidate_accounts_read"
down_revision = "0020_candidate_enrollment"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        INSERT INTO permissions (id, description)
        VALUES ('candidate_accounts.read', 'View candidate login accounts')
    """)
    op.execute("""
        INSERT INTO role_permissions (role_id, permission_id)
        VALUES ('super-admin', 'candidate_accounts.read')
    """)


def downgrade():
    op.execute("DELETE FROM role_permissions WHERE permission_id = 'candidate_accounts.read'")
    op.execute("DELETE FROM permissions WHERE id = 'candidate_accounts.read'")
