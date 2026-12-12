"""Add upload permits and durable AI resource accounting."""
import sqlalchemy as sa
from alembic import op

revision = "0004_resource_protection"
down_revision = "0003_identity_security"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table("careers_permits", sa.Column("id", sa.String(128), primary_key=True),
                    sa.Column("submission_id", sa.String(36), nullable=False),
                    sa.Column("body_hash", sa.String(64), nullable=False),
                    sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
                    sa.Column("used_at", sa.DateTime(timezone=True)))
    op.create_table("ai_provider_days", sa.Column("provider", sa.String(128), primary_key=True),
                    sa.Column("day", sa.Date(), primary_key=True), sa.Column("requests", sa.Integer(), nullable=False))
    op.create_table("ai_provider_cooldowns", sa.Column("provider", sa.String(128), primary_key=True),
                    sa.Column("until", sa.DateTime(timezone=True), nullable=False))
    op.add_column("resumes", sa.Column("ai_waiting_at", sa.DateTime(timezone=True)))
    op.add_column("resumes", sa.Column("ai_requests", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("ai_jobs", sa.Column("deferred_attempts", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("ai_jobs", sa.Column("gemini_503s", sa.Integer(), nullable=False, server_default="0"))
    op.create_index("ix_careers_permit_expiry", "careers_permits", ["expires_at"])
    op.create_index("ix_rate_bucket_window", "rate_buckets", ["window_at"])
    op.create_index("ix_ai_waiting", "resumes", ["ai_waiting_at", "id"],
                    postgresql_where=sa.text("ai_waiting_at IS NOT NULL"))


def downgrade():
    # Keep accepted resumes eligible even when rolling back to the former queue implementation.
    op.execute("""
        INSERT INTO ai_jobs (id, resume_id, status, next_retry_at)
        SELECT gen_random_uuid()::text, id, 'pending', now() FROM resumes
        WHERE ai_waiting_at IS NOT NULL
        ON CONFLICT DO NOTHING
    """)
    op.drop_index("ix_ai_waiting", table_name="resumes")
    op.drop_index("ix_rate_bucket_window", table_name="rate_buckets")
    op.drop_index("ix_careers_permit_expiry", table_name="careers_permits")
    op.drop_column("ai_jobs", "gemini_503s")
    op.drop_column("ai_jobs", "deferred_attempts")
    op.drop_column("resumes", "ai_requests")
    op.drop_column("resumes", "ai_waiting_at")
    op.drop_table("ai_provider_cooldowns")
    op.drop_table("ai_provider_days")
    op.drop_table("careers_permits")
