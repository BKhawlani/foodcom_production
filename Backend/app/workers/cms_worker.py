"""Fair single-process scheduler for durable CMS operations."""
import fcntl
import logging
import os
import signal
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

from app.config import get_settings
from app.database import session_factory
from app.workers import (cms_cache_purge_worker, cms_preview_worker, cms_publisher_worker,
                         cms_revision_deletion_worker)

log = logging.getLogger("cms-worker")


@dataclass(frozen=True)
class Task:
    name: str
    run: Callable[[], bool | None]


class FairScheduler:
    """Runs one task per tick in round-robin order; a bad task cannot stop later tasks."""
    def __init__(self, tasks: list[Task]):
        if not tasks:
            raise ValueError("At least one CMS worker task is required")
        self.tasks = tasks
        self.cursor = 0

    def tick(self) -> tuple[str, bool]:
        task = self.tasks[self.cursor]
        self.cursor = (self.cursor + 1) % len(self.tasks)
        try:
            return task.name, bool(task.run())
        except Exception as error:
            log.exception("CMS task failed task=%s category=%s", task.name, type(error).__name__)
            return task.name, True


def _release_operation(config, handler):
    path = config.cms_website_dist_root / ".release-operation.lock"
    with path.open("a+") as stream:
        os.chmod(path, 0o600)
        fcntl.flock(stream.fileno(), fcntl.LOCK_EX)
        try:
            return handler()
        finally:
            fcntl.flock(stream.fileno(), fcntl.LOCK_UN)


def tasks(factory=None, config=None) -> list[Task]:
    factory = factory or session_factory()
    config = config or get_settings()
    return [
        Task("preview-cleanup", lambda: (cms_preview_worker.cleanup(factory), False)[1]),
        Task("preview", lambda: cms_preview_worker.run_once(factory)),
        Task("publication-and-rollback", lambda: _release_operation(
            config, lambda: cms_publisher_worker.run_once(factory))),
        Task("revision-deletion", lambda: _release_operation(
            config, lambda: cms_revision_deletion_worker.run_once(factory, config))),
        Task("cache-purge", lambda: cms_cache_purge_worker.run_once(factory, config)),
    ]


def prepare_storage(config):
    config.cms_preview_root.mkdir(parents=True, exist_ok=True)
    config.cms_website_dist_root.mkdir(parents=True, exist_ok=True)
    root = config.cms_website_dist_root
    for name in ("releases", "staging"):
        path = root / name
        if path.is_symlink():
            raise RuntimeError("Website distribution root is unsafe")
        path.mkdir(exist_ok=True)
    cms_publisher_worker.repair_website_dist_permissions(root)


def run_forever(scheduler: FairScheduler, poll_seconds: float, stop: threading.Event):
    idle_ticks = 0
    while not stop.is_set():
        _, worked = scheduler.tick()
        if worked:
            idle_ticks = 0
        else:
            idle_ticks += 1
            if idle_ticks >= len(scheduler.tasks):
                stop.wait(max(0.1, poll_seconds))
                idle_ticks = 0


def main():
    logging.basicConfig(level=logging.INFO)
    config = get_settings()
    prepare_storage(config)
    lock_path = config.cms_website_dist_root / ".cms-worker.lock"
    lock = lock_path.open("a+")
    os.chmod(lock_path, 0o600)
    fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    stop = threading.Event()
    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    signal.signal(signal.SIGINT, lambda *_: stop.set())
    scheduler = FairScheduler(tasks(session_factory(), config))
    log.info("CMS worker started; one operation slot, %d fair tasks", len(scheduler.tasks))
    try:
        run_forever(scheduler, config.worker_poll_seconds, stop)
    finally:
        fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
        lock.close()
        log.info("CMS worker stopped")


if __name__ == "__main__":
    main()
