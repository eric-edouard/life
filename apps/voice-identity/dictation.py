"""Interactive composer dictation: resumable settled words, pause detection, and phrase language checks."""

from __future__ import annotations

import re
import sys
from typing import NamedTuple

from audio import digest_of
from models import _touch


def _app():
    mod = sys.modules.get("app")
    return mod if mod is not None else sys.modules["__main__"]


class Settled(NamedTuple):
    """The start of one dictation whose words no longer change."""

    samples: int = 0  # how much of its audio they cover
    digest: bytes = b""  # of that audio: the next request goes on from here only if it starts with the same
    words: tuple = ()
    judged: int = 0  # how much of its audio `phrases` covers: up to the last settled word, never into the pause
    phrases: tuple = ()  # what `judged_phrases` says of each
    at: float = 0.0


def settled_for(samples) -> Settled:
    """What is settled of the dictation `samples` belongs to; nothing for any other recording."""
    a = _app()
    fresh = a.time.monotonic() - a.settled.at < a.SETTLED_KEPT_SECONDS
    if fresh and 0 < a.settled.samples <= len(samples) and digest_of(samples[: a.settled.samples]) == a.settled.digest:
        return a.settled
    return a.Settled()


def drop_settled(older_than: float = 0.0):
    a = _app()
    with a.parakeet_lock:
        if a.time.monotonic() - a.settled.at >= older_than:
            a.settled = a.Settled()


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
    a = _app()
    spelling = lambda w: re.sub(r"\W", "", w["text"]).lower()
    last = before.words[-1] if before.words else None
    again = [
        (abs(w["start"] - last["start"]), i)
        for i, w in enumerate(heard)
        if last and spelling(w) == spelling(last) and abs(w["start"] - last["start"]) <= a.WORD_DRIFT_SECONDS
    ]
    return heard[min(again)[1] + 1 :] if again else [w for w in heard if w["start"] >= before.samples / a.SAMPLE_RATE]


def levels_of(samples) -> list[float]:
    """The loudness (root mean square) of each whole LEVEL_SECONDS."""
    import numpy as np

    a = _app()
    size = int(a.LEVEL_SECONDS * a.SAMPLE_RATE)
    frames = np.asarray(samples[: len(samples) // size * size]).reshape(-1, size)
    return np.sqrt((frames**2).mean(axis=1)).tolist()


def phrases_of(samples, words: list[dict], start: float, end: float) -> list[list[float]]:
    """The [start, end] of each phrase of `start`..`end`, by its sound: a word's time can run over a pause."""
    a = _app()
    levels = a.levels_of(samples[int(start * a.SAMPLE_RATE) : int(end * a.SAMPLE_RATE)])
    at = lambda second: int((second - start) / a.LEVEL_SECONDS)
    spoken = sorted(x for w in words for x in levels[at(w["start"]) : at(w["end"]) + 1])
    noise = sorted(levels)[int(len(levels) * a.NOISE_SHARE)] if levels else 0.0
    least = noise + (spoken[len(spoken) // 2] - noise) * a.QUIET_LEVEL if spoken else 0.0
    sounds: list[list[float]] = []
    for i, level in enumerate(levels):
        t0, t1 = start + i * a.LEVEL_SECONDS, start + (i + 1) * a.LEVEL_SECONDS
        if level < least:
            continue
        if sounds and t0 - sounds[-1][1] < a.JOIN_GAP_SECONDS:
            sounds[-1][1] = t1
        else:
            sounds.append([t0, t1])
    phrases: list[list[float]] = []
    joins = alone = last_unheard = False  # the last phrase takes the next one; the one before it takes none
    for t0, t1 in sounds:
        unheard = t1 - t0 >= a.LANGUAGE_MIN_SECONDS and not any(t0 <= w["start"] < t1 for w in words)
        if joins and not unheard:
            phrases[-1][1] = t1
        else:
            phrases.append([t0, t1])
            alone, last_unheard = last_unheard, unheard
        joins = not unheard and phrases[-1][1] - phrases[-1][0] < a.PHRASE_MIN_SECONDS
    if joins and len(phrases) > 1 and not alone:
        last = phrases.pop()
        phrases[-1][1] = last[1]
    return phrases


def judged_phrases(models, samples, words: list[dict], start: int, end: int) -> list[dict]:
    """Each phrase of `start`..`end`: its top language, its scores and whether it has words. Audio under
    LANGUAGE_MIN_SECONDS is not judged."""
    a = _app()
    size = int(a.LANGUAGE_PIECE_SECONDS * a.SAMPLE_RATE)
    begins, ends = start / a.SAMPLE_RATE, end / a.SAMPLE_RATE
    within = [w for w in words if begins <= w["start"] < ends]
    pieces = []
    for t0, t1 in phrases_of(samples, within, begins, ends):
        p0, p1 = max(start, int(t0 * a.SAMPLE_RATE)), min(end, int(t1 * a.SAMPLE_RATE))
        # A shorter last piece is heard with what came before it.
        pieces += [(max(p0, min(at, p1 - size)), min(at + size, p1)) for at in range(p0, p1, size)]
    judged = []
    for p0, p1 in pieces:
        if p1 - p0 < a.LANGUAGE_MIN_SECONDS * a.SAMPLE_RATE:
            continue
        scores = a.language_scores(models, samples[p0:p1])
        judged.append(
            {
                "language": max(scores, key=scores.get),
                "scores": scores,
                "worded": any(p0 <= w["start"] * a.SAMPLE_RATE < p1 for w in within),
            }
        )
    return judged


def dictate(
    models, samples, *, preview: bool = False, resumable: bool = False, gone=lambda: False
) -> dict | None:
    """Fast composer dictation: Parakeet Ultra directly under full priority, plus the languages spoken: all of them on
    finals, the newest seconds' on the composer's own previews.
    Only what follows the words already settled for this same recording is heard."""
    a = _app()
    with a.interactive_gate(dictation=True):
        if gone():
            return None
        with a.parakeet_lock:
            if gone():
                return None
            before = settled_for(samples) if resumable or not preview else a.Settled()
            origin = max(0, before.samples - int(a.SETTLE_CONTEXT_SECONDS * a.SAMPLE_RATE))
            tokens = models.parakeet.tokens(samples[origin:])
            _touch(models, "parakeet")
            offset, begins = origin / a.SAMPLE_RATE, before.samples / a.SAMPLE_RATE
            heard = [{**w, "end": w["end"] + offset, "start": w["start"] + offset} for w in a.words_of(tokens)]
            words = [*before.words, *a.words_after(before, heard)]
            duration = len(samples) / a.SAMPLE_RATE
            if not preview:
                a.settled = a.Settled()
            elif resumable:
                pause = (
                    settle_at(heard, begins + a.SETTLE_LEAST_SECONDS, duration - a.SETTLE_TAIL_SECONDS)
                    if duration - begins > a.SETTLE_SECONDS
                    else None
                )
                if pause is not None:
                    upto = int(pause * a.SAMPLE_RATE)
                    done = [w for w in words if w["start"] < pause]
                    judged = int(done[-1]["end"] * a.SAMPLE_RATE)
                    a.settled = a.Settled(
                        samples=upto,
                        digest=digest_of(samples[:upto]),
                        words=tuple(done),
                        judged=judged,
                        phrases=(*before.phrases, *a.judged_phrases(models, samples, done, before.judged, judged)),
                        at=a.time.monotonic(),
                    )
                elif before.samples:
                    a.settled = before._replace(at=a.time.monotonic())
        phrases = []
        if resumable or not preview:
            if gone():
                return None
            # A composer's preview judges only its newest seconds: enough to hold back another alphabet's sound-alikes.
            since = (
                max(before.judged, len(samples) - int(a.PREVIEW_JUDGED_SECONDS * a.SAMPLE_RATE))
                if preview
                else before.judged
            )
            heard_before = () if preview else before.phrases
            phrases = [*heard_before, *a.judged_phrases(models, samples, words, since, len(samples))]
        return {
            "durationSeconds": duration,
            "phrases": phrases,
            "models": {
                name: a.provenance(name)
                for name in (a.DICTATION_MODELS if resumable or not preview else ("parakeet",))
            },
            "words": words,
        }
