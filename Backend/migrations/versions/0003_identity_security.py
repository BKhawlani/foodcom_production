"""Bind credentials to authorization state and separate role reads from writes."""
from alembic import op
import sqlalchemy as sa

revision = "0003_identity_security"
down_revision = "0002_ats_access"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("users", sa.Column("security_version", sa.BigInteger(), server_default="0", nullable=False))
    op.add_column("sessions", sa.Column("security_version", sa.BigInteger(), server_default="0", nullable=False))
    op.add_column("password_reset_tokens", sa.Column("security_version", sa.BigInteger()))
    op.add_column("password_reset_tokens", sa.Column("issuer_security_version", sa.BigInteger()))
    op.add_column("password_reset_tokens", sa.Column("issuer_id", sa.String(128)))
    op.create_foreign_key("fk_password_reset_issuer", "password_reset_tokens", "users", ["issuer_id"], ["id"])
    op.create_index("ix_password_reset_user", "password_reset_tokens", ["user_id"])
    op.create_index("ix_user_roles_role", "user_roles", ["role_id"])
    # Existing credentials cannot establish what authority was in effect at issue time.
    op.execute("UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL AND expires_at > now()")
    op.execute("UPDATE password_reset_tokens SET revoked_at = now() WHERE revoked_at IS NULL AND used_at IS NULL")
    op.execute("INSERT INTO permissions (id, description) VALUES ('admin.roles.read', 'Read administrative roles')")
    op.execute("INSERT INTO role_permissions (role_id, permission_id) VALUES ('super-admin', 'admin.roles.read')")


def downgrade():
    # Keep credentials unusable when returning to a version that cannot verify their binding.
    op.execute("UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL AND expires_at > now()")
    op.execute("UPDATE password_reset_tokens SET revoked_at = now() WHERE revoked_at IS NULL AND used_at IS NULL")
    op.execute("DELETE FROM role_permissions WHERE permission_id = 'admin.roles.read'")
    op.execute("DELETE FROM permissions WHERE id = 'admin.roles.read'")
    op.drop_index("ix_user_roles_role", table_name="user_roles")
    op.drop_index("ix_password_reset_user", table_name="password_reset_tokens")
    op.drop_constraint("fk_password_reset_issuer", "password_reset_tokens", type_="foreignkey")
    op.drop_column("password_reset_tokens", "issuer_id")
    op.drop_column("password_reset_tokens", "issuer_security_version")
    op.drop_column("password_reset_tokens", "security_version")
    op.drop_column("sessions", "security_version")
    op.drop_column("users", "security_version")
