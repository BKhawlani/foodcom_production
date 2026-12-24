"""Add permanent candidate submissions, document associations, and notification outbox."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0018_recruitment_submissions"
down_revision = "0017_candidate_drafts"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "application_responses",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("application_id", sa.String(128), sa.ForeignKey("applications.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("account_id", sa.String(128), sa.ForeignKey("candidate_accounts.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("form_version_id", sa.String(128), sa.ForeignKey("application_form_versions.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("reference", sa.String(32), nullable=False),
        sa.Column("answers", JSONB, nullable=False),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("application_id", name="uq_application_response_application"),
        sa.UniqueConstraint("account_id", name="uq_application_response_account"),
        sa.UniqueConstraint("reference", name="uq_application_response_reference"),
    )
    op.create_index("ix_application_response_version", "application_responses", ["form_version_id"])
    op.create_table(
        "application_documents",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("application_id", sa.String(128), sa.ForeignKey("applications.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("field_id", sa.String(64), nullable=False),
        sa.Column("field_key", sa.String(64), nullable=False),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("storage_key", sa.String(64), nullable=False),
        sa.Column("media_type", sa.String(100), nullable=False),
        sa.Column("size", sa.BigInteger(), nullable=False),
        sa.Column("sha256", sa.String(64), nullable=False),
        sa.Column("uploaded_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("storage_key", name="uq_application_document_storage_key"),
        sa.CheckConstraint("size > 0", name="application_document_positive_size"),
        sa.CheckConstraint("media_type IN ('application/pdf','image/jpeg','image/png')", name="application_document_media_type"),
    )
    op.create_index("ix_application_documents_application", "application_documents", ["application_id", "uploaded_at"])
    op.create_table(
        "candidate_notification_outbox",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("application_id", sa.String(128), sa.ForeignKey("applications.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("account_id", sa.String(128), sa.ForeignKey("candidate_accounts.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("event_type", sa.String(40), nullable=False),
        sa.Column("dedupe_key", sa.String(200), nullable=False),
        sa.Column("recipient", sa.String(254), nullable=False),
        sa.Column("locale", sa.String(2), nullable=False),
        sa.Column("payload", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("status", sa.String(16), nullable=False, server_default="queued"),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("next_attempt_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("lease_until", sa.DateTime(timezone=True)),
        sa.Column("lease_token", sa.String(64)),
        sa.Column("last_error_code", sa.String(64)),
        sa.Column("sent_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("dedupe_key", name="uq_candidate_notification_dedupe"),
        sa.CheckConstraint("status IN ('queued','sending','sent','failed')", name="candidate_notification_status"),
        sa.CheckConstraint("attempts >= 0 AND attempts <= 5", name="candidate_notification_attempts"),
        sa.CheckConstraint("locale IN ('ar','en')", name="candidate_notification_locale"),
    )
    op.create_index("ix_candidate_notification_queue", "candidate_notification_outbox", ["next_attempt_at", "created_at"],
                    postgresql_where=sa.text("status IN ('queued','sending')"))
    op.add_column("interviews", sa.Column("timezone", sa.String(64)))
    op.add_column("interviews", sa.Column("location", sa.String(500)))
    op.add_column("interviews", sa.Column("instructions", sa.String(2000)))
    op.execute("""
        CREATE FUNCTION reject_application_response_mutation() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'submitted application responses are immutable' USING ERRCODE = '55000'; END;
        $$ LANGUAGE plpgsql
    """)
    op.execute("CREATE TRIGGER application_responses_immutable BEFORE UPDATE OR DELETE ON application_responses "
               "FOR EACH ROW EXECUTE FUNCTION reject_application_response_mutation()")
    permissions = sa.table("permissions", sa.column("id", sa.String), sa.column("description", sa.String))
    grants = sa.table("role_permissions", sa.column("role_id", sa.String), sa.column("permission_id", sa.String))
    op.bulk_insert(permissions, [{"id": "ats.applications.documents.read", "description": "view submitted application documents"}])
    op.bulk_insert(grants, [{"role_id": role, "permission_id": "ats.applications.documents.read"}
                            for role in ("super-admin", "hr-manager")])


def downgrade():
    op.execute("DROP TRIGGER application_responses_immutable ON application_responses")
    op.execute("DROP FUNCTION reject_application_response_mutation()")
    op.execute(sa.text("DELETE FROM role_permissions WHERE permission_id = 'ats.applications.documents.read'"))
    op.execute(sa.text("DELETE FROM permissions WHERE id = 'ats.applications.documents.read'"))
    op.drop_column("interviews", "instructions")
    op.drop_column("interviews", "location")
    op.drop_column("interviews", "timezone")
    op.drop_index("ix_candidate_notification_queue", table_name="candidate_notification_outbox")
    op.drop_table("candidate_notification_outbox")
    op.drop_index("ix_application_documents_application", table_name="application_documents")
    op.drop_table("application_documents")
    op.drop_index("ix_application_response_version", table_name="application_responses")
    op.drop_table("application_responses")
