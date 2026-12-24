"""Add versioned shared dynamic application form management."""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB

revision = "0016_dynamic_application_forms"
down_revision = "0015_candidate_authentication"
branch_labels = None
depends_on = None

PERMISSIONS = ("application_form.read", "application_form.edit", "application_form.publish")


def upgrade():
    op.create_table(
        "application_forms",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("form_key", sa.String(64), nullable=False),
        sa.Column("draft_configuration", JSONB, nullable=False),
        sa.Column("lock_version", sa.BigInteger(), nullable=False, server_default="1"),
        sa.Column("published_version_id", sa.String(128), nullable=True),
        sa.Column("updated_by", sa.String(128), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("form_key", name="uq_application_forms_key"),
        sa.CheckConstraint("lock_version > 0", name="application_form_lock_version_positive"),
    )
    op.create_table(
        "application_form_versions",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column(
            "form_id", sa.String(128), sa.ForeignKey("application_forms.id", ondelete="RESTRICT"), nullable=False
        ),
        sa.Column("version_number", sa.Integer(), nullable=False),
        sa.Column("configuration", JSONB, nullable=False),
        sa.Column("published_by", sa.String(128), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("form_id", "version_number", name="uq_application_form_version_number"),
        sa.CheckConstraint("version_number > 0", name="application_form_version_positive"),
    )
    op.create_index("ix_application_form_versions_published", "application_form_versions", ["form_id", "published_at"])
    op.create_foreign_key(
        "fk_application_forms_published_version",
        "application_forms",
        "application_form_versions",
        ["published_version_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.execute("""
        CREATE FUNCTION reject_application_form_version_mutation() RETURNS trigger AS $$
        BEGIN RAISE EXCEPTION 'published application form versions are immutable' USING ERRCODE = '55000'; END;
        $$ LANGUAGE plpgsql
    """)
    op.execute(
        "CREATE TRIGGER application_form_versions_immutable BEFORE UPDATE OR DELETE ON application_form_versions "
        "FOR EACH ROW EXECUTE FUNCTION reject_application_form_version_mutation()"
    )
    permission_table = sa.table("permissions", sa.column("id", sa.String), sa.column("description", sa.String))
    grants = sa.table("role_permissions", sa.column("role_id", sa.String), sa.column("permission_id", sa.String))
    op.bulk_insert(permission_table, [{"id": key, "description": key.replace(".", " ")} for key in PERMISSIONS])
    op.bulk_insert(grants, [{"role_id": "super-admin", "permission_id": key} for key in PERMISSIONS])


def downgrade():
    op.execute("DROP TRIGGER application_form_versions_immutable ON application_form_versions")
    op.execute("DROP FUNCTION reject_application_form_version_mutation()")
    op.execute(
        sa.text(
            "DELETE FROM role_permissions WHERE permission_id IN ('application_form.read','application_form.edit','application_form.publish')"
        )
    )
    op.execute(
        sa.text(
            "DELETE FROM permissions WHERE id IN ('application_form.read','application_form.edit','application_form.publish')"
        )
    )
    op.drop_constraint("fk_application_forms_published_version", "application_forms", type_="foreignkey")
    op.drop_index("ix_application_form_versions_published", table_name="application_form_versions")
    op.drop_table("application_form_versions")
    op.drop_table("application_forms")
