"""Register CMS permissions and grant them to Super Admin only."""
import sqlalchemy as sa
from alembic import op


revision = "0008_cms_permissions"
down_revision = "0007_cms_content"
branch_labels = None
depends_on = None

CMS_PERMISSIONS = (
    "cms.content.read",
    "cms.drafts.edit",
    "cms.revisions.read",
    "cms.revisions.restore",
    "cms.content.publish",
)


def upgrade():
    permission_table = sa.table("permissions", sa.column("id", sa.String), sa.column("description", sa.String))
    grant_table = sa.table("role_permissions", sa.column("role_id", sa.String),
                           sa.column("permission_id", sa.String))
    op.bulk_insert(permission_table, [
        {"id": permission, "description": permission.replace(".", " ")}
        for permission in CMS_PERMISSIONS
    ])
    op.bulk_insert(grant_table, [
        {"role_id": "super-admin", "permission_id": permission}
        for permission in CMS_PERMISSIONS
    ])


def downgrade():
    op.execute(sa.text("DELETE FROM role_permissions WHERE permission_id LIKE 'cms.%'"))
    op.execute(sa.text("DELETE FROM permissions WHERE id LIKE 'cms.%'"))
