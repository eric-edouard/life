"""Priority queues, interactive preemption gate, worker loop, and background maintenance threads."""

from __future__ import annotations

import ctypes
import queue
import sys
import threading
import time
from concurrent.futures import Future
from contextlib import contextmanager


def _app():
    mod = sys.modules.get("app")
    return mod if mod is not None else sys.modules["__main__"]


def _load_qos():
    """macOS's calls to read and set how urgent the calling thread is; None elsewhere."""
    if sys.platform != "darwin":
        return None
    libc = ctypes.CDLL(None)
    return libc.qos_class_self, libc.pthread_set_qos_class_self_np


USER_INTERACTIVE = 0x21  # QOS_CLASS_USER_INTERACTIVE


@contextmanager
def urgent():
    """Runs the calling thread ahead of the Mac's other work. Low priority (`nice`) on that work is not enough: beside 60
    busy processes at 20, a voice print took 3.6 s, and 0.4 s with this (29 Dec 2026)."""
    qos = _app()._qos
    if qos is None:
        yield
        return
    read, change = qos
    before = read() or 0x15  # QOS_CLASS_DEFAULT, for a thread that never had one: macOS refuses "unspecified"
    change(USER_INTERACTIVE, 0)
    try:
        yield
    finally:
        change(before, 0)


class _InteractiveGate:
    def __init__(self, dictation: bool):
        self.dictation = dictation
        self.urgent = _app().urgent()

    def __enter__(self):
        a = _app()
        self.urgent.__enter__()
        with a.interactive_cond:
            a.interactive_active += 1
            a.dictation_active += self.dictation
        return self

    def __exit__(self, *_exc):
        a = _app()
        with a.interactive_cond:
            a.interactive_active = max(0, a.interactive_active - 1)
            a.dictation_active = max(0, a.dictation_active - self.dictation)
            a.interactive_cond.notify_all()
        self.urgent.__exit__(None, None, None)


def interactive_gate(dictation: bool = False):
    return _InteractiveGate(dictation)


def wait_for_interactive_clear(dictation_only: bool = False):
    a = _app()
    with a.interactive_cond:
        if (a.dictation_active if dictation_only else a.interactive_active) == 0:
            return
        if not dictation_only:  # background work, on the worker: its pause is left out of WAIT_SECONDS
            if a.paused_waiters == 0:
                a.paused_since = a.time.monotonic()
            a.paused_waiters += 1
        try:
            while (a.dictation_active if dictation_only else a.interactive_active) > 0:
                a.interactive_cond.wait()
        finally:
            if not dictation_only:
                a.paused_waiters -= 1
                if a.paused_waiters == 0 and a.paused_since is not None:
                    a.paused_seconds += a.time.monotonic() - a.paused_since
                    a.paused_since = None


def paused_total() -> float:
    """The worker's pauses for interactive work so far, the one under way included."""
    a = _app()
    since = a.paused_since
    return a.paused_seconds + (a.time.monotonic() - since if since is not None else 0.0)


def wait_over(began: float, paused_before: float) -> bool:
    """WAIT_SECONDS have passed since `began`, leaving out the worker's pauses for interactive work since."""
    a = _app()
    return a.time.monotonic() - began - (a.paused_total() - paused_before) >= a.WAIT_SECONDS


def enqueue(priority: str, work, future: Future, gone=lambda: False) -> bool:
    """False when that priority's queue is full."""
    a = _app()
    try:
        began, paused_before = a.time.monotonic(), a.paused_total()
        a.waiting[priority].put_nowait((work, future, lambda: a.wait_over(began, paused_before), gone))
    except queue.Full:
        return False
    a.waiting_count.release()
    return True


def next_work():
    """The highest priority's oldest waiting request; blocks while there is none."""
    a = _app()
    a.waiting_count.acquire()
    for line in a.waiting.values():  # one worker takes: what was counted is there
        try:
            return line.get_nowait()
        except queue.Empty:
            continue
    raise AssertionError("counted work missing")


def run_next(models):
    """Runs the next waiting request, or drops it when its caller stopped waiting or hung up. Nothing of
    it (its samples, its answer) outlives the call, so the idle worker holds none."""
    work, future, expired, gone = next_work()
    if gone() or expired():
        future.cancel()
    elif future.set_running_or_notify_cancel():
        try:
            future.set_result(work(models))
        except Exception as error:  # reported to the waiting request, without its traceback's locals (the samples)
            future.set_exception(error.with_traceback(None))


def worker(models):
    a = _app()
    while True:
        a.run_next(models)


def idle_reaper(
    models,
    stop_event: threading.Event | None = None,
    interval: float | None = None,
):
    """Periodically unloads idle models so quiet stretches don't keep GBs pinned in RAM (IDLE_UNLOAD_SECONDS 0
    keeps them), hands back what work freed once it has been quiet for a period (the models kept warm stay), and drops
    an abandoned dictation's words."""
    a = _app()
    trimmed = 0.0
    if interval is None:
        wait = min(30.0, max(1.0, a.IDLE_UNLOAD_SECONDS / 4.0) if a.IDLE_UNLOAD_SECONDS > 0 else 30.0)
    else:
        wait = interval
    while True:
        if stop_event is not None:
            if stop_event.wait(wait):
                return
        else:
            a.time.sleep(wait)
        models.unload_idle()
        if trimmed < models.last_used() <= a.time.monotonic() - wait:
            a._trim_process_memory()
            trimmed = a.time.monotonic()
        a.drop_settled(a.SETTLED_KEPT_SECONDS)
        a.drop_embedded(a.EMBEDDED_KEPT_SECONDS)


def keep_ready(models):
    a = _app()
    while True:
        a.time.sleep(a.READY_SECONDS)
        try:
            models.stay_ready()
        except Exception as error:  # only a slower first preview
            print(f"keeping dictation ready failed: {type(error).__name__}", flush=True)
            return
