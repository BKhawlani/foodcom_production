"""Add candidate-owned, version-pinned application drafts and private documents."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0017_candidate_drafts"
down_revision = "0016_dynamic_application_forms"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "candidate_application_drafts",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("account_id", sa.String(128), sa.ForeignKey("candidate_accounts.id", ondelete="CASCADE"), nullable=False),
        sa.Column("form_version_id", sa.String(128), sa.ForeignKey("application_form_versions.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("intent_type", sa.String(16), nullable=False),
        sa.Column("job_id", sa.String(128), sa.ForeignKey("jobs.id", ondelete="RESTRICT")),
        sa.Column("answers", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("current_step", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("lock_version", sa.BigInteger(), nullable=False, server_default="1"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("account_id", name="uq_candidate_application_drafts_account"),
        sa.CheckConstraint(
            "(intent_type = 'general' AND job_id IS NULL) OR (intent_type = 'job' AND job_id IS NOT NULL)",
            name="candidate_draft_intent_job",
        ),
        sa.CheckConstraint("current_step >= 0", name="candidate_draft_step_nonnegative"),
        sa.CheckConstraint("lock_version > 0", name="candidate_draft_lock_positive"),
    )
    op.create_index("ix_candidate_application_drafts_version", "candidate_application_drafts", ["form_version_id"])
    op.create_table(
        "candidate_application_documents",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("draft_id", sa.String(128), sa.ForeignKey("candidate_application_drafts.id", ondelete="CASCADE"), nullable=False),
        sa.Column("field_id", sa.String(64), nullable=False),
        sa.Column("original_filename", sa.String(255), nullable=False),
        sa.Column("storage_key", sa.String(64), nullable=False),
        sa.Column("media_type", sa.String(100), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("validation_status", sa.String(24), nullable=False, server_default="validated"),
        sa.Column("uploaded_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("storage_key", name="uq_candidate_application_document_storage_key"),
        sa.CheckConstraint("size > 0", name="candidate_document_positive_size"),
        sa.CheckConstraint("media_type IN ('application/pdf','image/jpeg','image/png')", name="candidate_document_media_type"),
        sa.CheckConstraint("validation_status = 'validated'", name="candidate_document_validation_status"),
    )
    op.create_index(
        "ix_candidate_application_documents_draft_field",
        "candidate_application_documents", ["draft_id", "field_id", "uploaded_at"],
    )
    op.create_table(
        "candidate_document_cleanup",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("storage_key", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("storage_key", name="uq_candidate_document_cleanup_storage_key"),
    )


def downgrade():
    op.drop_table("candidate_document_cleanup")
    op.drop_index("ix_candidate_application_documents_draft_field", table_name="candidate_application_documents")
    op.drop_table("candidate_application_documents")
    op.drop_index("ix_candidate_application_drafts_version", table_name="candidate_application_drafts")
    op.drop_table("candidate_application_drafts")
