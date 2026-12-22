"""Add durable, explicitly authorized permanent CMS revision deletion."""
import sqlalchemy as sa
from alembic import op

revision = "0012_cms_revision_deletion"
down_revision = "0011_cms_publications"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "cms_revision_deletion_jobs",
        sa.Column("id", sa.String(128), primary_key=True),
        # Deliberately no FK: the row is the durable tombstone after the revision is removed.
        sa.Column("revision_id", sa.String(128), nullable=False),
        sa.Column("content_key", sa.String(100), sa.ForeignKey("cms_content.content_key", ondelete="RESTRICT"), nullable=False),
        sa.Column("revision_number", sa.BigInteger(), nullable=False),
        sa.Column("requested_by", sa.String(128), sa.ForeignKey("users.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("request_id", sa.String(128), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("error_code", sa.String(64)),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("lease_until", sa.DateTime(timezone=True)),
        sa.Column("deleted_previews", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("deleted_releases", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("completed_at", sa.DateTime(timezone=True)),
        sa.CheckConstraint("revision_number > 0", name="cms_revision_deletion_number"),
        sa.CheckConstraint("status IN ('queued','cleaning','deleting','completed','failed')",
                           name="cms_revision_deletion_status"),
    )
    op.create_index("ix_cms_revision_deletion_queue", "cms_revision_deletion_jobs", ["created_at", "id"],
                    postgresql_where=sa.text("status IN ('queued','cleaning','deleting')"))
    op.create_index("uq_cms_revision_deletion_active", "cms_revision_deletion_jobs", ["revision_id"], unique=True,
                    postgresql_where=sa.text("status IN ('queued','cleaning','deleting')"))
    op.execute(sa.text("INSERT INTO permissions (id, description) VALUES ('cms.revisions.delete', 'Permanently delete historical CMS revisions')"))
    op.execute(sa.text("INSERT INTO role_permissions (role_id, permission_id) VALUES ('super-admin', 'cms.revisions.delete')"))
    # Keep every UPDATE blocked. DELETE is allowed only inside the worker's transaction
    # when the transaction-local job id matches a durable job at the deleting stage.
    op.execute("""
        CREATE OR REPLACE FUNCTION reject_cms_revision_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
        DECLARE deletion_job_id text;
        BEGIN
            IF TG_OP = 'DELETE' THEN
                deletion_job_id := current_setting('app.cms_revision_delete_job', true);
                IF deletion_job_id IS NOT NULL AND EXISTS (
                    SELECT 1 FROM cms_revision_deletion_jobs
                    WHERE id = deletion_job_id AND revision_id = OLD.id
                      AND revision_number = OLD.revision_number AND status = 'deleting'
                ) THEN
                    RETURN OLD;
                END IF;
            END IF;
            RAISE EXCEPTION 'CMS revisions are immutable';
        END
        $$
    """)


def downgrade():
    op.execute("""
        CREATE OR REPLACE FUNCTION reject_cms_revision_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'CMS revisions are immutable';
        END
        $$
    """)
    op.execute(sa.text("DELETE FROM role_permissions WHERE permission_id='cms.revisions.delete'"))
    op.execute(sa.text("DELETE FROM permissions WHERE id='cms.revisions.delete'"))
    op.drop_index("uq_cms_revision_deletion_active", table_name="cms_revision_deletion_jobs")
    op.drop_index("ix_cms_revision_deletion_queue", table_name="cms_revision_deletion_jobs")
    op.drop_table("cms_revision_deletion_jobs")
