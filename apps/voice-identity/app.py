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
import queue
import socket
import sys
import threading
import time
from pathlib import Path

from audio import (
    CallerGone,
    clips_of,
    digest_of,
    drop_embedded,
    embed,
    embed_once,
    exclusive,
    language,
    language_scores,
    owner_voice,
    parakeet_tokens_sliced,
    parse_ranges,
    read_audio,
    setup_ranges,
    speaker_info,
    speaker_segments,
    stitch_tokens,
    stop_if,
    synthetic_clip,
    transcribe,
    words_of,
)
from check import (
    check,
    fixture_french,
    fixture_problems,
    missing_models,
    self_check,
    timing_problems,
    verify,
    voice_problems,
)
from dictation import (
    Settled,
    dictate,
    drop_settled,
    judged_phrases,
    levels_of,
    phrases_of,
    settle_at,
    settled_for,
    words_after,
)
from models import (
    MLX_WIRED_SPARE_BYTES,
    PARAKEETS,
    MlxParakeet,
    Models,
    OnnxParakeet,
    _clear_mlx_cache,
    _default_loaders,
    _ensure_torch_threads,
    _memory_signal,
    _run_subprocess_self_check,
    _touch,
    _trim_process_memory,
    antspeaker_path,
    dictates_lately,
    download,
    load_onnxruntime,
    model_path,
    note_dictation,
    provenance,
    short_of_memory,
    speaker_model,
    speaker_pin,
    startup_models,
)
from scheduler import (
    USER_INTERACTIVE,
    _InteractiveGate,
    _load_qos,
    enqueue,
    idle_reaper,
    interactive_gate,
    keep_ready,
    next_work,
    paused_total,
    run_next,
    urgent,
    wait_for_interactive_clear,
    wait_over,
    worker,
)
from server import Handler, Server

MODEL_DIR = os.environ.get("MODEL_DIR", "/models")
RUNTIME = os.environ.get("SPEECH_RUNTIME", "mlx" if sys.platform == "darwin" else "onnx")
THREADS = int(os.environ.get("THREADS", "0")) or (0 if sys.platform == "win32" else os.cpu_count() or 1)
TORCH_THREADS = 1 if sys.platform == "darwin" and not os.environ.get("THREADS") else THREADS
if os.environ.get("LIFE_SPEECH_MODE", "") not in ("", "recognition"):
    raise ValueError("LIFE_SPEECH_MODE must be recognition or unset")
TRANSCRIBES = os.environ.get("LIFE_SPEECH_MODE", "") == ""

ANTSPEAKER = ("ant-research/AntSpeaker", "976f462d7af33a36b5dc2f0d6d75d6f044220d27")
MODELS = {
    "mect-b2": ("AntResearch/AntSpeaker", "fdabda1565f7d2f229a6a09dfff1191dc9faf61a", ["mect_b2_vb2.pt"]),
    "voxlingua": (
        "speechbrain/lang-id-voxlingua107-ecapa",
        "0253049ae131d6a4be1c4f0d8b0ff483a0f8c8e9",
        ["*.ckpt", "hyperparams.yaml", "label_encoder.txt"],
    ),
    "nemotron": (
        "nvidia/Nemotron-3-Diarization",
        "f667ed73aee57d40cc39428eb768b4fd87a0a29e",
        ["config.json", "processor_config.json", "model.safetensors"],
    ),
}
# The ONNX Parakeets a host may choose with LIFE_SPEECH_MODEL. `ultra` uses blockwise 8-bit encoder weights
# (`MatMulNBits` bits=8 block_size=64 accuracy_level=4, FP32 Conv & FP32 decoder_joint named `.int8.onnx` for
# onnx-asr's loader), avoiding non-VNNI AVX2 16-bit saturation while cutting download & RAM roughly in half.
PARAKEET_ONNX_FILES = [
    "config.json",
    "vocab.txt",
    "encoder-model.onnx",
    "encoder-model.onnx.data",
    "decoder_joint-model.onnx",
]
PARAKEET_ONNX_INT8_FILES = [
    "config.json",
    "vocab.txt",
    "encoder-model.int8.onnx",
    "decoder_joint-model.int8.onnx",
]
PARAKEET_ONNX = {
    "ultra": ("maaaaat/parakeet-ultra-onnx", "b21e41758e4fdcfeb90a7a9020db8728aa3a9b6d", PARAKEET_ONNX_INT8_FILES),
    "v3": ("istupakov/parakeet-tdt-0.6b-v3-onnx", "12905fe4f1766394867ef901b8ef4673a1f4fe2b", PARAKEET_ONNX_FILES),
}
PARAKEET_ONNX_QUANTIZATION: dict[str, str | None] = {"ultra": "int8", "v3": None}
PARAKEET_MLX = ("selcukkubur/parakeet-ultra-mlx", "b554592c50b2a48471add2daa3d46fa9f00fef5e", None)


def parakeet_quantization(runtime: str, choice: str) -> str | None:
    if runtime != "onnx":
        return None
    key = choice or "ultra"
    if key not in PARAKEET_ONNX_QUANTIZATION:
        raise ValueError(f"LIFE_SPEECH_MODEL must be one of {sorted(PARAKEET_ONNX)}, not {choice!r}")
    return PARAKEET_ONNX_QUANTIZATION[key]


def parakeet_pin(runtime: str, choice: str) -> tuple[tuple, str]:
    """The pinned Parakeet (repo, revision, files) and its folder under MODEL_DIR."""
    if not choice:
        if runtime not in ("onnx", "mlx"):
            raise ValueError(f"SPEECH_RUNTIME must be onnx or mlx, not {runtime!r}")
        return (PARAKEET_ONNX["ultra"] if runtime == "onnx" else PARAKEET_MLX), "parakeet"
    if runtime != "onnx":
        raise ValueError(f"LIFE_SPEECH_MODEL needs SPEECH_RUNTIME=onnx, not {runtime!r}")
    if choice not in PARAKEET_ONNX:
        raise ValueError(f"LIFE_SPEECH_MODEL must be one of {sorted(PARAKEET_ONNX)}, not {choice!r}")
    pin = PARAKEET_ONNX[choice]
    return pin, f"parakeet-{choice}-{pin[1]}"


SPEECH_MODEL = os.environ.get("LIFE_SPEECH_MODEL", "")
MODELS["parakeet"], PARAKEET_FOLDER = parakeet_pin(RUNTIME, SPEECH_MODEL)
PARAKEET_QUANTIZATION = parakeet_quantization(RUNTIME, SPEECH_MODEL)
if not TRANSCRIBES:
    MODELS = {"mect-b2": MODELS["mect-b2"]}

SAMPLE_RATE = 16_000
DIMENSIONS = 192
MIN_SECONDS, MAX_SECONDS = 0.5, 30.0
JOIN_GAP_SECONDS = 0.5
LANGUAGE_MIN_SECONDS = 1.0
TOKEN_MAX_SECONDS = 0.5
PARAKEET_CHUNK_SECONDS = 600
PARAKEET_SLICE_SECONDS = 30.0
PARAKEET_OVERLAP_SECONDS = 2.0
LANGUAGE_PIECE_SECONDS = 15.0
PHRASE_MIN_SECONDS = 2.0
LEVEL_SECONDS = 0.1
QUIET_LEVEL = 0.25
NOISE_SHARE = 0.05
SETTLE_SECONDS = 20.0
SETTLE_TAIL_SECONDS = 5.0
SETTLE_LEAST_SECONDS = 8.0
WORD_DRIFT_SECONDS = 0.3
SETTLE_CONTEXT_SECONDS = 2.0
PREVIEW_JUDGED_SECONDS = 4.0
SETTLED_KEPT_SECONDS = 60.0
DICTATION_WARM_SECONDS = 24 * 3600.0
DICTATION_MODELS = ("parakeet", "voxlingua")
DICTATED_AT = os.path.join(MODEL_DIR, ".dictated")
READY_SECONDS = 1.0
QUEUE_SIZE = int(os.environ.get("QUEUE_SIZE", "8"))
RETRY_AFTER = "5"
WAIT_SECONDS = 120
CALLER_CHECK_SECONDS = 0.25
IDLE_UNLOAD_SECONDS = float(os.environ.get("IDLE_UNLOAD_SECONDS", "300"))
MAX_OGG_BYTES = 16 * 1024 * 1024
MAX_RANGES = 400
SCORED = ("en", "fr", "th")
EMBEDDED_KEPT_SECONDS = 60.0
EMBEDDED_MOST = 32
FIXTURE = Path(__file__).parent / "fixtures" / "two-voices.ogg"
FIXTURE_TURNS = [("0", "en"), ("1", "fr")]
FIXTURE_WORDS = {
    "en": ("weather", "mountains", "morning", "books", "window"),
    "fr": ("marché", "heures", "pain", "travail"),
}
TIMING_SLACK_SECONDS = 0.1

waiting = {"interactive": queue.Queue(maxsize=1), "ordinary": queue.Queue(maxsize=QUEUE_SIZE)}
waiting_count = threading.Semaphore(0)
interactive_cond = threading.Condition()
interactive_active = 0
dictation_active = 0
paused_seconds = 0.0
paused_since: float | None = None
paused_waiters = 0
parakeet_lock = threading.RLock()
voxlingua_lock = threading.RLock()
speaker_lock = threading.RLock()
nemotron_lock = threading.RLock()
SLOT_LOCKS = {
    "speaker": speaker_lock,
    "voxlingua": voxlingua_lock,
    "nemotron": nemotron_lock,
    "parakeet": parakeet_lock,
}
if not TRANSCRIBES:
    SLOT_LOCKS = {"speaker": speaker_lock}
_torch_threads_lock = threading.Lock()
_torch_threads_set = False
_qos = _load_qos()
settled = Settled()
embedded: dict[bytes, tuple[float, list[float]]] = {}
embedded_lock = threading.Lock()


def main():
    if sys.argv[1:] == ["download"]:
        return download()
    if sys.argv[1:] == ["download-parakeet"]:
        return download(("parakeet",))
    if sys.argv[1:] == ["verify"]:
        return verify()
    if sys.argv[1:] == ["check"]:
        sys.exit(check())
    if sys.argv[1:] == ["self-check"]:
        self_check(Models())
        return
    secret = os.environ.get("IDENTITY_SECRET", "")
    if len(secret) < 16:
        sys.exit("IDENTITY_SECRET must be set (16+ characters)")
    Handler.secret = secret.encode()
    models = startup_models()
    print(f"self-check passed ({RUNTIME if TRANSCRIBES else 'recognition only'})", flush=True)
    Handler.models = models
    threading.Thread(target=worker, args=(models,), daemon=True).start()
    threading.Thread(target=idle_reaper, args=(models,), daemon=True).start()
    threading.Thread(target=keep_ready, args=(models,), daemon=True).start()
    host = os.environ.get("HOST", "::")
    Server.address_family = socket.AF_INET6 if ":" in host else socket.AF_INET
    Server((host, int(os.environ.get("PORT", "8000"))), Handler).serve_forever()


if __name__ == "__main__":
    main()
