from sqlalchemy import (
    BigInteger, Boolean, CheckConstraint, Column, Computed, Date, DateTime, ForeignKey, ForeignKeyConstraint,
    Index, Integer, MetaData, String, Table, Text, UniqueConstraint, func, text,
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
                   Column("feedback", Text), *history())
application_history = table("application_history", identifier(), ref("application_id", "applications.id"),
                            ref("actor_id", "users.id", optional=True), string("action", required=True),
                            string("old_status", 32), string("new_status", 32), instant("created_at", True, True))
audit_logs = table("audit_logs", identifier(), ref("actor_id", "users.id", optional=True),
                   string("action", required=True), string("entity_type", 40, required=True),
                   string("entity_id"), string("request_id", required=True),
                   Column("details", JSONB, nullable=False, server_default=text("'{}'::jsonb")),
                   instant("created_at", True, True))
settings = table("settings", identifier(), Column("value", JSONB, nullable=False), *history())

Index("ix_app_candidate_date", applications.c.candidate_id, applications.c.submitted_at.desc(), applications.c.id)
Index("ix_app_date", applications.c.submitted_at.desc(), applications.c.id)
Index("ix_app_resume", applications.c.resume_id)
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
