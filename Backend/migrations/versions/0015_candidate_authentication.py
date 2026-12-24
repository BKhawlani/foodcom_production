"""Candidate authentication foundation; existing ATS records are not changed."""
import sqlalchemy as sa
from alembic import op

revision = "0015_candidate_authentication"
down_revision = "0014_cms_cache_purge_jobs"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "candidate_accounts",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("email", sa.String(254), nullable=False),
        sa.Column("password_hash", sa.String(512), nullable=False),
        sa.Column("email_verified_at", sa.DateTime(timezone=True)),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("security_version", sa.BigInteger(), nullable=False, server_default="0"),
        sa.Column("candidate_id", sa.String(128), sa.ForeignKey("candidates.id", ondelete="SET NULL")),
        sa.Column("preferred_locale", sa.String(2), nullable=False, server_default="en"),
        sa.Column("last_login_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("email", name="uq_candidate_account_email"),
        sa.UniqueConstraint("candidate_id", name="uq_candidate_accounts_candidate"),
        sa.CheckConstraint("email = lower(email) AND email = btrim(email)", name="candidate_account_normalized_email"),
        sa.CheckConstraint("security_version >= 0", name="candidate_account_security_version"),
        sa.CheckConstraint("preferred_locale IN ('ar','en','tr','id')", name="candidate_account_locale"),
    )
    op.create_table(
        "candidate_sessions",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("account_id", sa.String(128), sa.ForeignKey("candidate_accounts.id", ondelete="CASCADE"), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False),
        sa.Column("security_version", sa.BigInteger(), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("token_hash", name="uq_candidate_session_token_hash"),
        sa.CheckConstraint("expires_at > created_at", name="candidate_session_expiry"),
        sa.CheckConstraint("security_version >= 0", name="candidate_session_security_version"),
    )
    op.create_index("ix_candidate_sessions_account", "candidate_sessions", ["account_id", "expires_at"])
    op.create_table(
        "candidate_email_tokens",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("account_id", sa.String(128), sa.ForeignKey("candidate_accounts.id", ondelete="CASCADE"), nullable=False),
        sa.Column("purpose", sa.String(24), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("consumed_at", sa.DateTime(timezone=True)),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("token_hash", name="uq_candidate_email_token_hash"),
        sa.CheckConstraint("purpose IN ('verification','password_recovery')", name="candidate_email_token_purpose"),
        sa.CheckConstraint("attempts >= 0 AND attempts <= 100", name="candidate_email_token_attempts"),
        sa.CheckConstraint("expires_at > created_at", name="candidate_email_token_expiry"),
    )
    op.create_index("ix_candidate_email_tokens_account", "candidate_email_tokens",
                    ["account_id", "purpose", "created_at"])


def downgrade():
    op.drop_index("ix_candidate_email_tokens_account", table_name="candidate_email_tokens")
    op.drop_table("candidate_email_tokens")
    op.drop_index("ix_candidate_sessions_account", table_name="candidate_sessions")
    op.drop_table("candidate_sessions")
    op.drop_table("candidate_accounts")
