"""Create validated site-content snapshots, immutable revisions and public media references."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB


revision = "0007_cms_content"
down_revision = "0006_inquiry_privacy"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "cms_content",
        sa.Column("content_key", sa.String(100), primary_key=True),
        sa.Column("schema_version", sa.SmallInteger(), nullable=False),
        sa.Column("draft_revision_id", sa.String(128)),
        sa.Column("published_revision_id", sa.String(128)),
        sa.Column("lock_version", sa.BigInteger(), nullable=False, server_default=sa.text("1")),
        sa.Column("created_by", sa.String(128), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("updated_by", sa.String(128), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("schema_version > 0", name="cms_content_schema_version"),
        sa.CheckConstraint("lock_version > 0", name="cms_content_lock_version"),
    )
    op.create_table(
        "cms_revisions",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("content_key", sa.String(100), sa.ForeignKey("cms_content.content_key", ondelete="RESTRICT"), nullable=False),
        sa.Column("revision_number", sa.BigInteger(), nullable=False),
        sa.Column("snapshot", JSONB, nullable=False),
        sa.Column("source", sa.String(32), nullable=False),
        sa.Column("created_by", sa.String(128), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("content_key", "revision_number", name="uq_cms_revisions_content_number"),
        sa.UniqueConstraint("content_key", "id", name="uq_cms_revisions_content_id"),
        sa.CheckConstraint("revision_number > 0", name="cms_revision_positive_number"),
        sa.CheckConstraint("jsonb_typeof(snapshot) = 'object'", name="cms_revision_snapshot_object"),
        sa.CheckConstraint("source IN ('initial-import', 'editor', 'restore')", name="cms_revision_source"),
    )
    op.create_table(
        "cms_media",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("source_path", sa.String(1024), nullable=False, unique=True),
        sa.Column("storage_kind", sa.String(24), nullable=False),
        sa.Column("storage_key", sa.String(512), unique=True),
        sa.Column("mime_type", sa.String(100), nullable=False),
        sa.Column("byte_size", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("width", sa.Integer()),
        sa.Column("height", sa.Integer()),
        sa.Column("created_by", sa.String(128), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.CheckConstraint("storage_kind IN ('legacy_public', 'public_volume')", name="cms_media_storage_kind"),
        sa.CheckConstraint("source_path LIKE '/images/%' AND source_path !~ '(^|/)\\.\\.(/|$)'", name="cms_media_public_path"),
        sa.CheckConstraint("byte_size >= 0", name="cms_media_byte_size"),
        sa.CheckConstraint("sha256 ~ '^[a-f0-9]{64}$'", name="cms_media_sha256"),
        sa.CheckConstraint("(storage_kind = 'legacy_public' AND storage_key IS NULL) OR "
                           "(storage_kind = 'public_volume' AND storage_key IS NOT NULL)", name="cms_media_storage_key"),
        sa.CheckConstraint("(width IS NULL OR width > 0) AND (height IS NULL OR height > 0)", name="cms_media_dimensions"),
    )
    op.create_table(
        "cms_revision_media",
        sa.Column("content_key", sa.String(100), primary_key=True),
        sa.Column("revision_id", sa.String(128), primary_key=True),
        sa.Column("field_path", sa.String(512), primary_key=True),
        sa.Column("media_id", sa.String(128), sa.ForeignKey("cms_media.id", ondelete="RESTRICT"), nullable=False),
        sa.ForeignKeyConstraint(["content_key", "revision_id"], ["cms_revisions.content_key", "cms_revisions.id"],
                                name="fk_cms_revision_media_revision", ondelete="RESTRICT"),
    )
    op.create_foreign_key(
        "fk_cms_content_draft_revision", "cms_content", "cms_revisions",
        ["content_key", "draft_revision_id"], ["content_key", "id"],
        ondelete="RESTRICT", deferrable=True, initially="DEFERRED",
    )
    op.create_foreign_key(
        "fk_cms_content_published_revision", "cms_content", "cms_revisions",
        ["content_key", "published_revision_id"], ["content_key", "id"],
        ondelete="RESTRICT", deferrable=True, initially="DEFERRED",
    )
    op.create_index("ix_cms_revisions_created", "cms_revisions", ["content_key", sa.text("created_at DESC"), "id"])
    op.create_index("ix_cms_revision_media_media", "cms_revision_media", ["media_id"])
    op.execute("""
        CREATE FUNCTION reject_cms_revision_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            RAISE EXCEPTION 'CMS revisions are immutable';
        END
        $$
    """)
    op.execute("""
        CREATE TRIGGER cms_revisions_immutable
        BEFORE UPDATE OR DELETE ON cms_revisions
        FOR EACH ROW EXECUTE FUNCTION reject_cms_revision_mutation()
    """)


def downgrade():
    op.execute("DROP TRIGGER cms_revisions_immutable ON cms_revisions")
    op.execute("DROP FUNCTION reject_cms_revision_mutation()")
    op.drop_index("ix_cms_revision_media_media", table_name="cms_revision_media")
    op.drop_index("ix_cms_revisions_created", table_name="cms_revisions")
    op.drop_table("cms_revision_media")
    op.drop_constraint("fk_cms_content_published_revision", "cms_content", type_="foreignkey")
    op.drop_constraint("fk_cms_content_draft_revision", "cms_content", type_="foreignkey")
    op.drop_table("cms_media")
    op.drop_table("cms_revisions")
    op.drop_table("cms_content")
