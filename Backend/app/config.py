from functools import lru_cache
from pathlib import Path
from typing import Literal
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")
    app_name: str = "Recruitment Platform"
    app_version: str = "2.0.0"
    app_env: str = "development"
    database_url: SecretStr
    migration_database_url: SecretStr | None = None
    reporting_timezone: str = "Asia/Riyadh"
    dashboard_public_origin: str = "http://localhost:8000"
    careers_allowed_origin: str = "http://localhost:8000"
    candidate_allowed_origin: str | None = None
    candidate_portal_url: str = "http://localhost:4322"
    candidate_turnstile_site_key: str = ""
    candidate_turnstile_secret_key: SecretStr = SecretStr("")
    email_provider: Literal["smtp", "mock"] = "smtp"
    smtp_host: str = "smtp.gmail.com"
    smtp_port: int = Field(587, ge=1, le=65535)
    smtp_username: str = ""
    smtp_password: SecretStr = SecretStr("")
    smtp_from_email: str = ""
    smtp_from_name: str = "Foodcom Careers"
    smtp_starttls: bool = True
    smtp_timeout_seconds: int = Field(15, ge=2, le=30)
    candidate_token_hmac_key: SecretStr = SecretStr("")
    candidate_otp_expiry_seconds: int = Field(600, ge=60, le=3600)
    candidate_otp_resend_cooldown_seconds: int = Field(60, ge=30, le=3600)
    candidate_otp_max_attempts: int = Field(5, ge=1, le=10)
    candidate_password_reset_expiry_seconds: int = Field(900, ge=300, le=3600)
    careers_mode: str = "off"
    privacy_notice_version: str = ""
    turnstile_site_key: str = ""
    turnstile_secret_key: SecretStr = SecretStr("")
    contact_mode: str = "off"
    contact_privacy_notice_version: str = ""
    contact_non_consent_approved: bool = False
    contact_turnstile_site_key: str = ""
    contact_turnstile_secret_key: SecretStr = SecretStr("")
    contact_limit: int = Field(8, ge=1, le=60)
    storage_root: Path = Path("/data/private")
    cms_media_root: Path = Path("/data/cms-media")
    cms_preview_root: Path = Path("/data/cms-previews")
    cms_website_dist_root: Path = Path("/data/website-dist")
    cms_build_min_free_mib: int = Field(2048, ge=64, le=16384)
    cms_cloudflare_purge_enabled: bool = False
    cloudflare_zone_id: str = ""
    cloudflare_api_token: SecretStr = SecretStr("")
    cms_public_cache_hosts: str = ""
    cms_cache_purge_max_attempts: int = Field(8, ge=1, le=20)
    cms_preview_ttl_hours: int = Field(24, ge=1, le=168)
    cms_preview_retention: int = Field(12, ge=1, le=100)
    cms_preview_build_timeout: int = Field(600, ge=60, le=1200)
    cms_preview_fingerprint: str = "foodcom-astro-phase6-v1"
    cms_publish_build_timeout: int = Field(600, ge=60, le=1200)
    cms_publish_fingerprint: str = "foodcom-astro-phase7-v1"
    cms_release_retention_count: int = Field(3, ge=1, le=50)
    cms_website_source_root: Path | None = None
    cms_upload_max_bytes: int = Field(15 * 1024 * 1024, ge=1024, le=100 * 1024 * 1024)
    cms_image_max_pixels: int = Field(40_000_000, ge=1_000_000, le=100_000_000)
    cms_image_max_dimension: int = Field(8192, ge=512, le=32768)
    cms_media_upload_slots: int = Field(2, ge=1, le=4)
    cms_media_processing_slots: int = Field(2, ge=1, le=4)
    cms_media_processing_seconds: int = Field(45, ge=10, le=120)
    cms_media_temp_max_bytes: int = Field(64 * 1024 * 1024, ge=15 * 1024 * 1024, le=512 * 1024 * 1024)
    login_limit: int = 8
    careers_limit: int = Field(12, ge=1, le=120)
    careers_verify_limit: int = Field(12, ge=1, le=120)
    careers_verify_slots: int = Field(4, ge=1, le=8)
    careers_upload_slots: int = Field(2, ge=1, le=4)
    careers_permit_seconds: int = Field(90, ge=30, le=180)
    careers_upload_seconds: int = Field(25, ge=5, le=45)
    careers_processing_seconds: int = Field(25, ge=18, le=45)
    careers_storage_min_free_mib: int = Field(512, ge=64)
    worker_poll_seconds: float = 2
    worker_concurrency: int = 1
    job_lease_seconds: int = 300
    ai_mode: str = "off"
    ai_active_queue_limit: int = Field(100, ge=1, le=10000)
    ai_max_runs_per_resume: int = Field(6, ge=1, le=30)
    ai_max_requests_per_resume: int = Field(12, ge=1, le=100)
    gemini_daily_requests: int = Field(200, ge=0)
    nvidia_daily_requests: int = Field(100, ge=0)
    gemini_api_key: SecretStr = SecretStr("")
    gemini_base_url: str = "https://generativelanguage.googleapis.com/v1beta"
    gemini_model: str = ""
    nvidia_api_key: SecretStr = SecretStr("")
    nvidia_base_url: str = "https://integrate.api.nvidia.com/v1"
    nvidia_model: str = ""

    @property
    def local(self):
        return self.app_env in {"development", "test"}

    @property
    def cookie(self):
        return "recruitment_session" if self.local else "__Host-recruitment_session"

    @model_validator(mode="after")
    def validate_boundary(self):
        if self.app_env not in {"development", "test", "staging", "production"}:
            raise ValueError("Invalid deployment environment")
        if (self.careers_mode not in {"off", "live", "synthetic"}
                or self.contact_mode not in {"off", "live", "synthetic"} or self.ai_mode not in {"off", "live"}):
            raise ValueError("Invalid service mode")
        if not self.local and "synthetic" in {self.careers_mode, self.contact_mode}:
            raise ValueError("Synthetic intake requires an isolated local environment")
        if not self.local and self.email_provider == "mock":
            raise ValueError("Mock email delivery is restricted to local environments")
        if not self.local:
            token_key = self.candidate_token_hmac_key.get_secret_value()
            if len(token_key.encode()) < 32 or "replace_with" in token_key.casefold():
                raise ValueError("A private candidate token HMAC key is required outside local development")
            if (self.email_provider != "smtp" or not self.smtp_username or not self.smtp_password.get_secret_value()
                    or "@" not in self.smtp_from_email or not self.smtp_starttls):
                raise ValueError("Valid STARTTLS email configuration is required outside local development")
            if not self.candidate_turnstile_site_key or not self.candidate_turnstile_secret_key.get_secret_value():
                raise ValueError("Candidate registration Turnstile must be configured outside local development")
        if bool(self.candidate_turnstile_site_key) != bool(self.candidate_turnstile_secret_key.get_secret_value()):
            raise ValueError("Candidate Turnstile site and secret keys must be configured together")
        origins = (self.dashboard_public_origin, *self.careers_origins, *self.candidate_origins)
        for origin in origins:
            url = urlsplit(origin)
            if (not url.hostname or url.username or url.password or url.path
                    or url.query or url.fragment or origin != f"{url.scheme}://{url.netloc}"):
                raise ValueError("Origins must be canonical")
            loopback = url.hostname in {"localhost", "127.0.0.1", "::1"}
            if url.scheme != "https" and not (self.local and loopback and url.scheme == "http"):
                raise ValueError("Deployment origins require HTTPS")
        portal = urlsplit(self.candidate_portal_url)
        portal_loopback = portal.hostname in {"localhost", "127.0.0.1", "::1"}
        if (not portal.hostname or portal.username or portal.password or portal.query or portal.fragment
                or portal.scheme not in {"http", "https"}
                or (portal.scheme != "https" and not (self.local and portal_loopback))):
            raise ValueError("Candidate portal URL must use a safe local or HTTPS origin")
        if "\r" in self.smtp_from_name or "\n" in self.smtp_from_name:
            raise ValueError("Invalid email sender name")
        for value, expected in ((self.gemini_base_url, "generativelanguage.googleapis.com"),
                                (self.nvidia_base_url, "integrate.api.nvidia.com")):
            url = urlsplit(value)
            if (url.scheme != "https" or url.netloc != expected or url.query or url.fragment
                    or not url.path.strip("/").replace(".", "").isalnum()):
                raise ValueError("Provider URL is outside the approved endpoint")
        if not 1 <= self.worker_concurrency <= 8 or self.job_lease_seconds < 240:
            raise ValueError("Invalid worker limits")
        private_root = self.storage_root.resolve()
        cms_root = self.cms_media_root.resolve()
        preview_root = self.cms_preview_root.resolve()
        website_dist_root = self.cms_website_dist_root.resolve()
        roots = (private_root, cms_root, preview_root, website_dist_root)
        if any(left == right or left in right.parents or right in left.parents
               for index, left in enumerate(roots) for right in roots[index + 1:]):
            raise ValueError("CMS media, previews, and private ATS storage must be isolated")
        if min(self.login_limit, self.careers_limit, self.worker_poll_seconds) <= 0:
            raise ValueError("Rate and polling limits must be positive")
        ZoneInfo(self.reporting_timezone)
        return self

    @property
    def careers_origins(self) -> tuple[str, ...]:
        return tuple(dict.fromkeys(item.strip() for item in self.careers_allowed_origin.split(",") if item.strip()))

    @property
    def candidate_origins(self) -> tuple[str, ...]:
        value = self.candidate_allowed_origin or self.careers_allowed_origin
        return tuple(dict.fromkeys(item.strip() for item in value.split(",") if item.strip()))

    def careers_origin_allowed(self, origin: str) -> bool:
        return origin in self.careers_origins


@lru_cache
def get_settings() -> Settings:
    return Settings()
