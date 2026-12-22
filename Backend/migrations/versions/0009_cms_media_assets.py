"""Add isolated CMS source media and immutable responsive variant metadata."""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects.postgresql import JSONB


revision = "0009_cms_media_assets"
down_revision = "0008_cms_permissions"
branch_labels = None
depends_on = None


def upgrade():
    permission_table = sa.table("permissions", sa.column("id", sa.String), sa.column("description", sa.String))
    grant_table = sa.table("role_permissions", sa.column("role_id", sa.String),
                           sa.column("permission_id", sa.String))
    media_permissions = ("cms.media.read", "cms.media.preview", "cms.media.upload", "cms.media.variants.generate")
    op.bulk_insert(permission_table, [{"id": item, "description": item.replace(".", " ")} for item in media_permissions])
    op.bulk_insert(grant_table, [{"role_id": "super-admin", "permission_id": item} for item in media_permissions])
    op.add_column("cms_media", sa.Column("original_filename", sa.String(255)))
    op.add_column("cms_media", sa.Column("category", sa.String(80)))
    op.add_column("cms_media", sa.Column("asset_role", sa.String(16), nullable=False, server_default="legacy"))
    op.add_column("cms_media", sa.Column("availability_status", sa.String(16), nullable=False,
                                          server_default="available"))
    op.execute("""
        UPDATE cms_media SET category = CASE
            WHEN source_path LIKE '/images/home/hero/%' THEN 'home.hero'
            WHEN source_path LIKE '/images/about/%' THEN 'home.about'
            WHEN source_path LIKE '/images/services/%' THEN 'home.services'
            WHEN source_path LIKE '/images/why-ikram/%' THEN 'home.why_choose_us'
            WHEN source_path LIKE '/images/partners/%' THEN 'home.partners'
            WHEN source_path LIKE '/images/careers/%' THEN 'careers.hero'
            WHEN source_path LIKE '/images/contact/%' THEN 'contact.hero'
            WHEN source_path LIKE '/images/footer/%' THEN 'footer.editorial'
            WHEN source_path LIKE '/images/brand/%' THEN 'site.branding'
            ELSE NULL END
    """)
    op.drop_constraint("cms_media_storage_kind", "cms_media", type_="check")
    op.create_check_constraint("cms_media_storage_kind", "cms_media",
                                "storage_kind IN ('legacy_public', 'public_volume', 'private_source')")
    op.drop_constraint("cms_media_storage_key", "cms_media", type_="check")
    op.create_check_constraint("cms_media_storage_key", "cms_media",
                               "(storage_kind = 'legacy_public' AND storage_key IS NULL) OR "
                               "(storage_kind IN ('public_volume', 'private_source') AND storage_key IS NOT NULL)")
    op.create_check_constraint("cms_media_asset_role", "cms_media",
                               "asset_role IN ('legacy', 'source', 'variant')")
    op.create_check_constraint("cms_media_availability", "cms_media",
                               "availability_status IN ('staged', 'available', 'failed')")
    op.create_table(
        "cms_media_variants",
        sa.Column("id", sa.String(128), primary_key=True),
        sa.Column("source_media_id", sa.String(128), sa.ForeignKey("cms_media.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("variant_media_id", sa.String(128), sa.ForeignKey("cms_media.id", ondelete="RESTRICT"), nullable=False),
        sa.Column("mobile_source_media_id", sa.String(128), sa.ForeignKey("cms_media.id", ondelete="RESTRICT")),
        sa.Column("variant_type", sa.String(16), nullable=False),
        sa.Column("target_width", sa.Integer(), nullable=False),
        sa.Column("variant_width", sa.Integer(), nullable=False),
        sa.Column("processing_profile", sa.String(64), nullable=False),
        sa.Column("profile_version", sa.SmallInteger(), nullable=False),
        sa.Column("fingerprint", sa.String(64), nullable=False),
        sa.Column("focal_x", sa.Numeric(5, 4), nullable=False, server_default="0.5"),
        sa.Column("focal_y", sa.Numeric(5, 4), nullable=False, server_default="0.5"),
        sa.Column("crop_parameters", JSONB, nullable=False, server_default=sa.text("'{}'::jsonb")),
        sa.Column("created_by", sa.String(128), sa.ForeignKey("users.id", ondelete="SET NULL")),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.UniqueConstraint("source_media_id", "fingerprint", "variant_type", "target_width",
                            name="uq_cms_media_variant_identity"),
        sa.CheckConstraint("variant_type IN ('desktop', 'tablet', 'mobile', 'thumbnail')", name="cms_variant_type"),
        sa.CheckConstraint("variant_width > 0", name="cms_variant_width"),
        sa.CheckConstraint("target_width > 0", name="cms_variant_target_width"),
        sa.CheckConstraint("profile_version > 0", name="cms_variant_profile_version"),
        sa.CheckConstraint("fingerprint ~ '^[a-f0-9]{64}$'", name="cms_variant_fingerprint"),
        sa.CheckConstraint("focal_x >= 0 AND focal_x <= 1 AND focal_y >= 0 AND focal_y <= 1",
                           name="cms_variant_focal_point"),
        sa.CheckConstraint("jsonb_typeof(crop_parameters) = 'object'", name="cms_variant_crop_object"),
    )
    op.create_index("ix_cms_media_category", "cms_media", ["category", sa.text("created_at DESC")])
    op.create_index("ix_cms_media_sha_category", "cms_media", ["sha256", "category"])
    op.create_index("ix_cms_media_variant_source", "cms_media_variants",
                    ["source_media_id", sa.text("created_at DESC")])
    op.execute("""
        CREATE FUNCTION reject_cms_media_asset_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF TG_OP = 'DELETE' THEN
                RAISE EXCEPTION 'CMS media assets are immutable';
            END IF;
            IF OLD.storage_kind = 'legacy_public' AND NEW.storage_kind = 'public_volume'
               AND OLD.id = NEW.id AND OLD.source_path = NEW.source_path
               AND OLD.mime_type = NEW.mime_type AND OLD.byte_size = NEW.byte_size
               AND OLD.sha256 = NEW.sha256 AND OLD.width IS NOT DISTINCT FROM NEW.width
               AND OLD.height IS NOT DISTINCT FROM NEW.height
               AND OLD.created_by IS NOT DISTINCT FROM NEW.created_by
               AND OLD.original_filename IS NOT DISTINCT FROM NEW.original_filename
               AND OLD.category IS NOT DISTINCT FROM NEW.category
               AND OLD.asset_role = NEW.asset_role AND OLD.availability_status = NEW.availability_status
               AND NEW.storage_key IS NOT NULL THEN
                RETURN NEW;
            END IF;
            RAISE EXCEPTION 'CMS media assets are immutable';
        END
        $$
    """)
    op.execute("""
        CREATE TRIGGER cms_media_assets_immutable
        BEFORE UPDATE OR DELETE ON cms_media
        FOR EACH ROW EXECUTE FUNCTION reject_cms_media_asset_mutation()
    """)
    op.execute("""
        CREATE TRIGGER cms_media_variants_immutable
        BEFORE UPDATE OR DELETE ON cms_media_variants
        FOR EACH ROW EXECUTE FUNCTION reject_cms_revision_mutation()
    """)
    op.execute("""
        CREATE FUNCTION validate_cms_media_variant_links() RETURNS trigger LANGUAGE plpgsql AS $$
        DECLARE
            source_asset cms_media%ROWTYPE;
            output_asset cms_media%ROWTYPE;
            mobile_asset cms_media%ROWTYPE;
        BEGIN
            SELECT * INTO source_asset FROM cms_media WHERE id = NEW.source_media_id;
            SELECT * INTO output_asset FROM cms_media WHERE id = NEW.variant_media_id;
            IF source_asset.id IS NULL OR output_asset.id IS NULL
               OR source_asset.asset_role <> 'source' OR source_asset.storage_kind <> 'private_source'
               OR source_asset.availability_status <> 'available'
               OR output_asset.asset_role <> 'variant' OR output_asset.storage_kind <> 'public_volume'
               OR source_asset.category IS DISTINCT FROM output_asset.category
               OR output_asset.availability_status <> 'available' THEN
                RAISE EXCEPTION 'CMS media variant category or asset relationship is invalid';
            END IF;
            IF NEW.mobile_source_media_id IS NOT NULL THEN
                SELECT * INTO mobile_asset FROM cms_media WHERE id = NEW.mobile_source_media_id;
                IF mobile_asset.id IS NULL OR mobile_asset.asset_role <> 'source'
                   OR mobile_asset.storage_kind <> 'private_source'
                   OR mobile_asset.category IS DISTINCT FROM source_asset.category THEN
                    RAISE EXCEPTION 'CMS mobile source category or asset relationship is invalid';
                END IF;
            END IF;
            RETURN NEW;
        END
        $$
    """)
    op.execute("""
        CREATE TRIGGER cms_media_variant_links_valid
        BEFORE INSERT ON cms_media_variants
        FOR EACH ROW EXECUTE FUNCTION validate_cms_media_variant_links()
    """)


def downgrade():
    op.execute("DROP TRIGGER cms_media_variant_links_valid ON cms_media_variants")
    op.execute("DROP FUNCTION validate_cms_media_variant_links()")
    op.execute("DROP TRIGGER cms_media_variants_immutable ON cms_media_variants")
    op.execute("DROP TRIGGER cms_media_assets_immutable ON cms_media")
    op.execute("DROP FUNCTION reject_cms_media_asset_mutation()")
    op.execute(sa.text("DELETE FROM role_permissions WHERE permission_id LIKE 'cms.media.%'"))
    op.execute(sa.text("DELETE FROM permissions WHERE id LIKE 'cms.media.%'"))
    op.drop_index("ix_cms_media_variant_source", table_name="cms_media_variants")
    op.drop_index("ix_cms_media_sha_category", table_name="cms_media")
    op.drop_index("ix_cms_media_category", table_name="cms_media")
    op.drop_table("cms_media_variants")
    op.drop_constraint("cms_media_availability", "cms_media", type_="check")
    op.drop_constraint("cms_media_asset_role", "cms_media", type_="check")
    op.drop_constraint("cms_media_storage_key", "cms_media", type_="check")
    op.create_check_constraint("cms_media_storage_key", "cms_media",
                               "(storage_kind = 'legacy_public' AND storage_key IS NULL) OR "
                               "(storage_kind = 'public_volume' AND storage_key IS NOT NULL)")
    op.drop_constraint("cms_media_storage_kind", "cms_media", type_="check")
    op.create_check_constraint("cms_media_storage_kind", "cms_media",
                               "storage_kind IN ('legacy_public', 'public_volume')")
    op.drop_column("cms_media", "availability_status")
    op.drop_column("cms_media", "asset_role")
    op.drop_column("cms_media", "category")
    op.drop_column("cms_media", "original_filename")
