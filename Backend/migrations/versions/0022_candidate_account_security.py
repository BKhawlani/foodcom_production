"""Grant candidate account security actions to Super Admin."""

from alembic import op

revision = "0022_candidate_account_security"
down_revision = "0021_candidate_accounts_read"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        INSERT INTO permissions (id, description) VALUES
          ('candidate_accounts.status.manage', 'Suspend and reactivate candidate accounts'),
          ('candidate_accounts.sessions.revoke', 'Revoke candidate account sessions'),
          ('candidate_accounts.recovery.initiate', 'Initiate candidate password recovery')
    """)
    op.execute("""
        INSERT INTO role_permissions (role_id, permission_id) VALUES
          ('super-admin', 'candidate_accounts.status.manage'),
          ('super-admin', 'candidate_accounts.sessions.revoke'),
          ('super-admin', 'candidate_accounts.recovery.initiate')
    """)


def downgrade():
    permissions = """('candidate_accounts.status.manage', 'candidate_accounts.sessions.revoke',
                       'candidate_accounts.recovery.initiate')"""
    op.execute(f"DELETE FROM role_permissions WHERE permission_id IN {permissions}")
    op.execute(f"DELETE FROM permissions WHERE id IN {permissions}")
