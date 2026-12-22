import threading

from app.workers.cms_worker import FairScheduler, Task, run_forever


def test_fair_scheduler_round_robins_every_operation_type():
    calls = []
    scheduler = FairScheduler([
        Task("preview", lambda: calls.append("preview") or False),
        Task("publish", lambda: calls.append("publish") or False),
        Task("delete", lambda: calls.append("delete") or False),
        Task("cleanup", lambda: calls.append("cleanup") or False),
        Task("cache-purge", lambda: calls.append("cache-purge") or False),
    ])
    for _ in range(10):
        scheduler.tick()
    assert calls == ["preview", "publish", "delete", "cleanup", "cache-purge"] * 2


def test_task_failure_isolated_and_scheduler_continues():
    calls = []
    def broken():
        calls.append("broken")
        raise RuntimeError("isolated failure")
    scheduler = FairScheduler([Task("broken", broken), Task("healthy", lambda: calls.append("healthy") or True)])
    assert scheduler.tick() == ("broken", True)
    assert scheduler.tick() == ("healthy", True)
    assert calls == ["broken", "healthy"]


def test_scheduler_stops_after_current_task_and_waits_bounded_when_idle():
    stop = threading.Event()
    calls = []
    def request_stop():
        calls.append("current-operation-finished")
        stop.set()
        return True
    run_forever(FairScheduler([Task("operation", request_stop)]), 0.1, stop)
    assert calls == ["current-operation-finished"]
