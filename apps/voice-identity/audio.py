"""Audio decoding, speaker embeddings, diarization, language scoring, and sliced transcription."""

from __future__ import annotations

import hashlib
import io
import json
import sys
import threading

from models import _touch


def _app():
    mod = sys.modules.get("app")
    return mod if mod is not None else sys.modules["__main__"]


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
    a = _app()
    segments = []
    for turn in sorted(turns_in, key=lambda t: t["start"]):
        last = segments[-1] if segments else None
        if last and last["speaker"] == turn["speaker"] and turn["start"] - last["end"] < a.JOIN_GAP_SECONDS:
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
        if last and last["speaker"] == top["speaker"] and start - last["end"] < a.JOIN_GAP_SECONDS:
            last["end"] = end
        else:
            turns.append({**top, "end": end, "start": start})
    return turns


def embed(models, samples) -> list[float]:
    import numpy as np
    import torch

    a = _app()
    # Urgent for background work too: an interactive check may be waiting for this lock.
    with a.speaker_lock, a.urgent(), torch.inference_mode():
        out = models.speaker(samples)
        _touch(models, "speaker")
    vector = out.reshape(-1).numpy().astype(np.float64)
    norm = np.linalg.norm(vector)
    if vector.shape != (a.DIMENSIONS,) or not np.isfinite(vector).all() or norm == 0:
        raise RuntimeError(f"bad embedding of shape {vector.shape}")
    return (vector / norm).tolist()


def language_scores(models, samples) -> dict[str, float]:
    """VoxLingua107's probability of each of its languages, by code."""
    import torch

    a = _app()
    with a.voxlingua_lock, torch.inference_mode():
        vox = models.voxlingua
        log_probs = vox.classify_batch(torch.from_numpy(samples)[None])[0][0]
        labels = vox.hparams.label_encoder.ind2lab
        _touch(models, "voxlingua")
    return {labels[i].split(":")[0]: p for i, p in enumerate(log_probs.exp().tolist())}


def language(models, samples) -> tuple[str, dict[str, float]]:
    """VoxLingua107's top code, and its probabilities of the SCORED languages."""
    a = _app()
    scores = a.language_scores(models, samples)
    return max(scores, key=scores.get), {c: scores[c] for c in a.SCORED}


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
        raise _app().CallerGone


def parakeet_tokens_sliced(
    models,
    samples,
    *,
    yield_to_interactive: bool = False,
    yield_to_dictation: bool = False,
    gone=lambda: False,
) -> list[tuple[str, float, float]]:
    """Decodes `samples` with Parakeet in bounded slices, yielding to interactive work (or to dictation alone)
    between slices."""
    a = _app()

    def pause():
        if yield_to_interactive or yield_to_dictation:
            a.wait_for_interactive_clear(dictation_only=not yield_to_interactive)
        stop_if(gone)

    total_samples = len(samples)
    slice_samples = int(a.PARAKEET_SLICE_SECONDS * a.SAMPLE_RATE)
    overlap_samples = int(a.PARAKEET_OVERLAP_SECONDS * a.SAMPLE_RATE)
    if total_samples <= slice_samples or slice_samples <= overlap_samples:
        pause()
        with a.parakeet_lock:
            tokens = models.parakeet.tokens(samples)
            _touch(models, "parakeet")
            return tokens
    stride = slice_samples - overlap_samples
    stitched: list[tuple[str, float, float]] = []
    start = 0
    while start < total_samples:
        end = min(start + slice_samples, total_samples)
        pause()
        with a.parakeet_lock:
            raw = models.parakeet.tokens(samples[start:end])
            _touch(models, "parakeet")
        offset = start / a.SAMPLE_RATE
        shifted = [(text, t_start + offset, t_end + offset) for text, t_start, t_end in raw]
        if start == 0:
            stitched = shifted
        else:
            stitched = a.stitch_tokens(stitched, shifted, offset + a.PARAKEET_OVERLAP_SECONDS / 2.0)
        if end >= total_samples:
            break
        start += stride
    return stitched


def digest_of(samples) -> bytes:
    return hashlib.sha256(memoryview(samples).cast("B")).digest()


def drop_embedded(older_than: float = 0.0):
    a = _app()
    with a.embedded_lock:
        for key in [k for k, (at, _) in a.embedded.items() if a.time.monotonic() - at >= older_than]:
            del a.embedded[key]


def embed_once(models, clip, *, keep: bool) -> list[float]:
    """The clip's embedding, the one already kept for it when there is one; kept only when `keep`."""
    a = _app()
    key = digest_of(clip)
    a.drop_embedded(a.EMBEDDED_KEPT_SECONDS)
    with a.embedded_lock:
        found = a.embedded.pop(key, None)
    vector = found[1] if found else a.embed(models, clip)
    with a.embedded_lock:
        if not (keep or found):
            return vector
        a.embedded[key] = (a.time.monotonic(), vector)
        while len(a.embedded) > a.EMBEDDED_MOST:
            del a.embedded[next(iter(a.embedded))]
    return vector


def speaker_segments(models, samples, preemptible=True, yield_to_dictation=False, gone=lambda: False):
    import torch

    a = _app()
    if preemptible or yield_to_dictation:
        a.wait_for_interactive_clear(dictation_only=not preemptible)
    stop_if(gone)
    with a.nemotron_lock, torch.inference_mode():
        processor = models.processor
        nemotron = models.nemotron
        inputs = processor(samples, sampling_rate=a.SAMPLE_RATE)
        logits = nemotron(**inputs).logits
        found = processor.extract_speaker_dict(logits, inputs.attention_mask)[0]
        _touch(models, "nemotron")
    return [{"end": s["End"], "speaker": str(s["Speaker"]), "start": s["Start"]} for s in found]


def setup_ranges(segments, length):
    a = _app()
    # Check before exclusive() could hide a second speaker. Count no gaps or duplicate frames.
    if len({s["speaker"] for s in segments}) != 1:
        return []
    ranges = []
    end = 0
    for segment in sorted(segments, key=lambda s: s["start"]):
        start = max(end, int(segment["start"] * a.SAMPLE_RATE))
        stop = min(length, int(segment["end"] * a.SAMPLE_RATE))
        if stop > start:
            ranges.append((start, stop))
            end = stop
    return ranges if sum(b - a_start for a_start, b in ranges) >= 8 * a.SAMPLE_RATE else []


def speaker_info():
    a = _app()
    model, revision = a.speaker_pin()
    return {"modelId": model, "modelRevision": revision}


def owner_voice(models, samples):
    import numpy as np

    a = _app()
    # Called inside the interactive gate. Waiting on that gate here would wait on ourselves.
    ranges = a.setup_ranges(a.speaker_segments(models, samples, preemptible=False), samples.size)
    if not ranges:
        return {"retry": True}
    speech = np.concatenate([samples[start:stop] for start, stop in ranges])
    return {**a.speaker_info(), "durationSeconds": speech.size / a.SAMPLE_RATE, "embedding": a.embed(models, speech)}


def transcribe(
    models, samples, *, preemptible: bool = True, languages: bool = True, gone=lambda: False
) -> dict:
    """Background (`preemptible`) yields to every interactive request between steps; interactive yields to
    dictation alone. On Apple Silicon (MLX) when memory isn't short, Parakeet (GPU) runs alongside Nemotron and
    VoxLingua (CPU) since they use separate hardware and independent inputs."""
    a = _app()
    parallel_gpu = getattr(models, "_runtime", None) == "mlx" and not a.short_of_memory()
    parakeet_result: list[list[tuple[str, float, float]]] = []
    parakeet_error: list[BaseException] = []
    abort = threading.Event()
    stopped = lambda: gone() or abort.is_set()

    def run_parakeet():
        try:
            parakeet_result.append(
                a.parakeet_tokens_sliced(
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
        turns = a.exclusive(
            a.speaker_segments(models, samples, preemptible, yield_to_dictation=not preemptible, gone=stopped)
        )
        for turn in turns:
            a.wait_for_interactive_clear(dictation_only=not preemptible)
            stop_if(stopped)
            piece = samples[int(turn["start"] * a.SAMPLE_RATE) : int(turn["end"] * a.SAMPLE_RATE)]
            judged = languages and piece.size >= a.LANGUAGE_MIN_SECONDS * a.SAMPLE_RATE
            turn["language"], turn["scores"] = a.language(models, piece) if judged else (None, None)
    except BaseException as error:
        abort.set()
        if parakeet_thread is not None:
            parakeet_thread.join()
        if isinstance(error, a.CallerGone) and parakeet_error and not gone():
            raise parakeet_error[0] from None
        raise
    if parakeet_thread is not None:
        parakeet_thread.join()
        if parakeet_error:
            raise parakeet_error[0]
        tokens = parakeet_result[0]
    else:
        tokens = a.parakeet_tokens_sliced(
            models,
            samples,
            yield_to_interactive=preemptible,
            yield_to_dictation=not preemptible,
            gone=gone,
        )
    return {
        "durationSeconds": samples.size / a.SAMPLE_RATE,
        "models": {
            name: a.provenance(name)
            for name in (("nemotron", "voxlingua", "parakeet") if languages else ("nemotron", "parakeet"))
        },
        "turns": turns,
        "words": a.words_of(tokens),
    }


def read_audio(data: bytes, *, setup=False):
    """An audio file (Ogg Opus, or anything libsndfile reads) as 16 kHz mono float32."""
    import soundfile

    a = _app()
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
    if rate != a.SAMPLE_RATE:
        import torch
        from torchaudio.functional import resample

        samples = resample(torch.from_numpy(samples), rate, a.SAMPLE_RATE).numpy()
    return samples


def clips_of(samples, ranges: list[tuple[float, float]]) -> list:
    """The clips of `ranges`; None for one outside the audio or under MIN_SECONDS. Over MAX_SECONDS is cut."""
    a = _app()
    clips = []
    for start, end in ranges:
        clip = samples[int(start * a.SAMPLE_RATE) : int(min(end, start + a.MAX_SECONDS) * a.SAMPLE_RATE)]
        clips.append(clip if clip.size / a.SAMPLE_RATE >= a.MIN_SECONDS else None)
    return clips


def parse_ranges(header: str) -> list[tuple[float, float]]:
    a = _app()
    try:
        ranges = [(float(start), float(end)) for start, end in json.loads(header)]
    except (TypeError, ValueError) as error:
        raise ValueError("X-Ranges must be a JSON list of [start, end] seconds") from error
    if not 0 < len(ranges) <= a.MAX_RANGES or any(not 0 <= start < end for start, end in ranges):
        raise ValueError(f"X-Ranges needs 1 to {a.MAX_RANGES} ranges with 0 <= start < end")
    return ranges


def synthetic_clip(seconds: float = 3.0):
    """A voiced-sounding tone: harmonics of 140 Hz at a syllable-like rate, plus noise."""
    import numpy as np

    a = _app()
    t = np.arange(int(seconds * a.SAMPLE_RATE)) / a.SAMPLE_RATE
    voice = sum(np.sin(2 * np.pi * 140 * k * t) / k for k in range(1, 6))
    envelope = 0.5 + 0.5 * np.sin(2 * np.pi * 4 * t)
    noise = np.random.default_rng(0).standard_normal(t.size)
    return (0.2 * voice * envelope + 0.01 * noise).astype(np.float32)
