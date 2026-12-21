#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11,<3.13"
# dependencies = ["coremltools==8.3.0", "numpy<2.3"]
# ///
"""Scores Smart Turn v3.2 on past "Hey Life" wakes, offline, on the owner's Mac: where the phone's live rule
(`HeyLifeSpeechEnd`: 1 s of quiet and Smart Turn's "complete", else 2 s of quiet) would end each ask, at several
thresholds, and how often an early end split an ask he went on with.

Read-only. It copies the voice databases with SQLite's backup into `--out` and reads only those copies, rebuilds the
capture around each wake from every stored job's audio (decoded with ffmpeg in memory; time never uploaded was not
speech, so it is silence), runs the same bundled Core ML model the phone runs (its files checked against their pinned
hashes) and writes counts only, never words or audio, to `--out/score.json`.

    nice -n 19 uv run --script scripts/voice/score-smart-turn.py --out <scratch dir>

The phone hears pages; this hears every 100 ms frame, so its cuts are where the phone's would be at best. Any loud
sound counts as his speech, as on the phone.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import statistics
import subprocess
import time
from datetime import datetime
from pathlib import Path

import coremltools as ct
import numpy as np

REPO = Path(__file__).resolve().parents[2]
MODEL = REPO / "apps/ios/Kit/Sources/AudioPipeline/Resources/smart-turn-v3.2.mlmodelc"
PINNED = {
    "analytics/coremldata.bin": "1646746d0029e78d26be065e62602d4f89e51013ec238b653adf7d7d21057f89",
    "coremldata.bin": "9245ac99889c9d738cba6c89da9e851fd16488bf8effbc15a109d06b401c9383",
    "model.mil": "41a6d9ac0f7d01d738e56ecdf4435e55f139591541b7cf1a4dba6b9ce2f1c9ef",
    "weights/weight.bin": "b6295316741a0149e1fcab7cdf030e1b9bfb0eef778207accee91a2a9703a39c",
}
LIFE = Path.home() / "Library/Application Support/Life"

RATE = 16_000
WINDOW = 128_000
FRAME = 0.1  # HeyLifeSpeechEnd.frame
FRAME_SAMPLES = int(RATE * FRAME)
SPEECH_LEVEL = 0.3  # HeyLifeState.speechLevel
SPOKEN = 0.5  # HeyLifeSpeechEnd.spoken
RULE_QUIET = 2.0  # HeyLifeSpeechEnd.quiet
SLACK = 0.001
QUICK_QUIET = 1.0  # HeyLifeSpeechEnd.quickQuiet, the live quiet
COMPLETE = 0.7  # HeyLifeSpeechEnd.complete, the live threshold
THRESHOLDS = (0.5, 0.6, 0.7, 0.8, 0.9, 0.95, 0.98)
QUIETS = (0.6, 0.8, 1.0, 1.2, 1.5)  # quiets, at the live threshold
RESUME_WITHIN = 15.0  # HeyLifeTurnRecord.resumeWithin
BEFORE = 8.0  # the model's window before the wake's end
AFTER = 60.0  # what is heard after it: an ask's longest pause and the resume window, with room


def backup(source: Path, copy: Path, reuse: bool) -> Path:
    if reuse and copy.exists():
        return copy
    src = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
    dst = sqlite3.connect(copy)
    src.backup(dst)
    src.close()
    dst.close()
    return copy


def iso_ms(text: str) -> int:
    return int(datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp() * 1000)


def load_model() -> ct.models.CompiledMLModel:
    for name, sha in PINNED.items():
        actual = hashlib.sha256((MODEL / name).read_bytes()).hexdigest()
        if actual != sha:
            raise SystemExit(f"{name}: hash {actual} is not the pinned {sha}")
    # CPU only, as on the phone.
    return ct.models.CompiledMLModel(str(MODEL), compute_units=ct.ComputeUnit.CPU_ONLY)


def decode(path: Path) -> np.ndarray:
    raw = subprocess.run(
        ["ffmpeg", "-nostdin", "-loglevel", "error", "-i", str(path), "-f", "s16le", "-ac", "1", "-ar", str(RATE), "-"],
        check=True,
        capture_output=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.int16)


def level(chunk: np.ndarray) -> float:
    """HeyLifeSpeechEnd.level: RMS from -60 dBFS (0) to -15 dBFS (1)."""
    if chunk.size == 0:
        return 0.0
    power = float(np.mean(chunk.astype(np.float64) ** 2))
    decibels = 10 * np.log10(max(power, 1) / (32768.0 * 32768.0))
    return min(max((decibels + 60) / 45, 0.0), 1.0)


def probability(model: ct.models.CompiledMLModel, turn: np.ndarray) -> float:
    window = np.zeros((1, WINDOW), dtype=np.float32)
    tail = turn[-WINDOW:].astype(np.float32) / 32768
    window[0, WINDOW - tail.size :] = tail
    return float(np.asarray(model.predict({"audio": window})["probability"]).reshape(-1)[0])


def hear_wake(model, pcm: np.ndarray, audio_start: float, wake_end: float) -> dict:
    """One wake, in seconds on the capture clock: where the 2 s rule cuts, the model's answer at each frame from 0.6 s
    of quiet before it, and where he spoke. Kept in memory only; `outcome` turns it into counts."""
    loud_for = 0.0
    last_loud = None
    speech_end = None
    loud_starts: list[float] = []
    answers: list[tuple[float, float, float]] = []
    latencies: list[float] = []
    frames = pcm.size // FRAME_SAMPLES
    turn_from = max(int(round((wake_end - audio_start) * RATE)), 0)
    for index in range(frames):
        start = audio_start + index * FRAME
        end = start + FRAME
        if end <= wake_end:
            continue
        if level(pcm[index * FRAME_SAMPLES : (index + 1) * FRAME_SAMPLES]) >= SPEECH_LEVEL:
            loud_for += FRAME
            last_loud = end
            loud_starts.append(start)
            continue
        if last_loud is None or loud_for < SPOKEN - FRAME / 2 or speech_end is not None:
            continue
        quiet = end - last_loud
        if min(QUIETS) - SLACK <= quiet < RULE_QUIET - SLACK:
            began = time.perf_counter()
            answers.append((end, quiet, probability(model, pcm[turn_from : (index + 1) * FRAME_SAMPLES])))
            latencies.append(time.perf_counter() - began)
        if quiet >= RULE_QUIET - SLACK:
            speech_end = last_loud
    return {
        "wake_end": wake_end,
        "heard": audio_start + frames * FRAME,
        "cut": speech_end + RULE_QUIET if speech_end is not None else None,
        "answers": answers,
        "loud_starts": loud_starts,
        "latency_avg_ms": round(statistics.mean(latencies) * 1000, 1) if latencies else None,
    }


def outcome(wake: dict, complete: float, quick_quiet: float = QUICK_QUIET) -> dict:
    """The live rule at `complete` after `quick_quiet`: the first answer at or over it ends the ask, else the 2 s rule
    does. Counts and milliseconds only."""
    rule_cut = wake["cut"]
    quick = next((at for at, q, p in wake["answers"] if q >= quick_quiet - SLACK and p >= complete), None)
    out: dict = {"asked": len(wake["answers"])}
    if rule_cut is None:
        return out
    end = quick if quick is not None else rule_cut
    out["by_smart_turn"] = int(quick is not None)
    out["saved_ms"] = round((rule_cut - end) * 1000)
    resumed = min((s for s in wake["loud_starts"] if s >= end - SLACK), default=None)
    if resumed is not None and resumed - end <= RESUME_WITHIN:
        out["resumed_in_ms"] = round((resumed - end) * 1000)
        # He spoke again before the 2 s rule would have cut: a split the old rule never made.
        out["split"] = int(quick is not None and resumed < rule_cut)
    elif wake["heard"] >= end + RESUME_WITHIN:
        out["split"] = 0
    return out


def capture_around(voice_db, audio_dir: Path, source_id: str, wake_end: float) -> tuple[np.ndarray, bool]:
    """The capture from `BEFORE` the wake's end to `AFTER` it, at 16 kHz: every job's and pending fragment's audio in
    its place by its map, silence where nothing was sent. Covered when stored audio holds the wake's end."""
    start_ms, end_ms = round((wake_end - BEFORE) * 1000), round((wake_end + AFTER) * 1000)
    canvas = np.zeros(int((BEFORE + AFTER) * RATE), dtype=np.int16)
    rows = voice_db.execute(
        "select object_key, map from transcription_jobs where source_id = ? and object_key is not null"
        " and capture_start < ? and capture_end > ?"
        " union all select object_key, map from speech_fragments where source_id = ? and job_id is null"
        " and object_key is not null and capture_start < ? and capture_end > ?",
        (source_id, end_ms, start_ms, source_id, end_ms, start_ms),
    ).fetchall()
    covered = False
    for key, map_text in rows:
        if not map_text or not (audio_dir / key).exists():
            continue
        mapping = json.loads(map_text)
        pcm = decode(audio_dir / key)
        for (seg_start, seg_end), offset in zip(mapping["segments"], mapping["starts"]):
            covered |= seg_start <= wake_end * 1000 < seg_end
            first = int(offset * RATE / 1000)
            seg = pcm[first : first + int((seg_end - seg_start) * RATE / 1000)]
            at = int((seg_start - start_ms) * RATE / 1000)
            lo, hi = max(at, 0), min(at + seg.size, canvas.size)
            if lo < hi:
                canvas[lo:hi] = seg[lo - at : hi - at]
    return canvas, covered


def percentile(values: list[float], q: float) -> float | None:
    return round(float(np.percentile(values, q)), 3) if values else None


def summary(outcomes: list[dict]) -> dict:
    asks = [o for o in outcomes if "saved_ms" in o]
    quick = [o for o in asks if o["by_smart_turn"]]
    saved = [o["saved_ms"] / 1000 for o in asks]
    clean = [0 if o.get("split") else o["saved_ms"] / 1000 for o in asks]
    return {
        "asks": len(asks),
        "ended_by_smart_turn": len(quick),
        "seconds_saved_per_ask_median": percentile(saved, 50),
        "seconds_saved_per_ask_p90": percentile(saved, 90),
        # Counting no saving where the early end split his ask.
        "seconds_saved_per_ask_without_splits_median": percentile(clean, 50),
        "seconds_saved_per_ask_without_splits_p90": percentile(clean, 90),
        # Any sound counts as his: he "spoke again" within 15 s after most 2 s cuts too.
        "smart_turn_ends_resumed_within_15s": sum("resumed_in_ms" in o for o in quick),
        # The gate: Smart Turn ended it and he spoke again before the 2 s rule would have cut.
        "splits": sum(o.get("split", 0) for o in quick),
        "split_share_of_asks": round(sum(o.get("split", 0) for o in quick) / len(asks), 3) if asks else None,
        "rule_only_ends_resumed_within_15s": sum("resumed_in_ms" in o for o in asks if not o["by_smart_turn"]),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, required=True, help="a scratch folder outside the repo")
    parser.add_argument("--wakes-db", type=Path, default=LIFE / "state/watch/voice.sqlite")
    parser.add_argument("--voice-db", type=Path, default=LIFE / "voice/archive.sqlite")
    parser.add_argument("--audio-dir", type=Path, default=LIFE / "voice/audio")
    parser.add_argument("--reuse-copies", action="store_true", help="score the copies already in --out again")
    args = parser.parse_args()
    if args.out.resolve().is_relative_to(REPO):
        raise SystemExit("--out must be outside the repo: nothing of his goes in it")
    args.out.mkdir(parents=True, exist_ok=True)
    wakes_db = sqlite3.connect(backup(args.wakes_db, args.out / "wakes.sqlite", args.reuse_copies))
    voice_db = sqlite3.connect(backup(args.voice_db, args.out / "voice.sqlite", args.reuse_copies))
    model = load_model()
    wakes = wakes_db.execute(
        "select source_id, wake_end_at from transcription_jobs where wake_end_at is not null order by wake_end_at"
    ).fetchall()
    heard: list[dict] = []
    skipped = {"wake_outside_audio": 0}
    for source_id, wake_end_at in wakes:
        wake_end = iso_ms(wake_end_at) / 1000
        canvas, covered = capture_around(voice_db, args.audio_dir, source_id, wake_end)
        if not covered:
            skipped["wake_outside_audio"] += 1
            continue
        heard.append(hear_wake(model, canvas, wake_end - BEFORE, wake_end))
    by_threshold = {f"{c:.2f}": summary([outcome(w, c) for w in heard]) for c in THRESHOLDS}
    by_quiet = {f"{q:.1f}s": summary([outcome(w, COMPLETE, q) for w in heard]) for q in QUIETS}
    latencies = [w["latency_avg_ms"] for w in heard if w["latency_avg_ms"] is not None]
    report = {
        "wakes": len(heard),
        "skipped": skipped,
        "model_latency_avg_ms": percentile(latencies, 50),
        "by_threshold": by_threshold,
        "by_quiet_at_live_threshold": by_quiet,
        "wakes_at_live_threshold": [outcome(w, COMPLETE) for w in heard],
    }
    (args.out / "score.json").write_text(json.dumps(report, indent=2))
    print(json.dumps({k: v for k, v in report.items() if k != "wakes_at_live_threshold"}, indent=2))


if __name__ == "__main__":
    main()
