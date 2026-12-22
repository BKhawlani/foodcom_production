"""Database-backed cross-worker lock for all Astro compilation."""
import time

from sqlalchemy import text


class astro_build_lock:
    """A session advisory lock is released by PostgreSQL if a worker dies."""
    def __init__(self, factory, timeout: int):
        self.factory = factory
        self.timeout = timeout
        self.connection = None

    def __enter__(self):
        engine = self.factory.kw["bind"]
        self.connection = engine.connect()
        deadline = time.monotonic() + self.timeout
        while time.monotonic() < deadline:
            if self.connection.execute(text("SELECT pg_try_advisory_lock(hashtextextended('foodcom-cms-astro-build', 0))")).scalar():
                return self
            time.sleep(0.5)
        self.connection.close()
        self.connection = None
        raise TimeoutError("ASTRO_BUILD_LOCK_TIMEOUT")

    def __exit__(self, exc_type, exc, traceback):
        if self.connection is not None:
            try:
                self.connection.execute(text("SELECT pg_advisory_unlock(hashtextextended('foodcom-cms-astro-build', 0))"))
            finally:
                self.connection.close()
