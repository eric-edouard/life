"""The speech service: audio in, numbers out, nothing stored.

POST /embed-ranges  body: Ogg Opus (any rate or channels, up to 16 MB). Headers X-Identity-Secret
              and X-Ranges, a JSON list of [start, end] seconds of the file (at most 400).
              -> {embeddings: one {embedding: 192 floats (MECT-B2), L2-normalized, durationSeconds} or null
                  per range (null when it lies outside the file or holds under 0.5 s; one over
                  30 s is cut to its first 30 s), modelId, modelRevision}
              Optional X-Early: 1 or X-Priority: interactive (an ask's voices): each embedding is kept in memory,
              by a digest of its samples, for 60 s after its last use (at most 32), so the same audio asked for
              again isn't compared again.
POST /transcribe    body: one block's audio, as above. Header X-Identity-Secret.
              Optional X-Early: 1 (a "Hey Life" heard while he still talks) or X-Languages: 0 (local-only mode):
              skips VoxLingua107 language scoring, which the caller doesn't use.
              -> {durationSeconds, turns: [{start, end, speaker, language, scores}], words: [{start, end,
                  text}], models: {name: "id@revision"}}
                  turns: Nemotron 3's speaker turns in time order, one speaker's joined across a
                  gap under 0.5 s, made exclusive (whoever is speaking keeps the floor until their segment ends;
                  the earliest-started still covering takes over); speaker
                  "0", "1"…; language VoxLingua107's top code ("en", "th"…) and scores its
                  probabilities of en, fr and th, for a turn of a second or more, else null.
                  words: Parakeet Ultra's over the whole block. Routing them is the caller's.
POST /dictate       body: one composer dictation's audio, as above. Header X-Identity-Secret, optional X-Preview: 1,
              optional X-Resumable: 1 (the composer's own previews: the next request of the same recording goes on
              from this one).
              -> {durationSeconds, phrases: [{language, scores, worded}], words: [{start, end, text}],
                  models: {name: "id@revision"}}
                  Runs directly on the HTTP handler thread with full priority over background /transcribe and
                  /embed-ranges work: previews run Parakeet Ultra alone; finals add for each phrase VoxLingua107's top
                  code, its probabilities by code and whether Parakeet wrote words for it (no Nemotron diarization), and
                  resumable previews the same for their last 4 s. Of a resumable recording only the
                  words settled so far and a digest of their audio wait in memory, about a minute at most, never audio.
POST /warm          no body. Header X-Identity-Secret. Loads every model /transcribe and /embed-ranges use that an idle
              stretch unloaded, on the handler thread, and hears nothing. -> {ok: true} once they are loaded
GET /owner-voice and POST /owner-voice: authenticated speaker pin and single-speaker setup embedding.
GET  /health  -> {ok: true}

One worker thread runs the models behind bounded queues; a full queue answers 503 with Retry-After, and
work not done in WAIT_SECONDS (leaving out the worker's pauses for interactive work) answers 504 (a failure the caller counts, so a block that is always slow
never causes an automatic cloud upload). A request with `X-Priority: interactive` (the owner
dictating, waiting at a field) has one waiting place of its own and goes before every other waiting
request; work under way is never cut, and each priority keeps arrival order. An interactive /transcribe (the block
covering his greeting, a chat voice note) runs at once on its handler thread, on the same loaded models: the worker's
background block yields to it between steps, and it yields to /dictate the same way. Work whose caller stopped
waiting (its wait over, or its connection closed) is dropped before it runs. Audio stays in memory for one request and is never written or logged.

Parakeet has two runtimes, picked by the host with SPEECH_RUNTIME: "onnx" (onnx-asr on CPU, fp32;
never int8, it drops words) and "mlx" (Apple silicon). The default is mlx on macOS, onnx elsewhere.
Everything else runs on torch's CPU.

LIFE_SPEECH_MODEL (onnx only) chooses the recognition model: "ultra" (Parakeet Ultra) or "v3" (Parakeet TDT
0.6b v3), each fp32 in MODEL_DIR/parakeet-<id>-<revision>; unset keeps the runtime's default in MODEL_DIR/parakeet.
The speaker, language and turn models are shared by every choice; the answers' shape never changes.

LIFE_SPEECH_MODE=recognition runs voice recognition alone, for a computer whose transcription is in the cloud: every
command below handles only the speaker model, and what needs another model (/transcribe, /dictate, /warm and
POST /owner-voice, whose one-speaker check is Nemotron's) answers 409. Unset runs everything.

  python app.py download   fetch the pinned models into MODEL_DIR (once; the server's volume)
  python app.py verify     offline setup: check installed files and CPU runtime without loading weights
  python app.py check      offline: every pinned file present, self-check, and fixtures/two-voices.ogg heard as
                           its two voices, languages and words in valid time (recognition alone: its two voices told
                           apart); prints outcomes only, exits 1 on failure
  python app.py            load, self-check, serve on HOST (default "::", every address) and PORT
"""

from __future__ import annotations

import ctypes
import functools
import gc
import hashlib
import hmac
import io
import json
import os
import queue
import re
import select
import socket
import subprocess
import sys
import threading
import time
from concurrent.futures import CancelledError, Future
from concurrent.futures import TimeoutError as FutureTimeout
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import NamedTuple

MODEL_DIR = os.environ.get("MODEL_DIR", "/models")
RUNTIME = os.environ.get("SPEECH_RUNTIME", "mlx" if sys.platform == "darwin" else "onnx")
# 0 leaves the count to torch and onnxruntime, as on Windows, where they take one per physical core: on a PC with two
# threads a core that was no slower than one per logical processor, at half the processor time, and left the PC usable.
THREADS = int(os.environ.get("THREADS", "0")) or (0 if sys.platform == "win32" else os.cpu_count() or 1)
# On a Mac torch takes one: split over every core, a voice print waits for the slowest (0.65 s on one core and 0.85 s on
# six when calm, 29 Dec 2026), and only the calling thread carries `urgent`.
TORCH_THREADS = 1 if sys.platform == "darwin" and not os.environ.get("THREADS") else THREADS
if os.environ.get("LIFE_SPEECH_MODE", "") not in ("", "recognition"):
    raise ValueError("LIFE_SPEECH_MODE must be recognition or unset")
# False when it runs voice recognition alone: the speaker model is then the only one it knows.
TRANSCRIBES = os.environ.get("LIFE_SPEECH_MODE", "") == ""
# name: (Hugging Face repo, pinned revision, the files used; None for all)
# MECT-B2's code: AntSpeaker is no package, so `download` unpacks this commit of it beside the weights.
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
    """The pinned Parakeet (repo, revision, files) and its folder under MODEL_DIR. Without a choice it is the
    runtime's default in the shared "parakeet" folder; a chosen one lives in a folder of its own named by its
    id and full revision, so two choices or revisions never share weights. Anything unknown fails loudly."""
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
# The bench's turns (docs/research/transcription-bench.md): one speaker's joined across a short
# gap, and VoxLingua107 judged on those of a second or more.
JOIN_GAP_SECONDS = 0.5
LANGUAGE_MIN_SECONDS = 1.0
# onnx-asr gives a token's start only: it ends at the next one, or this long after it.
TOKEN_MAX_SECONDS = 0.5
# MLX decodes a longer block in overlapping pieces of this many seconds: whole, 29 minutes ran out of GPU memory.
PARAKEET_CHUNK_SECONDS = 600
# Background /transcribe slices audio into bounded windows so interactive /dictate gets Parakeet within ~0.5 s.
PARAKEET_SLICE_SECONDS = 30.0
PARAKEET_OVERLAP_SECONDS = 2.0
# A /dictate final's language checks: one per phrase, its sound up to JOIN_GAP_SECONDS of quiet, at most this much of
# it at once. A phrase under PHRASE_MIN_SECONDS is judged with its neighbor: alone, the check mostly guesses wrong.
# But one Parakeet wrote no words for is always judged: that is what it does with many languages it doesn't have.
LANGUAGE_PIECE_SECONDS = 15.0
PHRASE_MIN_SECONDS = 2.0
# Loudness is read in frames this long; under this share of the way from the room's own noise (its quietest
# NOISE_SHARE of frames) to his words' usual loudness is quiet.
LEVEL_SECONDS = 0.1
QUIET_LEVEL = 0.25
NOISE_SHARE = 0.05
# A resumable dictation settles its words once more than this is unsettled, at the widest pause that leaves at least
# SETTLE_LEAST_SECONDS before it and SETTLE_TAIL_SECONDS after it; the next request hears SETTLE_CONTEXT_SECONDS before that pause again, for context.
SETTLE_SECONDS = 20.0
SETTLE_TAIL_SECONDS = 5.0
SETTLE_LEAST_SECONDS = 8.0
# How far a word's time may move between two hearings of it.
WORD_DRIFT_SECONDS = 0.3
SETTLE_CONTEXT_SECONDS = 2.0
PREVIEW_JUDGED_SECONDS = 4.0
# How long an unfinished dictation's settled words wait for its next request.
SETTLED_KEPT_SECONDS = 60.0
# Composer dictation used within this long keeps its models loaded, unless memory is short (`short_of_memory`): a reload
# costs seconds as he starts speaking.
DICTATION_WARM_SECONDS = 24 * 3600.0
DICTATION_MODELS = ("parakeet", "voxlingua")
# Its last use, across restarts: an empty file, only its time matters.
DICTATED_AT = os.path.join(MODEL_DIR, ".dictated")
# macOS takes an idle model's GPU memory back within seconds, and the next request waits about 600 ms for it: while
# composer dictation is in use, a one-number sum this often keeps the wired model ready for his first words.
READY_SECONDS = 1.0
QUEUE_SIZE = int(os.environ.get("QUEUE_SIZE", "8"))
RETRY_AFTER = "5"
WAIT_SECONDS = 120
# How often a waiting request checks that its caller is still there.
CALLER_CHECK_SECONDS = 0.25
# Unload models idle for this many seconds to release GPU/unified memory (0 disables unloading).
IDLE_UNLOAD_SECONDS = float(os.environ.get("IDLE_UNLOAD_SECONDS", "300"))

MAX_OGG_BYTES = 16 * 1024 * 1024
MAX_RANGES = 400

# The requests waiting for the worker, by priority, highest first: each item is the work (a function of
# the loaded models), its future, the monotonic time its caller stops waiting, and whether its caller
# hung up. `waiting_count`
# counts what the queues hold, so the worker sleeps on it, never on one queue.
waiting = {"interactive": queue.Queue(maxsize=1), "ordinary": queue.Queue(maxsize=QUEUE_SIZE)}
waiting_count = threading.Semaphore(0)

# Interactive /dictate gate: while interactive_active > 0, background /transcribe and /embed-ranges yield between
# stages and 30 s Parakeet slices. An interactive /transcribe (the block covering his greeting) yields the same way
# to /dictate alone (dictation_active), so dictation goes first. Per-model reentrant locks serialize inference and
# idle unloading across threads.
interactive_cond = threading.Condition()
interactive_active = 0
dictation_active = 0
# Seconds the worker's background work has spent paused for interactive work, in all: WAIT_SECONDS excludes them.
paused_seconds = 0.0
paused_since: float | None = None  # when the pause under way began
paused_waiters = 0  # concurrent background threads paused on interactive_cond (parallel MLX can pause two at once)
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


def _load_qos():
    """macOS's calls to read and set how urgent the calling thread is; None elsewhere."""
    if sys.platform != "darwin":
        return None
    import ctypes

    libc = ctypes.CDLL(None)
    return libc.qos_class_self, libc.pthread_set_qos_class_self_np


_qos = _load_qos()
USER_INTERACTIVE = 0x21  # QOS_CLASS_USER_INTERACTIVE


@contextmanager
def urgent():
    """Runs the calling thread ahead of the Mac's other work. Low priority (`nice`) on that work is not enough: beside 60
    busy processes at 20, a voice print took 3.6 s, and 0.4 s with this (29 Dec 2026)."""
    if _qos is None:
        yield
        return
    read, change = _qos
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
        global interactive_active, dictation_active
        self.urgent.__enter__()
        with interactive_cond:
            interactive_active += 1
            dictation_active += self.dictation
        return self

    def __exit__(self, *_exc):
        global interactive_active, dictation_active
        with interactive_cond:
            interactive_active = max(0, interactive_active - 1)
            dictation_active = max(0, dictation_active - self.dictation)
            interactive_cond.notify_all()
        self.urgent.__exit__(None, None, None)


def interactive_gate(dictation: bool = False):
    return _InteractiveGate(dictation)


def wait_for_interactive_clear(dictation_only: bool = False):
    global paused_seconds, paused_since, paused_waiters
    with interactive_cond:
        if (dictation_active if dictation_only else interactive_active) == 0:
            return
        if not dictation_only:  # background work, on the worker: its pause is left out of WAIT_SECONDS
            if paused_waiters == 0:
                paused_since = time.monotonic()
            paused_waiters += 1
        try:
            while (dictation_active if dictation_only else interactive_active) > 0:
                interactive_cond.wait()
        finally:
            if not dictation_only:
                paused_waiters -= 1
                if paused_waiters == 0 and paused_since is not None:
                    paused_seconds += time.monotonic() - paused_since
                    paused_since = None


def paused_total() -> float:
    """The worker's pauses for interactive work so far, the one under way included."""
    since = paused_since
    return paused_seconds + (time.monotonic() - since if since is not None else 0.0)


def wait_over(began: float, paused_before: float) -> bool:
    """WAIT_SECONDS have passed since `began`, leaving out the worker's pauses for interactive work since."""
    return time.monotonic() - began - (paused_total() - paused_before) >= WAIT_SECONDS


def model_path(name: str) -> str:
    return os.path.join(MODEL_DIR, PARAKEET_FOLDER if name == "parakeet" else name)


def provenance(name: str) -> str:
    repo, revision, _ = MODELS[name]
    return f"{repo}@{revision}"


def speaker_pin() -> tuple[str, str]:
    """The speaker model as samples name it: its weights file, and their revision with the code's commit
    (the features are computed by that code, so a new commit is a new model)."""
    repo, revision, (file,) = MODELS["mect-b2"]
    return f"{repo}/{file}", f"{revision}+{ANTSPEAKER[1]}"


def antspeaker_path() -> str:
    return os.path.join(model_path("mect-b2"), f"AntSpeaker-{ANTSPEAKER[1]}")


def download(names=tuple(MODELS)):
    import tarfile
    import tempfile
    import urllib.request

    from huggingface_hub import snapshot_download

    for name in names:
        repo, revision, files = MODELS[name]
        snapshot_download(repo, revision=revision, local_dir=model_path(name), allow_patterns=files)
    if "mect-b2" in names and not os.path.exists(antspeaker_path()):
        repo, commit = ANTSPEAKER
        with urllib.request.urlopen(f"https://github.com/{repo}/archive/{commit}.tar.gz", timeout=120) as archive:
            # The archive's one folder is AntSpeaker-<commit>; renamed into place, so a cut download is fetched again.
            with tempfile.TemporaryDirectory(dir=model_path("mect-b2")) as part:
                tarfile.open(fileobj=archive, mode="r|gz").extractall(part, filter="data")
                os.rename(os.path.join(part, os.path.basename(antspeaker_path())), antspeaker_path())


def speaker_model():
    """MECT-B2 (AntSpeaker): 16 kHz samples to an embedding tensor. The one loader: the voice bench and
    a one-off run elsewhere use it, so every vector comes from the same code."""
    import torch

    ant_path = antspeaker_path()
    if ant_path not in sys.path:
        sys.path.insert(0, ant_path)
    import antspeaker.models  # noqa: F401  (registers the models)
    import torchaudio.compliance.kaldi as kaldi
    from antspeaker.utils.registry import create_model

    path = os.path.join(model_path("mect-b2"), MODELS["mect-b2"][2][0])
    config = torch.load(path, map_location="cpu")["config"]
    feature = config["feature"]
    model, _ = create_model(config["model"]).load_model(path)
    model.eval()

    def embed(samples):
        fbank = kaldi.fbank(
            torch.from_numpy(samples)[None] * (1 << 15),
            num_mel_bins=feature["num_mel_bins"],
            frame_length=feature["frame_length"],
            frame_shift=feature["frame_shift"],
            dither=0.0,
            energy_floor=0.0,
            window_type="hamming",
            sample_frequency=feature["sampling_rate"],
        )
        return model(fbank[None].transpose(-1, -2))[0]

    return embed


def _ensure_torch_threads():
    global _torch_threads_set
    if _torch_threads_set:
        return
    with _torch_threads_lock:
        if not _torch_threads_set:
            import torch

            if TORCH_THREADS:
                torch.set_num_threads(TORCH_THREADS)
            _torch_threads_set = True


def _clear_mlx_cache():
    try:
        import mlx.core as mx
    except ImportError:
        return
    mx.clear_cache()


def _touch(models, name: str):
    touch = getattr(models, "touch", None)
    if touch is not None:
        touch(name)


def _default_loaders(runtime: str):
    def load_speaker():
        _ensure_torch_threads()
        return speaker_model()

    def load_voxlingua():
        from speechbrain.inference.classifiers import EncoderClassifier as Classifier
        from speechbrain.utils.fetching import FetchConfig, LocalStrategy

        _ensure_torch_threads()
        # The pinned YAML otherwise points back to the Hub. Read label_encoder.txt in place,
        # without requiring a writable model folder or Windows symlink privileges.
        folder = Path(model_path("voxlingua")).absolute().as_posix()
        classifier = Classifier.from_hparams(
            folder,
            overrides={"pretrained_path": folder},
            local_strategy=LocalStrategy.NO_LINK,
            fetch_config=FetchConfig(allow_network=False),
            run_opts={"device": "cpu"},
        )
        # SpeechBrain silently accepts a missing or unreadable label file. Reject an
        # incomplete installation at startup, before a recording needs language scores.
        if len(classifier.hparams.label_encoder.ind2lab) != classifier.hparams.out_n_neurons:
            raise RuntimeError("Missing or incomplete VoxLingua label_encoder.txt")
        return classifier

    def load_nemotron():
        from transformers import AutoModelForAudioFrameClassification, AutoProcessor

        _ensure_torch_threads()
        return (
            AutoProcessor.from_pretrained(model_path("nemotron")),
            AutoModelForAudioFrameClassification.from_pretrained(model_path("nemotron")).eval(),
        )

    def load_parakeet():
        return PARAKEETS[runtime](model_path("parakeet"))

    return {
        "speaker": load_speaker,
        "voxlingua": load_voxlingua,
        "nemotron": load_nemotron,
        "parakeet": load_parakeet,
    }


def note_dictation():
    """Composer dictation is in use: its models stay loaded."""
    try:
        Path(DICTATED_AT).touch()
    except OSError:
        pass  # only a slower first dictation after an idle stretch


def dictates_lately() -> bool:
    try:
        return time.time() - os.path.getmtime(DICTATED_AT) < DICTATION_WARM_SECONDS
    except OSError:
        return False


@functools.cache
def _memory_signal():
    """A call, with no child process, that returns the operating system's own word on whether memory is short."""
    if sys.platform == "darwin":
        sysctlbyname = ctypes.CDLL(None).sysctlbyname

        def pressure() -> bool:
            # 1 normal, 2 warning, 4 critical.
            level, size = ctypes.c_int(), ctypes.c_size_t(ctypes.sizeof(ctypes.c_int))
            name = b"kern.memorystatus_vm_pressure_level"
            read = sysctlbyname(name, ctypes.byref(level), ctypes.byref(size), None, ctypes.c_size_t(0))
            return read == 0 and level.value > 1

        return pressure
    if sys.platform == "win32":
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32")
        create = kernel32.CreateMemoryResourceNotification
        create.argtypes, create.restype = [ctypes.c_int], wintypes.HANDLE
        query = kernel32.QueryMemoryResourceNotification
        query.argtypes, query.restype = [wintypes.HANDLE, ctypes.POINTER(wintypes.BOOL)], wintypes.BOOL
        notification = create(0)  # LowMemoryResourceNotification, kept for the life of the process

        def signaled() -> bool:
            low = wintypes.BOOL()
            return bool(notification and query(notification, ctypes.byref(low)) and low.value)

        return signaled
    return lambda: False


def short_of_memory() -> bool:
    """The computer says memory is short. A signal that can't be read says it isn't."""
    try:
        return _memory_signal()()
    except Exception:  # never stops the reaper or the ready loop
        return False


class Models:
    """Every model, loaded at startup for self-check, unloaded after idle stretches, and reloaded on demand."""

    def __init__(self, *, loaders=None, runtime: str | None = None, eager: bool = True, locks=None):
        self._runtime = RUNTIME if runtime is None else runtime
        self._loaders = _default_loaders(self._runtime) if loaders is None else loaders
        self._locks = SLOT_LOCKS if locks is None else locks
        self._slots: dict[str, object] = {}
        self._last_used: dict[str, float] = {}
        if eager:
            for name in self._locks:
                self._get(name)

    def _get(self, name: str):
        with self._locks[name]:
            value = self._slots.get(name)
            if value is None:
                value = self._loaders[name]()
                self._slots[name] = value
            self._last_used[name] = time.monotonic()
            return value

    def touch(self, name: str):
        with self._locks[name]:
            if name in self._slots:
                self._last_used[name] = time.monotonic()

    @property
    def speaker(self):
        return self._get("speaker")

    @property
    def voxlingua(self):
        return self._get("voxlingua")

    @property
    def processor(self):
        return self._get("nemotron")[0]

    @property
    def nemotron(self):
        return self._get("nemotron")[1]

    @property
    def parakeet(self):
        return self._get("parakeet")

    def warm(self):
        """Loads what an idle stretch unloaded, one model at a time under its own lock alone: a dictation meanwhile waits
        at most for a model it needs itself. Parakeet first: the live words need it soonest."""
        for name in ("parakeet", "nemotron", "speaker", "voxlingua"):
            self._get(name)

    def loaded_names(self) -> set[str]:
        return set(self._slots)

    def unload_idle(self, *, now: float | None = None, idle_seconds: float | None = None) -> list[str]:
        """Drops models unused for `idle_seconds`, skipping any slot currently held by an active call."""
        timeout = IDLE_UNLOAD_SECONDS if idle_seconds is None else idle_seconds
        if timeout <= 0:
            return []
        at = time.monotonic() if now is None else now
        unloaded: list[str] = []
        warm = DICTATION_MODELS if dictates_lately() and not short_of_memory() else ()
        for name, lock in self._locks.items():
            if name in warm:
                continue
            if not lock.acquire(blocking=False):
                continue
            try:
                if name in self._slots and at - self._last_used.get(name, at) >= timeout:
                    del self._slots[name]
                    self._last_used.pop(name, None)
                    unloaded.append(name)
            finally:
                lock.release()
        if unloaded:
            gc.collect()
            if "parakeet" in unloaded and self._runtime == "mlx":
                _clear_mlx_cache()
            _trim_process_memory()
        return unloaded

    def last_used(self) -> float:
        """When a loaded model last worked, on the monotonic clock; 0 when none is loaded."""
        return max(list(self._last_used.values()), default=0.0)

    def stay_ready(self):
        """Keeps a loaded Parakeet's GPU memory resident while composer dictation is in use and memory isn't short. A
        busy one needs nothing."""
        lock = self._locks.get("parakeet")
        if lock is None or not dictates_lately() or short_of_memory() or not lock.acquire(blocking=False):
            return
        try:
            stay = getattr(self._slots.get("parakeet"), "stay_ready", None)
            if stay is not None:
                stay()
        finally:
            lock.release()


def load_onnxruntime():
    """ONNX Runtime with its usage reports to Microsoft off. Before anything else imports it: the Linux build sends them
    itself, over HTTPS, and reads the variable as it loads; the Windows build hands them to Windows, which can turn
    them back on after the call (SECURITY.md)."""
    os.environ["ORT_DISABLE_TELEMETRY"] = "1"
    import onnxruntime

    onnxruntime.disable_telemetry_events()
    return onnxruntime


class OnnxParakeet:
    def __init__(self, path: str, quantization: str | None = None):
        onnxruntime = load_onnxruntime()
        import onnx_asr

        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = THREADS
        options.inter_op_num_threads = 1
        # Disable the CPU arena so peak inference buffers are released immediately instead of growing across slices.
        options.enable_cpu_mem_arena = False
        quant = PARAKEET_QUANTIZATION if quantization is None else quantization
        self.model = onnx_asr.load_model(
            "nemo-parakeet-tdt-0.6b-v3",
            path,
            providers=["CPUExecutionProvider"],
            sess_options=options,
            **({} if quant is None else {"quantization": quant}),
        ).with_timestamps()

    def tokens(self, samples) -> list[tuple[str, float, float]]:
        heard = self.model.recognize(samples, sample_rate=SAMPLE_RATE)
        starts = list(heard.timestamps or [])
        ends = starts[1:] + [len(samples) / SAMPLE_RATE]
        return [
            (piece.replace("▁", " "), start, min(end, start + TOKEN_MAX_SECONDS))
            for piece, start, end in zip(heard.tokens or [], starts, ends)
        ]


# Room beside the model for a short request's own buffers.
MLX_WIRED_SPARE_BYTES = 256 * 1024 * 1024


class MlxParakeet:
    def __init__(self, path: str):
        import mlx.core as mx
        from mlx_audio.stt.utils import load_model

        self.model = load_model(path)
        # Its memory may stay resident, and does while `stay_ready` runs. Neither is enough alone.
        limit = mx.get_active_memory() + MLX_WIRED_SPARE_BYTES
        mx.set_wired_limit(min(limit, mx.device_info()["max_recommended_working_set_size"]))

    def stay_ready(self):
        import mlx.core as mx

        mx.eval(mx.array(1.0) + 1.0)

    def tokens(self, samples) -> list[tuple[str, float, float]]:
        import mlx.core as mx

        heard = self.model.generate(mx.array(samples), chunk_duration=PARAKEET_CHUNK_SECONDS)
        # MLX keeps the GPU buffers a block used for the next one: 17 GB after a backlog on a 32 GB Mac.
        mx.clear_cache()
        return [(t.text, t.start, t.end) for s in heard.sentences for t in s.tokens]


PARAKEETS = {"onnx": OnnxParakeet, "mlx": MlxParakeet}


def words_of(tokens: list[tuple[str, float, float]]) -> list[dict]:
    """Subword tokens as words: a token that starts with a space starts a word."""
    words: list[dict] = []
    separated = False
    for text, start, end in tokens:
        # A standalone SentencePiece space still separates the next token, e.g. à | ▁ | 8 | h.
        if not text.strip():
            separated = separated or bool(text)
            continue
        if words and not separated and not text.startswith(" "):
            words[-1]["text"] += text
            words[-1]["end"] = end
        else:
            words.append({"end": end, "start": start, "text": text.strip()})
        separated = False
    return [w for w in words if w["text"]]


def exclusive(turns_in: list[dict]) -> list[dict]:
    """Turns in time order that never overlap. One speaker's segments join across a gap under
    JOIN_GAP_SECONDS (as the bench's turns). At each instant the speaker is the covering segment that
    started first (the earlier in sorted order on equal starts): whoever is speaking keeps the floor, and
    someone who starts meanwhile gets the words only once the first stops. Time no segment covers stays
    a gap; empty turns go."""
    segments = []
    for turn in sorted(turns_in, key=lambda t: t["start"]):
        last = segments[-1] if segments else None
        if last and last["speaker"] == turn["speaker"] and turn["start"] - last["end"] < JOIN_GAP_SECONDS:
            last["end"] = max(last["end"], turn["end"])
        else:
            segments.append(dict(turn))
    # ponytail: quadratic in the segments of one block; a heap if blocks ever hold thousands
    edges = sorted({edge for s in segments for edge in (s["start"], s["end"])})
    turns: list[dict] = []
    for start, end in zip(edges, edges[1:]):
        covering = [i for i, s in enumerate(segments) if s["start"] <= start and s["end"] >= end]
        if not covering:
            continue
        top = segments[min(covering)]
        last = turns[-1] if turns else None
        if last and last["speaker"] == top["speaker"] and start - last["end"] < JOIN_GAP_SECONDS:
            last["end"] = end
        else:
            turns.append({**top, "end": end, "start": start})
    return turns


def embed(models: Models, samples) -> list[float]:
    import numpy as np
    import torch

    # Urgent for background work too: an interactive check may be waiting for this lock.
    with speaker_lock, urgent(), torch.inference_mode():
        out = models.speaker(samples)
        _touch(models, "speaker")
    vector = out.reshape(-1).numpy().astype(np.float64)
    norm = np.linalg.norm(vector)
    if vector.shape != (DIMENSIONS,) or not np.isfinite(vector).all() or norm == 0:
        raise RuntimeError(f"bad embedding of shape {vector.shape}")
    return (vector / norm).tolist()


# The languages whose probabilities a turn carries: retained for compatibility. Routing uses the top code.
SCORED = ("en", "fr", "th")


def language_scores(models: Models, samples) -> dict[str, float]:
    """VoxLingua107's probability of each of its languages, by code."""
    import torch

    with voxlingua_lock, torch.inference_mode():
        vox = models.voxlingua
        log_probs = vox.classify_batch(torch.from_numpy(samples)[None])[0][0]
        labels = vox.hparams.label_encoder.ind2lab
        _touch(models, "voxlingua")
    return {labels[i].split(":")[0]: p for i, p in enumerate(log_probs.exp().tolist())}


def language(models: Models, samples) -> tuple[str, dict[str, float]]:
    """VoxLingua107's top code, and its probabilities of the SCORED languages."""
    scores = language_scores(models, samples)
    return max(scores, key=scores.get), {c: scores[c] for c in SCORED}


def stitch_tokens(
    previous: list[tuple[str, float, float]],
    incoming: list[tuple[str, float, float]],
    midpoint: float,
) -> list[tuple[str, float, float]]:
    """Merges two overlapping token sequences at `midpoint` so boundary words are neither duplicated nor dropped."""
    return [t for t in previous if t[1] < midpoint] + [t for t in incoming if t[1] >= midpoint]


class CallerGone(Exception):
    """Background work nobody waits for any more, left at its next step so what is behind it goes."""


def stop_if(gone):
    if gone():
        raise CallerGone


def parakeet_tokens_sliced(
    models: Models, samples, *, yield_to_interactive: bool = False, yield_to_dictation: bool = False,
    gone=lambda: False
) -> list[tuple[str, float, float]]:
    """Decodes `samples` with Parakeet in bounded slices, yielding to interactive work (or to dictation alone)
    between slices."""

    def pause():
        if yield_to_interactive or yield_to_dictation:
            wait_for_interactive_clear(dictation_only=not yield_to_interactive)
        stop_if(gone)

    total_samples = len(samples)
    slice_samples = int(PARAKEET_SLICE_SECONDS * SAMPLE_RATE)
    overlap_samples = int(PARAKEET_OVERLAP_SECONDS * SAMPLE_RATE)
    if total_samples <= slice_samples or slice_samples <= overlap_samples:
        pause()
        with parakeet_lock:
            tokens = models.parakeet.tokens(samples)
            _touch(models, "parakeet")
            return tokens
    stride = slice_samples - overlap_samples
    stitched: list[tuple[str, float, float]] = []
    start = 0
    while start < total_samples:
        end = min(start + slice_samples, total_samples)
        pause()
        with parakeet_lock:
            raw = models.parakeet.tokens(samples[start:end])
            _touch(models, "parakeet")
        offset = start / SAMPLE_RATE
        shifted = [(text, t_start + offset, t_end + offset) for text, t_start, t_end in raw]
        if start == 0:
            stitched = shifted
        else:
            stitched = stitch_tokens(stitched, shifted, offset + PARAKEET_OVERLAP_SECONDS / 2.0)
        if end >= total_samples:
            break
        start += stride
    return stitched


class Settled(NamedTuple):
    """The start of one dictation whose words no longer change."""

    samples: int = 0  # how much of its audio they cover
    digest: bytes = b""  # of that audio: the next request goes on from here only if it starts with the same
    words: tuple = ()
    judged: int = 0  # how much of its audio `phrases` covers: up to the last settled word, never into the pause
    phrases: tuple = ()  # what `judged_phrases` says of each
    at: float = 0.0


# ponytail: one dictation at a time; a second one meanwhile only hears its whole recording again.
settled = Settled()  # guarded by parakeet_lock


def digest_of(samples) -> bytes:
    return hashlib.sha256(memoryview(samples).cast("B")).digest()


def settled_for(samples) -> Settled:
    """What is settled of the dictation `samples` belongs to; nothing for any other recording."""
    fresh = time.monotonic() - settled.at < SETTLED_KEPT_SECONDS
    if fresh and 0 < settled.samples <= len(samples) and digest_of(samples[: settled.samples]) == settled.digest:
        return settled
    return Settled()


def drop_settled(older_than: float = 0.0):
    global settled
    with parakeet_lock:
        if time.monotonic() - settled.at >= older_than:
            settled = Settled()


# Voices already compared, by their exact samples: a "Hey Life" is checked at each of his pauses, with all its turns so
# far, and the same audio gives the same embedding. In memory only, dropped EMBEDDED_KEPT_SECONDS after its last use.
EMBEDDED_KEPT_SECONDS = 60.0
EMBEDDED_MOST = 32
embedded: dict[bytes, tuple[float, list[float]]] = {}
embedded_lock = threading.Lock()


def drop_embedded(older_than: float = 0.0):
    with embedded_lock:
        for key in [k for k, (at, _) in embedded.items() if time.monotonic() - at >= older_than]:
            del embedded[key]


def embed_once(models: Models, clip, *, keep: bool) -> list[float]:
    """The clip's embedding, the one already kept for it when there is one; kept only when `keep`."""
    key = digest_of(clip)
    drop_embedded(EMBEDDED_KEPT_SECONDS)
    with embedded_lock:
        found = embedded.pop(key, None)
    vector = found[1] if found else embed(models, clip)
    with embedded_lock:
        if not (keep or found):
            return vector
        embedded[key] = (time.monotonic(), vector)
        while len(embedded) > EMBEDDED_MOST:
            del embedded[next(iter(embedded))]
    return vector


def settle_at(words: list[dict], start: float, end: float) -> float | None:
    """The middle of the widest pause between two words of `start`..`end`, the latest of equals; None without one."""
    pauses = [
        (after["start"] - before["end"], (before["end"] + after["start"]) / 2)
        for before, after in zip(words, words[1:])
        if start < before["end"] <= after["start"] <= end
    ]
    return max(pauses)[1] if pauses else None


def words_after(before: Settled, heard: list[dict]) -> list[dict]:
    """The words of `heard` after the settled ones: after the last of them, heard again in its context; when it isn't,
    after its pause."""
    spelling = lambda w: re.sub(r"\W", "", w["text"]).lower()
    last = before.words[-1] if before.words else None
    again = [
        (abs(w["start"] - last["start"]), i)
        for i, w in enumerate(heard)
        if last and spelling(w) == spelling(last) and abs(w["start"] - last["start"]) <= WORD_DRIFT_SECONDS
    ]
    return heard[min(again)[1] + 1 :] if again else [w for w in heard if w["start"] >= before.samples / SAMPLE_RATE]


def levels_of(samples) -> list[float]:
    """The loudness (root mean square) of each whole LEVEL_SECONDS."""
    import numpy as np

    size = int(LEVEL_SECONDS * SAMPLE_RATE)
    frames = np.asarray(samples[: len(samples) // size * size]).reshape(-1, size)
    return np.sqrt((frames**2).mean(axis=1)).tolist()


def phrases_of(samples, words: list[dict], start: float, end: float) -> list[list[float]]:
    """The [start, end] of each phrase of `start`..`end`, by its sound: a word's time can run over a pause."""
    levels = levels_of(samples[int(start * SAMPLE_RATE) : int(end * SAMPLE_RATE)])
    at = lambda second: int((second - start) / LEVEL_SECONDS)
    spoken = sorted(x for w in words for x in levels[at(w["start"]) : at(w["end"]) + 1])
    noise = sorted(levels)[int(len(levels) * NOISE_SHARE)] if levels else 0.0
    least = noise + (spoken[len(spoken) // 2] - noise) * QUIET_LEVEL if spoken else 0.0
    sounds: list[list[float]] = []
    for i, level in enumerate(levels):
        a, b = start + i * LEVEL_SECONDS, start + (i + 1) * LEVEL_SECONDS
        if level < least:
            continue
        if sounds and a - sounds[-1][1] < JOIN_GAP_SECONDS:
            sounds[-1][1] = b
        else:
            sounds.append([a, b])
    phrases: list[list[float]] = []
    joins = alone = last_unheard = False  # the last phrase takes the next one; the one before it takes none
    for a, b in sounds:
        unheard = b - a >= LANGUAGE_MIN_SECONDS and not any(a <= w["start"] < b for w in words)
        if joins and not unheard:
            phrases[-1][1] = b
        else:
            phrases.append([a, b])
            alone, last_unheard = last_unheard, unheard
        joins = not unheard and phrases[-1][1] - phrases[-1][0] < PHRASE_MIN_SECONDS
    if joins and len(phrases) > 1 and not alone:
        last = phrases.pop()
        phrases[-1][1] = last[1]
    return phrases


def judged_phrases(models: Models, samples, words: list[dict], start: int, end: int) -> list[dict]:
    """Each phrase of `start`..`end`: its top language, its scores and whether it has words. Audio under
    LANGUAGE_MIN_SECONDS is not judged."""
    size = int(LANGUAGE_PIECE_SECONDS * SAMPLE_RATE)
    begins, ends = start / SAMPLE_RATE, end / SAMPLE_RATE
    within = [w for w in words if begins <= w["start"] < ends]
    pieces = []
    for a, b in phrases_of(samples, within, begins, ends):
        a, b = max(start, int(a * SAMPLE_RATE)), min(end, int(b * SAMPLE_RATE))
        # A shorter last piece is heard with what came before it.
        pieces += [(max(a, min(at, b - size)), min(at + size, b)) for at in range(a, b, size)]
    judged = []
    for a, b in pieces:
        if b - a < LANGUAGE_MIN_SECONDS * SAMPLE_RATE:
            continue
        scores = language_scores(models, samples[a:b])
        judged.append(
            {
                "language": max(scores, key=scores.get),
                "scores": scores,
                "worded": any(a <= w["start"] * SAMPLE_RATE < b for w in within),
            }
        )
    return judged


def dictate(
    models: Models, samples, *, preview: bool = False, resumable: bool = False, gone=lambda: False
) -> dict | None:
    """Fast composer dictation: Parakeet Ultra directly under full priority, plus the languages spoken: all of them on
    finals, the newest seconds' on the composer's own previews.
    Only what follows the words already settled for this same recording is heard."""
    global settled
    with interactive_gate(dictation=True):
        if gone():
            return None
        with parakeet_lock:
            if gone():
                return None
            before = settled_for(samples) if resumable or not preview else Settled()
            origin = max(0, before.samples - int(SETTLE_CONTEXT_SECONDS * SAMPLE_RATE))
            tokens = models.parakeet.tokens(samples[origin:])
            _touch(models, "parakeet")
            offset, begins = origin / SAMPLE_RATE, before.samples / SAMPLE_RATE
            heard = [{**w, "end": w["end"] + offset, "start": w["start"] + offset} for w in words_of(tokens)]
            words = [*before.words, *words_after(before, heard)]
            duration = len(samples) / SAMPLE_RATE
            if not preview:
                settled = Settled()
            elif resumable:
                pause = (
                    settle_at(heard, begins + SETTLE_LEAST_SECONDS, duration - SETTLE_TAIL_SECONDS)
                    if duration - begins > SETTLE_SECONDS
                    else None
                )
                if pause is not None:
                    upto = int(pause * SAMPLE_RATE)
                    done = [w for w in words if w["start"] < pause]
                    judged = int(done[-1]["end"] * SAMPLE_RATE)
                    settled = Settled(
                        samples=upto,
                        digest=digest_of(samples[:upto]),
                        words=tuple(done),
                        judged=judged,
                        phrases=(*before.phrases, *judged_phrases(models, samples, done, before.judged, judged)),
                        at=time.monotonic(),
                    )
                elif before.samples:
                    settled = before._replace(at=time.monotonic())
        phrases = []
        if resumable or not preview:
            if gone():
                return None
            # A composer's preview judges only its newest seconds: enough to hold back another alphabet's sound-alikes.
            since = max(before.judged, len(samples) - int(PREVIEW_JUDGED_SECONDS * SAMPLE_RATE)) if preview else before.judged
            heard_before = () if preview else before.phrases
            phrases = [*heard_before, *judged_phrases(models, samples, words, since, len(samples))]
        return {
            "durationSeconds": duration,
            "phrases": phrases,
            "models": {name: provenance(name) for name in (DICTATION_MODELS if resumable or not preview else ("parakeet",))},
            "words": words,
        }


def speaker_segments(models, samples, preemptible=True, yield_to_dictation=False, gone=lambda: False):
    import torch

    if preemptible or yield_to_dictation:
        wait_for_interactive_clear(dictation_only=not preemptible)
    stop_if(gone)
    with nemotron_lock, torch.inference_mode():
        processor = models.processor
        nemotron = models.nemotron
        inputs = processor(samples, sampling_rate=SAMPLE_RATE)
        logits = nemotron(**inputs).logits
        found = processor.extract_speaker_dict(logits, inputs.attention_mask)[0]
        _touch(models, "nemotron")
    return [{"end": s["End"], "speaker": str(s["Speaker"]), "start": s["Start"]} for s in found]


def setup_ranges(segments, length):
    # Check before exclusive() could hide a second speaker. Count no gaps or duplicate frames.
    if len({s["speaker"] for s in segments}) != 1:
        return []
    ranges = []
    end = 0
    for segment in sorted(segments, key=lambda s: s["start"]):
        start = max(end, int(segment["start"] * SAMPLE_RATE))
        stop = min(length, int(segment["end"] * SAMPLE_RATE))
        if stop > start:
            ranges.append((start, stop))
            end = stop
    return ranges if sum(b - a for a, b in ranges) >= 8 * SAMPLE_RATE else []


def speaker_info():
    model, revision = speaker_pin()
    return {"modelId": model, "modelRevision": revision}


def owner_voice(models, samples):
    import numpy as np

    # Called inside the interactive gate. Waiting on that gate here would wait on ourselves.
    ranges = setup_ranges(speaker_segments(models, samples, preemptible=False), samples.size)
    if not ranges:
        return {"retry": True}
    speech = np.concatenate([samples[a:b] for a, b in ranges])
    return {**speaker_info(), "durationSeconds": speech.size / SAMPLE_RATE, "embedding": embed(models, speech)}


def transcribe(
    models: Models, samples, *, preemptible: bool = True, languages: bool = True, gone=lambda: False
) -> dict:
    """Background (`preemptible`) yields to every interactive request between steps; interactive yields to
    dictation alone. On Apple Silicon (MLX) when memory isn't short, Parakeet (GPU) runs alongside Nemotron and
    VoxLingua (CPU) since they use separate hardware and independent inputs."""
    parallel_gpu = getattr(models, "_runtime", None) == "mlx" and not short_of_memory()
    parakeet_result: list[list[tuple[str, float, float]]] = []
    parakeet_error: list[BaseException] = []
    abort = threading.Event()
    stopped = lambda: gone() or abort.is_set()

    def run_parakeet():
        try:
            parakeet_result.append(
                parakeet_tokens_sliced(
                    models,
                    samples,
                    yield_to_interactive=preemptible,
                    yield_to_dictation=not preemptible,
                    gone=stopped,
                )
            )
        except BaseException as error:
            parakeet_error.append(error)
            abort.set()

    parakeet_thread = threading.Thread(target=run_parakeet, daemon=True) if parallel_gpu else None
    if parakeet_thread is not None:
        parakeet_thread.start()
    try:
        turns = exclusive(
            speaker_segments(models, samples, preemptible, yield_to_dictation=not preemptible, gone=stopped)
        )
        for turn in turns:
            wait_for_interactive_clear(dictation_only=not preemptible)
            stop_if(stopped)
            piece = samples[int(turn["start"] * SAMPLE_RATE) : int(turn["end"] * SAMPLE_RATE)]
            judged = languages and piece.size >= LANGUAGE_MIN_SECONDS * SAMPLE_RATE
            turn["language"], turn["scores"] = language(models, piece) if judged else (None, None)
    except BaseException as error:
        abort.set()
        if parakeet_thread is not None:
            parakeet_thread.join()
        if isinstance(error, CallerGone) and parakeet_error and not gone():
            raise parakeet_error[0] from None
        raise
    if parakeet_thread is not None:
        parakeet_thread.join()
        if parakeet_error:
            raise parakeet_error[0]
        tokens = parakeet_result[0]
    else:
        tokens = parakeet_tokens_sliced(
            models, samples, yield_to_interactive=preemptible, yield_to_dictation=not preemptible,
            gone=gone,
        )
    return {
        "durationSeconds": samples.size / SAMPLE_RATE,
        "models": {
            name: provenance(name)
            for name in (("nemotron", "voxlingua", "parakeet") if languages else ("nemotron", "parakeet"))
        },
        "turns": turns,
        "words": words_of(tokens),
    }


def read_audio(data: bytes, *, setup=False):
    """An audio file (Ogg Opus, or anything libsndfile reads) as 16 kHz mono float32."""
    import soundfile

    try:
        with soundfile.SoundFile(io.BytesIO(data)) as audio:
            rate = audio.samplerate
            if setup and (audio.format != "OGG" or audio.subtype != "OPUS" or audio.channels > 2):
                raise ValueError("expected Ogg Opus")
            samples = audio.read(frames=20 * rate + 1 if setup else -1, dtype="float32", always_2d=True)
            if setup and not 8 * rate <= len(samples) <= 20 * rate:
                raise ValueError("invalid setup duration")
    except soundfile.LibsndfileError as error:
        raise ValueError(f"not readable audio: {error}") from error
    samples = samples.mean(axis=1)
    if rate != SAMPLE_RATE:
        import torch
        from torchaudio.functional import resample

        samples = resample(torch.from_numpy(samples), rate, SAMPLE_RATE).numpy()
    return samples


def clips_of(samples, ranges: list[tuple[float, float]]) -> list:
    """The clips of `ranges`; None for one outside the audio or under MIN_SECONDS. Over MAX_SECONDS is cut."""
    clips = []
    for start, end in ranges:
        clip = samples[int(start * SAMPLE_RATE) : int(min(end, start + MAX_SECONDS) * SAMPLE_RATE)]
        clips.append(clip if clip.size / SAMPLE_RATE >= MIN_SECONDS else None)
    return clips


def parse_ranges(header: str) -> list[tuple[float, float]]:
    try:
        ranges = [(float(a), float(b)) for a, b in json.loads(header)]
    except (TypeError, ValueError) as error:
        raise ValueError("X-Ranges must be a JSON list of [start, end] seconds") from error
    if not 0 < len(ranges) <= MAX_RANGES or any(not 0 <= a < b for a, b in ranges):
        raise ValueError(f"X-Ranges needs 1 to {MAX_RANGES} ranges with 0 <= start < end")
    return ranges


def synthetic_clip(seconds: float = 3.0):
    """A voiced-sounding tone: harmonics of 140 Hz at a syllable-like rate, plus noise."""
    import numpy as np

    t = np.arange(int(seconds * SAMPLE_RATE)) / SAMPLE_RATE
    voice = sum(np.sin(2 * np.pi * 140 * k * t) / k for k in range(1, 6))
    envelope = 0.5 + 0.5 * np.sin(2 * np.pi * 4 * t)
    noise = np.random.default_rng(0).standard_normal(t.size)
    return (0.2 * voice * envelope + 0.01 * noise).astype(np.float32)


def self_check(models: Models):
    """Fails loudly if a model doesn't load and answer in shape."""
    import numpy as np

    first = np.array(embed(models, synthetic_clip()))
    assert first.shape == (DIMENSIONS,), first.shape
    assert abs(np.linalg.norm(first) - 1) < 1e-6
    assert np.allclose(first, embed(models, synthetic_clip()), atol=1e-5), "not deterministic"
    if not TRANSCRIBES:
        return
    heard = transcribe(models, synthetic_clip(5.0))
    assert set(heard) == {"durationSeconds", "models", "turns", "words"}, heard.keys()


# The fixture `check` proves on (made-up speech, macOS `say`): an American voice in English, then a French voice
# in French, and words each of them says. A host that runs `check` ships it beside app.py.
FIXTURE = Path(__file__).parent / "fixtures" / "two-voices.ogg"
FIXTURE_TURNS = [("0", "en"), ("1", "fr")]
FIXTURE_WORDS = {
    "en": ("weather", "mountains", "morning", "books", "window"),
    "fr": ("marché", "heures", "pain", "travail"),
}
# A word or turn may end this far past the audio (MLX's last token) and still be in time.
TIMING_SLACK_SECONDS = 0.1


def missing_models() -> list[str]:
    """The pinned models whose files are not all in MODEL_DIR: an install that never ran or was cut."""
    import glob

    missing = []
    for name, (_repo, _revision, files) in MODELS.items():
        folder = model_path(name)
        if files is None:
            present = os.path.isdir(folder) and any(not f.startswith(".") for f in os.listdir(folder))
        else:
            present = all(
                any(Path(p).is_file() and Path(p).stat().st_size for p in glob.glob(os.path.join(glob.escape(folder), pattern)))
                for pattern in files
            )
        if name == "mect-b2":
            present = present and os.path.isdir(antspeaker_path())
        if not present:
            missing.append(name)
    return missing


def verify():
    """Setup only. No weights loaded and no audio processed."""
    if missing := missing_models():
        sys.exit(f"Missing speech files for {', '.join(missing)}")
    if not TRANSCRIBES:
        import soundfile  # noqa: F401  (an import that fails is the runtime missing)
        import torch  # noqa: F401
        import torchaudio  # noqa: F401

        return
    onnxruntime = load_onnxruntime()
    import onnx_asr

    if not callable(onnx_asr.load_model) or "CPUExecutionProvider" not in onnxruntime.get_available_providers():
        sys.exit("Speech CPU runtime unavailable")


def timing_problems(heard: dict) -> list[str]:
    """What is wrong with a transcription's times: each within the audio, start <= end, words and turns in order,
    turns never overlapping. Names the problem only, never a word."""
    import math

    duration = heard["durationSeconds"]
    problems = []
    for kind in ("words", "turns"):
        last_start, last_end = 0.0, 0.0
        for item in heard[kind]:
            start, end = item["start"], item["end"]
            if not (
                math.isfinite(start) and math.isfinite(end) and 0 <= start <= end <= duration + TIMING_SLACK_SECONDS
            ):
                problems.append(f"a {kind[:-1]} outside the audio or ending before it starts")
            elif start < last_start or (kind == "turns" and start < last_end):
                problems.append(f"{kind} out of order or overlapping")
            last_start, last_end = start, end
    return sorted(set(problems))


def fixture_french(text: str) -> str:
    """Only for the synthetic clip, v3 writes the spoken time as 8h or 8 h."""
    return re.sub(r"\b8\s*h\b", "8 heures", text)


def fixture_problems(heard: dict) -> list[str]:
    """What the fixture's transcription gets wrong: its speakers and languages, words each says, and their times.
    Counts only: no word heard is ever named."""
    problems = timing_problems(heard)
    turns = heard["turns"]
    if [(t["speaker"], t["language"]) for t in turns] != FIXTURE_TURNS:
        problems.append(f"expected 2 turns, speakers 0 then 1 in en then fr; got {len(turns)} turns")
    elif [max(t["scores"], key=t["scores"].get) for t in turns] != [lang for _, lang in FIXTURE_TURNS]:
        problems.append("language scores disagree with the turns' languages")
    if len(turns) == len(FIXTURE_TURNS):
        switch = turns[1]["start"]
        said = {
            "en": " ".join(w["text"] for w in heard["words"] if w["start"] < switch).lower(),
            "fr": fixture_french(" ".join(w["text"] for w in heard["words"] if w["start"] >= switch).lower()),
        }
        for lang, expected in FIXTURE_WORDS.items():
            found = sum(word in said[lang] for word in expected)
            if found < len(expected):
                problems.append(f"{lang}: {found} of {len(expected)} expected words")
    return problems


def voice_problems(models: Models, samples) -> list[str]:
    """What recognition gets wrong on the fixture: its first voice must sound more like itself than like its second."""
    first, again, other = (embed(models, samples[a * SAMPLE_RATE : b * SAMPLE_RATE]) for a, b in ((0, 2), (2, 4), (6, 10)))
    same, apart = (sum(x * y for x, y in zip(first, v)) for v in (again, other))
    return [] if same > apart else [f"its two voices not told apart (same {same:.2f}, other {apart:.2f})"]


def check(*, load=None) -> int:
    """Offline proof of an install: every pinned file present, the models' self-check, and the bundled fixture
    heard as its two voices, languages and words in valid time. Prints only outcomes (never a word or any audio);
    0 when all pass."""
    # Inference never reaches the network: a missing file is a failure here, never a download.
    for flag in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE"):
        os.environ[flag] = "1"
    what = f"{RUNTIME}, parakeet {provenance('parakeet')} in {PARAKEET_FOLDER}" if TRANSCRIBES else "recognition only"
    print(f"check: {what}", flush=True)

    def fail(reason: str) -> int:
        print(f"check failed: {reason}", file=sys.stderr, flush=True)
        return 1

    if missing := missing_models():
        return fail(f"missing model files for {', '.join(missing)} under MODEL_DIR (run download)")
    if not FIXTURE.is_file():
        return fail(f"missing fixture {FIXTURE.name}")
    try:
        began = time.monotonic()
        models = (load or Models)()
        self_check(models)
        loaded = time.monotonic()
        samples = read_audio(FIXTURE.read_bytes())
        if not TRANSCRIBES:
            if problems := voice_problems(models, samples):
                return fail("; ".join(problems))
            print(f"check passed: load and self-check {loaded - began:.1f} s, two voices told apart", flush=True)
            return 0
        heard = transcribe(models, samples)
        heard_at = time.monotonic()
    except Exception as error:  # noqa: BLE001  any failure is the check's answer, without its traceback's locals
        return fail(type(error).__name__)
    if problems := fixture_problems(heard):
        return fail("; ".join(problems))
    print(
        f"check passed: load and self-check {loaded - began:.1f} s, fixture {heard['durationSeconds']:.1f} s heard in "
        f"{heard_at - loaded:.1f} s, {len(heard['turns'])} turns, {len(heard['words'])} words",
        flush=True,
    )
    return 0


def enqueue(priority: str, work, future: Future, gone=lambda: False) -> bool:
    """False when that priority's queue is full."""
    try:
        began, paused_before = time.monotonic(), paused_total()
        waiting[priority].put_nowait((work, future, lambda: wait_over(began, paused_before), gone))
    except queue.Full:
        return False
    waiting_count.release()
    return True


def next_work():
    """The highest priority's oldest waiting request; blocks while there is none."""
    waiting_count.acquire()
    for line in waiting.values():  # one worker takes: what was counted is there
        try:
            return line.get_nowait()
        except queue.Empty:
            continue
    raise AssertionError("counted work missing")


def run_next(models: Models):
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


def worker(models: Models):
    while True:
        run_next(models)


def idle_reaper(
    models: Models,
    stop_event: threading.Event | None = None,
    interval: float | None = None,
):
    """Periodically unloads idle models so quiet stretches don't keep GBs pinned in RAM (IDLE_UNLOAD_SECONDS 0
    keeps them), hands back what work freed once it has been quiet for a period (the models kept warm stay), and drops
    an abandoned dictation's words."""
    trimmed = 0.0
    wait = min(30.0, max(1.0, IDLE_UNLOAD_SECONDS / 4.0) if IDLE_UNLOAD_SECONDS > 0 else 30.0) if interval is None else interval
    while True:
        if stop_event is not None:
            if stop_event.wait(wait):
                return
        else:
            time.sleep(wait)
        models.unload_idle()
        if trimmed < models.last_used() <= time.monotonic() - wait:
            _trim_process_memory()
            trimmed = time.monotonic()
        drop_settled(SETTLED_KEPT_SECONDS)
        drop_embedded(EMBEDDED_KEPT_SECONDS)


def keep_ready(models: Models):
    while True:
        time.sleep(READY_SECONDS)
        try:
            models.stay_ready()
        except Exception as error:  # only a slower first preview
            print(f"keeping dictation ready failed: {type(error).__name__}", flush=True)
            return


class Handler(BaseHTTPRequestHandler):
    secret = b""
    models: Models | None = None

    def do_GET(self):
        if self.path == "/owner-voice":
            if not hmac.compare_digest(self.headers.get("X-Identity-Secret", "").encode(), self.secret):
                return self.reply(401, {"error": "unauthorized"})
            return self.reply(200, speaker_info())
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
        if length > (1024 * 1024 if self.path == "/owner-voice" else MAX_OGG_BYTES):
            return self.reply(413, {"error": "body too large"})
        priority = self.headers.get("X-Priority", "ordinary")
        if priority not in waiting:
            return self.reply(400, {"error": "X-Priority must be interactive or ordinary"})
        body = self.rfile.read(length)
        early = self.headers.get("X-Early") == "1"
        if not TRANSCRIBES and self.path != "/embed-ranges":
            return self.reply(409, {"error": "this service only recognizes voices"})
        try:
            if self.path == "/warm":
                if self.models is None:
                    return self.reply(503, {"error": "busy"}, {"Retry-After": RETRY_AFTER})
                try:
                    self.models.warm()
                except Exception as error:
                    return self.reply(500, {"error": type(error).__name__})
                return self.reply(200, {"ok": True})
            if self.path == "/dictate":
                samples = read_audio(body)
                if self.models is None:
                    return self.reply(503, {"error": "busy"}, {"Retry-After": RETRY_AFTER})
                preview = self.headers.get("X-Preview") == "1"
                resumable = self.headers.get("X-Resumable") == "1"
                if resumable:
                    note_dictation()
                try:
                    heard = dictate(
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
                samples = read_audio(body, setup=True) if setup else read_audio(body)
                if setup or priority == "interactive":
                    if self.models is None:
                        return self.reply(503, {"error": "busy"}, {"Retry-After": RETRY_AFTER})
                    try:
                        with interactive_gate():
                            if self.caller_gone():
                                return None
                            heard = (owner_voice(self.models, samples) if setup
                                     else transcribe(self.models, samples, preemptible=False,
                                                     gone=self.caller_gone,
                                                     **({} if languages else {"languages": False})))
                    except CallerGone:
                        return None
                    except Exception as error:
                        return self.reply(500, {"error": type(error).__name__})
                    return self.reply(200, heard)
                return self.run(
                    lambda models: transcribe(models, samples, languages=languages, gone=self.caller_gone),
                    lambda heard: heard, priority)
            clips = clips_of(read_audio(body), parse_ranges(self.headers.get("X-Ranges", "")))
        except ValueError as error:
            return self.reply(400, {"error": str(error)})
        kept = [c for c in clips if c is not None]

        def answer(embeddings):
            found = iter(embeddings)
            model, revision = speaker_pin()
            return {
                "embeddings": [
                    None if c is None else {"durationSeconds": c.size / SAMPLE_RATE, "embedding": next(found)}
                    for c in clips
                ],
                "modelId": model,
                "modelRevision": revision,
            }

        keep = early or priority == "interactive"

        def embed_all(models, *, dictation_only: bool = False):
            out = []
            for c in kept:
                wait_for_interactive_clear(dictation_only=dictation_only)
                stop_if(self.caller_gone)
                out.append(embed_once(models, c, keep=keep))
            return out

        if priority == "interactive":
            if self.models is None:
                return self.reply(503, {"error": "busy"}, {"Retry-After": RETRY_AFTER})
            try:
                with interactive_gate():
                    if self.caller_gone():
                        return None
                    embeddings = embed_all(self.models, dictation_only=True)
            except CallerGone:
                return None
            except Exception as error:
                return self.reply(500, {"error": type(error).__name__})
            return self.reply(200, answer(embeddings))

        self.run(embed_all, answer, priority)

    def run(self, work, answer, priority="ordinary"):
        """`work` on the worker; its result through `answer` to the caller."""
        future: Future = Future()
        if not enqueue(priority, work, future, self.caller_gone):
            return self.reply(503, {"error": "busy"}, {"Retry-After": RETRY_AFTER})
        began, paused_before = time.monotonic(), paused_total()
        while True:
            try:
                result = future.result(timeout=CALLER_CHECK_SECONDS)
                break
            except FutureTimeout:
                if self.caller_gone():
                    future.cancel()  # still waiting, it never runs; under way, it finishes unanswered
                    return None
                if wait_over(began, paused_before):
                    future.cancel()
                    return self.reply(504, {"error": "timed out"})
            except CancelledError:  # the worker found it past its wait, or its caller gone
                return None if self.caller_gone() else self.reply(504, {"error": "timed out"})
            except CallerGone:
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


def _trim_process_memory() -> None:
    """Hands freed heap pages back to the OS, after models unload or work ends."""
    if sys.platform == "darwin":
        try:
            libsystem = ctypes.CDLL(None)
            libsystem.malloc_zone_pressure_relief.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
            libsystem.malloc_zone_pressure_relief.restype = ctypes.c_size_t
            libsystem.malloc_zone_pressure_relief(None, 0)
            # macOS 27 answers that with nothing and keeps the last big buffers it freed, up to 1 GB here. That cache
            # holds a bounded number: untouched blocks (no memory of their own) push the used ones out.
            libsystem.malloc.argtypes, libsystem.malloc.restype = [ctypes.c_size_t], ctypes.c_void_p
            libsystem.free.argtypes, libsystem.free.restype = [ctypes.c_void_p], None
            for block in [libsystem.malloc(4 << 20) for _ in range(64)]:
                libsystem.free(block)
        except Exception:
            pass
        return
    if sys.platform != "win32":
        return
    try:
        kernel32 = ctypes.WinDLL("kernel32")
        kernel32.SetProcessWorkingSetSize(
            kernel32.GetCurrentProcess(), ctypes.c_size_t(-1), ctypes.c_size_t(-1)
        )
    except Exception:
        pass


def _run_subprocess_self_check() -> None:
    kwargs = {"creationflags": subprocess.CREATE_NO_WINDOW} if sys.platform == "win32" else {}
    subprocess.run([sys.executable, __file__, "self-check"], check=True, **kwargs)


def startup_models(
    *,
    idle_seconds: float | None = None,
    run_self_check=None,
    make_models=Models,
    check_in_process=self_check,
) -> Models:
    """Runs the startup self-check and returns the server's Models. When idle unloading is enabled,
    runs self-check in a short-lived child process so the OS reclaims weights and C++/ONNX arenas
    immediately instead of pinning GBs for IDLE_UNLOAD_SECONDS and retaining fragmented heap."""
    timeout = IDLE_UNLOAD_SECONDS if idle_seconds is None else idle_seconds
    if timeout > 0:
        (run_self_check or _run_subprocess_self_check)()
        return make_models(eager=False)
    models = make_models(eager=True)
    check_in_process(models)
    return models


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
    # "::" is dual stack: IPv4 and IPv6 hosts both reach it. Life.app's voice job sets 127.0.0.1.
    Server.address_family = socket.AF_INET6 if ":" in host else socket.AF_INET
    Server((host, int(os.environ.get("PORT", "8000"))), Handler).serve_forever()


if __name__ == "__main__":
    main()
