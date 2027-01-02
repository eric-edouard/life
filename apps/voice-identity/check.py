"""Offline verification, self-check, and bundled two-voice fixture checks."""

from __future__ import annotations

import glob
import math
import os
import re
import sys
from pathlib import Path

from audio import synthetic_clip
from models import load_onnxruntime


def _app():
    mod = sys.modules.get("app")
    return mod if mod is not None else sys.modules["__main__"]


def self_check(models):
    """Fails loudly if a model doesn't load and answer in shape."""
    import numpy as np

    a = _app()
    first = np.array(a.embed(models, synthetic_clip()))
    assert first.shape == (a.DIMENSIONS,), first.shape
    assert abs(np.linalg.norm(first) - 1) < 1e-6
    assert np.allclose(first, a.embed(models, synthetic_clip()), atol=1e-5), "not deterministic"
    if not a.TRANSCRIBES:
        return
    heard = a.transcribe(models, synthetic_clip(5.0))
    assert set(heard) == {"durationSeconds", "models", "turns", "words"}, heard.keys()


def missing_models() -> list[str]:
    """The pinned models whose files are not all in MODEL_DIR: an install that never ran or was cut."""
    a = _app()
    missing = []
    for name, (_repo, _revision, files) in a.MODELS.items():
        folder = a.model_path(name)
        if files is None:
            present = os.path.isdir(folder) and any(not f.startswith(".") for f in os.listdir(folder))
        else:
            present = all(
                any(
                    Path(p).is_file() and Path(p).stat().st_size
                    for p in glob.glob(os.path.join(glob.escape(folder), pattern))
                )
                for pattern in files
            )
        if name == "mect-b2":
            present = present and os.path.isdir(a.antspeaker_path())
        if not present:
            missing.append(name)
    return missing


def verify():
    """Setup only. No weights loaded and no audio processed."""
    a = _app()
    if missing := a.missing_models():
        sys.exit(f"Missing speech files for {', '.join(missing)}")
    if not a.TRANSCRIBES:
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
    a = _app()
    duration = heard["durationSeconds"]
    problems = []
    for kind in ("words", "turns"):
        last_start, last_end = 0.0, 0.0
        for item in heard[kind]:
            start, end = item["start"], item["end"]
            if not (
                math.isfinite(start) and math.isfinite(end) and 0 <= start <= end <= duration + a.TIMING_SLACK_SECONDS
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
    a = _app()
    problems = a.timing_problems(heard)
    turns = heard["turns"]
    if [(t["speaker"], t["language"]) for t in turns] != a.FIXTURE_TURNS:
        problems.append(f"expected 2 turns, speakers 0 then 1 in en then fr; got {len(turns)} turns")
    elif [max(t["scores"], key=t["scores"].get) for t in turns] != [lang for _, lang in a.FIXTURE_TURNS]:
        problems.append("language scores disagree with the turns' languages")
    if len(turns) == len(a.FIXTURE_TURNS):
        switch = turns[1]["start"]
        said = {
            "en": " ".join(w["text"] for w in heard["words"] if w["start"] < switch).lower(),
            "fr": a.fixture_french(" ".join(w["text"] for w in heard["words"] if w["start"] >= switch).lower()),
        }
        for lang, expected in a.FIXTURE_WORDS.items():
            found = sum(word in said[lang] for word in expected)
            if found < len(expected):
                problems.append(f"{lang}: {found} of {len(expected)} expected words")
    return problems


def voice_problems(models, samples) -> list[str]:
    """What recognition gets wrong on the fixture: its first voice must sound more like itself than like its second."""
    a = _app()
    first, again, other = (
        a.embed(models, samples[start * a.SAMPLE_RATE : end * a.SAMPLE_RATE])
        for start, end in ((0, 2), (2, 4), (6, 10))
    )
    same, apart = (sum(x * y for x, y in zip(first, v)) for v in (again, other))
    return [] if same > apart else [f"its two voices not told apart (same {same:.2f}, other {apart:.2f})"]


def check(*, load=None) -> int:
    """Offline proof of an install: every pinned file present, the models' self-check, and the bundled fixture
    heard as its two voices, languages and words in valid time. Prints only outcomes (never a word or any audio);
    0 when all pass."""
    a = _app()
    # Inference never reaches the network: a missing file is a failure here, never a download.
    for flag in ("HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "HF_DATASETS_OFFLINE"):
        os.environ[flag] = "1"
    what = f"{a.RUNTIME}, parakeet {a.provenance('parakeet')} in {a.PARAKEET_FOLDER}" if a.TRANSCRIBES else "recognition only"
    print(f"check: {what}", flush=True)

    def fail(reason: str) -> int:
        print(f"check failed: {reason}", file=sys.stderr, flush=True)
        return 1

    if missing := a.missing_models():
        return fail(f"missing model files for {', '.join(missing)} under MODEL_DIR (run download)")
    if not a.FIXTURE.is_file():
        return fail(f"missing fixture {a.FIXTURE.name}")
    try:
        began = a.time.monotonic()
        models = (load or a.Models)()
        a.self_check(models)
        loaded = a.time.monotonic()
        samples = a.read_audio(a.FIXTURE.read_bytes())
        if not a.TRANSCRIBES:
            if problems := a.voice_problems(models, samples):
                return fail("; ".join(problems))
            print(f"check passed: load and self-check {loaded - began:.1f} s, two voices told apart", flush=True)
            return 0
        heard = a.transcribe(models, samples)
        heard_at = a.time.monotonic()
    except Exception as error:  # noqa: BLE001  any failure is the check's answer, without its traceback's locals
        return fail(type(error).__name__)
    if problems := a.fixture_problems(heard):
        return fail("; ".join(problems))
    print(
        f"check passed: load and self-check {loaded - began:.1f} s, fixture {heard['durationSeconds']:.1f} s heard in "
        f"{heard_at - loaded:.1f} s, {len(heard['turns'])} turns, {len(heard['words'])} words",
        flush=True,
    )
    return 0
