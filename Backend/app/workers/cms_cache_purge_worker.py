"""Durable, bounded Cloudflare cache-purge outbox consumer."""
from __future__ import annotations

import json
import logging
import re
import urllib.error
import urllib.request
from datetime import timedelta

from sqlalchemy import or_, select

from app.config import get_settings
from app.core import one
from app.database import now, session_factory
from app.database_schema import cms_cache_purge_jobs

log = logging.getLogger("cms-cache-purge-worker")
RETRY_SECONDS = (30, 120, 600, 1800, 3600)


def send_batch(zone_id: str, token: str, urls: list[str], opener=urllib.request.urlopen) -> None:
    request = urllib.request.Request(
        f"https://api.cloudflare.com/client/v4/zones/{zone_id}/purge_cache",
        data=json.dumps({"files": urls}).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        method="POST")
    try:
        with opener(request, timeout=15) as response:
            payload = json.loads(response.read())
    except (urllib.error.URLError, TimeoutError, ValueError) as exc:
        raise RuntimeError("CLOUDFLARE_PURGE_REQUEST_FAILED") from exc
    if not payload.get("success"):
        raise RuntimeError("CLOUDFLARE_PURGE_REJECTED")


def run_once(factory=None, config=None) -> bool:
    factory = factory or session_factory()
    config = config or get_settings()
    if not config.cms_cloudflare_purge_enabled:
        return False
    with factory() as db:
        instant = now()
        job = one(db, select(cms_cache_purge_jobs).where(
            cms_cache_purge_jobs.c.status.in_(["queued", "purging"]),
            or_(cms_cache_purge_jobs.c.next_attempt_at.is_(None),
                cms_cache_purge_jobs.c.next_attempt_at <= instant),
            or_(cms_cache_purge_jobs.c.lease_until.is_(None),
                cms_cache_purge_jobs.c.lease_until <= instant),
        ).order_by(cms_cache_purge_jobs.c.created_at, cms_cache_purge_jobs.c.id)
          .with_for_update(skip_locked=True).limit(1))
        if not job:
            db.commit()
            return False
        attempt = job["attempts"] + 1
        db.execute(cms_cache_purge_jobs.update().where(cms_cache_purge_jobs.c.id == job["id"]).values(
            status="purging", attempts=attempt, lease_until=instant + timedelta(seconds=45), updated_at=instant))
        db.commit()

    try:
        zone = config.cloudflare_zone_id.strip()
        token = config.cloudflare_api_token.get_secret_value()
        if not re.fullmatch(r"[a-fA-F0-9]{32}", zone) or not token:
            raise RuntimeError("CLOUDFLARE_PURGE_CONFIGURATION_MISSING")
        urls = job["urls"]
        if not urls:
            raise RuntimeError("CLOUDFLARE_PURGE_URLS_MISSING")
        for offset in range(0, len(urls), 30):
            send_batch(zone, token, urls[offset:offset + 30])
    except Exception as error:
        delay = RETRY_SECONDS[min(attempt - 1, len(RETRY_SECONDS) - 1)]
        terminal = attempt >= config.cms_cache_purge_max_attempts
        code = str(error)[:64] or "CLOUDFLARE_PURGE_FAILED"
        log.error("Cloudflare purge %s failed (attempt %s/%s): %s",
                  job["id"], attempt, config.cms_cache_purge_max_attempts, code)
        with factory() as db:
            db.execute(cms_cache_purge_jobs.update().where(cms_cache_purge_jobs.c.id == job["id"]).values(
                status="failed" if terminal else "queued", error_code=code,
                next_attempt_at=None if terminal else now() + timedelta(seconds=delay),
                lease_until=None, updated_at=now()))
            db.commit()
        return True

    with factory() as db:
        db.execute(cms_cache_purge_jobs.update().where(cms_cache_purge_jobs.c.id == job["id"]).values(
            status="completed", error_code=None, next_attempt_at=None, lease_until=None,
            completed_at=now(), updated_at=now()))
        db.commit()
    return True
