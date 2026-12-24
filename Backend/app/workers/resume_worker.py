import asyncio
import logging
import random
import signal
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Event

from sqlalchemy import and_, delete, or_, select, update

from app.config import get_settings
from app.core import Problem, one, record
from app.database import new_id, now, session_factory
from app.database_schema import ai_attempts, ai_jobs, resume_extractions, resumes
from app.modules.files.storage import verified_pdf
from app.modules.resume_ai.control import attempts_used, check_provider_capacity, provider_cooldown, refill_queue, reserve_dispatch
from app.modules.resume_ai.extraction import PROMPT_VERSION, SCHEMA_VERSION
from app.modules.resume_ai.providers import ProviderFailure, analyze

log = logging.getLogger(__name__)


def claim(db, lease_seconds, config=None):
    config = config or get_settings()
    instant = now()
    while True:
        row = one(db, select(ai_jobs).where(or_(
            and_(ai_jobs.c.status.in_(["pending", "retrying"]),
                 or_(ai_jobs.c.next_retry_at <= instant, ai_jobs.c.next_retry_at.is_(None))),
            and_(ai_jobs.c.status == "processing", ai_jobs.c.lease_until <= instant),
        )).order_by(ai_jobs.c.next_retry_at.asc().nullsfirst(), ai_jobs.c.created_at, ai_jobs.c.id)
            .limit(1).with_for_update(skip_locked=True))
        if not row:
            db.commit()
            return None
        if row["status"] == "processing":
            db.execute(update(ai_attempts).where(ai_attempts.c.job_id == row["id"],
                       ai_attempts.c.status == "processing").values(
                status="expired", error_code="LEASE_EXPIRED", completed_at=instant))
        if (row["attempts"] - row["deferred_attempts"] >= row["max_attempts"]
                or attempts_used(db, row["resume_id"]) >= config.ai_max_runs_per_resume
                or db.scalar(select(resumes.c.ai_requests).where(resumes.c.id == row["resume_id"]))
                >= config.ai_max_requests_per_resume):
            db.execute(update(ai_jobs).where(ai_jobs.c.id == row["id"]).values(
                status="failed", error_code="ATTEMPTS_EXHAUSTED", completed_at=instant,
                next_retry_at=None, lease_token=None, lease_until=None, updated_at=instant,
            ))
            db.commit()
            continue
        token = new_id()
        number = row["attempts"] + 1
        db.execute(update(ai_jobs).where(ai_jobs.c.id == row["id"]).values(
            status="processing", lease_token=token, lease_until=instant + timedelta(seconds=lease_seconds),
            attempts=number, started_at=instant, updated_at=instant, next_retry_at=None,
        ))
        db.execute(ai_attempts.insert().values(id=token, job_id=row["id"], number=number, status="processing"))
        db.commit()
        return {**row, "lease_token": token, "attempts": number}


def finish(db, job, *, result=None, error=None, existing=None, config=None, dispatched=False):
    config = config or get_settings()
    instant = now()
    current = one(db, select(ai_jobs).where(ai_jobs.c.id == job["id"], ai_jobs.c.status == "processing",
                  ai_jobs.c.lease_until > instant, ai_jobs.c.lease_token == job["lease_token"]).with_for_update())
    if not current:
        db.rollback()
        return False
    fields = {"lease_token": None, "lease_until": None, "updated_at": instant, "gemini_503s": 0}
    if result is not None or existing is not None:
        if result is not None:
            db.execute(resume_extractions.insert().values(
                id=new_id(), resume_id=job["resume_id"], job_id=job["id"],
                schema_version=SCHEMA_VERSION, prompt_version=PROMPT_VERSION, **result,
            ))
        extraction = result if result is not None else existing
        fields.update(status="completed", completed_at=instant, next_retry_at=None, error_code=None)
        attempt = {"status": "completed", "provider": extraction["provider"], "model": extraction["model"]}
    else:
        charged = current["attempts"] - current["deferred_attempts"]
        exhausted = db.scalar(select(resumes.c.ai_requests).where(resumes.c.id == job["resume_id"])) >= config.ai_max_requests_per_resume
        retry = not exhausted and (error.defer or (error.retry and charged < current["max_attempts"]
                                                    and attempts_used(db, job["resume_id"]) < config.ai_max_runs_per_resume))
        if error.defer:
            fields["gemini_503s"] = error.gemini_503s
            if dispatched:
                fields["deferred_attempts"] = current["deferred_attempts"] + 1
            else:
                fields["attempts"] = current["attempts"] - 1
        delay = 10 if error.defer else min(900, 120 * 2 ** min(charged - 1, 4)) + random.randint(0, 15)
        fields.update(status="retrying" if retry else "failed", error_code="ATTEMPTS_EXHAUSTED" if exhausted else error.code,
                      completed_at=None if retry else instant,
                      next_retry_at=instant + timedelta(seconds=max(delay, error.retry_after or 0)) if retry else None)
        attempt = {"status": "deferred" if error.defer else "failed", "provider": error.provider,
                   "model": error.model, "error_code": error.code}
    db.execute(update(ai_jobs).where(ai_jobs.c.id == job["id"]).values(**fields))
    if error is not None and error.defer and not dispatched:
        db.execute(delete(ai_attempts).where(ai_attempts.c.id == job["lease_token"]))
    else:
        db.execute(update(ai_attempts).where(ai_attempts.c.id == job["lease_token"])
                   .values(**attempt, completed_at=instant))
    db.commit()
    return True


def process_one(factory, config, analyzer=analyze):
    with factory() as db:
        refill_queue(db, config)
        job = claim(db, config.job_lease_seconds, config)
        if not job:
            return False
        resume = record(db, resumes, job["resume_id"])
        existing = one(db, select(resume_extractions).where(
            resume_extractions.c.resume_id == job["resume_id"],
        ).order_by(resume_extractions.c.created_at.desc()).limit(1))
        if existing:
            finish(db, job, existing=existing, config=config)
            return True

    dispatched = False

    def charge(provider):
        nonlocal dispatched
        with factory() as db:
            reserve_dispatch(db, config, job, provider)
            dispatched = True

    def throttle(provider, seconds):
        with factory() as db:
            provider_cooldown(db, provider, seconds)

    def check_capacity(provider):
        with factory() as db:
            check_provider_capacity(db, config, provider)

    try:
        if not resume or resume["storage_state"] != "ready":
            raise ProviderFailure("DOCUMENT_UNREADABLE", retry=False)
        pdf = verified_pdf(resume)
        result = asyncio.run(analyzer(pdf, config, gemini_503s=job["gemini_503s"],
                                     before_request=lambda provider: asyncio.to_thread(charge, provider),
                                     on_throttle=lambda provider, seconds: asyncio.to_thread(throttle, provider, seconds),
                                     before_render=lambda provider: asyncio.to_thread(check_capacity, provider)))
        with factory() as db:
            finish(db, job, result=result, config=config)
    except (Problem, ProviderFailure) as exc:
        error = exc if isinstance(exc, ProviderFailure) else ProviderFailure("DOCUMENT_UNREADABLE", retry=False)
        with factory() as db:
            finish(db, job, error=error, config=config, dispatched=dispatched)
    return True


def main():
    logging.basicConfig(level=logging.INFO)
    config, factory, stop = get_settings(), session_factory(), Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())

    def loop():
        while not stop.is_set():
            if config.ai_mode == "off":
                stop.wait(config.worker_poll_seconds)
                continue
            try:
                if process_one(factory, config):
                    continue
            except Exception as error:
                log.warning("Worker iteration failed (%s)", type(error).__name__)
            stop.wait(config.worker_poll_seconds)

    with ThreadPoolExecutor(config.worker_concurrency) as executor:
        tasks = [executor.submit(loop) for _ in range(config.worker_concurrency)]
        for task in tasks:
            task.result()
    notification_thread.join(timeout=10)


if __name__ == "__main__":
    main()
