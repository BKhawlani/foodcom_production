from sqlalchemy import (
    BigInteger, Boolean, CheckConstraint, Column, Computed, Date, DateTime, ForeignKey, ForeignKeyConstraint,
    Index, Integer, MetaData, Numeric, SmallInteger, String, Table, Text, UniqueConstraint, func, text,
)
from sqlalchemy.dialects.postgresql import JSONB, TSVECTOR

metadata = MetaData()


def table(name, *columns):
    return Table(name, metadata, *columns)


def identifier(name="id"):
    return Column(name, String(128), primary_key=True)


def ref(name, target, optional=False, primary=False):
    return Column(name, String(128), ForeignKey(target), nullable=optional, primary_key=primary)


def string(name, cap=128, *, required=False, **kwargs):
    return Column(name, String(cap), nullable=not required, **kwargs)


def instant(name, required=False, default=False):
    return Column(name, DateTime(timezone=True), nullable=not required,
                  server_default=func.now() if default else None)


def history():
    return (instant("created_at", True, True), instant("updated_at", True, True))


users = table("users", identifier(), string("email", 254, required=True, unique=True),
              string("name", 150, required=True), string("password_hash", 512, required=True),
              Column("active", Boolean, nullable=False, server_default=text("true")),
              Column("security_version", BigInteger, nullable=False, server_default=text("0")),
              instant("deleted_at"), instant("last_login_at"), *history())
roles = table("roles", identifier(), string("name", 100, required=True, unique=True),
              Column("system", Boolean, nullable=False, server_default=text("false")), *history())
permissions = table("permissions", identifier(), string("description", 200, required=True))
user_roles = table("user_roles", ref("user_id", "users.id", primary=True),
                   ref("role_id", "roles.id", primary=True))
role_permissions = table("role_permissions", ref("role_id", "roles.id", primary=True),
                         ref("permission_id", "permissions.id", primary=True))
module_access_revocations = table(
    "module_access_revocations", ref("user_id", "users.id", primary=True),
    Column("module", String(64), primary_key=True),
)
sessions = table("sessions", identifier(), ref("user_id", "users.id"), 
                 string("token_hash", 64, required=True, unique=True),
                 Column("security_version", BigInteger, nullable=False, server_default=text("0")),
                 instant("expires_at", True), instant("revoked_at"), instant("created_at", True, True))
password_reset_tokens = table("password_reset_tokens", identifier(), ref("user_id", "users.id"),
                              ref("issuer_id", "users.id", optional=True),
                              Column("security_version", BigInteger), Column("issuer_security_version", BigInteger),
                              string("token_hash", 64, required=True, unique=True),
                              instant("expires_at", True), instant("used_at"), instant("revoked_at"),
                              instant("created_at", True, True))
rate_buckets = table("rate_buckets", identifier(), instant("window_at", True),
                     Column("hits", Integer, nullable=False))
candidate_accounts = table(
    "candidate_accounts", identifier(), string("email", 254, required=True, unique=True),
    string("password_hash", 512, required=True), instant("email_verified_at"),
    Column("active", Boolean, nullable=False, server_default=text("true")),
    Column("security_version", BigInteger, nullable=False, server_default=text("0")),
    Column("candidate_id", String(128), ForeignKey("candidates.id", ondelete="SET NULL")),
    string("preferred_locale", 2, required=True, server_default="en"),
    instant("last_login_at"), *history(),
    UniqueConstraint("candidate_id", name="uq_candidate_accounts_candidate"),
    CheckConstraint("email = lower(email) AND email = btrim(email)", name="candidate_account_normalized_email"),
    CheckConstraint("security_version >= 0", name="candidate_account_security_version"),
    CheckConstraint("preferred_locale IN ('ar','en','tr','id')", name="candidate_account_locale"),
)
candidate_sessions = table(
    "candidate_sessions", identifier(), Column("account_id", String(128), ForeignKey("candidate_accounts.id", ondelete="CASCADE"), nullable=False),
    string("token_hash", 64, required=True, unique=True),
    Column("security_version", BigInteger, nullable=False), instant("expires_at", True),
    instant("revoked_at"), instant("created_at", True, True),
    CheckConstraint("expires_at > created_at", name="candidate_session_expiry"),
    CheckConstraint("security_version >= 0", name="candidate_session_security_version"),
)
Index("ix_candidate_sessions_account", candidate_sessions.c.account_id, candidate_sessions.c.expires_at)
candidate_enrollments = table(
    "candidate_enrollments", Column("id", String(64), primary_key=True),
    Column("account_id", String(128), ForeignKey("candidate_accounts.id", ondelete="CASCADE"), nullable=False),
    string("password_hash", 512, required=True), string("locale", 2, required=True),
    instant("expires_at", True),
)
Index("ix_candidate_enrollments_account", candidate_enrollments.c.account_id)
candidate_email_tokens = table(
    "candidate_email_tokens", identifier(), Column("account_id", String(128), ForeignKey("candidate_accounts.id", ondelete="CASCADE"), nullable=False),
    Column("enrollment_id", String(64), ForeignKey("candidate_enrollments.id", ondelete="SET NULL")),
    string("purpose", 24, required=True), string("token_hash", 64, required=True, unique=True),
    instant("expires_at", True), Column("attempts", Integer, nullable=False, server_default=text("0")),
    instant("consumed_at"), instant("revoked_at"), instant("created_at", True, True),
    CheckConstraint("purpose IN ('verification','password_recovery')", name="candidate_email_token_purpose"),
    CheckConstraint("attempts >= 0 AND attempts <= 100", name="candidate_email_token_attempts"),
    CheckConstraint("expires_at > created_at", name="candidate_email_token_expiry"),
)
Index("ix_candidate_email_tokens_account", candidate_email_tokens.c.account_id,
      candidate_email_tokens.c.purpose, candidate_email_tokens.c.created_at.desc())
Index("ix_candidate_email_tokens_enrollment", candidate_email_tokens.c.enrollment_id)
application_forms = table(
    "application_forms", identifier(), string("form_key", 64, required=True, unique=True),
    Column("draft_configuration", JSONB, nullable=False),
    Column("lock_version", BigInteger, nullable=False, server_default=text("1")),
    ref("published_version_id", "application_form_versions.id", optional=True),
    ref("updated_by", "users.id", optional=True), *history(),
    CheckConstraint("lock_version > 0", name="application_form_lock_version_positive"),
)
application_form_versions = table(
    "application_form_versions", identifier(),
    Column("form_id", String(128), ForeignKey("application_forms.id", ondelete="RESTRICT"), nullable=False),
    Column("version_number", Integer, nullable=False),
    Column("configuration", JSONB, nullable=False),
    ref("published_by", "users.id"), instant("published_at", True, True),
    UniqueConstraint("form_id", "version_number", name="uq_application_form_version_number"),
    CheckConstraint("version_number > 0", name="application_form_version_positive"),
)
candidate_application_drafts = table(
    "candidate_application_drafts", identifier(),
    Column("account_id", String(128), ForeignKey("candidate_accounts.id", ondelete="CASCADE"), nullable=False, unique=True),
    Column("form_version_id", String(128), ForeignKey("application_form_versions.id", ondelete="RESTRICT"), nullable=False),
    string("intent_type", 16, required=True),
    Column("job_id", String(128), ForeignKey("jobs.id", ondelete="RESTRICT")),
    Column("answers", JSONB, nullable=False, server_default=text("'{}'::jsonb")),
    Column("current_step", Integer, nullable=False, server_default=text("0")),
    Column("lock_version", BigInteger, nullable=False, server_default=text("1")),
    *history(),
    CheckConstraint("(intent_type = 'general' AND job_id IS NULL) OR (intent_type = 'job' AND job_id IS NOT NULL)",
                    name="candidate_draft_intent_job"),
    CheckConstraint("current_step >= 0", name="candidate_draft_step_nonnegative"),
    CheckConstraint("lock_version > 0", name="candidate_draft_lock_positive"),
)
Index("ix_candidate_application_drafts_version", candidate_application_drafts.c.form_version_id)
candidate_application_documents = table(
    "candidate_application_documents", identifier(),
    Column("draft_id", String(128), ForeignKey("candidate_application_drafts.id", ondelete="CASCADE"), nullable=False),
    string("field_id", 64, required=True), string("original_filename", 255, required=True),
    string("storage_key", 64, required=True, unique=True), string("media_type", 100, required=True),
    Column("size", BigInteger, nullable=False), string("sha256", 64, required=True),
    string("validation_status", 24, required=True, server_default="validated"),
    instant("uploaded_at", True, True),
    CheckConstraint("size > 0", name="candidate_document_positive_size"),
    CheckConstraint("media_type IN ('application/pdf','image/jpeg','image/png')", name="candidate_document_media_type"),
    CheckConstraint("validation_status = 'validated'", name="candidate_document_validation_status"),
)
Index("ix_candidate_application_documents_draft_field", candidate_application_documents.c.draft_id,
      candidate_application_documents.c.field_id, candidate_application_documents.c.uploaded_at)
candidate_document_cleanup = table(
    "candidate_document_cleanup", identifier(), string("storage_key", 64, required=True, unique=True),
    instant("created_at", True, True),
)
inquiries = table(
    "inquiries", identifier(), string("reference", 36, required=True, unique=True),
    string("full_name", 150, required=True), string("company", 150),
    string("email", 254, required=True), string("phone", 16, required=True),
    string("category", 32, required=True), string("message", 4000, required=True),
    string("language", 2, required=True), string("source", 32, required=True, server_default="website"),
    string("status", 16, required=True, server_default="new"),
    ref("assigned_to", "users.id", optional=True),
    instant("consent_at"), string("privacy_notice_version", 64),
    instant("archived_at"), ref("archived_by", "users.id", optional=True),
    instant("deleted_at"), ref("deleted_by", "users.id", optional=True),
    string("submission_key", 64, required=True, unique=True),
    string("submission_hash", 64, required=True),
    string("verification_hash", 64, required=True, unique=True),
    Column("search_text", TSVECTOR, Computed(
        "to_tsvector('simple', reference || ' ' || full_name || ' ' || "
        "coalesce(company, '') || ' ' || email || ' ' || phone || ' ' || message)", persisted=True)),
    CheckConstraint("category IN ('quotation', 'catering', 'partnership', 'feedback', 'general')",
                    name="inquiry_category"),
    CheckConstraint("status IN ('new', 'in_progress', 'resolved', 'closed')", name="inquiry_status"),
    CheckConstraint("language IN ('ar', 'en', 'tr', 'id')", name="inquiry_language"),
    CheckConstraint("(archived_at IS NULL) = (archived_by IS NULL)", name="inquiry_archive_pair"),
    CheckConstraint("(deleted_at IS NULL) = (deleted_by IS NULL)", name="inquiry_delete_pair"),
    CheckConstraint("(consent_at IS NULL) = (privacy_notice_version IS NULL)", name="inquiry_consent_pair"),
    *history(),
)
inquiry_notes = table(
    "inquiry_notes", identifier(),
    Column("inquiry_id", String(128), ForeignKey("inquiries.id", ondelete="CASCADE"), nullable=False),
    ref("author_id", "users.id"), string("content", 4000, required=True), *history(),
)
inquiry_reads = table(
    "inquiry_reads",
    Column("inquiry_id", String(128), ForeignKey("inquiries.id", ondelete="CASCADE"), primary_key=True),
    ref("user_id", "users.id", primary=True), instant("read_at", True),
)
Index("ix_inquiry_search", inquiries.c.search_text, postgresql_using="gin")
Index("ix_inquiry_inbox", inquiries.c.created_at, inquiries.c.id,
      postgresql_where=inquiries.c.deleted_at.is_(None) & inquiries.c.archived_at.is_(None))
Index("ix_inquiry_status", inquiries.c.status, inquiries.c.created_at)
Index("ix_inquiry_category", inquiries.c.category, inquiries.c.created_at)
Index("ix_inquiry_assignee", inquiries.c.assigned_to, inquiries.c.created_at)
Index("ix_inquiry_archive", inquiries.c.archived_at, inquiries.c.created_at, inquiries.c.id,
      postgresql_where=inquiries.c.archived_at.is_not(None) & inquiries.c.deleted_at.is_(None))
Index("ix_inquiry_trash", inquiries.c.deleted_at, inquiries.c.created_at, inquiries.c.id,
      postgresql_where=inquiries.c.deleted_at.is_not(None))
Index("ix_inquiry_notes", inquiry_notes.c.inquiry_id, inquiry_notes.c.created_at, inquiry_notes.c.id)
careers_permits = table("careers_permits", identifier(), string("submission_id", 36, required=True),
                        string("body_hash", 64, required=True), instant("expires_at", True), instant("used_at"))
ai_provider_days = table("ai_provider_days", identifier("provider"), Column("day", Date, primary_key=True),
                         Column("requests", Integer, nullable=False))
ai_provider_cooldowns = table("ai_provider_cooldowns", identifier("provider"), instant("until", True))
candidates = table("candidates", identifier(), string("name", 150, required=True),
                   string("email", 254), string("phone", 30), string("country", 120),
                   string("nationality", 120), string("city", 120),
                   Column("legacy_profile", JSONB), *history())
jobs = table("jobs", identifier(), string("title", 200, required=True),
             string("department", 150), string("location", 150), string("employment_type", 100),
             Column("description", Text), Column("requirements", Text),
             string("status", 30, required=True), instant("deleted_at"), *history())
resumes = table("resumes", identifier(), ref("candidate_id", "candidates.id"),
                string("storage_key", 64, required=True, unique=True),
                string("filename", 255, required=True), string("mime_type", 100, required=True),
                string("sha256", 64, required=True), Column("size", BigInteger, nullable=False),
                Column("pages", Integer, nullable=False), string("legacy_drive_id", 255),
                string("storage_state", required=True, server_default="ready"),
                instant("ai_waiting_at"), Column("ai_requests", Integer, nullable=False, server_default="0"),
                instant("uploaded_at", True, True), UniqueConstraint("id", "candidate_id"),
                CheckConstraint("size > 0 AND pages > 0", name="resume_positive_size"))
applications = table("applications", identifier(), ref("candidate_id", "candidates.id"),
                     ref("job_id", "jobs.id", optional=True), string("resume_id", required=True),
                     Column("submitted_identity", JSONB), string("preferred_field", 120), 
                     string("locale", 8), string("source", 40, required=True),
                     string("status", 32, required=True), Column("notes", Text),
                     instant("consent_at"), string("privacy_notice_version", 100),
                     instant("submitted_at", True, True), instant("updated_at", True, True),
                     ForeignKeyConstraint(["resume_id", "candidate_id"], ["resumes.id", "resumes.candidate_id"]))
application_responses = table(
    "application_responses", identifier(), ref("application_id", "applications.id"),
    ref("account_id", "candidate_accounts.id"),
    ref("form_version_id", "application_form_versions.id"), string("reference", 32, required=True, unique=True),
    Column("answers", JSONB, nullable=False), instant("submitted_at", True, True),
    UniqueConstraint("application_id", name="uq_application_response_application"),
    UniqueConstraint("account_id", name="uq_application_response_account"),
)
application_documents = table(
    "application_documents", identifier(), ref("application_id", "applications.id"),
    string("field_id", 64, required=True), string("field_key", 64, required=True),
    string("filename", 255, required=True), string("storage_key", 64, required=True, unique=True),
    string("media_type", 100, required=True), Column("size", BigInteger, nullable=False),
    string("sha256", 64, required=True), instant("uploaded_at", True, True),
    CheckConstraint("size > 0", name="application_document_positive_size"),
    CheckConstraint("media_type IN ('application/pdf','image/jpeg','image/png')", name="application_document_media_type"),
)
candidate_notification_outbox = table(
    "candidate_notification_outbox", identifier(), ref("application_id", "applications.id"),
    ref("account_id", "candidate_accounts.id"), string("event_type", 40, required=True),
    string("dedupe_key", 200, required=True, unique=True), string("recipient", 254, required=True),
    string("locale", 2, required=True), Column("payload", JSONB, nullable=False, server_default=text("'{}'::jsonb")),
    string("status", 16, required=True, server_default="queued"),
    Column("attempts", Integer, nullable=False, server_default=text("0")), instant("next_attempt_at", True, True),
    instant("lease_until"), string("lease_token", 64), string("last_error_code", 64), instant("sent_at"), *history(),
    CheckConstraint("status IN ('queued','sending','sent','failed')", name="candidate_notification_status"),
    CheckConstraint("attempts >= 0 AND attempts <= 5", name="candidate_notification_attempts"),
    CheckConstraint("locale IN ('ar','en')", name="candidate_notification_locale"),
)
ai_jobs = table("ai_jobs", identifier(), ref("resume_id", "resumes.id"),
                string("status", required=True), Column("attempts", Integer, nullable=False, server_default="0"),
                Column("max_attempts", Integer, nullable=False, server_default="3"),
                Column("deferred_attempts", Integer, nullable=False, server_default="0"),
                Column("gemini_503s", Integer, nullable=False, server_default="0"),
                string("error_code"), string("lease_token", 64), instant("lease_until"),
                instant("next_retry_at"), instant("started_at"), instant("completed_at"), *history(),
                CheckConstraint("status in ('pending','processing','retrying','completed','failed')",
                                name="ai_job_status"),
                CheckConstraint("attempts >= 0 AND max_attempts > 0", name="ai_jobs_attempts"),
                UniqueConstraint("id", "resume_id"))
ai_attempts = table("ai_attempts", identifier(), ref("job_id", "ai_jobs.id"),
                    Column("number", Integer, nullable=False), string("status", required=True),
                    string("provider", 20), string("model", 200), string("error_code"),
                    instant("started_at", True, True), instant("completed_at"), UniqueConstraint("job_id", "number"))
resume_extractions = table("resume_extractions", identifier(), ref("resume_id", "resumes.id"),
                           string("job_id", unique=True), string("provider", 20, required=True),
                           string("model", 200, required=True), string("prompt_version", 30, required=True),
                           string("schema_version", 30, required=True), string("language", 8),
                           Column("data", JSONB, nullable=False), Column("warnings", JSONB, nullable=False),
                           Column("requires_review", Boolean, nullable=False), instant("created_at", True, True),
                           ForeignKeyConstraint(["job_id", "resume_id"], ["ai_jobs.id", "ai_jobs.resume_id"]))
intake_receipts = table("intake_receipts", identifier(), string("request_hash", 64, required=True),
                        ref("application_id", "applications.id", optional=True),
                        string("status", required=True), *history())
interviews = table("interviews", identifier(), ref("application_id", "applications.id"),
                   ref("interviewer_id", "users.id", optional=True), string("interview_type", 80),
                   instant("scheduled_at"), string("meeting_link", 1000), string("status", 50),
                   Column("feedback", Text), string("timezone", 64), string("location", 500),
                   string("instructions", 2000), *history())
application_history = table("application_history", identifier(), ref("application_id", "applications.id"),
                            ref("actor_id", "users.id", optional=True), string("action", required=True),
                            string("old_status", 32), string("new_status", 32), instant("created_at", True, True))
audit_logs = table("audit_logs", identifier(), ref("actor_id", "users.id", optional=True),
                   string("action", required=True), string("entity_type", 40, required=True),
                   string("entity_id"), string("request_id", required=True),
                   Column("details", JSONB, nullable=False, server_default=text("'{}'::jsonb")),
                   instant("created_at", True, True))
settings = table("settings", identifier(), Column("value", JSONB, nullable=False), *history())

# CMS content is one site-wide snapshot document so the future publisher can atomically switch
# every editable section and locale by updating one published revision pointer.
cms_content = table(
    "cms_content", Column("content_key", String(100), primary_key=True),
    Column("schema_version", SmallInteger, nullable=False),
    string("draft_revision_id", 128), string("published_revision_id", 128),
    Column("lock_version", BigInteger, nullable=False, server_default=text("1")),
    ref("created_by", "users.id", optional=True), ref("updated_by", "users.id", optional=True), *history(),
    CheckConstraint("schema_version > 0", name="cms_content_schema_version"),
    CheckConstraint("lock_version > 0", name="cms_content_lock_version"),
)
cms_revisions = table(
    "cms_revisions", identifier(),
    Column("content_key", String(100), ForeignKey("cms_content.content_key", ondelete="RESTRICT"), nullable=False),
    Column("revision_number", BigInteger, nullable=False),
    Column("snapshot", JSONB, nullable=False), string("source", 32, required=True),
    ref("created_by", "users.id", optional=True), instant("created_at", True, True),
    UniqueConstraint("content_key", "revision_number", name="uq_cms_revisions_content_number"),
    UniqueConstraint("content_key", "id", name="uq_cms_revisions_content_id"),
    CheckConstraint("revision_number > 0", name="cms_revision_positive_number"),
    CheckConstraint("jsonb_typeof(snapshot) = 'object'", name="cms_revision_snapshot_object"),
    CheckConstraint("source IN ('initial-import', 'editor', 'restore')", name="cms_revision_source"),
)
cms_content.append_constraint(ForeignKeyConstraint(
    ["content_key", "draft_revision_id"], ["cms_revisions.content_key", "cms_revisions.id"],
    name="fk_cms_content_draft_revision", ondelete="RESTRICT", deferrable=True, initially="DEFERRED",
))
cms_content.append_constraint(ForeignKeyConstraint(
    ["content_key", "published_revision_id"], ["cms_revisions.content_key", "cms_revisions.id"],
    name="fk_cms_content_published_revision", ondelete="RESTRICT", deferrable=True, initially="DEFERRED",
))
cms_media = table(
    "cms_media", identifier(), string("source_path", 1024, required=True, unique=True),
    string("storage_kind", 24, required=True), string("storage_key", 512, unique=True),
    string("mime_type", 100, required=True), Column("byte_size", BigInteger, nullable=False),
    string("sha256", 64, required=True), Column("width", Integer), Column("height", Integer),
    string("original_filename", 255), string("category", 80), string("asset_role", 16, required=True,
        server_default="legacy"), string("availability_status", 16, required=True, server_default="available"),
    ref("created_by", "users.id", optional=True), *history(),
    CheckConstraint("storage_kind IN ('legacy_public', 'public_volume', 'private_source')", name="cms_media_storage_kind"),
    CheckConstraint("source_path LIKE '/images/%' AND source_path !~ '(^|/)\\.\\.(/|$)'", name="cms_media_public_path"),
    CheckConstraint("byte_size >= 0", name="cms_media_byte_size"),
    CheckConstraint("sha256 ~ '^[a-f0-9]{64}$'", name="cms_media_sha256"),
    CheckConstraint("(storage_kind = 'legacy_public' AND storage_key IS NULL) OR "
                    "(storage_kind IN ('public_volume', 'private_source') AND storage_key IS NOT NULL)",
                    name="cms_media_storage_key"),
    CheckConstraint("asset_role IN ('legacy', 'source', 'variant')", name="cms_media_asset_role"),
    CheckConstraint("availability_status IN ('staged', 'available', 'failed')", name="cms_media_availability"),
    CheckConstraint("(width IS NULL OR width > 0) AND (height IS NULL OR height > 0)", name="cms_media_dimensions"),
)
cms_media_variants = table(
    "cms_media_variants", identifier(),
    ref("source_media_id", "cms_media.id"), ref("variant_media_id", "cms_media.id"),
    ref("mobile_source_media_id", "cms_media.id", optional=True),
    string("variant_type", 16, required=True), Column("target_width", Integer, nullable=False),
    Column("variant_width", Integer, nullable=False),
    string("processing_profile", 64, required=True),
    Column("profile_version", SmallInteger, nullable=False), string("fingerprint", 64, required=True),
    Column("focal_x", Numeric(5, 4), nullable=False, server_default=text("0.5")),
    Column("focal_y", Numeric(5, 4), nullable=False, server_default=text("0.5")),
    Column("crop_parameters", JSONB, nullable=False, server_default=text("'{}'::jsonb")),
    ref("created_by", "users.id", optional=True), instant("created_at", True, True),
    UniqueConstraint("source_media_id", "fingerprint", "variant_type", "target_width",
                     name="uq_cms_media_variant_identity"),
    CheckConstraint("variant_type IN ('desktop', 'tablet', 'mobile', 'thumbnail')", name="cms_variant_type"),
    CheckConstraint("variant_width > 0", name="cms_variant_width"),
    CheckConstraint("target_width > 0", name="cms_variant_target_width"),
    CheckConstraint("profile_version > 0", name="cms_variant_profile_version"),
    CheckConstraint("fingerprint ~ '^[a-f0-9]{64}$'", name="cms_variant_fingerprint"),
    CheckConstraint("focal_x >= 0 AND focal_x <= 1 AND focal_y >= 0 AND focal_y <= 1", name="cms_variant_focal_point"),
    CheckConstraint("jsonb_typeof(crop_parameters) = 'object'", name="cms_variant_crop_object"),
)
cms_revision_media = table(
    "cms_revision_media",
    Column("content_key", String(100), primary_key=True),
    Column("revision_id", String(128), primary_key=True),
    Column("field_path", String(512), primary_key=True),
    Column("media_id", String(128), ForeignKey("cms_media.id", ondelete="RESTRICT"), nullable=False),
    ForeignKeyConstraint(["content_key", "revision_id"], ["cms_revisions.content_key", "cms_revisions.id"],
                         name="fk_cms_revision_media_revision", ondelete="RESTRICT"),
)
Index("ix_cms_revisions_created", cms_revisions.c.content_key, cms_revisions.c.created_at.desc(), cms_revisions.c.id)
Index("ix_cms_revision_media_media", cms_revision_media.c.media_id)
cms_preview_jobs = table(
    "cms_preview_jobs", identifier(), ref("revision_id", "cms_revisions.id"),
    ref("requested_by", "users.id"), string("status", 16, required=True),
    string("fingerprint", 128, required=True), string("output_key", 80, unique=True),
    string("error_code", 64), Column("attempts", Integer, nullable=False, server_default="0"),
    instant("lease_until"), instant("created_at", True, True), instant("updated_at", True, True),
    instant("completed_at"), instant("expires_at"),
    CheckConstraint("status IN ('queued','exporting','building','validating','ready','failed','expired')",
                    name="cms_preview_status"),
)
cms_publication_jobs = table(
    "cms_publication_jobs", identifier(), ref("revision_id", "cms_revisions.id"),
    ref("requested_by", "users.id"), string("status", 16, required=True),
    string("fingerprint", 128, required=True), string("release_id", 128, unique=True),
    string("error_code", 64), Column("attempts", Integer, nullable=False, server_default="0"),
    instant("lease_until"), instant("created_at", True, True), instant("updated_at", True, True),
    instant("completed_at"), instant("activated_at"),
    Column("release_available", Boolean, nullable=False, server_default=text("true")),
    CheckConstraint("status IN ('queued','exporting','building','validating','activating','published','failed')",
                    name="cms_publication_status"),
)
cms_release_rollback_jobs = table(
    "cms_release_rollback_jobs", identifier(), ref("publication_id", "cms_publication_jobs.id"),
    ref("revision_id", "cms_revisions.id"), ref("requested_by", "users.id"),
    string("status", 16, required=True), string("error_code", 64),
    Column("attempts", Integer, nullable=False, server_default="0"), instant("lease_until"),
    instant("created_at", True, True), instant("updated_at", True, True), instant("completed_at"),
    CheckConstraint("status IN ('queued','activating','completed','failed')", name="cms_rollback_status"),
)
cms_cache_purge_jobs = table(
    "cms_cache_purge_jobs", identifier(), string("operation_id", 128, required=True),
    string("operation_type", 24, required=True), Column("urls", JSONB, nullable=False),
    string("status", 16, required=True), Column("attempts", Integer, nullable=False, server_default="0"),
    instant("next_attempt_at"), instant("lease_until"), string("error_code", 64),
    instant("created_at", True, True), instant("updated_at", True, True), instant("completed_at"),
    CheckConstraint("operation_type IN ('publication','rollback')", name="cms_cache_purge_operation_type"),
    CheckConstraint("status IN ('queued','purging','completed','failed','disabled')", name="cms_cache_purge_status"),
)
cms_revision_deletion_jobs = table(
    "cms_revision_deletion_jobs", identifier(), string("revision_id", 128, required=True),
    string("content_key", 100, required=True), Column("revision_number", BigInteger, nullable=False),
    ref("requested_by", "users.id"), string("request_id", 128, required=True),
    string("status", 16, required=True), string("error_code", 64),
    Column("attempts", Integer, nullable=False, server_default="0"), instant("lease_until"),
    Column("deleted_previews", Integer, nullable=False, server_default="0"),
    Column("deleted_releases", Integer, nullable=False, server_default="0"),
    *history(), instant("completed_at"),
    CheckConstraint("status IN ('queued','cleaning','deleting','completed','failed')", name="cms_revision_deletion_status"),
    CheckConstraint("revision_number > 0", name="cms_revision_deletion_number"),
    ForeignKeyConstraint(["content_key"], ["cms_content.content_key"], ondelete="RESTRICT"),
)
Index("ix_cms_revision_deletion_queue", cms_revision_deletion_jobs.c.created_at, cms_revision_deletion_jobs.c.id,
      postgresql_where=cms_revision_deletion_jobs.c.status.in_(["queued", "cleaning", "deleting"]))
Index("uq_cms_revision_deletion_active", cms_revision_deletion_jobs.c.revision_id, unique=True,
      postgresql_where=cms_revision_deletion_jobs.c.status.in_(["queued", "cleaning", "deleting"]))
Index("ix_cms_preview_queue", cms_preview_jobs.c.created_at, cms_preview_jobs.c.id,
      postgresql_where=cms_preview_jobs.c.status == "queued")
Index("uq_cms_preview_active_fingerprint", cms_preview_jobs.c.fingerprint, unique=True,
      postgresql_where=cms_preview_jobs.c.status.in_(["queued", "exporting", "building", "validating"]))
Index("uq_cms_publication_single_active", text("(1)"), unique=True,
      postgresql_where=cms_publication_jobs.c.status.in_(
          ["queued", "exporting", "building", "validating", "activating"]))
Index("ix_cms_publication_queue", cms_publication_jobs.c.created_at, cms_publication_jobs.c.id,
      postgresql_where=cms_publication_jobs.c.status == "queued")
Index("uq_cms_rollback_single_active", text("(1)"), unique=True,
      postgresql_where=cms_release_rollback_jobs.c.status.in_(["queued", "activating"]))
Index("uq_cms_cache_purge_operation", cms_cache_purge_jobs.c.operation_type,
      cms_cache_purge_jobs.c.operation_id, unique=True)
Index("ix_cms_cache_purge_queue", cms_cache_purge_jobs.c.next_attempt_at, cms_cache_purge_jobs.c.created_at,
      postgresql_where=cms_cache_purge_jobs.c.status.in_(["queued", "purging"]))
Index("ix_cms_media_category", cms_media.c.category, cms_media.c.created_at.desc())
Index("ix_cms_media_variant_source", cms_media_variants.c.source_media_id, cms_media_variants.c.created_at.desc())
Index("ix_cms_media_sha_category", cms_media.c.sha256, cms_media.c.category)

Index("ix_app_candidate_date", applications.c.candidate_id, applications.c.submitted_at.desc(), applications.c.id)
Index("ix_app_date", applications.c.submitted_at.desc(), applications.c.id)
Index("ix_app_resume", applications.c.resume_id)
Index("ix_application_documents_application", application_documents.c.application_id, application_documents.c.uploaded_at)
Index("ix_candidate_notification_queue", candidate_notification_outbox.c.next_attempt_at,
      candidate_notification_outbox.c.created_at,
      postgresql_where=candidate_notification_outbox.c.status.in_(["queued", "sending"]))
Index("ix_resumes_candidate", resumes.c.candidate_id)
Index("ix_queue_due", ai_jobs.c.status, ai_jobs.c.next_retry_at)
Index("ix_ai_waiting", resumes.c.ai_waiting_at, resumes.c.id, postgresql_where=resumes.c.ai_waiting_at.is_not(None))
Index("ix_careers_permit_expiry", careers_permits.c.expires_at)
Index("ix_rate_bucket_window", rate_buckets.c.window_at)
Index("ix_queue_expired", ai_jobs.c.lease_until, postgresql_where=ai_jobs.c.status == "processing")
Index("ix_queue_resume", ai_jobs.c.resume_id, ai_jobs.c.created_at.desc())
Index("ix_queue_active_resume", ai_jobs.c.resume_id, unique=True,
      postgresql_where=ai_jobs.c.status.in_(["pending", "retrying", "processing"]))
Index("ix_extraction_resume", resume_extractions.c.resume_id, resume_extractions.c.created_at.desc())
Index("ix_sessions_user", sessions.c.user_id, sessions.c.expires_at)
Index("ix_user_roles_role", user_roles.c.role_id)
Index("ix_password_reset_user", password_reset_tokens.c.user_id)
Index("ix_audit_date", audit_logs.c.created_at.desc())
Index("ix_inquiry_audit_entity", audit_logs.c.entity_id, audit_logs.c.created_at, audit_logs.c.id,
      postgresql_where=audit_logs.c.entity_type == "inquiry")
Index("ix_interview_assignment", interviews.c.interviewer_id, interviews.c.application_id)
