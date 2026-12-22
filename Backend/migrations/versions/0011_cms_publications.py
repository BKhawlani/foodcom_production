"""Durable CMS website publication jobs."""
import sqlalchemy as sa
from alembic import op

revision = "0011_cms_publications"
down_revision = "0010_cms_previews"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "cms_publication_jobs",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("revision_id", sa.String(128), sa.ForeignKey("cms_revisions.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("requested_by", sa.String(128), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("fingerprint", sa.String(128), nullable=False),
        sa.Column("release_id", sa.String(128), unique=True),
        sa.Column("error_code", sa.String(64)),
        sa.Column("attempts", sa.Integer, nullable=False, server_default="0"),
        sa.Column("lease_until", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.Column("activated_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("status IN ('queued','exporting','building','validating','activating','published','failed')",
                           name="cms_publication_status"),
    )
    op.create_index("ix_cms_publication_queue", "cms_publication_jobs", ["created_at", "id"],
                    postgresql_where=sa.text("status = 'queued'"))
    op.create_index("uq_cms_publication_single_active", "cms_publication_jobs", [sa.text("(1)")], unique=True,
                    postgresql_where=sa.text("status IN ('queued','exporting','building','validating','activating')"))


def downgrade():
    op.drop_table("cms_publication_jobs")
