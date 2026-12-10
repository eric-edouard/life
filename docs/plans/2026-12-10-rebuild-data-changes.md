# Rebuild data changes (10 Dec 2026)

Append-only ledger of stored-shape changes made while Life is stopped for the architecture rebuild. The one final
archive migration is written at the end from this list; no PR runs live data migrations or keeps backward
compatibility.

| Area / Epic | Stored shape changed | How existing owner data maps in the final archive migration |
|---|---|---|
| Matters (#2881, PR 1) | `memory/matter-log.jsonl` set aside to `memory/matter-log.pre-rebuild.jsonl` (migration refuses if `.pre-rebuild.jsonl` already exists) | Preserves the old log untouched on disk as input; the final migration builds a clean `memory/matter-log.jsonl` from raw sources over the last 60 days using `scripts/recompute-matters.ts` (reusing `matter-catch.ts`'s `screenChunks`, deleted after the run). |
| Matters (#2881, PR 1) | `derived/memory/matter-deliveries.json` added; `notified` log events retired | Final migration baselines `derived/memory/matter-deliveries.json` to "delivered now" for all recomputed open matters (missing file also reads as "delivered now") so restarting Life pushes nothing en masse. |
| Matters (#2881, PR 5) | `notified`, `legacy`, and `pin` event kinds and `"legacy"` closure proof removed from `records/matter-event.ts` | None exist in the recomputed `memory/matter-log.jsonl`. |
| Matters (#2881, final migration) | 10 owner-opened (`origin: "ask"`) and 43 code-opened (`origin: "agent"`) matters in `matter-log.pre-rebuild.jsonl` | Carry the 10 owner-opened matters verbatim (clean `opened` + his `step` events, deterministic IDs via `matterIdOf`; closed stay closed). Re-check the 43 code-opened matters against their raw sources: carry open valid ones as clean events (no `notified`/`legacy`/`pin`), retire closed/obsolete ones in `pre-rebuild`. |
| Matters (#2881, final migration) | Old `Later`, `Done`, `Drop`, and matter instruction overrides (`move-ended`, `deferred`, `matter-*` in `corrections.jsonl`) | Not carried (owner fresh-start ruling): final migration explicitly drops pre-rebuild matter `move-ended` / `deferred` / `matter-*` entries (preserving non-matter card entries) rather than leaving stale IDs behind. |
| Matters (#2881, final migration) | Desk's 6 open matter assignments (4 opened by desk, 2 by owner) | Close the 4 desk-opened assignments (hand-out reopens on recomputed matters); re-bind or recreate the 2 owner-opened assignments onto their carried owner-opened matters. |
| Matters (#2881, PR 2b) | Wire & index: `probably_done` → `closing`, `sourceRef` → `ref`, `ownerHoldsSince` removed, `MatterNow.reopenedAt` added, `INDEX_VERSION` bumped | Derived SQLite `matter-index.sqlite` rebuilds automatically on first read of the fresh log. |
