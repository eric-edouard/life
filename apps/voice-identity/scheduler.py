"""Priority queues, interactive preemption gate, worker loop, and background maintenance threads."""

from __future__ import annotations

import queue
import threading
import time
from concurrent.futures import Future
from contextlib import contextmanager

import state
from state import _load_qos  # noqa: F401  (re-exported for app facade)

USER_INTERACTIVE = 0x21  # QOS_CLASS_USER_INTERACTIVE


@contextmanager
def urgent():
    """Runs the calling thread ahead of the Mac's other work. Low priority (`nice`) on that work is not enough: beside 60
    busy processes at 20, a voice print took 3.6 s, and 0.4 s with this (29 Dec 2026)."""
    qos = state._qos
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
        self.urgent = urgent()

    def __enter__(self):
        self.urgent.__enter__()
        with state.interactive_cond:
            state.interactive_active += 1
            state.dictation_active += self.dictation
        return self

    def __exit__(self, *_exc):
        with state.interactive_cond:
            state.interactive_active = max(0, state.interactive_active - 1)
            state.dictation_active = max(0, state.dictation_active - self.dictation)
            state.interactive_cond.notify_all()
        self.urgent.__exit__(None, None, None)


def interactive_gate(dictation: bool = False):
    return _InteractiveGate(dictation)


def wait_for_interactive_clear(dictation_only: bool = False):
    with state.interactive_cond:
        if (state.dictation_active if dictation_only else state.interactive_active) == 0:
            return
        if not dictation_only:  # background work, on the worker: its pause is left out of WAIT_SECONDS
            if state.paused_waiters == 0:
                state.paused_since = time.monotonic()
            state.paused_waiters += 1
        try:
            while (state.dictation_active if dictation_only else state.interactive_active) > 0:
                state.interactive_cond.wait()
        finally:
            if not dictation_only:
                state.paused_waiters -= 1
                if state.paused_waiters == 0 and state.paused_since is not None:
                    state.paused_seconds += time.monotonic() - state.paused_since
                    state.paused_since = None


def paused_total() -> float:
    """The worker's pauses for interactive work so far, the one under way included."""
    since = state.paused_since
    return state.paused_seconds + (time.monotonic() - since if since is not None else 0.0)


def wait_over(began: float, paused_before: float) -> bool:
    """WAIT_SECONDS have passed since `began`, leaving out the worker's pauses for interactive work since."""
    return time.monotonic() - began - (paused_total() - paused_before) >= state.WAIT_SECONDS


def enqueue(priority: str, work, future: Future, gone=lambda: False) -> bool:
    """False when that priority's queue is full."""
    try:
        began, paused_before = time.monotonic(), paused_total()
        state.waiting[priority].put_nowait((work, future, lambda: wait_over(began, paused_before), gone))
    except queue.Full:
        return False
    state.waiting_count.release()
    return True


def next_work():
    """The highest priority's oldest waiting request; blocks while there is none."""
    state.waiting_count.acquire()
    for line in state.waiting.values():  # one worker takes: what was counted is there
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
    while True:
        run_next(models)


def idle_reaper(
    models,
    stop_event: threading.Event | None = None,
    interval: float | None = None,
):
    """Periodically unloads idle models so quiet stretches don't keep GBs pinned in RAM (IDLE_UNLOAD_SECONDS 0
    keeps them), hands back what work freed once it has been quiet for a period (the models kept warm stay), and drops
    an abandoned dictation's words."""
    import audio
    import dictation
    import models as model_mod

    trimmed = 0.0
    if interval is None:
        wait = min(30.0, max(1.0, state.IDLE_UNLOAD_SECONDS / 4.0) if state.IDLE_UNLOAD_SECONDS > 0 else 30.0)
    else:
        wait = interval
    while True:
        if stop_event is not None:
            if stop_event.wait(wait):
                return
        else:
            time.sleep(wait)
        models.unload_idle()
        if trimmed < models.last_used() <= time.monotonic() - wait:
            model_mod._trim_process_memory()
            trimmed = time.monotonic()
        dictation.drop_settled(state.SETTLED_KEPT_SECONDS)
        audio.drop_embedded(state.EMBEDDED_KEPT_SECONDS)


def keep_ready(models):
    while True:
        time.sleep(state.READY_SECONDS)
        try:
            models.stay_ready()
        except Exception as error:  # only a slower first preview
            print(f"keeping dictation ready failed: {type(error).__name__}", flush=True)
            return
