from functools import lru_cache
from pathlib import Path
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
        for origin in (self.dashboard_public_origin, self.careers_allowed_origin):
            url = urlsplit(origin)
            if (not url.hostname or url.username or url.password or url.path
                    or url.query or url.fragment or origin != f"{url.scheme}://{url.netloc}"):
                raise ValueError("Origins must be canonical")
            loopback = url.hostname in {"localhost", "127.0.0.1", "::1"}
            if url.scheme != "https" and not (self.local and loopback and url.scheme == "http"):
                raise ValueError("Deployment origins require HTTPS")
        for value, expected in ((self.gemini_base_url, "generativelanguage.googleapis.com"),
                                (self.nvidia_base_url, "integrate.api.nvidia.com")):
            url = urlsplit(value)
            if (url.scheme != "https" or url.netloc != expected or url.query or url.fragment
                    or not url.path.strip("/").replace(".", "").isalnum()):
                raise ValueError("Provider URL is outside the approved endpoint")
        if not 1 <= self.worker_concurrency <= 8 or self.job_lease_seconds < 240:
            raise ValueError("Invalid worker limits")
        if min(self.login_limit, self.careers_limit, self.worker_poll_seconds) <= 0:
            raise ValueError("Rate and polling limits must be positive")
        ZoneInfo(self.reporting_timezone)
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
