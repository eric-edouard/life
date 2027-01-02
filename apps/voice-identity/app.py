"""The speech service: audio in, numbers out, nothing stored.

POST /embed-ranges  body: Ogg Opus (any rate or channels, up to 16 MB). Headers X-Identity-Secret and X-Ranges.
POST /transcribe    body: one block's audio, as above. Header X-Identity-Secret; optional X-Early: 1, X-Languages: 0.
POST /dictate       body: one composer dictation's audio. Optional X-Preview: 1, X-Resumable: 1.
POST /warm          no body. Header X-Identity-Secret. Loads unloaded models on the handler thread.
GET/POST /owner-voice: authenticated speaker pin and single-speaker setup embedding.
GET /health         -> {ok: true}

  python app.py download   fetch the pinned models into MODEL_DIR (once; the server's volume)
  python app.py verify     offline setup: check installed files and CPU runtime without loading weights
  python app.py check      offline: every pinned file present, self-check, and fixtures/two-voices.ogg verified
  python app.py            load, self-check, serve on HOST (default "::", every address) and PORT
"""

from __future__ import annotations

import ctypes
import os
import socket
import sys
import threading
import time
import types

import audio
import check as check_mod
import dictation
import models as models_mod
import scheduler
import server
import state

_EXPORTS: dict[types.ModuleType, tuple[str, ...]] = {
    state: (
        "ANTSPEAKER",
        "CALLER_CHECK_SECONDS",
        "DICTATED_AT",
        "DICTATION_MODELS",
        "DICTATION_WARM_SECONDS",
        "DIMENSIONS",
        "EMBEDDED_KEPT_SECONDS",
        "EMBEDDED_MOST",
        "FIXTURE",
        "FIXTURE_TURNS",
        "FIXTURE_WORDS",
        "IDLE_UNLOAD_SECONDS",
        "JOIN_GAP_SECONDS",
        "LANGUAGE_MIN_SECONDS",
        "LANGUAGE_PIECE_SECONDS",
        "LEVEL_SECONDS",
        "MAX_OGG_BYTES",
        "MAX_RANGES",
        "MIN_SECONDS",
        "MAX_SECONDS",
        "MODEL_DIR",
        "MODELS",
        "NOISE_SHARE",
        "PARAKEET_CHUNK_SECONDS",
        "PARAKEET_FOLDER",
        "PARAKEET_MLX",
        "PARAKEET_ONNX",
        "PARAKEET_ONNX_FILES",
        "PARAKEET_ONNX_INT8_FILES",
        "PARAKEET_ONNX_QUANTIZATION",
        "PARAKEET_OVERLAP_SECONDS",
        "PARAKEET_QUANTIZATION",
        "PARAKEET_SLICE_SECONDS",
        "PHRASE_MIN_SECONDS",
        "PREVIEW_JUDGED_SECONDS",
        "QUEUE_SIZE",
        "QUIET_LEVEL",
        "READY_SECONDS",
        "RETRY_AFTER",
        "RUNTIME",
        "SAMPLE_RATE",
        "SCORED",
        "SETTLE_CONTEXT_SECONDS",
        "SETTLE_LEAST_SECONDS",
        "SETTLE_SECONDS",
        "SETTLE_TAIL_SECONDS",
        "SETTLED_KEPT_SECONDS",
        "SLOT_LOCKS",
        "SPEECH_MODEL",
        "Settled",
        "THREADS",
        "TIMING_SLACK_SECONDS",
        "TOKEN_MAX_SECONDS",
        "TORCH_THREADS",
        "TRANSCRIBES",
        "WAIT_SECONDS",
        "WORD_DRIFT_SECONDS",
        "_load_qos",
        "_qos",
        "_torch_threads_lock",
        "_torch_threads_set",
        "dictation_active",
        "embedded",
        "embedded_lock",
        "interactive_active",
        "interactive_cond",
        "nemotron_lock",
        "parakeet_lock",
        "parakeet_pin",
        "parakeet_quantization",
        "paused_seconds",
        "paused_since",
        "paused_waiters",
        "settled",
        "speaker_lock",
        "voxlingua_lock",
        "waiting",
        "waiting_count",
    ),
    audio: (
        "CallerGone",
        "clips_of",
        "digest_of",
        "drop_embedded",
        "embed",
        "embed_once",
        "exclusive",
        "language",
        "language_scores",
        "owner_voice",
        "parakeet_tokens_sliced",
        "parse_ranges",
        "read_audio",
        "setup_ranges",
        "speaker_info",
        "speaker_segments",
        "stitch_tokens",
        "stop_if",
        "synthetic_clip",
        "transcribe",
        "words_of",
    ),
    check_mod: (
        "check",
        "fixture_french",
        "fixture_problems",
        "missing_models",
        "self_check",
        "timing_problems",
        "verify",
        "voice_problems",
    ),
    dictation: (
        "dictate",
        "drop_settled",
        "judged_phrases",
        "levels_of",
        "phrases_of",
        "settle_at",
        "settled_for",
        "words_after",
    ),
    models_mod: (
        "MLX_WIRED_SPARE_BYTES",
        "MlxParakeet",
        "Models",
        "OnnxParakeet",
        "PARAKEETS",
        "_clear_mlx_cache",
        "_default_loaders",
        "_ensure_torch_threads",
        "_memory_signal",
        "_run_subprocess_self_check",
        "_touch",
        "_trim_process_memory",
        "antspeaker_path",
        "dictates_lately",
        "download",
        "load_onnxruntime",
        "model_path",
        "note_dictation",
        "provenance",
        "short_of_memory",
        "speaker_model",
        "speaker_pin",
        "startup_models",
    ),
    scheduler: (
        "USER_INTERACTIVE",
        "_InteractiveGate",
        "enqueue",
        "idle_reaper",
        "interactive_gate",
        "keep_ready",
        "next_work",
        "paused_total",
        "run_next",
        "urgent",
        "wait_for_interactive_clear",
        "wait_over",
        "worker",
    ),
    server: ("Handler", "Server"),
}

_OWNERS: dict[str, types.ModuleType] = {}
for _mod, _names in _EXPORTS.items():
    for _name in _names:
        _OWNERS[_name] = _mod
        globals()[_name] = getattr(_mod, _name)


class _AppFacade(types.ModuleType):
    """Forwards reads and monkey-patches on `app` directly to each symbol's owning module."""

    def __getattribute__(self, name: str):
        owner = _OWNERS.get(name)
        if owner is not None:
            return getattr(owner, name)
        return super().__getattribute__(name)

    def __setattr__(self, name: str, value):
        owner = _OWNERS.get(name)
        if owner is not None:
            setattr(owner, name, value)
        super().__setattr__(name, value)

    def __delattr__(self, name: str):
        owner = _OWNERS.get(name)
        if owner is not None:
            delattr(owner, name)
        super().__delattr__(name)


sys.modules[__name__].__class__ = _AppFacade


def main():
    if sys.argv[1:] == ["download"]:
        return models_mod.download()
    if sys.argv[1:] == ["download-parakeet"]:
        return models_mod.download(("parakeet",))
    for flag in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE"):
        os.environ[flag] = "1"
    if sys.argv[1:] == ["verify"]:
        return check_mod.verify()
    if sys.argv[1:] == ["check"]:
        sys.exit(check_mod.check())
    if sys.argv[1:] == ["self-check"]:
        check_mod.self_check(models_mod.Models())
        return
    secret = os.environ.get("IDENTITY_SECRET", "")
    if len(secret) < 16:
        sys.exit("IDENTITY_SECRET must be set (16+ characters)")
    server.Handler.secret = secret.encode()
    models = models_mod.startup_models()
    print(f"self-check passed ({state.RUNTIME if state.TRANSCRIBES else 'recognition only'})", flush=True)
    server.Handler.models = models
    threading.Thread(target=scheduler.worker, args=(models,), daemon=True).start()
    threading.Thread(target=scheduler.idle_reaper, args=(models,), daemon=True).start()
    threading.Thread(target=scheduler.keep_ready, args=(models,), daemon=True).start()
    host = os.environ.get("HOST", "::")
    server.Server.address_family = socket.AF_INET6 if ":" in host else socket.AF_INET
    server.Server((host, int(os.environ.get("PORT", "8000"))), server.Handler).serve_forever()


if __name__ == "__main__":
    main()
