#!/usr/bin/env python3
"""Offline local trainer and strict holdout gate for the Hey Life wake-word flywheel.

Runs 100% locally on the owner's Mac or Windows PC with zero network calls
(`HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, `DO_NOT_TRACK=1`, `ORT_DISABLE_TELEMETRY=1`), targeting
`livekit-wakeword` v2.2.0 (`livekit.wakeword` for streaming inference,
`livekit.wakeword_train` for single-process in-memory training with `workers=0`).

Required local public offline inputs (no install provisions them today):
  - `encoder:standard`: cached standard encoder `config.json` + `model.safetensors`
    (pinned via `LIVEKIT_WAKEWORD_ENCODERS` even when `micro` is absent)
  - `pool:noise`: cached 1D float noise pool (`pools/noise.npy`, > 60 s, finite, non-silent)
  - `pool:rirs`: cached 2D float room pool (`pools/rirs.npy`, finite, non-silent)
  - `dataset:hey_life`: finished packed public Hey Life phrase set (`clipsets/hey_life/`)
  - `speech:background`: local 16 kHz mono int16 public background speech (`pools/speech.npy`,
    at least 125 min; final 120 min reserved exclusively for calibration, both splits non-silent)

Contract (JSON on stdout):
  - `unavailable`: missing or invalid local prerequisites (Python packages, model, or offline inputs).
  - `holdout_collecting`: archived new clips into the recording-level split, but fewer
    than `min_holdout` distinct post-deployment independent holdout recordings exist.
  - `rejected`: candidate trained and evaluated on the identical streaming holdout split,
    did not strictly beat the current model without regression.
  - `promoted`: candidate strictly beat the current model without regression, verified
    with ONNX Runtime smoke test, backed up previous model to `.prev.onnx`, and atomically
    replaced the active `.onnx` + `manifest.json`.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import shutil
import struct
import tempfile
import wave
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Hard offline / telemetry-free environment before importing ML libraries.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["DO_NOT_TRACK"] = "1"
os.environ["ORT_DISABLE_TELEMETRY"] = "1"
os.environ.setdefault("OMP_NUM_THREADS", "4")
os.environ.setdefault("TORCH_NUM_THREADS", "4")

SR = 16000
MIN_INDEPENDENT_HOLDOUT = 15
HOLDOUT_MOD = 5  # 2/5 (40%) of distinct recording jobs go to the frozen independent holdout
CHUNK_SAMPLES = 1280  # 80 ms @ 16 kHz
CHUNK_MS = 80
REFRACTORY_MS = 2000  # Exact 2.0 s refractory matching iOS HeyLifeDetector

PACKED_PHRASE_SET_NAME = "hey_life"
DEFAULT_ENCODERS_TAG = "v2.0.0"
CLIPSET_CATS = ("positive", "adversarial", "speech")
CLIPSET_KEYS = ("audio", "offsets", "lengths", "starts", "ends")
CALIBRATION_SEGMENT_SAMPLES = 60 * SR  # 960,000 samples (1 min; max calibration noise crop)
CALIBRATION_SPEECH_MINUTES = 120
MIN_BACKGROUND_SPEECH_MINUTES = 125
CALIBRATION_SPEECH_SAMPLES = CALIBRATION_SPEECH_MINUTES * CALIBRATION_SEGMENT_SAMPLES
MIN_BACKGROUND_SPEECH_SAMPLES = MIN_BACKGROUND_SPEECH_MINUTES * CALIBRATION_SEGMENT_SAMPLES
SCAN_CHUNK_SAMPLES = 4_000_000
MAX_SAFETENSORS_HEADER_BYTES = 10_000_000
LOCAL_TRAIN_SPEECH_LISTING = [("local", "train")]
LOCAL_CALIBRATION_SPEECH_LISTING = [("local", "calibration")]


def emit(payload: dict[str, Any]) -> None:
    print(json.dumps(payload, sort_keys=True))


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def parse_iso_ms(value: str | None) -> int | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except ValueError:
        return None


DEFAULT_TRAIN_CONFIG_YAML = (
    'wakeword: "hey life"\n'
    'language: "en"\n'
    "steps: 1500\n"
    "target_fpph: 0.5\n"
)


def ensure_train_config(eval_dir: Path) -> Path:
    """Writes default train-config.yaml atomically on a fresh install when absent."""
    cfg_path = eval_dir / "train-config.yaml"
    if not cfg_path.exists():
        eval_dir.mkdir(parents=True, exist_ok=True)
        tmp = cfg_path.with_suffix(".yaml.tmp")
        tmp.write_text(DEFAULT_TRAIN_CONFIG_YAML, encoding="utf-8")
        os.replace(tmp, cfg_path)
    return cfg_path


def livekit_cache_dir() -> Path:
    try:
        from livekit.wakeword_train import data as lk_data  # type: ignore

        return Path(lk_data.CACHE)
    except Exception:
        return Path.home() / ".cache" / "livekit-wakeword"


def encoders_release_tag() -> str:
    try:
        from livekit.wakeword_train import encoders as lk_encoders  # type: ignore

        return str(lk_encoders.ENCODERS_RELEASE[1])
    except Exception:
        return DEFAULT_ENCODERS_TAG


def resolve_encoder_root(cache_dir: Path) -> Path:
    env_root = os.environ.get("LIVEKIT_WAKEWORD_ENCODERS")
    if env_root:
        return Path(env_root)
    return cache_dir / "encoders" / encoders_release_tag()


def _close_mmap(arr: Any) -> None:
    cur = arr
    seen: set[int] = set()
    while cur is not None and id(cur) not in seen:
        seen.add(id(cur))
        mm = getattr(cur, "_mmap", None)
        if mm is not None:
            try:
                mm.close()
            except Exception:
                pass
        cur = getattr(cur, "base", None)


def close_offline_inputs(loaded: dict[str, Any]) -> None:
    for key in ("noise", "rirs", "train_speech", "cal_speech"):
        if key in loaded:
            _close_mmap(loaded[key])
    packed = loaded.get("packed_phrase_set")
    if isinstance(packed, dict):
        for arrays in packed.values():
            for arr in arrays:
                _close_mmap(arr)


def validate_safetensors_file(path: Path) -> bool:
    if not path.is_file():
        return False
    try:
        size = path.stat().st_size
        if size <= 8:
            return False
        with path.open("rb") as f:
            header_len = struct.unpack("<Q", f.read(8))[0]
            if (
                header_len == 0
                or header_len > MAX_SAFETENSORS_HEADER_BYTES
                or 8 + header_len > size
            ):
                return False
            header = json.loads(f.read(header_len).decode("utf-8"))
        if not isinstance(header, dict):
            return False
        data_bytes = size - 8 - header_len
        tensor_count = 0
        for key, meta in header.items():
            if key == "__metadata__":
                continue
            if not isinstance(meta, dict):
                return False
            offsets = meta.get("data_offsets")
            if (
                not isinstance(offsets, list)
                or len(offsets) != 2
                or not all(isinstance(v, int) and not isinstance(v, bool) for v in offsets)
            ):
                return False
            start, end = offsets
            if start < 0 or end < start or end > data_bytes:
                return False
            tensor_count += 1
        return tensor_count > 0
    except Exception:
        return False


def validate_standard_encoder(cache_dir: Path) -> Path | None:
    """Validates cached standard encoder config and weights; returns root to pin even without micro."""
    root = resolve_encoder_root(cache_dir)
    standard_dir = root / "standard"
    cfg_path = standard_dir / "config.json"
    weights_path = standard_dir / "model.safetensors"
    if not cfg_path.is_file() or not validate_safetensors_file(weights_path):
        return None
    try:
        cfg = json.loads(cfg_path.read_text("utf-8"))
        if not isinstance(cfg, dict):
            return None
        if cfg.get("tier") != "standard":
            return None
        top = cfg.get("top")
        if top is None or isinstance(top, bool) or int(str(top)) < 0:
            return None
        text_mode = cfg.get("text_mode")
        if not isinstance(text_mode, str) or not text_mode.strip():
            return None
        return root
    except Exception:
        return None


def _has_nonzero_1d(arr: Any) -> bool:
    import numpy as np

    n = len(arr)
    for start in range(0, n, SCAN_CHUNK_SAMPLES):
        if np.any(arr[start : start + SCAN_CHUNK_SAMPLES] != 0):
            return True
    return False


def _finite_and_nonzero_1d(arr: Any) -> bool:
    import numpy as np

    n = len(arr)
    any_nz = False
    for start in range(0, n, SCAN_CHUNK_SAMPLES):
        chunk = arr[start : start + SCAN_CHUNK_SAMPLES]
        if not np.isfinite(chunk).all():
            return False
        if not any_nz and np.any(chunk != 0):
            any_nz = True
    return any_nz


def load_noise_pool_offline(cache_dir: Path) -> Any | None:
    import numpy as np

    path = cache_dir / "pools" / "noise.npy"
    if not path.is_file():
        return None
    arr = None
    try:
        arr = np.load(path, mmap_mode="r", allow_pickle=False)
        if (
            arr.ndim != 1
            or not np.issubdtype(arr.dtype, np.floating)
            or len(arr) <= CALIBRATION_SEGMENT_SAMPLES
            or not _finite_and_nonzero_1d(arr)
        ):
            _close_mmap(arr)
            return None
        return arr
    except Exception:
        _close_mmap(arr)
        return None


def load_rir_pool_offline(cache_dir: Path) -> Any | None:
    import numpy as np

    path = cache_dir / "pools" / "rirs.npy"
    if not path.is_file():
        return None
    arr = None
    try:
        arr = np.load(path, mmap_mode="r", allow_pickle=False)
        if (
            arr.ndim != 2
            or not np.issubdtype(arr.dtype, np.floating)
            or arr.shape[0] < 1
            or arr.shape[1] < 1
        ):
            _close_mmap(arr)
            return None
        for start in range(0, arr.shape[0], 256):
            chunk = arr[start : start + 256]
            if not np.isfinite(chunk).all() or not np.any(chunk != 0, axis=1).all():
                _close_mmap(arr)
                return None
        return arr
    except Exception:
        _close_mmap(arr)
        return None


def load_packed_phrase_set_offline(
    cache_dir: Path, basename: str = PACKED_PHRASE_SET_NAME
) -> dict[str, tuple[Any, Any, Any, Any, Any]] | None:
    """Reads a finished packed public phrase set directly under a fixed basename (never a path)."""
    import numpy as np

    if (
        not basename
        or "/" in basename
        or "\\" in basename
        or ":" in basename
        or basename in (".", "..")
    ):
        return None
    cdir = cache_dir / "clipsets" / basename
    if not cdir.is_dir():
        return None
    loaded: dict[str, tuple[Any, Any, Any, Any, Any]] = {}
    try:
        for cat in CLIPSET_CATS:
            cat_dir = cdir / cat
            if not all((cat_dir / f"{k}.npy").is_file() for k in CLIPSET_KEYS):
                raise ValueError("incomplete clipset category")
            audio = np.load(cat_dir / "audio.npy", mmap_mode="r", allow_pickle=False)
            loaded[cat] = (audio, None, None, None, None)
            if audio.ndim != 1 or audio.dtype != np.int16:
                raise ValueError("invalid clipset audio")
            meta = []
            for k in CLIPSET_KEYS[1:]:
                arr = np.load(cat_dir / f"{k}.npy", allow_pickle=False)
                if arr.ndim != 1 or not np.issubdtype(arr.dtype, np.integer):
                    raise ValueError(f"invalid clipset {k}")
                meta.append(np.asarray(arr, dtype=np.int64))
            offsets, lengths, starts, ends = meta
            n = len(offsets)
            if not (len(lengths) == len(starts) == len(ends) == n):
                raise ValueError("mismatched clipset lengths")
            if cat == "positive" and n == 0:
                raise ValueError("empty positive phrase set")
            if n > 0:
                if (
                    not np.all(offsets >= 0)
                    or not np.all(lengths > 0)
                    or not np.all(offsets <= len(audio) - lengths)
                    or not np.all(starts >= 0)
                    or not np.all(starts <= ends)
                    or not np.all(ends <= lengths)
                ):
                    raise ValueError("out-of-bounds clipset spans")
                if cat == "positive" and not np.all(ends > 0):
                    raise ValueError("non-positive phrase end")
                if not _has_nonzero_1d(audio):
                    raise ValueError("silent clipset audio")
            loaded[cat] = (audio, offsets, lengths, starts, ends)
        return loaded
    except Exception:
        for arrays in loaded.values():
            for arr in arrays:
                _close_mmap(arr)
        return None


def load_background_speech_splits(cache_dir: Path) -> tuple[Any, Any] | None:
    """Opens 16 kHz mono int16 public background speech (>= 125 min) and splits final 120 min for calibration."""
    import numpy as np

    path = cache_dir / "pools" / "speech.npy"
    if not path.is_file():
        return None
    arr = None
    try:
        arr = np.load(path, mmap_mode="r", allow_pickle=False)
        if arr.ndim != 1 or arr.dtype != np.int16 or len(arr) < MIN_BACKGROUND_SPEECH_SAMPLES:
            _close_mmap(arr)
            return None
        cal_start = len(arr) - CALIBRATION_SPEECH_SAMPLES
        train_speech = arr[:cal_start]
        cal_speech = arr[cal_start:]
        if not _has_nonzero_1d(train_speech) or not _has_nonzero_1d(cal_speech):
            _close_mmap(arr)
            return None
        return train_speech, cal_speech
    except Exception:
        _close_mmap(arr)
        return None


def load_offline_inputs(cache_dir: Path) -> tuple[dict[str, Any], list[str]]:
    """Validates and opens required offline public training inputs without downloading."""
    loaded: dict[str, Any] = {}
    missing: list[str] = []

    encoder_root = validate_standard_encoder(cache_dir)
    if encoder_root is None:
        missing.append("encoder:standard")
    else:
        loaded["encoder_root"] = encoder_root

    try:
        import numpy  # noqa: F401

        has_numpy = True
    except Exception:
        has_numpy = False

    if not has_numpy:
        if not (cache_dir / "pools" / "noise.npy").is_file():
            missing.append("pool:noise")
        if not (cache_dir / "pools" / "rirs.npy").is_file():
            missing.append("pool:rirs")
        cdir = cache_dir / "clipsets" / PACKED_PHRASE_SET_NAME
        if not all(
            (cdir / cat / f"{k}.npy").is_file()
            for cat in CLIPSET_CATS
            for k in CLIPSET_KEYS
        ):
            missing.append("dataset:hey_life")
        if not (cache_dir / "pools" / "speech.npy").is_file():
            missing.append("speech:background")
        return loaded, missing

    noise = load_noise_pool_offline(cache_dir)
    if noise is None:
        missing.append("pool:noise")
    else:
        loaded["noise"] = noise

    rirs = load_rir_pool_offline(cache_dir)
    if rirs is None:
        missing.append("pool:rirs")
    else:
        loaded["rirs"] = rirs

    packed = load_packed_phrase_set_offline(cache_dir)
    if packed is None:
        missing.append("dataset:hey_life")
    else:
        loaded["packed_phrase_set"] = packed

    speech = load_background_speech_splits(cache_dir)
    if speech is None:
        missing.append("speech:background")
    else:
        loaded["train_speech"], loaded["cal_speech"] = speech

    return loaded, missing


def load_onnxruntime():
    """ONNX Runtime with its usage reports to Microsoft off: the variable above stops the builds that send them
    themselves, this call asks the Windows build, which hands them to Windows, to stop (as `apps/voice-identity/app.py`)."""
    import onnxruntime

    onnxruntime.disable_telemetry_events()
    return onnxruntime


def check_prerequisites(
    state_dir: Path,
    active_model: Path,
    cache_dir: Path | None = None,
) -> list[str]:
    del state_dir
    missing: list[str] = []
    for mod in (
        "numpy",
        "onnxruntime",
        "torch",
        "livekit.wakeword",
        "livekit.wakeword_train",
    ):
        try:
            if mod == "onnxruntime":
                load_onnxruntime()
            else:
                __import__(mod)
        except Exception:
            missing.append(f"python:{mod}")
    if not active_model.exists():
        missing.append(f"model:{active_model.name}")
    resolved_cache = cache_dir if cache_dir is not None else livekit_cache_dir()
    loaded, offline_missing = load_offline_inputs(resolved_cache)
    close_offline_inputs(loaded)
    missing.extend(offline_missing)
    return missing


def join_flywheel_clipsets(
    packed: dict[str, tuple[Any, Any, Any, Any, Any]],
    archive_dir: Path,
    clipset_cls: Any,
) -> dict[str, Any]:
    """Joins packed public phrase ClipSets with local archived train WAVs in memory (no cache writes)."""
    import numpy as np

    pos_wavs = sorted((archive_dir / "train" / "pos").glob("*.wav"))
    neg_wavs = sorted((archive_dir / "train" / "neg").glob("*.wav"))
    cat_wavs = {"adversarial": neg_wavs, "positive": pos_wavs, "speech": []}

    merged: dict[str, Any] = {}
    for cat in CLIPSET_CATS:
        p_audio, p_offsets, p_lengths, p_starts, p_ends = packed[cat]
        audio_parts: list[Any] = []
        offsets: list[int] = []
        lengths: list[int] = []
        starts: list[int] = []
        ends: list[int] = []
        cursor = 0
        for wp in cat_wavs[cat]:
            pcm = read_wav_int16(wp)
            if len(pcm) == 0:
                continue
            audio_parts.append(pcm)
            offsets.append(cursor)
            lengths.append(len(pcm))
            starts.append(0)
            ends.append(len(pcm))
            cursor += len(pcm)
        if not audio_parts:
            merged[cat] = clipset_cls(p_audio, p_offsets, p_lengths, p_starts, p_ends)
            continue
        local_audio = np.concatenate(audio_parts).astype(np.int16)
        local_offsets = np.array(offsets, dtype=np.int64)
        local_lengths = np.array(lengths, dtype=np.int64)
        local_starts = np.array(starts, dtype=np.int64)
        local_ends = np.array(ends, dtype=np.int64)
        if len(p_offsets) == 0:
            merged[cat] = clipset_cls(
                local_audio, local_offsets, local_lengths, local_starts, local_ends
            )
            continue
        base = len(p_audio)
        merged[cat] = clipset_cls(
            np.concatenate([np.asarray(p_audio, dtype=np.int16), local_audio]),
            np.concatenate([p_offsets, local_offsets + base]),
            np.concatenate([p_lengths, local_lengths]),
            np.concatenate([p_starts, local_starts]),
            np.concatenate([p_ends, local_ends]),
        )
    return merged


class LocalStreamPool:
    """In-process offline speech pool serving crops from disjoint train and calibration splits."""

    def __init__(
        self,
        train_speech: Any,
        cal_speech: Any,
        files: list[tuple[str, str]],
        buffer_s: float = 1800.0,
        seed: int = 0,
        min_fill_s: float = 300.0,
        refresh_s: float = 600.0,
    ) -> None:
        del buffer_s, seed, min_fill_s, refresh_s
        if files == LOCAL_TRAIN_SPEECH_LISTING:
            self._pcm = train_speech
            self._sequential = False
        elif files == LOCAL_CALIBRATION_SPEECH_LISTING:
            self._pcm = cal_speech
            self._sequential = True
        else:
            raise RuntimeError(f"offline trainer refused unexpected speech listing: {files!r}")
        self._cursor = 0

    def stop(self, join: bool = False, timeout: float = 60.0) -> None:
        del join, timeout

    def crop(self, rng: Any, length: int, max_wait_s: float = 180.0) -> Any:
        import numpy as np

        del max_wait_s
        if length <= 0:
            raise ValueError(f"crop length must be positive, got {length}")
        total = len(self._pcm)
        if total < length:
            raise ValueError(f"local background speech too short ({total} < {length})")
        if self._sequential and self._cursor + length <= total:
            start = self._cursor
            self._cursor += length
        else:
            start = int(rng.integers(0, total - length + 1))
        return np.asarray(self._pcm[start : start + length], dtype=np.int16).copy()


@contextlib.contextmanager
def offline_livekit_runtime(
    encoder_root: Path,
    noise: Any,
    rirs: Any,
    merged_clipsets: dict[str, Any],
    train_speech: Any,
    cal_speech: Any,
):
    """Installs in-process offline LiveKit loaders and blocks remote resolvers and cache rewrites."""
    import numpy as np
    from livekit.wakeword_train import data as lk_data  # type: ignore
    from livekit.wakeword_train import encoders as lk_encoders  # type: ignore
    from livekit.wakeword_train import loop as lk_loop  # type: ignore

    rirs_f32 = np.asarray(rirs, dtype=np.float32)

    def _forbid_network(*_args: Any, **_kwargs: Any) -> Any:
        raise RuntimeError("offline trainer forbids network downloads and remote resolvers")

    def _offline_load_clipsets(dataset: Any) -> dict[str, Any]:
        if dataset != PACKED_PHRASE_SET_NAME:
            raise ValueError(
                f"offline trainer only reads fixed packed clipset {PACKED_PHRASE_SET_NAME!r}, "
                f"got {dataset!r}"
            )
        return merged_clipsets

    def _offline_noise_pool() -> Any:
        return noise

    def _offline_rir_pool(max_len: int = SR) -> Any:
        del max_len
        return rirs_f32

    def _offline_negative_speech_files() -> list[tuple[str, str]]:
        return list(LOCAL_TRAIN_SPEECH_LISTING)

    def _offline_calibration_speech_files() -> list[tuple[str, str]]:
        return list(LOCAL_CALIBRATION_SPEECH_LISTING)

    def _make_stream_pool(
        files: list[tuple[str, str]],
        buffer_s: float = 1800.0,
        seed: int = 0,
        min_fill_s: float = 300.0,
        refresh_s: float = 600.0,
    ) -> LocalStreamPool:
        return LocalStreamPool(
            train_speech,
            cal_speech,
            files,
            buffer_s=buffer_s,
            seed=seed,
            min_fill_s=min_fill_s,
            refresh_s=refresh_s,
        )

    orig_dataloader = lk_loop.DataLoader

    def _offline_dataloader(*args: Any, **kwargs: Any) -> Any:
        if kwargs.get("num_workers", 0) != 0:
            raise ValueError("offline trainer requires num_workers=0")
        kwargs.pop("prefetch_factor", None)
        kwargs["persistent_workers"] = False
        kwargs["timeout"] = 0
        return orig_dataloader(*args, **kwargs)

    prev_enc_env = os.environ.get("LIVEKIT_WAKEWORD_ENCODERS")
    saved = [
        (lk_encoders, "download_encoders", lk_encoders.download_encoders),
        (lk_encoders, "_fetch_asset", lk_encoders._fetch_asset),
        (lk_encoders, "_github_token", lk_encoders._github_token),
        (lk_data, "_bench_sources", lk_data._bench_sources),
        (lk_data, "load_clipsets", lk_data.load_clipsets),
        (lk_data, "noise_pool", lk_data.noise_pool),
        (lk_data, "rir_pool", lk_data.rir_pool),
        (lk_data, "negative_speech_files", lk_data.negative_speech_files),
        (lk_data, "StreamPool", lk_data.StreamPool),
        (lk_loop, "calibration_speech_files", lk_loop.calibration_speech_files),
        (lk_loop, "DataLoader", lk_loop.DataLoader),
    ]

    os.environ["LIVEKIT_WAKEWORD_ENCODERS"] = str(encoder_root)
    lk_encoders.download_encoders = _forbid_network
    lk_encoders._fetch_asset = _forbid_network
    lk_encoders._github_token = _forbid_network
    lk_data._bench_sources = _forbid_network
    lk_data.load_clipsets = _offline_load_clipsets
    lk_data.noise_pool = _offline_noise_pool
    lk_data.rir_pool = _offline_rir_pool
    lk_data.negative_speech_files = _offline_negative_speech_files
    lk_data.StreamPool = _make_stream_pool
    lk_loop.calibration_speech_files = _offline_calibration_speech_files
    lk_loop.DataLoader = _offline_dataloader
    try:
        yield
    finally:
        for mod, attr, val in saved:
            setattr(mod, attr, val)
        if prev_enc_env is None:
            os.environ.pop("LIVEKIT_WAKEWORD_ENCODERS", None)
        else:
            os.environ["LIVEKIT_WAKEWORD_ENCODERS"] = prev_enc_env


def load_historical_job_ids(eval_dir: Path) -> set[str]:
    """Loads job IDs from historical split.json (if present) so they never qualify as fresh holdout."""
    split_file = eval_dir / "split.json"
    if not split_file.exists():
        return set()
    try:
        raw = json.loads(split_file.read_text("utf-8"))
        ids: set[str] = set()
        if isinstance(raw, dict):
            for val in raw.values():
                if isinstance(val, list):
                    for item in val:
                        if isinstance(item, str):
                            ids.add(item)
                        elif isinstance(item, dict) and "job_id" in item:
                            ids.add(str(item["job_id"]))
        return ids
    except Exception:
        return set()


def load_split(split_path: Path) -> dict[str, str]:
    if split_path.exists():
        try:
            data = json.loads(split_path.read_text("utf-8"))
            if isinstance(data, dict):
                return {str(k): str(v) for k, v in data.items()}
        except Exception:
            pass
    return {}


def assign_job_bucket(split: dict[str, str], job_id: str, historical_ids: set[str]) -> str:
    if job_id in split:
        return split[job_id]
    # Historical training jobs may never enter the independent holdout.
    if job_id in historical_ids:
        split[job_id] = "train"
        return "train"
    digest = int(hashlib.sha256(job_id.encode("utf-8")).hexdigest()[:8], 16)
    bucket = "holdout" if (digest % HOLDOUT_MOD) < 2 else "train"
    split[job_id] = bucket
    return bucket


def archive_clips(
    manifest_in: list[dict[str, Any]],
    archive_dir: Path,
    split: dict[str, str],
    historical_ids: set[str],
    deployed_at_ms: int | None,
) -> tuple[int, int]:
    """Archives post-deployment WAV clips into train/holdout by jobId (recording-level split)."""
    added_pos = 0
    added_neg = 0
    for item in manifest_in:
        src = Path(item["wavPath"])
        if not src.exists():
            continue
        job_id = str(item["jobId"])
        kind = str(item["kind"])
        capture_start_ms = item.get("captureStartMs")
        if (
            deployed_at_ms is not None
            and isinstance(capture_start_ms, (int, float))
            and capture_start_ms < deployed_at_ms
        ):
            continue
        bucket = assign_job_bucket(split, job_id, historical_ids)
        label = "neg" if kind == "fp" else "pos"
        dest_dir = archive_dir / bucket / label
        dest_dir.mkdir(parents=True, exist_ok=True)
        dest = dest_dir / src.name
        if not dest.exists():
            shutil.copy2(src, dest)
            if label == "pos":
                added_pos += 1
            else:
                added_neg += 1
    return added_pos, added_neg


def distinct_holdout_recordings(
    holdout_pos: list[Path],
    historical_ids: set[str],
    deployed_at_ms: int | None,
) -> tuple[list[Path], set[str]]:
    """Filters post-deployment independent holdout WAVs and returns (eligible_wavs, distinct_job_ids)."""
    eligible_wavs: list[Path] = []
    jobs: set[str] = set()
    for wav_path in holdout_pos:
        stem = wav_path.stem
        if "_" not in stem:
            continue
        job_id, ts_part = stem.rsplit("_", 1)
        if not job_id or job_id in historical_ids:
            continue
        try:
            capture_ms = int(ts_part)
        except ValueError:
            continue
        if deployed_at_ms is not None and capture_ms < deployed_at_ms:
            continue
        eligible_wavs.append(wav_path)
        jobs.add(job_id)
    return eligible_wavs, jobs


def read_wav_int16(path: Path):
    import numpy as np

    with wave.open(str(path), "rb") as wf:
        if wf.getnchannels() != 1 or wf.getsampwidth() != 2 or wf.getframerate() != 16000:
            raise ValueError(f"unexpected wav format: {path}")
        return np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16)


def eval_streaming_onnx(
    model_path: Path,
    holdout_pos: list[Path],
    holdout_neg_pcm,
    threshold: float,
) -> dict[str, float]:
    """Evaluates an ONNX wake model using identical 80 ms streaming chunks and exact 2.0 s refractory."""
    import numpy as np
    from livekit.wakeword import WakeWordModel  # type: ignore

    detector = WakeWordModel(models=[str(model_path)])
    caught = 0
    for wav_path in holdout_pos:
        detector.reset()
        pcm = read_wav_int16(wav_path)
        hit = False
        for i in range(0, len(pcm), CHUNK_SAMPLES):
            chunk = pcm[i : i + CHUNK_SAMPLES]
            if len(chunk) < CHUNK_SAMPLES:
                chunk = np.pad(chunk, (0, CHUNK_SAMPLES - len(chunk)))
            scores = detector.predict(chunk)
            if max(scores.values(), default=0.0) >= threshold:
                hit = True
                break
        if hit:
            caught += 1

    detector.reset()
    false_alarms = 0
    last_hit_ms: int | None = None
    total_samples = len(holdout_neg_pcm)
    for chunk_idx, i in enumerate(range(0, total_samples, CHUNK_SAMPLES)):
        chunk = holdout_neg_pcm[i : i + CHUNK_SAMPLES]
        if len(chunk) < CHUNK_SAMPLES:
            break
        scores = detector.predict(chunk)
        now_ms = chunk_idx * CHUNK_MS
        if last_hit_ms is not None and (now_ms - last_hit_ms) < REFRACTORY_MS:
            continue
        if max(scores.values(), default=0.0) >= threshold:
            false_alarms += 1
            last_hit_ms = now_ms

    hours = max(total_samples / (16000.0 * 3600.0), 1e-6)
    recall = caught / max(len(holdout_pos), 1)
    return {
        "caught": float(caught),
        "fa_per_h": round(false_alarms / hours, 4),
        "false_alarms": float(false_alarms),
        "neg_hours": round(hours, 3),
        "positives": float(len(holdout_pos)),
        "recall": round(recall, 4),
    }


def smoke_test_onnx(model_path: Path) -> None:
    import numpy as np
    from livekit.wakeword.model import session_options  # type: ignore

    ort = load_onnxruntime()
    sess = ort.InferenceSession(
        str(model_path),
        sess_options=session_options(),
        providers=["CPUExecutionProvider"],
    )
    inputs = {}
    for inp in sess.get_inputs():
        shape = [d if isinstance(d, int) and d > 0 else 1 for d in inp.shape]
        dtype = np.int64 if "int64" in inp.type else np.float32
        inputs[inp.name] = np.zeros(shape, dtype=dtype)
    sess.run(None, inputs)


def atomic_promote(
    candidate_path: Path,
    active_model: Path,
    manifest_path: Path,
    metrics: dict[str, float],
) -> str:
    """Backs up active model to .prev.onnx, atomically replaces active in one syscall, updates manifest."""
    smoke_test_onnx(candidate_path)
    cand_sha = sha256_file(candidate_path)
    tmp_path = active_model.with_suffix(".onnx.tmp")
    prev_path = active_model.with_suffix(".prev.onnx")

    shutil.copy2(candidate_path, tmp_path)
    if active_model.exists():
        shutil.copy2(active_model, prev_path)
    # Single atomic POSIX rename: zero window where active_model is missing.
    os.replace(tmp_path, active_model)

    if manifest_path.exists():
        manifest = json.loads(manifest_path.read_text("utf-8"))
    else:
        manifest = {"models": []}

    now_iso = datetime.now(timezone.utc).isoformat()
    updated = False
    for entry in manifest.get("models", []):
        if entry.get("file") == active_model.name:
            entry["bytes"] = active_model.stat().st_size
            entry["sha256"] = cand_sha
            entry["deployed_at"] = now_iso
            entry["test_owner_recall"] = metrics["recall"]
            entry["unseen_test_fa_per_h"] = metrics["fa_per_h"]
            updated = True
            break
    if not updated:
        manifest.setdefault("models", []).append(
            {
                "bytes": active_model.stat().st_size,
                "deployed_at": now_iso,
                "file": active_model.name,
                "sha256": cand_sha,
                "test_owner_recall": metrics["recall"],
                "unseen_test_fa_per_h": metrics["fa_per_h"],
            }
        )
    manifest_tmp = manifest_path.with_suffix(".json.tmp")
    manifest_tmp.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    os.replace(manifest_tmp, manifest_path)
    return cand_sha


def read_negative_holdout(path: Path):
    """Own the evaluation tail before releasing the file mapping on Windows."""
    import numpy as np

    samples = np.load(path, mmap_mode="r", allow_pickle=False)
    try:
        split = int(len(samples) * 0.75)
        return np.array(samples[split:], dtype=np.int16, copy=True)
    finally:
        _close_mmap(samples)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--state-dir", required=True)
    parser.add_argument("--active-model", required=True)
    parser.add_argument("--clips-manifest", required=True)
    parser.add_argument("--threshold", type=float, required=True)
    parser.add_argument("--deployed-at", default=None)
    parser.add_argument("--min-holdout", type=int, default=MIN_INDEPENDENT_HOLDOUT)
    args = parser.parse_args()

    state_dir = Path(args.state_dir)
    active_model = Path(args.active_model)
    clips_manifest_path = Path(args.clips_manifest)
    eval_dir = state_dir / "wake-eval"
    archive_dir = eval_dir / "flywheel-clips"
    split_path = eval_dir / "flywheel-split.json"

    deployed_at_ms = parse_iso_ms(args.deployed_at)
    historical_ids = load_historical_job_ids(eval_dir)
    clips = json.loads(clips_manifest_path.read_text("utf-8")) if clips_manifest_path.exists() else []
    split = load_split(split_path)
    added_pos, added_neg = archive_clips(
        clips, archive_dir, split, historical_ids, deployed_at_ms
    )
    split_path.parent.mkdir(parents=True, exist_ok=True)
    split_tmp = split_path.with_suffix(".json.tmp")
    split_tmp.write_text(json.dumps(split, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(split_tmp, split_path)

    all_holdout_pos = sorted((archive_dir / "holdout" / "pos").glob("*.wav"))
    holdout_pos, independent_jobs = distinct_holdout_recordings(
        all_holdout_pos, historical_ids, deployed_at_ms
    )
    if len(independent_jobs) < args.min_holdout:
        emit(
            {
                "addedNeg": added_neg,
                "addedPos": added_pos,
                "holdoutPositives": len(independent_jobs),
                "ok": True,
                "requiredHoldoutPositives": args.min_holdout,
                "status": "holdout_collecting",
            }
        )
        return 0

    missing = check_prerequisites(state_dir, active_model)
    if missing:
        emit(
            {
                "holdoutPositives": len(independent_jobs),
                "missing": missing,
                "ok": False,
                "requiredHoldoutPositives": args.min_holdout,
                "status": "unavailable",
            }
        )
        return 0

    from dataclasses import replace

    import numpy as np
    from livekit.wakeword_train import data as lk_data  # type: ignore
    from livekit.wakeword_train import load_config  # type: ignore
    from livekit.wakeword_train.encoders import load_pretrained  # type: ignore
    from livekit.wakeword_train.export import calibrate, export_streaming  # type: ignore
    from livekit.wakeword_train.loop import (  # type: ignore
        TrainConfig,
        calibration_logit,
        default_aug,
        train,
    )
    from livekit.wakeword_train.pipeline import STANDARD_P_PARTY  # type: ignore

    # Use held-out tail (last 25%) of pendant_neg.npy (when present) + archived holdout hard negatives for FA/h.
    holdout_neg_parts: list[Any] = []
    neg_npy = eval_dir / "pendant_neg.npy"
    if neg_npy.exists():
        tail = read_negative_holdout(neg_npy)
        if len(tail):
            holdout_neg_parts.append(tail)
    for neg_wav in sorted((archive_dir / "holdout" / "neg").glob("*.wav")):
        pcm = read_wav_int16(neg_wav)
        if len(pcm) > 0:
            holdout_neg_parts.append(pcm)
    if not holdout_neg_parts:
        emit(
            {
                "addedNeg": added_neg,
                "addedPos": added_pos,
                "holdoutPositives": len(independent_jobs),
                "missingNegatives": True,
                "ok": True,
                "requiredHoldoutPositives": args.min_holdout,
                "status": "holdout_collecting",
            }
        )
        return 0
    holdout_neg_pcm = np.concatenate(holdout_neg_parts)

    loaded, offline_missing = load_offline_inputs(livekit_cache_dir())
    if offline_missing:
        close_offline_inputs(loaded)
        emit(
            {
                "holdoutPositives": len(independent_jobs),
                "missing": offline_missing,
                "ok": False,
                "requiredHoldoutPositives": args.min_holdout,
                "status": "unavailable",
            }
        )
        return 0

    cfg_path = ensure_train_config(eval_dir)
    out_dir = Path(tempfile.mkdtemp(prefix="flywheel-train-", dir=str(eval_dir)))
    try:
        cfg = load_config(cfg_path)
        merged_clipsets = join_flywheel_clipsets(
            loaded["packed_phrase_set"], archive_dir, lk_data.ClipSet
        )
        with offline_livekit_runtime(
            loaded["encoder_root"],
            loaded["noise"],
            loaded["rirs"],
            merged_clipsets,
            loaded["train_speech"],
            loaded["cal_speech"],
        ):
            start = load_pretrained("standard").bake(cfg.wakeword)
            aug = default_aug(start)
            train_aug = replace(aug, p_party=STANDARD_P_PARTY)
            det = train(
                start,
                PACKED_PHRASE_SET_NAME,
                TrainConfig(steps=cfg.steps, aug=train_aug, workers=0),
                device="cpu",
            )
            c = calibration_logit(det, target_fpph=cfg.target_fpph, device="cpu", aug=aug)
        candidate_path = out_dir / "candidate.onnx"
        export_streaming(
            calibrate(det.cpu(), c),
            candidate_path,
            metadata={
                "format": "livekit-wakeword-v2",
                "language": cfg.language,
                "threshold": "0.5",
                "wake_word": cfg.wakeword,
            },
        )

        cur_metrics = eval_streaming_onnx(active_model, holdout_pos, holdout_neg_pcm, args.threshold)
        cand_metrics = eval_streaming_onnx(candidate_path, holdout_pos, holdout_neg_pcm, args.threshold)

        strict_better = (
            cand_metrics["recall"] >= cur_metrics["recall"]
            and cand_metrics["fa_per_h"] <= cur_metrics["fa_per_h"]
            and (
                cand_metrics["recall"] > cur_metrics["recall"]
                or cand_metrics["fa_per_h"] < cur_metrics["fa_per_h"]
            )
        )
        if not strict_better:
            emit(
                {
                    "candidate": cand_metrics,
                    "current": cur_metrics,
                    "holdoutPositives": len(independent_jobs),
                    "ok": True,
                    "rejectionReason": (
                        f"candidate recall={cand_metrics['recall']} fa/h={cand_metrics['fa_per_h']} "
                        f"did not strictly beat current recall={cur_metrics['recall']} fa/h={cur_metrics['fa_per_h']}"
                    ),
                    "requiredHoldoutPositives": args.min_holdout,
                    "status": "rejected",
                }
            )
            return 0

        # Always promote into private owner state (never overwrite a bundled/app-signed or repo model).
        private_models_dir = eval_dir / "models"
        private_models_dir.mkdir(parents=True, exist_ok=True)
        private_target = private_models_dir / "lk_priv_all51.onnx"
        promoted_sha = atomic_promote(
            candidate_path,
            private_target,
            private_models_dir / "manifest.json",
            cand_metrics,
        )
        emit(
            {
                "candidate": cand_metrics,
                "current": cur_metrics,
                "holdoutPositives": len(independent_jobs),
                "ok": True,
                "promotedSha": promoted_sha,
                "requiredHoldoutPositives": args.min_holdout,
                "status": "promoted",
            }
        )
        return 0
    finally:
        close_offline_inputs(loaded)
        shutil.rmtree(out_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
