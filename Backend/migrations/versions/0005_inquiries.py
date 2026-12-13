"""Add contact inquiries and role grants without changing recruitment data."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import TSVECTOR

revision = "0005_inquiries"
down_revision = "0004_resource_protection"
branch_labels = None
depends_on = None

GRANTS = {
    "inquiries.read": "View contact inquiries and track personal unread items",
    "inquiries.manage": "Update, assign and archive inquiries and add internal notes",
    "inquiries.delete": "Move inquiries to trash and restore them",
    "inquiries.purge": "Permanently delete inquiries from trash",
}


def instant(name, nullable=False, default=None):
    return sa.Column(name, sa.DateTime(timezone=True), nullable=nullable, server_default=default)


def user(name, nullable=False, primary=False):
    return sa.Column(name, sa.String(128), sa.ForeignKey("users.id"), nullable=nullable, primary_key=primary)


def upgrade():
    op.create_table(
        "inquiries",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("reference", sa.String(36), nullable=False, unique=True),
        sa.Column("full_name", sa.String(150), nullable=False),
        sa.Column("company", sa.String(150)),
        sa.Column("email", sa.String(254), nullable=False),
        sa.Column("phone", sa.String(16), nullable=False),
        sa.Column("category", sa.String(32), nullable=False),
        sa.Column("message", sa.String(4000), nullable=False),
        sa.Column("language", sa.String(2), nullable=False),
        sa.Column("source", sa.String(32), nullable=False, server_default="website"),
        sa.Column("status", sa.String(16), nullable=False, server_default="new"),
        user("assigned_to", nullable=True), instant("consent_at"),
        sa.Column("privacy_notice_version", sa.String(64), nullable=False),
        instant("archived_at", nullable=True), user("archived_by", nullable=True),
        instant("deleted_at", nullable=True), user("deleted_by", nullable=True),
        sa.Column("submission_key", sa.String(64), nullable=False, unique=True),
        sa.Column("submission_hash", sa.String(64), nullable=False),
        sa.Column("verification_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("search_text", TSVECTOR, sa.Computed(
            "to_tsvector('simple', reference || ' ' || full_name || ' ' || "
            "coalesce(company, '') || ' ' || email || ' ' || phone || ' ' || message)", persisted=True)),
        sa.CheckConstraint("category IN ('quotation', 'catering', 'partnership', 'feedback', 'general')",
                           name="inquiry_category"),
        sa.CheckConstraint("status IN ('new', 'in_progress', 'resolved', 'closed')", name="inquiry_status"),
        sa.CheckConstraint("language IN ('ar', 'en', 'tr', 'id')", name="inquiry_language"),
        sa.CheckConstraint("(archived_at IS NULL) = (archived_by IS NULL)", name="inquiry_archive_pair"),
        sa.CheckConstraint("(deleted_at IS NULL) = (deleted_by IS NULL)", name="inquiry_delete_pair"),
        instant("created_at", default=sa.func.now()), instant("updated_at", default=sa.func.now()),
    )
    op.create_table(
        "inquiry_notes", sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("inquiry_id", sa.String(128), sa.ForeignKey("inquiries.id", ondelete="CASCADE"), nullable=False),
        user("author_id"), sa.Column("content", sa.String(4000), nullable=False),
        instant("created_at", default=sa.func.now()), instant("updated_at", default=sa.func.now()),
    )
    op.create_table(
        "inquiry_reads",
        sa.Column("inquiry_id", sa.String(128), sa.ForeignKey("inquiries.id", ondelete="CASCADE"), primary_key=True),
        user("user_id", primary=True), instant("read_at"),
    )
    op.create_index("ix_inquiry_search", "inquiries", ["search_text"], postgresql_using="gin")
    op.create_index("ix_inquiry_inbox", "inquiries", ["created_at", "id"],
                    postgresql_where=sa.text("deleted_at IS NULL AND archived_at IS NULL"))
    op.create_index("ix_inquiry_status", "inquiries", ["status", "created_at"])
    op.create_index("ix_inquiry_category", "inquiries", ["category", "created_at"])
    op.create_index("ix_inquiry_assignee", "inquiries", ["assigned_to", "created_at"])
    op.create_index("ix_inquiry_archive", "inquiries", ["archived_at", "created_at", "id"],
                    postgresql_where=sa.text("archived_at IS NOT NULL AND deleted_at IS NULL"))
    op.create_index("ix_inquiry_trash", "inquiries", ["deleted_at", "created_at", "id"],
                    postgresql_where=sa.text("deleted_at IS NOT NULL"))
    op.create_index("ix_inquiry_notes", "inquiry_notes", ["inquiry_id", "created_at", "id"])
    permissions = sa.table("permissions", sa.column("id", sa.String), sa.column("description", sa.String))
    roles = sa.table("role_permissions", sa.column("role_id", sa.String), sa.column("permission_id", sa.String))
    op.bulk_insert(permissions, [{"id": key, "description": value} for key, value in GRANTS.items()])
    op.bulk_insert(roles, [{"role_id": "super-admin", "permission_id": key} for key in GRANTS])


def downgrade():
    # A rollback to the previous application can leave this additive revision installed.
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM inquiries) THEN
                RAISE EXCEPTION 'Cannot downgrade with stored inquiries';
            END IF;
        END $$;
    """)
    op.execute("DELETE FROM role_permissions WHERE permission_id LIKE 'inquiries.%'")
    op.execute("DELETE FROM permissions WHERE id LIKE 'inquiries.%'")
    op.drop_table("inquiry_reads")
    op.drop_table("inquiry_notes")
    op.drop_table("inquiries")
