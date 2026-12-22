"""Durable isolated CMS website previews."""
import sqlalchemy as sa
from alembic import op

revision = "0010_cms_previews"
down_revision = "0009_cms_media_assets"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "cms_preview_jobs",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("revision_id", sa.String(128), sa.ForeignKey("cms_revisions.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("requested_by", sa.String(128), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("fingerprint", sa.String(128), nullable=False),
        sa.Column("output_key", sa.String(80), unique=True),
        sa.Column("error_code", sa.String(64)),
        sa.Column("attempts", sa.Integer, nullable=False, server_default="0"),
        sa.Column("lease_until", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.Column("expires_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("status IN ('queued','exporting','building','validating','ready','failed','expired')",
                           name="cms_preview_status"),
    )
    op.create_index("ix_cms_preview_queue", "cms_preview_jobs", ["created_at", "id"],
                    postgresql_where=sa.text("status = 'queued'"))
    op.create_index("uq_cms_preview_active_fingerprint", "cms_preview_jobs", ["fingerprint"], unique=True,
                    postgresql_where=sa.text("status IN ('queued','exporting','building','validating')"))
    op.execute(sa.text("INSERT INTO permissions (id, description) VALUES ('cms.preview.create', 'Create CMS website previews')"))
    op.execute(sa.text("INSERT INTO role_permissions (role_id, permission_id) VALUES ('super-admin', 'cms.preview.create')"))


def downgrade():
    op.execute(sa.text("DELETE FROM role_permissions WHERE permission_id='cms.preview.create'"))
    op.execute(sa.text("DELETE FROM permissions WHERE id='cms.preview.create'"))
    op.drop_table("cms_preview_jobs")
