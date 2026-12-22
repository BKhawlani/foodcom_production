"""Add durable release rollback and retained-release availability."""
import sqlalchemy as sa
from alembic import op

revision = "0013_cms_release_operations"
down_revision = "0012_cms_revision_deletion"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("cms_publication_jobs", sa.Column("release_available", sa.Boolean(), nullable=False,
                                                     server_default=sa.text("true")))
    op.create_table(
        "cms_release_rollback_jobs",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("publication_id", sa.String(128), sa.ForeignKey("cms_publication_jobs.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("revision_id", sa.String(128), sa.ForeignKey("cms_revisions.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("requested_by", sa.String(128), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("error_code", sa.String(64)),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("lease_until", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("status IN ('queued','activating','completed','failed')", name="cms_rollback_status"),
    )
    op.create_index("uq_cms_rollback_single_active", "cms_release_rollback_jobs", [sa.text("(1)")], unique=True,
                    postgresql_where=sa.text("status IN ('queued','activating')"))
    op.execute(sa.text("INSERT INTO permissions (id, description) VALUES ('cms.releases.rollback', 'Activate an available historical website release')"))
    op.execute(sa.text("INSERT INTO role_permissions (role_id, permission_id) VALUES ('super-admin', 'cms.releases.rollback')"))


def downgrade():
    op.execute(sa.text("DELETE FROM role_permissions WHERE permission_id='cms.releases.rollback'"))
    op.execute(sa.text("DELETE FROM permissions WHERE id='cms.releases.rollback'"))
    op.drop_index("uq_cms_rollback_single_active", table_name="cms_release_rollback_jobs")
    op.drop_table("cms_release_rollback_jobs")
    op.drop_column("cms_publication_jobs", "release_available")
