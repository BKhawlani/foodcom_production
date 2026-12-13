"""Allow contact submissions with no consent record."""
from alembic import op
from sqlalchemy import text

revision = "0006_inquiry_privacy"
down_revision = "0005_inquiries"
branch_labels = None
depends_on = None


def upgrade():
    op.alter_column("inquiries", "consent_at", nullable=True)
    op.alter_column("inquiries", "privacy_notice_version", nullable=True)
    op.create_check_constraint("inquiry_consent_pair", "inquiries",
                               "(consent_at IS NULL) = (privacy_notice_version IS NULL)")
    op.create_index("ix_inquiry_audit_entity", "audit_logs", ["entity_id", "created_at", "id"],
                    postgresql_where=text("entity_type = 'inquiry'"))


def downgrade():
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM inquiries WHERE consent_at IS NULL) THEN
                RAISE EXCEPTION 'Cannot downgrade with inquiries that have no consent record';
            END IF;
        END $$;
    """)
    op.drop_constraint("inquiry_consent_pair", "inquiries", type_="check")
    op.drop_index("ix_inquiry_audit_entity", table_name="audit_logs")
    op.alter_column("inquiries", "privacy_notice_version", nullable=False)
    op.alter_column("inquiries", "consent_at", nullable=False)
