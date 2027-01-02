"""Interactive composer dictation: resumable settled words, pause detection, and phrase language checks."""

from __future__ import annotations

import re
import time

import audio
import models as model_mod
import scheduler
import state
from state import Settled


def settled_for(samples) -> Settled:
    """What is settled of the dictation `samples` belongs to; nothing for any other recording."""
    fresh = time.monotonic() - state.settled.at < state.SETTLED_KEPT_SECONDS
    if (
        fresh
        and 0 < state.settled.samples <= len(samples)
        and audio.digest_of(samples[: state.settled.samples]) == state.settled.digest
    ):
        return state.settled
    return Settled()


def drop_settled(older_than: float = 0.0):
    with state.parakeet_lock:
        if time.monotonic() - state.settled.at >= older_than:
            state.settled = Settled()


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
        if last and spelling(w) == spelling(last) and abs(w["start"] - last["start"]) <= state.WORD_DRIFT_SECONDS
    ]
    return heard[min(again)[1] + 1 :] if again else [w for w in heard if w["start"] >= before.samples / state.SAMPLE_RATE]


def levels_of(samples) -> list[float]:
    """The loudness (root mean square) of each whole LEVEL_SECONDS."""
    import numpy as np

    size = int(state.LEVEL_SECONDS * state.SAMPLE_RATE)
    frames = np.asarray(samples[: len(samples) // size * size]).reshape(-1, size)
    return np.sqrt((frames**2).mean(axis=1)).tolist()


def phrases_of(samples, words: list[dict], start: float, end: float) -> list[list[float]]:
    """The [start, end] of each phrase of `start`..`end`, by its sound: a word's time can run over a pause."""
    levels = levels_of(samples[int(start * state.SAMPLE_RATE) : int(end * state.SAMPLE_RATE)])
    at = lambda second: int((second - start) / state.LEVEL_SECONDS)
    spoken = sorted(x for w in words for x in levels[at(w["start"]) : at(w["end"]) + 1])
    noise = sorted(levels)[int(len(levels) * state.NOISE_SHARE)] if levels else 0.0
    least = noise + (spoken[len(spoken) // 2] - noise) * state.QUIET_LEVEL if spoken else 0.0
    sounds: list[list[float]] = []
    for i, level in enumerate(levels):
        t0, t1 = start + i * state.LEVEL_SECONDS, start + (i + 1) * state.LEVEL_SECONDS
        if level < least:
            continue
        if sounds and t0 - sounds[-1][1] < state.JOIN_GAP_SECONDS:
            sounds[-1][1] = t1
        else:
            sounds.append([t0, t1])
    phrases: list[list[float]] = []
    joins = alone = last_unheard = False  # the last phrase takes the next one; the one before it takes none
    for t0, t1 in sounds:
        unheard = t1 - t0 >= state.LANGUAGE_MIN_SECONDS and not any(t0 <= w["start"] < t1 for w in words)
        if joins and not unheard:
            phrases[-1][1] = t1
        else:
            phrases.append([t0, t1])
            alone, last_unheard = last_unheard, unheard
        joins = not unheard and phrases[-1][1] - phrases[-1][0] < state.PHRASE_MIN_SECONDS
    if joins and len(phrases) > 1 and not alone:
        last = phrases.pop()
        phrases[-1][1] = last[1]
    return phrases


def judged_phrases(models, samples, words: list[dict], start: int, end: int) -> list[dict]:
    """Each phrase of `start`..`end`: its top language, its scores and whether it has words. Audio under
    LANGUAGE_MIN_SECONDS is not judged."""
    size = int(state.LANGUAGE_PIECE_SECONDS * state.SAMPLE_RATE)
    begins, ends = start / state.SAMPLE_RATE, end / state.SAMPLE_RATE
    within = [w for w in words if begins <= w["start"] < ends]
    pieces = []
    for t0, t1 in phrases_of(samples, within, begins, ends):
        p0, p1 = max(start, int(t0 * state.SAMPLE_RATE)), min(end, int(t1 * state.SAMPLE_RATE))
        # A shorter last piece is heard with what came before it.
        pieces += [(max(p0, min(at, p1 - size)), min(at + size, p1)) for at in range(p0, p1, size)]
    judged = []
    for p0, p1 in pieces:
        if p1 - p0 < state.LANGUAGE_MIN_SECONDS * state.SAMPLE_RATE:
            continue
        scores = audio.language_scores(models, samples[p0:p1])
        judged.append(
            {
                "language": max(scores, key=scores.get),
                "scores": scores,
                "worded": any(p0 <= w["start"] * state.SAMPLE_RATE < p1 for w in within),
            }
        )
    return judged


def dictate(
    models, samples, *, preview: bool = False, resumable: bool = False, gone=lambda: False
) -> dict | None:
    """Fast composer dictation: Parakeet Ultra directly under full priority, plus the languages spoken: all of them on
    finals, the newest seconds' on the composer's own previews.
    Only what follows the words already settled for this same recording is heard."""
    with scheduler.interactive_gate(dictation=True):
        if gone():
            return None
        with state.parakeet_lock:
            if gone():
                return None
            # Only previews reuse settled prefix words; a final always hears the whole recording so a
            # partial preview that dropped an earlier sentence can never truncate the final transcript.
            before = settled_for(samples) if preview and resumable else Settled()
            origin = max(0, before.samples - int(state.SETTLE_CONTEXT_SECONDS * state.SAMPLE_RATE))
            tokens = models.parakeet.tokens(samples[origin:])
            model_mod._touch(models, "parakeet")
            offset, begins = origin / state.SAMPLE_RATE, before.samples / state.SAMPLE_RATE
            heard = [{**w, "end": w["end"] + offset, "start": w["start"] + offset} for w in audio.words_of(tokens)]
            words = [*before.words, *words_after(before, heard)]
            duration = len(samples) / state.SAMPLE_RATE
            if not preview:
                state.settled = Settled()
            elif resumable:
                pause = (
                    settle_at(heard, begins + state.SETTLE_LEAST_SECONDS, duration - state.SETTLE_TAIL_SECONDS)
                    if duration - begins > state.SETTLE_SECONDS
                    else None
                )
                if pause is not None:
                    upto = int(pause * state.SAMPLE_RATE)
                    done = [w for w in words if w["start"] < pause]
                    judged = int(done[-1]["end"] * state.SAMPLE_RATE)
                    state.settled = Settled(
                        samples=upto,
                        digest=audio.digest_of(samples[:upto]),
                        words=tuple(done),
                        judged=judged,
                        phrases=(*before.phrases, *judged_phrases(models, samples, done, before.judged, judged)),
                        at=time.monotonic(),
                    )
                elif before.samples:
                    state.settled = before._replace(at=time.monotonic())
        phrases = []
        if resumable or not preview:
            if gone():
                return None
            # A composer's preview judges only its newest seconds: enough to hold back another alphabet's sound-alikes.
            since = (
                max(before.judged, len(samples) - int(state.PREVIEW_JUDGED_SECONDS * state.SAMPLE_RATE))
                if preview
                else before.judged
            )
            heard_before = () if preview else before.phrases
            phrases = [*heard_before, *judged_phrases(models, samples, words, since, len(samples))]
        return {
            "durationSeconds": duration,
            "phrases": phrases,
            "models": {
                name: model_mod.provenance(name)
                for name in (state.DICTATION_MODELS if resumable or not preview else ("parakeet",))
            },
            "words": words,
        }
