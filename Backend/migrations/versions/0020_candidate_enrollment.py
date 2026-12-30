"""Bind pending candidate credentials to email verification and the initiating browser."""

from alembic import op
import sqlalchemy as sa

revision = "0020_candidate_enrollment"
down_revision = "0019_candidate_deletion"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "candidate_enrollments",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("account_id", sa.String(128), sa.ForeignKey("candidate_accounts.id", ondelete="CASCADE"),
                  nullable=False),
        sa.Column("password_hash", sa.String(512), nullable=False),
        sa.Column("locale", sa.String(2), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_candidate_enrollments_account", "candidate_enrollments", ["account_id"])
    op.add_column("candidate_email_tokens", sa.Column("enrollment_id", sa.String(64)))
    op.create_foreign_key(
        "fk_candidate_email_tokens_enrollment", "candidate_email_tokens", "candidate_enrollments",
        ["enrollment_id"], ["id"], ondelete="SET NULL",
    )
    op.create_index("ix_candidate_email_tokens_enrollment", "candidate_email_tokens", ["enrollment_id"])
    op.execute("UPDATE candidate_accounts SET password_hash = '!' WHERE email_verified_at IS NULL")
    op.execute("""
        UPDATE candidate_email_tokens SET revoked_at = now()
        WHERE purpose = 'verification' AND consumed_at IS NULL AND revoked_at IS NULL
    """)


def downgrade():
    op.execute("""
        UPDATE candidate_email_tokens SET revoked_at = now()
        WHERE purpose = 'verification' AND consumed_at IS NULL AND revoked_at IS NULL
    """)
    op.drop_index("ix_candidate_email_tokens_enrollment", table_name="candidate_email_tokens")
    op.drop_constraint("fk_candidate_email_tokens_enrollment", "candidate_email_tokens", type_="foreignkey")
    op.drop_column("candidate_email_tokens", "enrollment_id")
    op.drop_table("candidate_enrollments")
