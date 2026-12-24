"""Durable, bounded candidate email notification delivery."""
import logging
import random
import signal
from datetime import timedelta
from secrets import token_hex
from threading import Event

from sqlalchemy import and_, or_, select, update

from app.config import get_settings
from app.core import one
from app.database import now, session_factory
from app.database_schema import candidate_notification_outbox
from app.modules.identity.candidate_email import DeliveryError, send_application_notification

log = logging.getLogger(__name__)
LEASE_SECONDS = 90
MAX_ATTEMPTS = 5


def claim(db):
    instant = now()
    row = one(db, select(candidate_notification_outbox).where(or_(
        and_(candidate_notification_outbox.c.status == "queued",
             candidate_notification_outbox.c.next_attempt_at <= instant),
        and_(candidate_notification_outbox.c.status == "sending",
             candidate_notification_outbox.c.lease_until <= instant),
    )).order_by(candidate_notification_outbox.c.next_attempt_at,
                candidate_notification_outbox.c.created_at, candidate_notification_outbox.c.id)
        .limit(1).with_for_update(skip_locked=True))
    if not row:
        db.commit()
        return None
    if row["attempts"] >= MAX_ATTEMPTS:
        db.execute(update(candidate_notification_outbox).where(candidate_notification_outbox.c.id == row["id"])
                   .values(status="failed", lease_token=None, lease_until=None, last_error_code="attempts_exhausted"))
        db.commit()
        return False
    token = token_hex(24)
    db.execute(update(candidate_notification_outbox).where(candidate_notification_outbox.c.id == row["id"])
               .values(status="sending", attempts=row["attempts"] + 1, lease_token=token,
                       lease_until=instant + timedelta(seconds=LEASE_SECONDS), updated_at=instant))
    db.commit()
    return {**row, "lease_token": token, "attempts": row["attempts"] + 1}


def process_one(factory=None, settings=None, sender=send_application_notification):
    factory, settings = factory or session_factory(), settings or get_settings()
    with factory() as db:
        job = claim(db)
    if not job:
        return False
    error_code = None
    try:
        base = settings.candidate_portal_url.rstrip("/")
        locale = job["locale"] if job["locale"] in {"ar", "en"} else "en"
        sender(settings, job["recipient"], locale, job["event_type"], job["payload"],
               f"{base}/{locale}/my-application/")
    except Exception as error:
        error_code = error.code if isinstance(error, DeliveryError) else "delivery_failed"
        log.warning("candidate_notification_failed event=%s category=%s attempt=%s",
                    job["event_type"], error_code, job["attempts"])
    instant = now()
    with factory() as db:
        current = one(db, select(candidate_notification_outbox).where(
            candidate_notification_outbox.c.id == job["id"], candidate_notification_outbox.c.status == "sending",
            candidate_notification_outbox.c.lease_token == job["lease_token"]).with_for_update())
        if not current:
            db.rollback()
            return True
        if error_code is None:
            db.execute(update(candidate_notification_outbox).where(candidate_notification_outbox.c.id == job["id"])
                       .values(status="sent", sent_at=instant, lease_token=None, lease_until=None,
                               last_error_code=None, updated_at=instant))
        else:
            terminal = job["attempts"] >= MAX_ATTEMPTS
            delay = min(3600, 60 * 2 ** min(job["attempts"] - 1, 5)) + random.randint(0, 15)
            db.execute(update(candidate_notification_outbox).where(candidate_notification_outbox.c.id == job["id"])
                       .values(status="failed" if terminal else "queued", next_attempt_at=instant + timedelta(seconds=delay),
                               lease_token=None, lease_until=None, last_error_code=error_code, updated_at=instant))
        db.commit()
    return True


def run(stop: Event, poll_seconds: float = 1.0):
    factory, settings = session_factory(), get_settings()
    while not stop.is_set():
        try:
            if process_one(factory, settings):
                continue
        except Exception as error:
            log.warning("candidate_notification_worker_iteration_failed category=%s", type(error).__name__)
        stop.wait(poll_seconds)


def main():
    logging.basicConfig(level=logging.INFO)
    settings = get_settings()
    stop = Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    run(stop, settings.worker_poll_seconds)


if __name__ == "__main__":
    main()
