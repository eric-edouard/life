"""HTTP server and request handler for the speech service."""

from __future__ import annotations

import hmac
import json
import select
import socket
import time
from concurrent.futures import CancelledError, Future
from concurrent.futures import TimeoutError as FutureTimeout
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import audio
import dictation
import models as model_mod
import scheduler
import state


class Handler(BaseHTTPRequestHandler):
    secret = b""
    models = None

    def do_GET(self):
        if self.path == "/owner-voice":
            if not hmac.compare_digest(self.headers.get("X-Identity-Secret", "").encode(), self.secret):
                return self.reply(401, {"error": "unauthorized"})
            return self.reply(200, audio.speaker_info())
        if self.path == "/health":
            self.reply(200, {"ok": True})
        else:
            self.reply(404, {"error": "not found"})

    def do_POST(self):
        if self.path not in ("/embed-ranges", "/transcribe", "/dictate", "/owner-voice", "/warm"):
            return self.reply(404, {"error": "not found"})
        given = self.headers.get("X-Identity-Secret", "").encode()
        if not hmac.compare_digest(given, self.secret):
            return self.reply(401, {"error": "unauthorized"})
        raw_length = self.headers.get("Content-Length")
        if raw_length is None:
            length = 0
        else:
            stripped = raw_length.strip()
            if not stripped.isascii() or not stripped.isdigit():
                return self.reply(400, {"error": "invalid Content-Length"})
            length = int(stripped)
        if length > (1024 * 1024 if self.path == "/owner-voice" else state.MAX_OGG_BYTES):
            return self.reply(413, {"error": "body too large"})
        priority = self.headers.get("X-Priority", "ordinary")
        if priority not in state.waiting:
            return self.reply(400, {"error": "X-Priority must be interactive or ordinary"})
        body = self.rfile.read(length)
        early = self.headers.get("X-Early") == "1"
        if not state.TRANSCRIBES and self.path != "/embed-ranges":
            return self.reply(409, {"error": "this service only recognizes voices"})
        try:
            if self.path == "/warm":
                if self.models is None:
                    return self.reply(503, {"error": "busy"}, {"Retry-After": state.RETRY_AFTER})
                try:
                    self.models.warm()
                except Exception as error:
                    return self.reply(500, {"error": type(error).__name__})
                return self.reply(200, {"ok": True})
            if self.path == "/dictate":
                samples = audio.read_audio(body)
                if self.models is None:
                    return self.reply(503, {"error": "busy"}, {"Retry-After": state.RETRY_AFTER})
                preview = self.headers.get("X-Preview") == "1"
                resumable = self.headers.get("X-Resumable") == "1"
                if resumable:
                    model_mod.note_dictation()
                try:
                    heard = dictation.dictate(
                        self.models, samples, preview=preview, resumable=resumable, gone=self.caller_gone
                    )
                except Exception as error:
                    return self.reply(500, {"error": type(error).__name__})
                if heard is None:
                    return None
                return self.reply(200, heard)
            if self.path in ("/transcribe", "/owner-voice"):
                setup = self.path == "/owner-voice"
                languages = not early and self.headers.get("X-Languages") != "0"
                samples = audio.read_audio(body, setup=True) if setup else audio.read_audio(body)
                if setup or priority == "interactive":
                    if self.models is None:
                        return self.reply(503, {"error": "busy"}, {"Retry-After": state.RETRY_AFTER})
                    try:
                        with scheduler.interactive_gate():
                            if self.caller_gone():
                                return None
                            heard = (
                                audio.owner_voice(self.models, samples)
                                if setup
                                else audio.transcribe(
                                    self.models,
                                    samples,
                                    preemptible=False,
                                    gone=self.caller_gone,
                                    **({} if languages else {"languages": False}),
                                )
                            )
                    except audio.CallerGone:
                        return None
                    except Exception as error:
                        return self.reply(500, {"error": type(error).__name__})
                    return self.reply(200, heard)
                return self.run(
                    lambda models: audio.transcribe(models, samples, languages=languages, gone=self.caller_gone),
                    lambda heard: heard,
                    priority,
                )
            clips = audio.clips_of(audio.read_audio(body), audio.parse_ranges(self.headers.get("X-Ranges", "")))
        except ValueError as error:
            return self.reply(400, {"error": str(error)})
        kept = [c for c in clips if c is not None]

        def answer(embeddings):
            found = iter(embeddings)
            model, revision = model_mod.speaker_pin()
            return {
                "embeddings": [
                    None if c is None else {"durationSeconds": c.size / state.SAMPLE_RATE, "embedding": next(found)}
                    for c in clips
                ],
                "modelId": model,
                "modelRevision": revision,
            }

        keep = early or priority == "interactive"

        def embed_all(models, *, dictation_only: bool = False):
            out = []
            for c in kept:
                scheduler.wait_for_interactive_clear(dictation_only=dictation_only)
                audio.stop_if(self.caller_gone)
                out.append(audio.embed_once(models, c, keep=keep))
            return out

        if priority == "interactive":
            if self.models is None:
                return self.reply(503, {"error": "busy"}, {"Retry-After": state.RETRY_AFTER})
            try:
                with scheduler.interactive_gate():
                    if self.caller_gone():
                        return None
                    embeddings = embed_all(self.models, dictation_only=True)
            except audio.CallerGone:
                return None
            except Exception as error:
                return self.reply(500, {"error": type(error).__name__})
            return self.reply(200, answer(embeddings))

        self.run(embed_all, answer, priority)

    def run(self, work, answer, priority="ordinary"):
        """`work` on the worker; its result through `answer` to the caller."""
        future: Future = Future()
        if not scheduler.enqueue(priority, work, future, self.caller_gone):
            return self.reply(503, {"error": "busy"}, {"Retry-After": state.RETRY_AFTER})
        began, paused_before = time.monotonic(), scheduler.paused_total()
        while True:
            try:
                result = future.result(timeout=state.CALLER_CHECK_SECONDS)
                break
            except FutureTimeout:
                if self.caller_gone():
                    future.cancel()  # still waiting, it never runs; under way, it finishes unanswered
                    return None
                if scheduler.wait_over(began, paused_before):
                    future.cancel()
                    return self.reply(504, {"error": "timed out"})
            except CancelledError:  # the worker found it past its wait, or its caller gone
                return None if self.caller_gone() else self.reply(504, {"error": "timed out"})
            except audio.CallerGone:
                return None
            except Exception as error:
                return self.reply(500, {"error": type(error).__name__})
        self.reply(200, answer(result))

    def caller_gone(self) -> bool:
        """The caller closed its connection: it has nothing more to send, so a readable socket is its end.
        A socket its handler already closed is gone too (select raises ValueError on it)."""
        try:
            readable, _, _ = select.select([self.connection], [], [], 0)
            return bool(readable) and self.connection.recv(1, socket.MSG_PEEK) == b""
        except (OSError, ValueError):
            return True

    def reply(self, status: int, body: dict, headers: dict | None = None):
        data = json.dumps(body).encode()
        self.send_response(status)
        for name, value in {"Content-Type": "application/json", **(headers or {})}.items():
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class Server(ThreadingHTTPServer):
    daemon_threads = True
