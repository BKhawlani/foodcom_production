"""Durable Cloudflare cache purge outbox for publications and rollbacks."""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0014_cms_cache_purge_jobs"
down_revision = "0013_cms_release_operations"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "cms_cache_purge_jobs",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("operation_id", sa.String(128), nullable=False),
        sa.Column("operation_type", sa.String(24), nullable=False),
        sa.Column("urls", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True)),
        sa.Column("lease_until", sa.DateTime(timezone=True)),
        sa.Column("error_code", sa.String(64)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("operation_type IN ('publication','rollback')", name="cms_cache_purge_operation_type"),
        sa.CheckConstraint("status IN ('queued','purging','completed','failed','disabled')", name="cms_cache_purge_status"),
        sa.UniqueConstraint("operation_type", "operation_id", name="uq_cms_cache_purge_operation"),
    )
    op.create_index("ix_cms_cache_purge_queue", "cms_cache_purge_jobs",
                    ["next_attempt_at", "created_at"], unique=False,
                    postgresql_where=sa.text("status IN ('queued','purging')"))


def downgrade():
    op.drop_index("ix_cms_cache_purge_queue", table_name="cms_cache_purge_jobs")
    op.drop_table("cms_cache_purge_jobs")
