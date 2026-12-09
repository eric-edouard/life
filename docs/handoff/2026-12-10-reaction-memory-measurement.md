# Reaction memory measurement, 10 Dec 2026

R1 was measured on private copies over two consecutive days with real reactions. No source words, people, handles or message IDs are recorded here.

## Method

- A temporary owner-data copy, separate settings and fresh output directories for each variant; live memory was never written.
- App databases were copied with SQLite `.backup`, then read only from those copies. The same snapshots and selection were reused in all three variants.
- Five chat-days: iMessage and WhatsApp on each day, plus LINE on the second. Eighteen ordinary events and five active reactions; removals are excluded. Select the smallest chat per source/day with a reaction and ordinary prose where available. The parent message can precede the selected day.
- Real `publishUnits`, episodes and extract, under the copy's memory lock, using the owner's configured provider and effort. Each day gets a fresh store seeded with the benchmark's truth, zones, files and inferred people/repos. No voice or assistant imports were selected.
- Baseline filters reactions before unit building. The second variant adds reactions. The final variant adds the target sender to the line and the quote provenance guard. Prompts and prompt versions are unchanged.
- Copy deletion audit: zero selected events dropped or changed, zero selected units removed. Separate made-up tests exercise deleted targets and cut words.

## Counts

Each variant made two episode calls and two extraction calls, one of each per day. Completed calls had no failed stages.

| Variant | Events | Reactions | Units | Unit text characters | Episodes | Facts | Rejects |
|---|---:|---:|---:|---:|---:|---:|---:|
| Before reactions | 18 | 0 | 5 | 2,015 | 4 | 8 | 0 |
| Reactions, before provenance guard | 23 | 5 | 5 | 2,724 | 4 | 7 | 0 |
| Reactions with provenance guard | 23 | 5 | 5 | 2,750 | 3 | 7 | 0 |

The second variant exposed two facts citing target words inside a reaction line that were credited to the reactor. This is the bug fixed by `reaction-quote-speaker`: a target-only quote uses the target message ID and author; an unavailable target author or ID rejects the quote. A quote of the reaction itself still belongs to the reactor.

The final run has five facts whose quotes match a reaction target's words. All five carry the target author and target message ID, with zero reactor misattributions. The day on which both errors occurred now has two target-word facts, both correctly attributed.

| Variant | Day 1 episodes / facts | Day 2 episodes / facts | Day 1 / day 2 elapsed seconds | Target quotes credited to wrong reactor |
|---|---:|---:|---:|---:|
| Before reactions | 2 / 4 | 2 / 4 | 216 / 112 | 0 |
| Reactions, before provenance guard | 2 / 4 | 2 / 3 | 252 / 157 | 2 |
| Reactions with provenance guard | 2 / 4 | 1 / 3 | 187 / 191 | 0 |

The line now names both people: `HH:MM reactor: Reacted emoji to target: “short quote”`. The target's source handle is resolved by the same resolver as other message authors. Deletions and cuts scrub the target quote before either model reads it.

## Limits and attempts

This small comparison proves the reaction path and quote provenance, not recall or precision over the archive. Models vary across calls, so changes in fact count are not a quality score. No historical backfill, migration or prompt bump ran.

The baseline's first launch lacked provider credentials and made no calls. Its first configured episode response omitted the required episodes array, so only that failed day was retried. The successful baseline and second-variant numbers above each use one completed run per day. The final variant uses fresh directories.

Private measurement copies, model traces and temporary scripts were removed after recording these counts.
