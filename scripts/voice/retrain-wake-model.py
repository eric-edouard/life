#!/usr/bin/env python3
"""Offline local trainer and strict holdout gate for the Hey Life wake-word flywheel.

Runs 100% locally on the owner's Mac with zero network calls (`HF_HUB_OFFLINE=1`,
`TRANSFORMERS_OFFLINE=1`, `DO_NOT_TRACK=1`), targeting `livekit-wakeword` v2.2.0
(`livekit.wakeword` for streaming inference, `livekit.wakeword_train` for training).

Contract (JSON on stdout):
  - `unavailable`: missing local prerequisites (Python packages, model, config, or dataset).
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
import hashlib
import json
import os
import shutil
import tempfile
import wave
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Hard offline / telemetry-free environment before importing ML libraries.
os.environ["HF_HUB_OFFLINE"] = "1"
os.environ["TRANSFORMERS_OFFLINE"] = "1"
os.environ["DO_NOT_TRACK"] = "1"
os.environ.setdefault("OMP_NUM_THREADS", "4")
os.environ.setdefault("TORCH_NUM_THREADS", "4")

MIN_INDEPENDENT_HOLDOUT = 15
HOLDOUT_MOD = 5  # 2/5 (40%) of distinct recording jobs go to the frozen independent holdout
CHUNK_SAMPLES = 1280  # 80 ms @ 16 kHz
CHUNK_MS = 80
REFRACTORY_MS = 2000  # Exact 2.0 s refractory matching iOS HeyLifeShadowDetector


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


def check_prerequisites(state_dir: Path, active_model: Path) -> list[str]:
    missing: list[str] = []
    for mod in (
        "numpy",
        "onnxruntime",
        "torch",
        "livekit.wakeword",
        "livekit.wakeword_train",
    ):
        try:
            __import__(mod)
        except Exception:
            missing.append(f"python:{mod}")
    if not active_model.exists():
        missing.append(f"model:{active_model.name}")
    return missing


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
    import onnxruntime as ort
    from livekit.wakeword.model import session_options  # type: ignore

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
    from livekit.wakeword_train.pipeline import (  # type: ignore
        STANDARD_P_PARTY,
        train_datasets,
    )

    # Use held-out tail (last 25%) of pendant_neg.npy (when present) + archived holdout hard negatives for FA/h.
    holdout_neg_parts: list[Any] = []
    neg_npy = eval_dir / "pendant_neg.npy"
    if neg_npy.exists():
        neg_all = np.load(neg_npy, mmap_mode="r")
        split_idx = int(len(neg_all) * 0.75)
        if split_idx < len(neg_all):
            holdout_neg_parts.append(np.asarray(neg_all[split_idx:], dtype=np.int16))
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

    cfg_path = ensure_train_config(eval_dir)
    out_dir = Path(tempfile.mkdtemp(prefix="flywheel-train-", dir=str(eval_dir)))
    # LiveKit derives its cache key from the dataset name by replacing forward slashes.
    # A Windows drive path would override the cache root. Use only a unique basename.
    flywheel_ds = out_dir.name
    clipset_cache_dir = lk_data.CACHE / "clipsets" / flywheel_ds
    clipset_cache_dir.mkdir(parents=True, exist_ok=False)
    try:
        cfg = load_config(cfg_path)
        base_datasets = train_datasets(cfg)

        # Pack archived flywheel train clips into LiveKit v2.2.0's ClipSet cache layout
        # (positive / adversarial / speech -> audio, offsets, lengths, starts, ends .npy)
        # so `load_clipsets([*base_datasets, str(flywheel_ds)])` loads them natively.
        pos_wavs = sorted((archive_dir / "train" / "pos").glob("*.wav"))
        neg_wavs = sorted((archive_dir / "train" / "neg").glob("*.wav"))
        cat_files = {"adversarial": neg_wavs, "positive": pos_wavs, "speech": []}
        for cat, wav_list in cat_files.items():
            audio_parts: list[Any] = []
            offsets: list[int] = []
            lengths: list[int] = []
            starts: list[int] = []
            ends: list[int] = []
            cursor = 0
            for wp in wav_list:
                pcm = read_wav_int16(wp)
                if len(pcm) == 0:
                    continue
                audio_parts.append(pcm)
                offsets.append(cursor)
                lengths.append(len(pcm))
                starts.append(0)
                ends.append(len(pcm))
                cursor += len(pcm)
            cat_dir = clipset_cache_dir / cat
            cat_dir.mkdir(parents=True, exist_ok=True)
            packed_audio = (
                np.concatenate(audio_parts).astype(np.int16)
                if audio_parts
                else np.zeros(0, dtype=np.int16)
            )
            np.save(cat_dir / "audio.npy", packed_audio)
            np.save(cat_dir / "offsets.npy", np.array(offsets, dtype=np.int64))
            np.save(cat_dir / "lengths.npy", np.array(lengths, dtype=np.int64))
            np.save(cat_dir / "starts.npy", np.array(starts, dtype=np.int64))
            np.save(cat_dir / "ends.npy", np.array(ends, dtype=np.int64))

        datasets = [*base_datasets, str(flywheel_ds)]
        start = load_pretrained("standard").bake(cfg.wakeword)
        aug = default_aug(start)
        train_aug = replace(aug, p_party=STANDARD_P_PARTY)
        det = train(
            start,
            datasets,
            TrainConfig(steps=cfg.steps, aug=train_aug),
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
        shutil.rmtree(out_dir, ignore_errors=True)
        shutil.rmtree(clipset_cache_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
