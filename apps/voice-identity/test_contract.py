"""No models, no dependencies: the gate runs it with any python3. Run: python3 -m unittest test_contract"""

import gc
import json
import socket
import subprocess
import sys
import textwrap
import threading
import time
import unittest
import weakref
import contextlib
import io
import os
import tempfile
from pathlib import Path
from unittest.mock import Mock, patch
from concurrent.futures import Future
import urllib.error
import urllib.request

import app


class Words(unittest.TestCase):
    def test_tokens_join_into_words_at_a_leading_space(self):
        tokens = [(" To", 2.4, 2.6), ("ut", 2.6, 2.9), (" à", 2.9, 3.2), (" ", 3.2, 3.3), (" fait", 3.5, 3.8)]
        self.assertEqual(
            app.words_of(tokens),
            [
                {"end": 2.9, "start": 2.4, "text": "Tout"},
                {"end": 3.2, "start": 2.9, "text": "à"},
                {"end": 3.8, "start": 3.5, "text": "fait"},
            ],
        )

    def test_a_first_token_without_a_space_still_starts_a_word(self):
        self.assertEqual(app.words_of([("ok", 0.0, 0.2)]), [{"end": 0.2, "start": 0.0, "text": "ok"}])

    def test_standalone_space_separates_the_hour_without_stealing_its_time(self):
        tokens = [(" à", 6.24, 6.4), (" ", 6.4, 6.48), ("8", 6.48, 6.64), ("h", 6.64, 6.7), (",", 6.7, 6.8)]
        words = app.words_of(tokens)
        self.assertEqual(words, [
            {"text": "à", "start": 6.24, "end": 6.4},
            {"text": "8h,", "start": 6.48, "end": 6.8},
        ])
        self.assertEqual(app.fixture_french(" ".join(w["text"] for w in words)), "à 8 heures,")


class Turns(unittest.TestCase):
    def test_setup_counts_only_distinct_speech_and_refuses_hidden_overlap(self):
        rate = app.SAMPLE_RATE
        first = {"start": 0, "end": 5, "speaker": "A"}
        last = {"start": 7, "end": 10, "speaker": "A"}
        other = {"start": 1, "end": 2, "speaker": "B"}
        self.assertEqual(app.setup_ranges([], 10 * rate), [])
        self.assertEqual(app.setup_ranges([first, first], 10 * rate), [])
        self.assertEqual(app.setup_ranges([first, last, other], 10 * rate), [])
        self.assertEqual(app.setup_ranges([first, last], 10 * rate), [(0, 5 * rate), (7 * rate, 10 * rate)])

    def test_the_speaker_keeps_the_floor_until_their_segment_ends(self):
        turns = [
            {"end": 9.0, "speaker": "1", "start": 4.0},
            {"end": 5.0, "speaker": "0", "start": 0.0},
            {"end": 9.0, "speaker": "0", "start": 9.0},
        ]
        self.assertEqual(
            app.exclusive(turns),
            [{"end": 5.0, "speaker": "0", "start": 0.0}, {"end": 9.0, "speaker": "1", "start": 5.0}],
        )

    def test_one_speakers_turns_join_across_a_short_gap(self):
        turns = [
            {"end": 2.0, "speaker": "0", "start": 0.0},
            {"end": 4.0, "speaker": "0", "start": 2.3},
            {"end": 6.0, "speaker": "0", "start": 5.0},
        ]
        self.assertEqual(
            app.exclusive(turns),
            [{"end": 4.0, "speaker": "0", "start": 0.0}, {"end": 6.0, "speaker": "0", "start": 5.0}],
        )

    def test_another_speaker_between_keeps_the_turns_apart(self):
        turns = [
            {"end": 2.0, "speaker": "A", "start": 0.0},
            {"end": 2.3, "speaker": "B", "start": 2.1},
            {"end": 6.0, "speaker": "A", "start": 2.4},
        ]
        self.assertEqual(
            app.exclusive(turns),
            [
                {"end": 2.0, "speaker": "A", "start": 0.0},
                {"end": 2.3, "speaker": "B", "start": 2.1},
                {"end": 6.0, "speaker": "A", "start": 2.4},
            ],
        )

    def test_a_nested_blip_yields_no_turn(self):
        turns = [{"end": 10.0, "speaker": "A", "start": 0.0}, {"end": 5.0, "speaker": "B", "start": 4.0}]
        self.assertEqual(app.exclusive(turns), [{"end": 10.0, "speaker": "A", "start": 0.0}])

    def test_a_crossing_speaker_gets_the_floor_when_the_first_stops(self):
        turns = [{"end": 5.0, "speaker": "A", "start": 0.0}, {"end": 9.0, "speaker": "B", "start": 4.0}]
        self.assertEqual(
            app.exclusive(turns),
            [{"end": 5.0, "speaker": "A", "start": 0.0}, {"end": 9.0, "speaker": "B", "start": 5.0}],
        )

    def test_three_deep_the_earliest_started_keeps_the_floor(self):
        turns = [
            {"end": 6.0, "speaker": "A", "start": 0.0},
            {"end": 8.0, "speaker": "B", "start": 2.0},
            {"end": 5.0, "speaker": "C", "start": 3.0},
        ]
        self.assertEqual(
            [(t["speaker"], t["start"], t["end"]) for t in app.exclusive(turns)],
            [("A", 0.0, 6.0), ("B", 6.0, 8.0)],
        )

    def test_equal_starts_go_to_the_earlier_in_sorted_order(self):
        turns = [{"end": 5.0, "speaker": "A", "start": 0.0}, {"end": 3.0, "speaker": "B", "start": 0.0}]
        self.assertEqual(app.exclusive(turns), [{"end": 5.0, "speaker": "A", "start": 0.0}])

    def test_ranges(self):
        self.assertEqual(app.parse_ranges("[[0, 1.5], [2, 3]]"), [(0, 1.5), (2, 3)])
        for bad in ("[[3, 1]]", "nope", "[]"):
            with self.assertRaises(ValueError):
                app.parse_ranges(bad)


class Http(unittest.TestCase):
    def setUp(self):
        app.Handler.secret = b"s" * 16

        class Local(app.Server):
            address_family = socket.AF_INET  # a build sandbox may have no IPv6

        server = Local(("127.0.0.1", 0), app.Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        self.server_port = server.server_port
        self.url = f"http://127.0.0.1:{server.server_port}"

    def status(self, path, secret="s" * 16, **headers):
        request = urllib.request.Request(self.url + path, b"x", {"X-Identity-Secret": secret, **headers})
        try:
            return urllib.request.urlopen(request).status
        except urllib.error.HTTPError as error:
            return error.code

    def raw_post(self, path, content_length):
        with socket.create_connection(("127.0.0.1", self.server_port), timeout=2.0) as sock:
            sock.settimeout(2.0)
            req = (
                f"POST {path} HTTP/1.1\r\n"
                f"Host: 127.0.0.1\r\n"
                f"X-Identity-Secret: {'s' * 16}\r\n"
                f"Content-Length: {content_length}\r\n"
                f"\r\n"
            ).encode()
            sock.sendall(req)
            # Keep the write side open: if the handler called rfile.read(-1) it would hang until timeout.
            data = sock.recv(4096)
        status_line = data.split(b"\r\n", 1)[0].decode()
        return int(status_line.split()[1])

    def test_health_and_refusals(self):
        self.assertEqual(json.load(urllib.request.urlopen(self.url + "/health")), {"ok": True})
        self.assertEqual(self.status("/transcribe", secret="wrong"), 401)
        self.assertEqual(self.status("/embed-ranges", secret="wrong"), 401)
        self.assertEqual(self.status("/owner-voice", secret="wrong"), 401)
        self.assertEqual(self.raw_post("/owner-voice", "1048577"), 413)
        info = urllib.request.Request(self.url + "/owner-voice", headers={"X-Identity-Secret": "s" * 16})
        self.assertEqual(json.load(urllib.request.urlopen(info)), app.speaker_info())
        self.assertEqual(self.status("/nothing"), 404)
        self.assertEqual(self.status("/transcribe", **{"X-Priority": "urgent"}), 400)
        for bad_length in ("-1", "-42", "+10", "1_0", "abc", ""):
            with self.subTest(content_length=bad_length):
                self.assertEqual(self.raw_post("/transcribe", bad_length), 400)

    def test_warming_answers_once_loaded_and_says_when_it_failed(self):
        warmed = []

        class Fakes:
            def warm(self):
                warmed.append(True)
                if len(warmed) > 1:
                    raise RuntimeError("no file")

        self.assertEqual(self.status("/warm", secret="wrong"), 401)
        with patch.object(app.Handler, "models", None):
            self.assertEqual(self.status("/warm"), 503)
        with patch.object(app.Handler, "models", Fakes()):
            self.assertEqual(self.status("/warm"), 200)
            self.assertEqual(self.status("/warm"), 500)
        self.assertEqual(len(warmed), 2)

    def test_work_past_its_wait_is_a_failure_not_busy(self):
        replies, ran = [], []
        handler = waiting_handler(replies)
        self.addCleanup(handler.caller.close)
        self.addCleanup(handler.connection.close)
        wait, app.WAIT_SECONDS = app.WAIT_SECONDS, 0.05
        self.addCleanup(setattr, app, "WAIT_SECONDS", wait)
        app.Handler.run(handler, lambda models: ran.append(1), lambda result: result)
        self.assertEqual(replies, [504])
        app.run_next(None)  # the worker comes to it only now: its caller is gone, so it never runs
        self.assertEqual(ran, [])

    def test_work_whose_caller_hung_up_before_the_worker_came_never_runs(self):
        ran = []
        handler = waiting_handler([])
        self.addCleanup(handler.connection.close)
        self.assertTrue(app.enqueue("ordinary", lambda models: ran.append(1), Future(), handler.caller_gone))
        handler.caller.close()  # before its handler's next look: the worker sees it first
        app.run_next(None)
        self.assertEqual(ran, [])

    def test_work_whose_handler_closed_its_socket_never_runs_and_the_worker_lives(self):
        ran = []
        handler = waiting_handler([])
        self.addCleanup(handler.caller.close)
        self.assertTrue(app.enqueue("ordinary", lambda models: ran.append(1), Future(), handler.caller_gone))
        handler.connection.close()  # its handler already gave up and closed the socket
        app.run_next(None)  # raises nothing: the one worker keeps going
        self.assertEqual(ran, [])

    def test_work_past_its_wait_when_the_worker_comes_answers_504(self):
        replies, ran = [], []
        handler = waiting_handler(replies)
        self.addCleanup(handler.caller.close)
        self.addCleanup(handler.connection.close)
        wait, app.WAIT_SECONDS = app.WAIT_SECONDS, 0.05
        self.addCleanup(setattr, app, "WAIT_SECONDS", wait)
        waiting = threading.Thread(
            target=app.Handler.run, args=(handler, lambda models: ran.append(1), lambda result: result)
        )
        waiting.start()
        time.sleep(0.1)  # past its wait, before the handler's next look (CALLER_CHECK_SECONDS)
        app.run_next(None)
        waiting.join(5)
        self.assertEqual((replies, ran), ([504], []))

    def test_work_whose_caller_hung_up_while_queued_never_runs(self):
        replies, ran = [], []
        handler = waiting_handler(replies)
        self.addCleanup(handler.connection.close)
        handler.caller.close()
        app.Handler.run(handler, lambda models: ran.append(1), lambda result: result)
        app.run_next(None)
        self.assertEqual((replies, ran), ([], []))

    def test_an_early_caller_gone_mid_run_leaves_the_worker_to_the_final_comparison(self):
        steps, running, release = [], threading.Event(), threading.Event()

        class Audio:
            size = 64_000

            def __getitem__(self, key):
                return self

        def segments(*args, **kwargs):
            steps.append("turns")
            running.set()
            release.wait(5)
            return [{"start": 0, "end": 2, "speaker": "0"}]

        fakes = {
            "read_audio": lambda body: Audio(),
            "clips_of": lambda samples, ranges: [Audio()],
            "speaker_segments": segments,
            "language": lambda *a: steps.append("language") or (None, None),
            "parakeet_tokens_sliced": lambda *a, **k: steps.append("words") or [],
            "embed_once": lambda *a, **k: steps.append("comparison") or [0.0],
            "speaker_pin": lambda: ("made-up", "1"),
        }
        with patch.multiple(app, **fakes):
            worker = threading.Thread(target=lambda: [app.run_next(None) for _ in range(2)], daemon=True)
            worker.start()
            early = socket.create_connection(("127.0.0.1", self.server_port), timeout=5)
            early.sendall((f"POST /transcribe HTTP/1.1\r\nHost: x\r\nX-Identity-Secret: {'s' * 16}\r\n"
                           "X-Early: 1\r\nContent-Length: 1\r\n\r\nx").encode())
            self.assertTrue(running.wait(5))
            early.close()  # he stopped talking: the check drops its early work
            replies = []
            final = threading.Thread(
                target=lambda: replies.append(self.status("/embed-ranges", **{"X-Ranges": "[[0, 2]]"})))
            final.start()
            while app.waiting["ordinary"].empty() and final.is_alive():
                time.sleep(0.01)
            release.set()
            final.join(5)
            worker.join(5)
        self.assertEqual(replies, [200])
        self.assertEqual(steps, ["turns", "comparison"])


def waiting_handler(replies):
    """A handler with a live connection and no worker: what it queues stays queued."""
    handler = object.__new__(app.Handler)
    handler.connection, handler.caller = socket.socketpair()
    handler.reply = lambda status, body, headers=None: replies.append(status)
    return handler


class Admission(unittest.TestCase):
    """The one worker's order: dictation first, then the rest, each in arrival order; nothing cut."""

    def submit(self, priority, work):
        future = Future()
        self.assertTrue(app.enqueue(priority, work, future))
        return future

    def test_work_under_way_finishes_then_dictation_goes_before_older_work(self):
        order, started, release = [], threading.Event(), threading.Event()

        def long_block(models):
            started.set()
            release.wait(5)
            order.append("block")

        thread = threading.Thread(target=app.worker, args=(None,), daemon=True)
        thread.start()
        self.submit("ordinary", long_block)
        started.wait(5)
        first = self.submit("ordinary", lambda models: order.append("first"))
        second = self.submit("ordinary", lambda models: order.append("second"))
        dictation = self.submit("interactive", lambda models: order.append("dictation"))
        release.set()
        for future in (first, second, dictation):
            future.result(5)
        self.assertEqual(order, ["block", "dictation", "first", "second"])
        self.submit("ordinary", stop)
        thread.join(5)

    def test_dictation_has_one_waiting_place_of_its_own(self):
        self.assertTrue(app.enqueue("interactive", lambda models: None, Future()))
        self.assertFalse(app.enqueue("interactive", lambda models: None, Future()))
        for _ in range(app.QUEUE_SIZE):
            self.assertTrue(app.enqueue("ordinary", lambda models: None, Future()))
        self.assertFalse(app.enqueue("ordinary", lambda models: None, Future()))
        for _ in range(app.QUEUE_SIZE + 1):
            app.run_next(None)

    def test_canceled_or_expired_work_is_dropped_before_it_runs(self):
        ran = []
        canceled = self.submit("interactive", lambda models: ran.append("canceled"))
        canceled.cancel()
        app.run_next(None)
        wait, app.WAIT_SECONDS = app.WAIT_SECONDS, 0
        self.addCleanup(setattr, app, "WAIT_SECONDS", wait)
        self.submit("ordinary", lambda models: ran.append("expired"))
        app.run_next(None)
        self.assertEqual(ran, [])

    def test_dropped_work_keeps_no_samples(self):
        class Samples:
            pass

        samples = Samples()
        kept = weakref.ref(samples)

        def dropped(models, samples=samples):
            raise app.CallerGone

        gc.disable()  # freed at once, not whenever the collector next runs
        self.addCleanup(gc.enable)
        future = self.submit("ordinary", dropped)
        del samples, dropped
        app.run_next(None)
        self.assertIsNone(kept())
        self.assertIsInstance(future.exception(0), app.CallerGone)

    def test_the_idle_worker_keeps_no_samples_and_no_answer(self):
        class Samples:
            pass

        class Answer:
            pass

        samples = Samples()
        kept = weakref.ref(samples)
        thread = threading.Thread(target=app.worker, args=(None,), daemon=True)
        thread.start()
        future = self.submit("ordinary", lambda models, samples=samples: Answer())
        del samples
        answered = weakref.ref(future.result(5))
        del future
        gone = time.monotonic() + 5
        while (kept() or answered()) and time.monotonic() < gone:  # the worker is back waiting
            gc.collect()
            time.sleep(0.01)
        self.assertIsNone(kept())
        self.assertIsNone(answered())
        self.submit("ordinary", stop)
        thread.join(5)


class DictatePriorityAndSlicing(unittest.TestCase):
    def test_stitch_tokens_keeps_boundary_continuity_and_monotonic_timestamps(self):
        first = [(" hello", 0.0, 1.0), (" world", 28.5, 29.2), (" edge", 29.4, 29.9)]
        second = [(" world", 28.5, 29.2), (" edge", 29.4, 29.9), (" next", 30.2, 31.0)]
        merged = app.stitch_tokens(first, second, midpoint=29.0)
        self.assertEqual(
            [w["text"] for w in app.words_of(merged)],
            ["hello", "world", "edge", "next"],
        )
        starts = [t[1] for t in merged]
        self.assertEqual(starts, sorted(starts))

    def test_dictate_preempts_multi_slice_background_without_deadlock(self):
        orig_slice = app.PARAKEET_SLICE_SECONDS
        orig_overlap = app.PARAKEET_OVERLAP_SECONDS
        app.PARAKEET_SLICE_SECONDS = 2.0
        app.PARAKEET_OVERLAP_SECONDS = 0.5
        self.addCleanup(setattr, app, "PARAKEET_SLICE_SECONDS", orig_slice)
        self.addCleanup(setattr, app, "PARAKEET_OVERLAP_SECONDS", orig_overlap)

        order = []
        slice0_started = threading.Event()
        release_slice0 = threading.Event()

        class FakeParakeet:
            def tokens(self, samples):
                if len(samples) == int(0.5 * app.SAMPLE_RATE):
                    order.append("interactive")
                    return [(" hi", 0.0, 0.4)]
                idx = len([x for x in order if x.startswith("bg:")])
                order.append(f"bg:{idx}")
                if idx == 0:
                    slice0_started.set()
                    release_slice0.wait(2.0)
                return [(" word", 0.2, 0.8)]

        class FakeModels:
            parakeet = FakeParakeet()

        bg_samples = [0.0] * int(4.0 * app.SAMPLE_RATE)
        interactive_samples = [0.0] * int(0.5 * app.SAMPLE_RATE)
        bg_thread = threading.Thread(
            target=lambda: app.parakeet_tokens_sliced(FakeModels(), bg_samples, yield_to_interactive=True)
        )
        bg_thread.start()
        self.assertTrue(slice0_started.wait(2.0))

        # Launch interactive dictate while slice 0 holds parakeet_lock; release slice 0 so interactive jumps ahead of slice 1.
        interactive_result = {}
        i_thread = threading.Thread(
            target=lambda: interactive_result.update(
                {"out": app.dictate(FakeModels(), interactive_samples, preview=True)}
            )
        )
        i_thread.start()
        time.sleep(0.05)
        release_slice0.set()
        i_thread.join(2.0)
        bg_thread.join(2.0)

        self.assertFalse(i_thread.is_alive())
        self.assertFalse(bg_thread.is_alive())
        self.assertEqual(order[0], "bg:0")
        self.assertEqual(order[1], "interactive")
        self.assertIn("bg:1", order[2:])
        self.assertEqual(interactive_result["out"]["words"], [{"end": 0.4, "start": 0.0, "text": "hi"}])
        self.assertEqual(interactive_result["out"]["phrases"], [])
        self.assertEqual(app.interactive_active, 0)

    def test_dictate_goes_before_the_next_slice_of_an_interactive_transcribe(self):
        orig_slice = app.PARAKEET_SLICE_SECONDS
        orig_overlap = app.PARAKEET_OVERLAP_SECONDS
        app.PARAKEET_SLICE_SECONDS = 2.0
        app.PARAKEET_OVERLAP_SECONDS = 0.5
        self.addCleanup(setattr, app, "PARAKEET_SLICE_SECONDS", orig_slice)
        self.addCleanup(setattr, app, "PARAKEET_OVERLAP_SECONDS", orig_overlap)

        order = []
        slice0_started = threading.Event()
        release_slice0 = threading.Event()

        class FakeParakeet:
            def tokens(self, samples):
                if len(samples) == int(0.5 * app.SAMPLE_RATE):
                    order.append("dictation")
                    return [(" hi", 0.0, 0.4)]
                idx = len([x for x in order if x.startswith("wake:")])
                order.append(f"wake:{idx}")
                if idx == 0:
                    slice0_started.set()
                    release_slice0.wait(2.0)
                return [(" word", 0.2, 0.8)]

        class FakeModels:
            parakeet = FakeParakeet()

        def wake():
            # The handler's interactive /transcribe: inside the gate, yielding to dictation alone.
            with app.interactive_gate():
                app.parakeet_tokens_sliced(FakeModels(), [0.0] * int(4.0 * app.SAMPLE_RATE), yield_to_dictation=True)

        wake_thread = threading.Thread(target=wake)
        wake_thread.start()
        self.assertTrue(slice0_started.wait(2.0))
        # Dictation is in its gate but not yet at Parakeet when the wake's slice ends: the wake still lets it go first.
        late = iter([True])

        def gone():
            if next(late, False):
                time.sleep(0.2)
            return False

        dictation = threading.Thread(
            target=lambda: app.dictate(FakeModels(), [0.0] * int(0.5 * app.SAMPLE_RATE), preview=True, gone=gone)
        )
        dictation.start()
        time.sleep(0.05)
        self.assertEqual(app.dictation_active, 1)
        release_slice0.set()
        dictation.join(2.0)
        wake_thread.join(2.0)

        self.assertFalse(dictation.is_alive())
        self.assertFalse(wake_thread.is_alive())
        self.assertEqual(order[:2], ["wake:0", "dictation"])
        self.assertIn("wake:1", order[2:])
        self.assertEqual((app.interactive_active, app.dictation_active), (0, 0))

    def test_an_interactive_transcribe_waits_for_dictation_before_its_speaker_pass(self):
        waits = []

        class Stop(Exception):
            pass

        class FakeModels:
            @property
            def processor(self):
                waits.append("nemotron")
                raise Stop

        torch = type(sys)("torch")
        torch.inference_mode = contextlib.nullcontext
        with patch.dict(sys.modules, {"torch": torch}), \
             patch.object(app, "wait_for_interactive_clear", lambda **kw: waits.append(kw)):
            # The interactive /transcribe's pass: it yields to dictation alone.
            with self.assertRaises(Stop):
                app.speaker_segments(FakeModels(), [0.0], False, yield_to_dictation=True)
            # Owner setup's pass, inside its own gate, waits on nothing.
            with self.assertRaises(Stop):
                app.speaker_segments(FakeModels(), [0.0], preemptible=False)
        self.assertEqual(waits, [{"dictation_only": True}, "nemotron", "nemotron"])

    def test_the_wait_limit_leaves_out_the_workers_pause_for_interactive_work(self):
        wait, app.WAIT_SECONDS = app.WAIT_SECONDS, 0.1
        self.addCleanup(setattr, app, "WAIT_SECONDS", wait)
        began, paused_before = time.monotonic(), app.paused_total()
        with app.interactive_gate():
            worker = threading.Thread(target=app.wait_for_interactive_clear)  # the background work, paused
            worker.start()
            time.sleep(0.3)
            self.assertFalse(app.wait_over(began, paused_before))  # past 0.1 s, all of it paused
        worker.join(2.0)
        self.assertFalse(app.wait_over(began, paused_before))
        time.sleep(0.15)
        self.assertTrue(app.wait_over(began, paused_before))

    def test_dictate_preview_skips_language_and_final_runs_clip_language(self):
        lang_calls = []
        orig_scores = app.language_scores
        app.language_scores = lambda models, samples: lang_calls.append(len(samples)) or {"en": 0.99, "fr": 0.004, "th": 0.0}
        self.addCleanup(setattr, app, "language_scores", orig_scores)
        self.addCleanup(setattr, app, "levels_of", app.levels_of)
        app.levels_of = lambda samples: [0.0] * int(len(samples) / app.SAMPLE_RATE / app.LEVEL_SECONDS)

        class FakeParakeet:
            def tokens(self, samples):
                return [(" test", 0.0, 0.5)]

        class FakeModels:
            parakeet = FakeParakeet()

        samples = [0.0] * int(2.0 * app.SAMPLE_RATE)
        preview = app.dictate(FakeModels(), samples, preview=True)
        self.assertEqual(lang_calls, [])
        self.assertEqual(preview["phrases"], [])
        self.assertEqual(preview["words"], [{"end": 0.5, "start": 0.0, "text": "test"}])

        # The composer's own previews judge their newest seconds alone.
        long = app.dictate(FakeModels(), [0.0] * int(9.0 * app.SAMPLE_RATE), preview=True, resumable=True)
        app.drop_settled()
        self.assertEqual([p["language"] for p in long["phrases"]], ["en"])
        self.assertEqual(lang_calls, [int(app.PREVIEW_JUDGED_SECONDS * app.SAMPLE_RATE)])
        lang_calls.clear()

        final = app.dictate(FakeModels(), samples, preview=False)
        self.assertEqual(len(lang_calls), 1)
        self.assertEqual(final["phrases"], [{"language": "en", "scores": {"en": 0.99, "fr": 0.004, "th": 0.0}, "worded": True}])

    def test_interactive_transcribe_preempts_background_and_releases_gate(self):
        import io
        import urllib.request
        from http.server import ThreadingHTTPServer

        orig_read_audio = app.read_audio
        orig_transcribe = app.transcribe
        orig_models = app.Handler.models
        orig_secret = app.Handler.secret
        self.addCleanup(setattr, app, "read_audio", orig_read_audio)
        self.addCleanup(setattr, app, "transcribe", orig_transcribe)
        self.addCleanup(setattr, app.Handler, "models", orig_models)
        self.addCleanup(setattr, app.Handler, "secret", orig_secret)

        calls = []

        def fake_transcribe(models, samples, *, preemptible=True, gone=lambda: False):
            calls.append((preemptible, app.interactive_active, callable(gone)))
            if samples == "boom":
                raise RuntimeError("boom")
            if samples == "gone":
                raise app.CallerGone()
            if preemptible:
                app.wait_for_interactive_clear()
            return {"durationSeconds": 1.0, "models": {}, "turns": [], "words": []}

        app.read_audio = lambda body: body.decode()
        app.transcribe = fake_transcribe
        app.Handler.secret = b"test-secret"
        app.Handler.models = object()

        server = ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        url = f"http://127.0.0.1:{server.server_port}/transcribe"

        def post(body: bytes, priority: str = "interactive"):
            req = urllib.request.Request(
                url,
                data=body,
                headers={"X-Identity-Secret": "test-secret", "X-Priority": priority},
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=2) as res:
                    return res.status
            except urllib.error.HTTPError as err:
                return err.code

        # Interactive /transcribe runs directly under interactive_gate() with preemptible=False (no self-deadlock).
        self.assertEqual(post(b"ok"), 200)
        self.assertEqual(calls[-1], (False, 1, True))
        self.assertEqual(app.interactive_active, 0)

        # Exception inside interactive /transcribe still releases interactive_active.
        self.assertEqual(post(b"boom"), 500)
        self.assertEqual(app.interactive_active, 0)

        # CallerGone closes cleanly (RemoteDisconnected, never HTTP 500) and releases interactive_active.
        import http.client

        with self.assertRaises(http.client.RemoteDisconnected):
            req = urllib.request.Request(
                url,
                data=b"gone",
                headers={"X-Identity-Secret": "test-secret", "X-Priority": "interactive"},
                method="POST",
            )
            urllib.request.urlopen(req, timeout=2)
        self.assertEqual(app.interactive_active, 0)

        # When models is None, interactive /transcribe returns 503 and leaves interactive_active at 0.
        app.Handler.models = None
        self.assertEqual(post(b"ok"), 503)
        self.assertEqual(app.interactive_active, 0)

    def test_interactive_embed_ranges_bypasses_worker_without_self_deadlock_and_handles_caller_gone(self):
        from http.server import ThreadingHTTPServer

        class FakeClip:
            size = 16_000

        seen = []

        def fake_embed_once(_models, _clip, *, keep):
            seen.append((keep, app.interactive_active))
            if len(seen) == 2:
                raise app.CallerGone()
            return [0.0] * app.DIMENSIONS

        server = ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        self.addCleanup(server.shutdown)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}/embed-ranges"

        with (
            patch.object(app, "read_audio", lambda _body: "audio"),
            patch.object(app, "clips_of", lambda _samples, _ranges: [FakeClip()]),
            patch.object(app, "embed_once", fake_embed_once),
            patch.object(app, "speaker_pin", lambda: ("m", "r")),
            patch.object(app, "enqueue", side_effect=AssertionError("interactive /embed-ranges must not queue")),
            patch.object(app.Handler, "secret", b"test-secret"),
            patch.object(app.Handler, "models", object()),
        ):
            req = urllib.request.Request(
                url,
                data=b"ok",
                headers={
                    "X-Identity-Secret": "test-secret",
                    "X-Priority": "interactive",
                    "X-Ranges": "[[0,1]]",
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=2) as res:
                self.assertEqual(res.status, 200)
                body = json.loads(res.read())
            self.assertEqual(len(body["embeddings"]), 1)
            # Regression (30 Dec 2026): each pause of a 50 s "Hey Life" compared every turn again, up to 5 s a check.
            self.assertEqual(seen[0], (True, 1))
            self.assertEqual(app.interactive_active, 0)

            # CallerGone closes cleanly (RemoteDisconnected, never HTTP 500) and releases interactive_active.
            import http.client

            with self.assertRaises(http.client.RemoteDisconnected):
                urllib.request.urlopen(req, timeout=2)
            self.assertEqual(app.interactive_active, 0)

    def test_owner_setup_bypasses_the_backlog_and_never_waits_on_its_own_gate(self):
        from http.server import ThreadingHTTPServer

        def segments(models, samples, preemptible=True):
            self.assertFalse(preemptible)
            self.assertEqual(app.interactive_active, 1)
            return [{"start": 0, "end": 10, "speaker": "one"}]

        clip = unittest.mock.MagicMock(size=10 * app.SAMPLE_RATE)
        numpy = unittest.mock.MagicMock()
        numpy.concatenate.return_value = clip
        with (patch.object(app.Handler, "secret", b"test-secret"),
              patch.object(app.Handler, "models", object()),
              patch.object(app, "read_audio", return_value=clip) as decode,
              patch.object(app, "speaker_segments", segments),
              patch.object(app, "wait_for_interactive_clear", side_effect=AssertionError),
              patch.object(app, "enqueue", return_value=False),
              patch.dict(sys.modules, {"numpy": numpy}),
              patch.object(app, "embed", return_value=[1.0]),
              ThreadingHTTPServer(("127.0.0.1", 0), app.Handler) as server):
            threading.Thread(target=server.handle_request, daemon=True).start()
            req = urllib.request.Request(
                f"http://127.0.0.1:{server.server_port}/owner-voice", data=b"clip",
                headers={"X-Identity-Secret": "test-secret", "X-Priority": "interactive"})
            with urllib.request.urlopen(req, timeout=3) as response:
                self.assertEqual(json.load(response)["durationSeconds"], 10)
            decode.assert_called_once_with(b"clip", setup=True)
            self.assertEqual(app.interactive_active, 0)

    def test_dictate_gate_releases_on_exception_and_caller_gone(self):
        class FailingParakeet:
            def tokens(self, samples):
                raise RuntimeError("boom")

        class FakeModels:
            parakeet = FailingParakeet()

        with self.assertRaises(RuntimeError):
            app.dictate(FakeModels(), [0.0] * 100, preview=True)
        self.assertEqual(app.interactive_active, 0)
        self.assertIsNone(app.dictate(FakeModels(), [0.0] * 100, preview=True, gone=lambda: True))
        self.assertEqual(app.interactive_active, 0)


class ResumedDictation(unittest.TestCase):
    """A composer recording is heard on from its settled words; anything else is heard whole."""

    def setUp(self):
        import array

        self.heard = heard = []
        self.judged = judged = []

        class FakeParakeet:
            """Hears a word a second, named by the second it starts, with a long pause after every fifth."""

            def tokens(self, samples):
                heard.append(len(samples) / app.SAMPLE_RATE)
                rate = app.SAMPLE_RATE
                first = next((i for i in range(1, len(samples)) if samples[i] != samples[i - 1]), rate) % rate
                return [
                    (f" w{int(samples[i])}", i / rate, i / rate + (0.5 if samples[i] % 5 == 4 else 0.9))
                    for i in range(first, len(samples) - rate + 1, rate)
                ]

        class FakeModels:
            parakeet = FakeParakeet()

        self.models = FakeModels()
        self.recording = lambda seconds, of=0: array.array(
            "f", [of + i // app.SAMPLE_RATE for i in range(seconds * app.SAMPLE_RATE)])
        original = app.language_scores
        app.language_scores = lambda models, samples: judged.append(len(samples) / app.SAMPLE_RATE) or {"en": 1.0}
        self.addCleanup(setattr, app, "language_scores", original)
        levels = app.levels_of
        app.levels_of = lambda samples: self.levels(len(samples) // (app.SAMPLE_RATE // 10))
        self.levels = lambda count: [0.0] * count
        self.addCleanup(setattr, app, "levels_of", levels)
        app.drop_settled()
        self.addCleanup(app.drop_settled)

    def dictate(self, samples, **how):
        out = app.dictate(self.models, samples, **how)
        return [w["text"] for w in out["words"]], out

    def words(self, seconds, of=0):
        return [f"w{of + i}" for i in range(seconds)]

    def test_previews_hear_only_the_tail_while_the_final_hears_the_whole_recording(self):
        for seconds in range(1, 58):
            said, _ = self.dictate(self.recording(seconds), preview=True, resumable=True)
            self.assertEqual(said, self.words(seconds))
        self.assertLess(max(self.heard), 25)
        self.assertLessEqual(max(self.judged), 15)
        self.heard.clear()
        self.judged.clear()
        said, out = self.dictate(self.recording(58), resumable=True)
        self.assertEqual(said, self.words(58))
        self.assertEqual([w["start"] for w in out["words"]], sorted(w["start"] for w in out["words"]))
        self.assertEqual(self.heard[0], 58)
        self.assertEqual({p["language"] for p in out["phrases"]}, {"en"})
        self.assertEqual(app.settled, app.Settled())  # the final leaves nothing behind

    def test_a_final_recovers_sentences_that_an_earlier_preview_dropped(self):
        class DroppingPreviewParakeet:
            def tokens(self, samples):
                rate = app.SAMPLE_RATE
                duration = len(samples) // rate
                # Simulate Parakeet dropping the first sentence during a mid-recording preview (21s)
                # while hearing every sentence when given the complete recording (24s).
                start = 10 if duration == 21 else 0
                return [
                    (f" w{int(samples[i])}", i / rate, i / rate + (0.5 if samples[i] % 5 == 4 else 0.9))
                    for i in range(start * rate, len(samples) - rate + 1, rate)
                ]

        class DroppingModels:
            parakeet = DroppingPreviewParakeet()

        preview_out = app.dictate(DroppingModels(), self.recording(21), preview=True, resumable=True)
        self.assertEqual([w["text"] for w in preview_out["words"]], self.words(21)[10:])
        self.assertGreater(app.settled.samples, 0)
        final_out = app.dictate(DroppingModels(), self.recording(24), resumable=True)
        self.assertEqual([w["text"] for w in final_out["words"]], self.words(24))

    def test_another_recording_is_heard_whole(self):
        self.dictate(self.recording(30), preview=True, resumable=True)
        self.assertGreater(app.settled.samples, 0)
        said, _ = self.dictate(self.recording(40, of=100), resumable=True)
        self.assertEqual((said, self.heard[-1]), (self.words(40, of=100), 40))

    def test_an_expired_start_is_heard_again(self):
        self.dictate(self.recording(30), preview=True, resumable=True)
        app.settled = app.settled._replace(at=time.monotonic() - app.SETTLED_KEPT_SECONDS - 1)
        self.dictate(self.recording(31), preview=True, resumable=True)
        self.assertEqual(self.heard[-1], 31)

    def test_a_hey_life_preview_neither_uses_nor_changes_what_is_settled(self):
        self.dictate(self.recording(30), preview=True, resumable=True)
        kept = app.settled
        said, _ = self.dictate(self.recording(30), preview=True)
        self.assertEqual((said, self.heard[-1]), (self.words(30), 30))
        self.assertIs(app.settled, kept)
        app.drop_settled()
        self.dictate(self.recording(30), preview=True)
        self.assertEqual(app.settled, app.Settled())

    def judge(self, sounds, seconds, words=None, noise=0.0):
        """The lengths judged when there is sound during `sounds` alone, with a word every second of it or `words`."""
        self.judged.clear()
        self.levels = lambda count: [1.0 if any(a <= (i + 0.5) / 10 < b for a, b in sounds) else noise for i in range(count)]
        starts = words if words is not None else [a + i for a, b in sounds for i in range(int(b - a))]
        words = [{"start": s, "end": s + 0.8, "text": "w"} for s in starts]
        self.phrases = app.judged_phrases(self.models, self.recording(seconds), words, 0, seconds * app.SAMPLE_RATE)
        return [round(s, 1) for s in self.judged]

    def test_each_phrase_is_judged_alone_and_a_short_one_with_its_neighbor(self):
        self.assertEqual(self.judge([(0, 9), (10, 13)], 13), [9, 3])  # 9 s of English, 3 s of Thai
        self.assertEqual(self.judge([(0, 1), (2, 6), (7, 8)], 8), [8])
        self.assertEqual(self.judge([(0, 32)], 32), [15, 15, 15])
        self.assertEqual(self.judge([(0, 5)], 5, words=[]), [5])

    def test_a_words_time_over_a_pause_joins_no_phrases(self):
        self.assertEqual(self.judge([(0, 9), (10, 13), (14, 20)], 20, words=[*range(20)]), [9, 3, 6])

    def test_sound_without_words_is_judged_and_quiet_is_not(self):
        spoken = [*range(9), *range(13, 20)]
        self.assertEqual(self.judge([(0, 9), (13, 20)], 20, words=spoken), [9, 7])
        self.assertEqual(self.judge([(0, 9), (10, 11.5), (13, 20)], 20, words=spoken), [9, 1.5, 7])
        # A short last phrase never joins it.
        self.assertEqual(self.judge([(0, 9), (10, 11.2), (12, 13.5)], 14, words=[*range(9), 12]), [9, 1.2, 1.5])
        self.assertEqual([p["worded"] for p in self.phrases], [True, False, True])

    def test_a_pause_in_a_noisy_room_still_parts_phrases(self):
        self.assertEqual(self.judge([(0, 9), (10, 13), (14, 20)], 20, noise=0.5), [9, 3, 6])

    def test_sound_without_words_across_a_settled_pause_is_judged_whole(self):
        """The widest pause is where words settle, and where a sentence Parakeet wrote nothing for is."""
        words = [(f"w{i}", i, i + 0.9) for i in range(40) if i not in (12, 13, 14)]

        def tokens(samples):
            # The window's place: its first whole second, by the recording's own values.
            origin = samples[-1] + 1 - len(samples) / app.SAMPLE_RATE
            return [(f" {t}", a - origin, b - origin) for t, a, b in words if a >= origin and b <= samples[-1] + 1]

        self.models.parakeet.tokens = tokens
        # Quiet, a second of sound with no words, quiet.
        app.levels_of = lambda samples: [
            float(samples[i] not in (12, 14)) for i in range(0, len(samples) - 1599, 1600)]
        self.dictate(self.recording(21), preview=True, resumable=True)
        self.assertAlmostEqual(app.settled.samples / app.SAMPLE_RATE, 13.45, 2)
        self.assertAlmostEqual(app.settled.judged / app.SAMPLE_RATE, 11.9, 2)
        self.judged.clear()
        said, _ = self.dictate(self.recording(22), resumable=True)
        self.assertEqual(said, [t for t, _, b in words if b <= 22])
        self.assertIn(1.0, [round(s, 1) for s in self.judged])

    def test_a_word_whose_time_moves_over_the_settled_point_lands_once(self):
        def words(*said):
            return [{"text": t, "start": a, "end": a + 0.4} for t, a in said]

        settled = app.Settled(samples=int(10.5 * app.SAMPLE_RATE), words=tuple(words(("so", 9.6), ("very", 10.25))))
        after = lambda *said: [w["text"] for w in app.words_after(settled, words(*said))]
        self.assertEqual(after(("Very,", 10.2), ("nice", 10.42)), ["nice"])  # a filter by time would lose "nice"
        self.assertEqual(after(("very", 10.52), ("nice", 10.9)), ["nice"])  # and here say "very" twice
        self.assertEqual(after(("very", 10.25), ("very", 10.65), ("nice", 11.0)), ["very", "nice"])
        self.assertEqual(after(("vary", 10.1), ("nice", 10.6)), ["nice"])


class VoicesAlreadyCompared(unittest.TestCase):
    def test_the_same_audio_is_compared_once_and_forgotten_after(self):
        heard = []
        app.drop_embedded()
        with patch.object(app, "embed", lambda models, clip: heard.append(clip) or [float(len(heard))]):
            # A call for no ask keeps nothing.
            self.assertEqual(app.embed_once(None, b"a background voice", keep=False), [1.0])
            self.assertEqual(app.embedded, {})
            self.assertEqual(app.embed_once(None, b"his turn so far..", keep=True), [2.0])
            self.assertEqual(app.embed_once(None, b"his turn so far..", keep=False), [2.0])
            # One more sample, anyone's: heard anew.
            self.assertEqual(app.embed_once(None, b"his turn so far..!", keep=True), [3.0])
            later = time.monotonic() + app.EMBEDDED_KEPT_SECONDS - 1
            with patch.object(app.time, "monotonic", lambda: later):
                app.drop_embedded(app.EMBEDDED_KEPT_SECONDS)
                self.assertEqual(len(app.embedded), 2)
            later += 2
            with patch.object(app.time, "monotonic", lambda: later):
                app.drop_embedded(app.EMBEDDED_KEPT_SECONDS)
                self.assertEqual(app.embedded, {})
            for i in range(app.EMBEDDED_MOST + 3):
                app.embed_once(None, b"clip %d." % i + b"." * 20, keep=True)
            self.assertEqual(len(app.embedded), app.EMBEDDED_MOST)
        app.drop_embedded()

    def test_work_whose_caller_left_stops_at_its_next_step(self):
        steps, left = [], []

        def segments(models, samples, *args, **kwargs):
            steps.append("turns")
            left.append(True)  # hung up while the turns were heard: the final check is waiting behind
            return [{"start": 0, "end": 2, "speaker": "0"}]

        with (patch.object(app, "speaker_segments", segments),
              patch.object(app, "language", lambda *a: steps.append("language")),
              patch.object(app, "parakeet_tokens_sliced", lambda *a, **k: steps.append("words"))):
            with self.assertRaises(app.CallerGone):
                app.transcribe(None, b"x" * 64_000, gone=lambda: bool(left))
        self.assertEqual(steps, ["turns"])


class IdleUnload(unittest.TestCase):
    def setUp(self):
        self.short = False  # never this computer's own memory
        signal = patch.object(app, "_memory_signal", lambda: lambda: self.short)
        signal.start()
        self.addCleanup(signal.stop)

    def _fake_models(self, *, runtime="mlx"):
        loads = {"speaker": 0, "voxlingua": 0, "nemotron": 0, "parakeet": 0}
        refs: dict[str, list[weakref.ref]] = {k: [] for k in loads}

        class FakeModel:
            def __init__(self, name):
                self.name = name

            def tokens(self, samples):
                return [(" ok", 0.0, 0.3)]

        def make(name):
            def load():
                loads[name] += 1
                if name == "nemotron":
                    pair = (FakeModel("processor"), FakeModel("nemotron"))
                    refs[name].append(weakref.ref(pair[1]))
                    return pair
                obj = FakeModel(name)
                refs[name].append(weakref.ref(obj))
                return obj

            return load

        locks = {name: threading.RLock() for name in loads}
        models = app.Models(
            loaders={name: make(name) for name in loads},
            runtime=runtime,
            eager=True,
            locks=locks,
        )
        return models, loads, refs, locks

    def test_unloads_idle_models_releases_refs_and_reloads_on_demand(self):
        models, loads, refs, _locks = self._fake_models(runtime="mlx")
        self.assertEqual(loads, {"speaker": 1, "voxlingua": 1, "nemotron": 1, "parakeet": 1})
        self.assertEqual(models.loaded_names(), {"speaker", "voxlingua", "nemotron", "parakeet"})

        mlx_clears = []
        orig_clear = app._clear_mlx_cache
        app._clear_mlx_cache = lambda: mlx_clears.append(1)
        self.addCleanup(setattr, app, "_clear_mlx_cache", orig_clear)

        # Not idle yet: nothing unloaded.
        now = time.monotonic()
        self.assertEqual(models.unload_idle(now=now + 10.0, idle_seconds=300.0), [])
        self.assertEqual(len(models.loaded_names()), 4)
        self.assertEqual(mlx_clears, [])

        # Past idle threshold: all 4 unload, strong references drop, MLX cache cleared once.
        unloaded = models.unload_idle(now=now + 305.0, idle_seconds=300.0)
        self.assertEqual(set(unloaded), {"speaker", "voxlingua", "nemotron", "parakeet"})
        self.assertEqual(models.loaded_names(), set())
        self.assertEqual(mlx_clears, [1])
        for name in refs:
            self.assertIsNone(refs[name][0]())

        # Accessing parakeet reloads only parakeet transparently.
        out = app.dictate(models, [0.0] * int(0.5 * app.SAMPLE_RATE), preview=True)
        self.assertEqual(out["words"], [{"end": 0.3, "start": 0.0, "text": "ok"}])
        self.assertEqual(loads["parakeet"], 2)
        self.assertEqual(loads["nemotron"], 1)
        self.assertEqual(models.loaded_names(), {"parakeet"})

        # Accessing processor/nemotron loads both together in one slot.
        _ = models.processor
        _ = models.nemotron
        self.assertEqual(loads["nemotron"], 2)

    def test_warming_loads_only_what_idling_unloaded_and_keeps_it(self):
        models, loads, _refs, _locks = self._fake_models(runtime="onnx")
        _ = models.parakeet
        models._last_used["parakeet"] += 600.0  # the live words used it meanwhile
        models.unload_idle(now=time.monotonic() + 305.0, idle_seconds=300.0)
        self.assertEqual(models.loaded_names(), {"parakeet"})
        models.warm()
        self.assertEqual(loads, {"speaker": 2, "voxlingua": 2, "nemotron": 2, "parakeet": 1})
        # A minute of talking later nothing is idle, so the voice check finds them loaded.
        self.assertEqual(models.unload_idle(now=time.monotonic() + 120.0, idle_seconds=300.0), [])
        models.warm()
        self.assertEqual(loads, {"speaker": 2, "voxlingua": 2, "nemotron": 2, "parakeet": 1})

    def test_live_words_are_heard_while_another_model_still_loads(self):
        loading, loaded = threading.Event(), threading.Event()

        class Parakeet:
            def tokens(self, samples):
                return [(" ok", 0.0, 0.3)]

        def slow():
            loading.set()
            loaded.wait(10.0)
            return (object(), object())

        names = ("parakeet", "nemotron", "speaker", "voxlingua")
        models = app.Models(
            loaders={"parakeet": Parakeet, "nemotron": slow, "speaker": object, "voxlingua": object},
            runtime="onnx", eager=False, locks={name: threading.RLock() for name in names},
        )
        warming = threading.Thread(target=models.warm)
        warming.start()
        self.assertTrue(loading.wait(10.0))
        try:
            heard = app.dictate(models, [0.0] * app.SAMPLE_RATE, preview=True)
            self.assertEqual([w["text"] for w in heard["words"]], ["ok"])
            self.assertTrue(warming.is_alive())
        finally:
            loaded.set()
            warming.join(10.0)
        self.assertEqual(models.loaded_names(), set(names))

    def test_composer_dictation_keeps_its_models_loaded_for_a_day(self):
        import os
        import tempfile

        models, _loads, _refs, _locks = self._fake_models(runtime="onnx")
        original = app.DICTATED_AT
        self.addCleanup(setattr, app, "DICTATED_AT", original)
        with tempfile.TemporaryDirectory() as folder:
            app.DICTATED_AT = os.path.join(folder, ".dictated")
            app.note_dictation()
            later = time.monotonic() + 305.0
            self.assertEqual(set(models.unload_idle(now=later, idle_seconds=300.0)), {"speaker", "nemotron"})
            yesterday = time.time() - app.DICTATION_WARM_SECONDS - 1
            os.utime(app.DICTATED_AT, (yesterday, yesterday))
            self.assertEqual(set(models.unload_idle(now=later, idle_seconds=300.0)), {"parakeet", "voxlingua"})

    def test_short_of_memory_lets_idle_dictation_models_go_and_stops_staying_ready(self):
        stays = []
        models, _loads, _refs, _locks = self._fake_models(runtime="onnx")
        models.parakeet.stay_ready = lambda: stays.append(True)
        original = app.DICTATED_AT
        self.addCleanup(setattr, app, "DICTATED_AT", original)
        with tempfile.TemporaryDirectory() as folder:
            app.DICTATED_AT = os.path.join(folder, ".dictated")
            app.note_dictation()
            self.short = True
            models.stay_ready()
            self.assertEqual(stays, [])
            # Used within the idle window: kept, however short memory is.
            self.assertEqual(models.unload_idle(now=time.monotonic() + 120.0, idle_seconds=300.0), [])
            later = time.monotonic() + 305.0
            self.short = False
            self.assertEqual(set(models.unload_idle(now=later, idle_seconds=300.0)), {"speaker", "nemotron"})
            self.short = True
            self.assertEqual(set(models.unload_idle(now=later, idle_seconds=300.0)), {"parakeet", "voxlingua"})

    def test_a_memory_signal_that_cannot_be_read_is_not_short(self):
        def fails():
            raise OSError("unreadable")

        with patch.object(app, "_memory_signal", lambda: fails):
            self.assertFalse(app.short_of_memory())

    def test_parakeet_stays_ready_only_while_dictation_is_in_use_and_it_is_free(self):
        import os
        import tempfile

        stays = []

        class Parakeet:
            def stay_ready(self):
                stays.append(True)

        locks = {"parakeet": threading.RLock()}
        models = app.Models(loaders={"parakeet": Parakeet}, runtime="onnx", eager=False, locks=locks)
        original = app.DICTATED_AT
        self.addCleanup(setattr, app, "DICTATED_AT", original)
        with tempfile.TemporaryDirectory() as folder:
            app.DICTATED_AT = os.path.join(folder, ".dictated")
            app.note_dictation()
            models.stay_ready()
            self.assertEqual((stays, models.loaded_names()), ([], set()))  # never loads it
            _ = models.parakeet
            used = dict(models._last_used)
            models.stay_ready()
            self.assertEqual((len(stays), models._last_used), (1, used))
            with locks["parakeet"]:
                other = threading.Thread(target=models.stay_ready)
                other.start()
                other.join(2.0)
                self.assertFalse(other.is_alive())
            self.assertEqual(len(stays), 1)
            os.remove(app.DICTATED_AT)
            models.stay_ready()
            self.assertEqual(len(stays), 1)

    def test_active_slot_held_by_another_thread_is_not_unloaded(self):
        models, _loads, _refs, locks = self._fake_models(runtime="onnx")
        held = threading.Event()
        release = threading.Event()

        def hold_parakeet():
            with locks["parakeet"]:
                held.set()
                release.wait(2.0)

        t = threading.Thread(target=hold_parakeet)
        t.start()
        self.assertTrue(held.wait(2.0))
        try:
            unloaded = models.unload_idle(now=time.monotonic() + 600.0, idle_seconds=300.0)
            self.assertNotIn("parakeet", unloaded)
            self.assertEqual(set(unloaded), {"speaker", "voxlingua", "nemotron"})
            self.assertEqual(models.loaded_names(), {"parakeet"})
        finally:
            release.set()
            t.join(2.0)

    def test_zero_idle_seconds_disables_unloading(self):
        models, _loads, _refs, _locks = self._fake_models(runtime="onnx")
        self.assertEqual(models.unload_idle(now=time.monotonic() + 9999.0, idle_seconds=0.0), [])
        self.assertEqual(len(models.loaded_names()), 4)

    def test_trim_process_memory_calls_malloc_zone_pressure_relief_on_darwin(self):
        calls = []

        class FakeRelief:
            argtypes = None
            restype = None

            def __call__(self, zone, goal):
                calls.append((zone, goal))
                return 0

        blocks, freed = iter(range(1, 1000)), []
        fake_malloc = Mock(side_effect=lambda size: next(blocks))

        class FakeLib:
            malloc_zone_pressure_relief = FakeRelief()
            malloc = fake_malloc
            free = Mock(side_effect=freed.append)

        with (
            patch.object(app.sys, "platform", "darwin"),
            patch.object(app.ctypes, "CDLL", return_value=FakeLib()) as cdll,
        ):
            app._trim_process_memory()
        cdll.assert_called_once_with(None)
        self.assertEqual(calls, [(None, 0)])
        # Every block that pushed a used one out is freed in its turn.
        self.assertEqual(freed, list(range(1, 1 + fake_malloc.call_count)))
        self.assertGreater(len(freed), 0)

    def test_idle_reaper_trims_once_after_work_and_keeps_warm_models(self):
        models, _loads, _refs, _locks = self._fake_models(runtime="onnx")
        trims = []
        stop_event = threading.Event()
        with (
            patch.object(app, "IDLE_UNLOAD_SECONDS", 0.0),
            patch.object(app, "_trim_process_memory", side_effect=lambda: trims.append(1)),
        ):
            reaper = threading.Thread(target=app.idle_reaper, args=(models, stop_event, 0.02), daemon=True)
            reaper.start()
            try:
                for expected in (1, 2):
                    deadline = time.monotonic() + 2.0
                    while len(trims) < expected and time.monotonic() < deadline:
                        time.sleep(0.01)
                    time.sleep(0.15)
                    self.assertEqual(len(trims), expected)
                    models.touch("parakeet")
            finally:
                stop_event.set()
                reaper.join(timeout=2.0)
        self.assertEqual(len(models.loaded_names()), 4)

    def test_idle_reaper_thread_unloads_and_stops_cleanly(self):
        models, _loads, _refs, _locks = self._fake_models(runtime="onnx")
        orig_idle = app.IDLE_UNLOAD_SECONDS
        app.IDLE_UNLOAD_SECONDS = 0.02
        self.addCleanup(setattr, app, "IDLE_UNLOAD_SECONDS", orig_idle)

        stop_event = threading.Event()
        reaper = threading.Thread(target=app.idle_reaper, args=(models, stop_event, 0.01), daemon=True)
        reaper.start()
        deadline = time.monotonic() + 2.0
        while models.loaded_names() and time.monotonic() < deadline:
            time.sleep(0.01)
        stop_event.set()
        reaper.join(2.0)
        self.assertFalse(reaper.is_alive())
        self.assertEqual(models.loaded_names(), set())

    def test_startup_models_runs_subprocess_self_check_and_starts_lazy_when_unloading_enabled(self):
        calls: list[str] = []
        created: list[bool] = []

        def fake_models(*, eager: bool):
            created.append(eager)
            return "lazy-models"

        got = app.startup_models(
            idle_seconds=300.0,
            run_self_check=lambda: calls.append("subprocess"),
            make_models=fake_models,
            check_in_process=lambda _m: calls.append("in-process"),
        )
        self.assertEqual(got, "lazy-models")
        self.assertEqual(calls, ["subprocess"])
        self.assertEqual(created, [False])

    def test_startup_models_keeps_eager_in_process_when_unloading_disabled(self):
        calls: list[str] = []
        created: list[bool] = []

        def fake_models(*, eager: bool):
            created.append(eager)
            return "eager-models"

        got = app.startup_models(
            idle_seconds=0.0,
            run_self_check=lambda: calls.append("subprocess"),
            make_models=fake_models,
            check_in_process=lambda _m: calls.append("in-process"),
        )
        self.assertEqual(got, "eager-models")
        self.assertEqual(calls, ["in-process"])
        self.assertEqual(created, [True])


def stop(models):
    """Ends a test's worker thread: not an Exception, so not handed to the future."""
    raise SystemExit


class ParakeetChoice(unittest.TestCase):
    def test_no_choice_keeps_each_runtimes_default_in_the_shared_folder(self):
        self.assertEqual(app.parakeet_pin("onnx", ""), (app.PARAKEET_ONNX["ultra"], "parakeet"))
        self.assertEqual(app.parakeet_pin("mlx", ""), (app.PARAKEET_MLX, "parakeet"))

    def test_a_chosen_onnx_model_is_pinned_in_a_folder_of_its_id_and_full_revision(self):
        for choice, repo, expected_files, expected_quant in (
            ("ultra", "maaaaat/parakeet-ultra-onnx", app.PARAKEET_ONNX_INT8_FILES, "int8"),
            ("v3", "istupakov/parakeet-tdt-0.6b-v3-onnx", app.PARAKEET_ONNX_FILES, None),
        ):
            (found, revision, files), folder = app.parakeet_pin("onnx", choice)
            self.assertEqual(found, repo)
            self.assertRegex(revision, r"^[0-9a-f]{40}$")
            self.assertEqual(folder, f"parakeet-{choice}-{revision}")
            self.assertEqual(files, expected_files)
            self.assertEqual(app.parakeet_quantization("onnx", choice), expected_quant)
        self.assertEqual(app.PARAKEET_ONNX["ultra"][1], "b21e41758e4fdcfeb90a7a9020db8728aa3a9b6d")
        self.assertEqual(app.PARAKEET_ONNX["v3"][1], "12905fe4f1766394867ef901b8ef4673a1f4fe2b")
        self.assertEqual(app.parakeet_quantization("onnx", ""), "int8")
        self.assertIsNone(app.parakeet_quantization("mlx", ""))

    def test_an_unknown_choice_or_a_choice_off_onnx_fails_loudly(self):
        for runtime, choice in (("onnx", "large"), ("mlx", "ultra"), ("mlx", "v3"), ("cuda", "")):
            with self.assertRaises(ValueError):
                app.parakeet_pin(runtime, choice)

    def test_only_parakeet_moves_to_the_chosen_folder(self):
        with patch.object(app, "MODEL_DIR", "/m"), patch.object(app, "PARAKEET_FOLDER", "parakeet-v3-abc"):
            self.assertEqual(app.model_path("parakeet"), os.path.join("/m", "parakeet-v3-abc"))
            self.assertEqual(app.model_path("voxlingua"), os.path.join("/m", "voxlingua"))


def heard_fixture(**changes) -> dict:
    heard = {
        "durationSeconds": 10.6,
        "models": {},
        "turns": [
            {"end": 5.0, "language": "en", "scores": {"en": 0.9, "fr": 0.05, "th": 0.0}, "speaker": "0", "start": 0.2},
            {"end": 10.5, "language": "fr", "scores": {"en": 0.1, "fr": 0.8, "th": 0.0}, "speaker": "1", "start": 5.2},
        ],
        "words": [
            {"end": 0.5 + i * 0.4, "start": 0.3 + i * 0.4, "text": w}
            for i, w in enumerate("The weather mountains morning books window.".split())
        ]
        + [
            {"end": 5.7 + i * 0.4, "start": 5.5 + i * 0.4, "text": w}
            for i, w in enumerate("Au marché, heures pain travail.".split())
        ],
    }
    heard.update(changes)
    return heard


class RecognitionOnly(unittest.TestCase):
    """The mode is read once at import, so each case runs in a Python of its own."""

    def python(self, code, **env):
        kept = {k: v for k, v in os.environ.items() if not k.startswith(("LIFE_SPEECH_", "SPEECH_"))}
        return subprocess.run(
            [sys.executable, "-c", code], env={**kept, **env}, cwd=Path(app.__file__).parent, capture_output=True,
            text=True, timeout=60,
        )

    def passes(self, code):
        done = self.python(textwrap.dedent(code), LIFE_SPEECH_MODE="recognition")
        self.assertEqual(done.returncode, 0, done.stderr)

    def test_it_downloads_verifies_and_loads_the_speaker_model_alone(self):
        self.passes("""
            import os, sys, tempfile
            from pathlib import Path
            from types import SimpleNamespace
            from unittest.mock import patch
            import app
            asked, loaded = [], []
            with tempfile.TemporaryDirectory() as root, patch.object(app, "MODEL_DIR", root):
                assert app.missing_models() == ["mect-b2"]
                def snapshot_download(repo, *, revision, local_dir, allow_patterns):
                    asked.append(repo)
                    Path(local_dir).mkdir()
                    Path(local_dir, *allow_patterns).write_bytes(b"weights")
                    Path(app.antspeaker_path()).mkdir()
                with patch.dict(sys.modules, huggingface_hub=SimpleNamespace(snapshot_download=snapshot_download)):
                    app.download()
                assert asked == ["AntResearch/AntSpeaker"], asked
                assert app.missing_models() == []
                there = dict.fromkeys(("soundfile", "torch", "torchaudio"), SimpleNamespace())
                with patch.dict(sys.modules, **there, onnx_asr=None, onnxruntime=None):
                    app.verify()
                with patch.dict(sys.modules, {**there, "torch": None}):
                    try:
                        app.verify()
                    except ImportError:
                        pass
                    else:
                        raise AssertionError("verified without its runtime")
            def load(name):
                return lambda: loaded.append(name) or name
            app.Models(loaders={n: load(n) for n in ("speaker", "voxlingua", "nemotron", "parakeet")})
            assert loaded == ["speaker"], loaded
        """)

    def test_it_serves_recognition_and_refuses_what_transcribes(self):
        self.passes("""
            import json, socket, threading, urllib.error, urllib.request
            import app
            app.Handler.secret = b"s" * 16
            app.Handler.models = object()
            app.read_audio = lambda data, **_: (_ for _ in ()).throw(ValueError("read"))
            app.Server.address_family = socket.AF_INET
            server = app.Server(("127.0.0.1", 0), app.Handler)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            def status(path, body=b"x", secret="s" * 16):
                request = urllib.request.Request(
                    f"http://127.0.0.1:{server.server_port}{path}", body, {"X-Identity-Secret": secret})
                try:
                    return urllib.request.urlopen(request, timeout=10).status
                except urllib.error.HTTPError as error:
                    return error.code
            assert status("/health", None) == 200
            assert status("/owner-voice", None) == 200
            assert status("/embed-ranges") == 400  # its audio is read, so it is served
            for path in ("/transcribe", "/dictate", "/owner-voice", "/warm"):
                assert status(path) == 409, path
                assert status(path, secret="wrong") == 401, path
        """)

    def test_an_unknown_mode_fails_loudly(self):
        done = self.python("import app", LIFE_SPEECH_MODE="voices")
        self.assertNotEqual(done.returncode, 0)
        self.assertIn("LIFE_SPEECH_MODE", done.stderr)

    def test_the_offline_check_needs_its_two_voices_told_apart(self):
        samples = [0.0] * (11 * app.SAMPLE_RATE)
        for second, fine in (([0.0, 1.0], True), ([1.0, 0.0], False)):
            voices = iter(([1.0, 0.0], [0.9, 0.1], second))
            with patch.object(app, "embed", lambda models, clip: next(voices)):
                self.assertEqual(app.voice_problems(None, samples) == [], fine)


class FixtureProof(unittest.TestCase):
    def test_only_the_fixtures_spoken_hour_can_use_french_short_form(self):
        for text in ("8h", "8 h", "8 H", "8h,", "9h", "18h", "8h30", "8", "h", ""):
            heard = heard_fixture()
            next(w for w in heard["words"] if w["text"] == "heures")["text"] = text
            self.assertEqual(not app.fixture_problems(heard), text in ("8h", "8 h", "8 H", "8h,"), text)

    def test_the_fixture_as_heard_passes(self):
        self.assertEqual(app.fixture_problems(heard_fixture()), [])

    def test_a_wrong_language_or_a_lost_word_fails_by_count_without_naming_words(self):
        swapped = heard_fixture()
        swapped["turns"][1]["language"] = "en"
        self.assertTrue(app.fixture_problems(swapped))
        lost = heard_fixture()
        lost["words"] = [w for w in lost["words"] if w["text"] != "pain"]
        problems = app.fixture_problems(lost)
        self.assertEqual(problems, ["fr: 3 of 4 expected words"])
        disagree = heard_fixture()
        disagree["turns"][0]["scores"] = {"en": 0.1, "fr": 0.9, "th": 0.0}
        self.assertEqual(app.fixture_problems(disagree), ["language scores disagree with the turns' languages"])

    def test_times_outside_the_audio_backwards_or_overlapping_fail(self):
        for change in (
            lambda h: h["words"][0].update(start=-0.1),
            lambda h: h["words"][0].update(end=0.1),
            lambda h: h["words"][-1].update(end=11.0),
            lambda h: h["words"][3].update(start=0.0, end=0.1),
            lambda h: h["turns"][1].update(start=4.0),
            lambda h: h["words"][0].update(start=float("nan")),
        ):
            heard = heard_fixture()
            change(heard)
            self.assertTrue(app.timing_problems(heard))


class Check(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.TemporaryDirectory()
        self.addCleanup(self.root.cleanup)
        pin, folder = app.parakeet_pin("onnx", "v3")
        for patcher in (
            patch.object(app, "MODEL_DIR", self.root.name),
            patch.dict(app.MODELS, parakeet=pin),
            patch.object(app, "PARAKEET_FOLDER", folder),
            patch.dict(os.environ),
            patch.object(app, "self_check", lambda models: None),
            patch.object(app, "read_audio", lambda data: data),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        for name, (_repo, _rev, files) in app.MODELS.items():
            Path(app.model_path(name)).mkdir(parents=True)
            for f in files:
                (Path(app.model_path(name)) / f.replace("*", "model")).write_bytes(b"weights")
        Path(app.antspeaker_path()).mkdir()

    def test_setup_verifies_files_and_cpu_without_loading_models(self):
        from types import SimpleNamespace

        quieted = []
        runtime = SimpleNamespace(
            disable_telemetry_events=lambda: quieted.append(os.environ["ORT_DISABLE_TELEMETRY"]),
            get_available_providers=lambda: ["CPUExecutionProvider"],
        )
        with patch.dict("sys.modules", onnx_asr=SimpleNamespace(load_model=object), onnxruntime=runtime):
            app.verify()
            self.assertEqual(quieted, ["1"])
            runtime.get_available_providers = lambda: []
            with self.assertRaisesRegex(SystemExit, "CPU"):
                app.verify()
            (Path(app.model_path("parakeet")) / "encoder-model.onnx.data").write_bytes(b"")
            with self.assertRaisesRegex(SystemExit, "parakeet"):
                app.verify()

    def run_check(self, heard=None):
        out, err = io.StringIO(), io.StringIO()
        with patch.object(app, "transcribe", lambda models, samples, **_: heard or heard_fixture()):
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = app.check(load=object)
        return code, out.getvalue() + err.getvalue()

    def test_passes_offline_and_prints_no_word(self):
        code, printed = self.run_check()
        self.assertEqual(code, 0, printed)
        self.assertIn("check passed", printed)
        self.assertEqual(os.environ["HF_HUB_OFFLINE"], "1")
        for word in ("weather", "marché", "travail", "window"):
            self.assertNotIn(word, printed.lower())

    def test_wrong_words_exit_nonzero_without_naming_them(self):
        heard = heard_fixture()
        heard["words"] = heard["words"][:2]
        code, printed = self.run_check(heard)
        self.assertEqual(code, 1)
        self.assertIn("check failed", printed)
        self.assertNotIn("weather", printed.lower())

    def test_a_missing_model_file_fails_before_loading(self):
        os.remove(Path(app.model_path("parakeet")) / "encoder-model.onnx.data")

        def never():
            raise AssertionError("loaded")

        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.assertEqual(app.check(load=never), 1)
        self.assertIn("parakeet", err.getvalue())

    def test_a_model_that_raises_exits_nonzero(self):
        def broken():
            raise RuntimeError("no session")

        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(app.check(load=broken), 1)
        self.assertIn("RuntimeError", err.getvalue())
        self.assertNotIn("no session", err.getvalue())

    def test_the_fixture_ships_beside_app(self):
        self.assertTrue(app.FIXTURE.is_file())


class TranscribeSpeedups(unittest.TestCase):
    def test_x_languages_zero_skips_voxlingua_without_loading_it(self):
        class Audio:
            size = 64_000

            def __getitem__(self, key):
                return self

        lang_calls = []

        def fake_lang(*_args):
            lang_calls.append(True)
            return ("en", {"en": 0.9, "fr": 0.05, "th": 0.05})

        with (
            patch.object(app, "speaker_segments", lambda *_a, **_k: [{"start": 0.0, "end": 2.0, "speaker": "0"}]),
            patch.object(app, "language", fake_lang),
            patch.object(app, "parakeet_tokens_sliced", lambda *_a, **_k: [(" hello", 0.1, 0.5)]),
        ):
            skipped = app.transcribe(None, Audio(), languages=False)
            self.assertEqual(lang_calls, [])
            self.assertEqual(skipped["turns"][0]["language"], None)
            self.assertEqual(skipped["turns"][0]["scores"], None)
            self.assertNotIn("voxlingua", skipped["models"])

            full = app.transcribe(None, Audio(), languages=True)
            self.assertEqual(len(lang_calls), 1)
            self.assertEqual(full["turns"][0]["language"], "en")
            self.assertIn("voxlingua", full["models"])

    def test_mlx_runs_parakeet_in_parallel_with_nemotron_and_onnx_or_low_memory_stays_sequential(self):
        class Audio:
            size = 64_000

            def __getitem__(self, key):
                return self

        class FakeRuntimeModels:
            def __init__(self, runtime: str):
                self._runtime = runtime

        nemotron_entered = threading.Event()
        parakeet_entered = threading.Event()
        overlapped = []

        def fake_segments(*_a, **_k):
            nemotron_entered.set()
            if parakeet_entered.wait(0.3):
                overlapped.append("nemotron_saw_parakeet")
            return [{"start": 0.0, "end": 2.0, "speaker": "0"}]

        def fake_parakeet(*_a, **_k):
            parakeet_entered.set()
            if nemotron_entered.wait(0.3):
                overlapped.append("parakeet_saw_nemotron")
            return [(" hi", 0.1, 0.4)]

        with (
            patch.object(app, "speaker_segments", fake_segments),
            patch.object(app, "parakeet_tokens_sliced", fake_parakeet),
            patch.object(app, "short_of_memory", lambda: False),
        ):
            heard = app.transcribe(FakeRuntimeModels("mlx"), Audio(), languages=False)
            self.assertEqual(heard["words"], [{"start": 0.1, "end": 0.4, "text": "hi"}])
            self.assertEqual(len(overlapped), 2)

        # ONNX stays sequential (both run on CPU).
        order = []
        with (
            patch.object(app, "speaker_segments", lambda *_a, **_k: order.append("nemotron") or []),
            patch.object(app, "parakeet_tokens_sliced", lambda *_a, **_k: order.append("parakeet") or []),
            patch.object(app, "short_of_memory", lambda: False),
        ):
            app.transcribe(FakeRuntimeModels("onnx"), Audio(), languages=False)
            self.assertEqual(order, ["nemotron", "parakeet"])

        # Short of memory stays sequential even on MLX.
        order.clear()
        with (
            patch.object(app, "speaker_segments", lambda *_a, **_k: order.append("nemotron") or []),
            patch.object(app, "parakeet_tokens_sliced", lambda *_a, **_k: order.append("parakeet") or []),
            patch.object(app, "short_of_memory", lambda: True),
        ):
            app.transcribe(FakeRuntimeModels("mlx"), Audio(), languages=False)
            self.assertEqual(order, ["nemotron", "parakeet"])

    def test_parallel_mlx_joins_parakeet_thread_when_nemotron_fails(self):
        class Audio:
            size = 64_000

            def __getitem__(self, key):
                return self

        class FakeRuntimeModels:
            _runtime = "mlx"

        parakeet_finished = threading.Event()

        def failing_segments(*_a, **_k):
            raise RuntimeError("nemotron boom")

        def slow_parakeet(*_a, **_k):
            time.sleep(0.05)
            parakeet_finished.set()
            return []

        with (
            patch.object(app, "speaker_segments", failing_segments),
            patch.object(app, "parakeet_tokens_sliced", slow_parakeet),
            patch.object(app, "short_of_memory", lambda: False),
        ):
            with self.assertRaisesRegex(RuntimeError, "nemotron boom"):
                app.transcribe(FakeRuntimeModels(), Audio(), languages=False)
            self.assertTrue(parakeet_finished.is_set())

    def test_parallel_mlx_surfaces_parakeet_error_instead_of_caller_gone(self):
        class Audio:
            size = 64_000

            def __getitem__(self, key):
                return self

        class FakeRuntimeModels:
            _runtime = "mlx"

        parakeet_failed = threading.Event()

        def segments(*_a, **_k):
            parakeet_failed.wait(1.0)
            return [{"start": 0.0, "end": 2.0, "speaker": "0"}]

        def failing_parakeet(*_a, **_k):
            parakeet_failed.set()
            raise RuntimeError("mlx oom")

        with (
            patch.object(app, "speaker_segments", segments),
            patch.object(app, "parakeet_tokens_sliced", failing_parakeet),
            patch.object(app, "short_of_memory", lambda: False),
        ):
            with self.assertRaisesRegex(RuntimeError, "mlx oom"):
                app.transcribe(FakeRuntimeModels(), Audio(), languages=False)

    @unittest.skipUnless(sys.platform == "darwin", "macOS alone has these classes")
    def test_interactive_work_runs_urgent_and_the_thread_gets_its_class_back(self):
        """Regression (29 Dec 2026): beside three booting simulators a "Hey Life" voice check took 9 to 28 s."""
        read = app._qos[0]
        before = read() or 0x15
        with app.interactive_gate():
            self.assertEqual(read(), app.USER_INTERACTIVE)
            with app.urgent():  # a voice print inside the gate
                self.assertEqual(read(), app.USER_INTERACTIVE)
            self.assertEqual(read(), app.USER_INTERACTIVE)
        self.assertEqual(read(), before)
        with self.assertRaises(ValueError), app.interactive_gate():
            raise ValueError
        self.assertEqual(read(), before)
        self.assertEqual(app.interactive_active, 0)

    def test_parallel_mlx_both_threads_pause_and_resume_under_interactive_gate(self):
        class Audio:
            size = 64_000

            def __getitem__(self, key):
                return self

        class FakeRuntimeModels:
            _runtime = "mlx"

        entered = [threading.Event(), threading.Event()]

        def segments(*_a, **_k):
            entered[0].set()
            app.wait_for_interactive_clear(dictation_only=False)
            return [{"start": 0.0, "end": 2.0, "speaker": "0"}]

        def parakeet(*_a, **_k):
            entered[1].set()
            app.wait_for_interactive_clear(dictation_only=False)
            return [(" ok", 0.1, 0.3)]

        with (
            patch.object(app, "speaker_segments", segments),
            patch.object(app, "parakeet_tokens_sliced", parakeet),
            patch.object(app, "short_of_memory", lambda: False),
        ):
            result = []
            errors = []

            def run_bg():
                try:
                    result.append(app.transcribe(FakeRuntimeModels(), Audio(), languages=False))
                except BaseException as err:
                    errors.append(err)

            with app.interactive_gate(dictation=True):
                bg = threading.Thread(target=run_bg)
                bg.start()
                self.assertTrue(entered[0].wait(1.0))
                self.assertTrue(entered[1].wait(1.0))
                time.sleep(0.05)  # both threads are blocked inside wait_for_interactive_clear
            bg.join(2.0)
            self.assertEqual(errors, [])
            self.assertEqual(len(result), 1)
            self.assertEqual(result[0]["words"], [{"start": 0.1, "end": 0.3, "text": "ok"}])
            self.assertEqual(app.paused_waiters, 0)
            self.assertIsNone(app.paused_since)


class OfflineGuards(unittest.TestCase):
    def test_main_enforces_hf_offline_env_before_serving_and_verify(self):
        with (
            patch.object(sys, "argv", ["app.py", "verify"]),
            patch.object(app.check_mod, "verify", return_value=None) as verify,
            patch.dict(
                os.environ,
                {"HF_DATASETS_OFFLINE": "0", "HF_HUB_OFFLINE": "0", "TRANSFORMERS_OFFLINE": "0"},
                clear=False,
            ),
        ):
            app.main()
            verify.assert_called_once()
            self.assertEqual(os.environ["HF_HUB_OFFLINE"], "1")
            self.assertEqual(os.environ["TRANSFORMERS_OFFLINE"], "1")
            self.assertEqual(os.environ["HF_DATASETS_OFFLINE"], "1")

    def test_load_nemotron_passes_local_files_only(self):
        calls = []

        class FakeModel:
            def eval(self):
                return self

        class FakeTransformers:
            class AutoProcessor:
                @staticmethod
                def from_pretrained(path, **kwargs):
                    calls.append(("processor", path, kwargs))
                    return "proc"

            class AutoModelForAudioFrameClassification:
                @staticmethod
                def from_pretrained(path, **kwargs):
                    calls.append(("model", path, kwargs))
                    return FakeModel()

        with (
            patch.dict(sys.modules, {"transformers": FakeTransformers}),
            patch.object(app.models_mod, "_ensure_torch_threads", lambda: None),
        ):
            proc, _model = app.models_mod._default_loaders("onnx")["nemotron"]()
        self.assertEqual(proc, "proc")
        self.assertEqual(
            calls,
            [
                ("processor", app.model_path("nemotron"), {"local_files_only": True}),
                ("model", app.model_path("nemotron"), {"local_files_only": True}),
            ],
        )


if __name__ == "__main__":
    unittest.main()
