"""Durable queue admission and per-provider dispatch limits."""
from datetime import UTC, datetime, time, timedelta
from math import ceil

from sqlalchemy import func, select, update
from sqlalchemy.dialects.postgresql import insert

from app.core import advisory
from app.database import new_id, now
from app.database_schema import ai_jobs, ai_provider_cooldowns, ai_provider_days, resume_extractions, resumes
from app.modules.resume_ai.providers import ProviderFailure

ACTIVE = ("pending", "processing", "retrying")


def available_queue_slots(db, config):
    advisory(db, "ai-queue-admission")
    active = db.scalar(select(func.count()).select_from(ai_jobs).where(ai_jobs.c.status.in_(ACTIVE)))
    return max(0, config.ai_active_queue_limit - active)


def enqueue_intake(db, config, resume_id, instant):
    if available_queue_slots(db, config) and not db.scalar(select(resumes.c.id).where(
            resumes.c.ai_waiting_at.is_not(None)).limit(1)):
        db.execute(ai_jobs.insert().values(id=new_id(), resume_id=resume_id, status="pending", next_retry_at=instant))
    else:
        db.execute(update(resumes).where(resumes.c.id == resume_id).values(ai_waiting_at=instant))


def refill_queue(db, config):
    if not db.scalar(select(resumes.c.id).where(resumes.c.ai_waiting_at.is_not(None)).limit(1)):
        return
    capacity = min(16, available_queue_slots(db, config))
    if capacity:
        waiting = list(db.scalars(select(resumes.c.id).where(resumes.c.ai_waiting_at.is_not(None))
                                  .order_by(resumes.c.ai_waiting_at, resumes.c.id).limit(capacity)))
        eligible = set(db.scalars(select(resumes.c.id).where(resumes.c.id.in_(waiting),
            ~select(ai_jobs.c.id).where(ai_jobs.c.resume_id == resumes.c.id).exists(),
            ~select(resume_extractions.c.id).where(resume_extractions.c.resume_id == resumes.c.id).exists())))
        if eligible:
            db.execute(ai_jobs.insert(), [{"id": new_id(), "resume_id": resume_id, "status": "pending", "next_retry_at": now()}
                                         for resume_id in waiting if resume_id in eligible])
        db.execute(update(resumes).where(resumes.c.id.in_(waiting)).values(ai_waiting_at=None))
    db.commit()


def attempts_used(db, resume_id):
    return db.scalar(select(func.coalesce(func.sum(ai_jobs.c.attempts - ai_jobs.c.deferred_attempts), 0))
                     .where(ai_jobs.c.resume_id == resume_id))


def check_provider_capacity(db, config, provider):
    instant = now()
    cooldown = db.scalar(select(ai_provider_cooldowns.c.until).where(ai_provider_cooldowns.c.provider == provider))
    if cooldown and cooldown > instant:
        raise ProviderFailure("PROVIDER_RATE_LIMITED", retry_after=ceil((cooldown - instant).total_seconds()), defer=True)
    day = instant.date()
    budget = config.gemini_daily_requests if provider == "gemini" else config.nvidia_daily_requests
    used = db.scalar(select(ai_provider_days.c.requests).where(ai_provider_days.c.provider == provider,
                                                               ai_provider_days.c.day == day)) or 0
    if used >= budget:
        tomorrow = datetime.combine(day + timedelta(days=1), time.min, tzinfo=UTC)
        raise ProviderFailure("PROVIDER_BUDGET_EXHAUSTED", retry_after=ceil((tomorrow - instant).total_seconds()), defer=True)
    return day


def reserve_dispatch(db, config, job, provider):
    """Charge just before dispatch. An interrupted in-flight request remains charged."""
    if not db.scalar(select(ai_jobs.c.id).where(ai_jobs.c.id == job["id"], ai_jobs.c.status == "processing",
                     ai_jobs.c.lease_token == job["lease_token"], ai_jobs.c.lease_until > now()).with_for_update()):
        raise ProviderFailure("LEASE_EXPIRED", retry=False)
    advisory(db, f"ai-provider:{provider}")
    day = check_provider_capacity(db, config, provider)
    if not db.execute(update(resumes).where(resumes.c.id == job["resume_id"],
                  resumes.c.ai_requests < config.ai_max_requests_per_resume)
                  .values(ai_requests=resumes.c.ai_requests + 1)).rowcount:
        raise ProviderFailure("ATTEMPTS_EXHAUSTED", retry=False)
    db.execute(insert(ai_provider_days).values(provider=provider, day=day, requests=1).on_conflict_do_update(
        index_elements=[ai_provider_days.c.provider, ai_provider_days.c.day],
        set_={"requests": ai_provider_days.c.requests + 1},
    ))
    db.commit()


def provider_cooldown(db, provider, seconds):
    advisory(db, f"ai-provider:{provider}")
    until = now() + timedelta(seconds=seconds)
    db.execute(insert(ai_provider_cooldowns).values(provider=provider, until=until).on_conflict_do_update(
        index_elements=[ai_provider_cooldowns.c.provider],
        set_={"until": func.greatest(ai_provider_cooldowns.c.until, until)},
    ))
    db.commit()
