# B-MEMORY data changes

Derived stores are rebuilt from memory on first open by the new code; no migration, no backfill, and no model call
(a cold cursor reuses the stored add-on and night outputs: `addons-cold-cursor-zero-calls`,
`night-cold-cursor-zero-calls`). Two rows need B-MIGRATION, with the owner's OK on the listed ids.

## Derived (rebuilt on open, nothing to migrate)

- `derived/memory/index.sqlite`: `user_version` 3 → 4. New tables `answered_checks`, `ending_checks`,
  `correction_refs`, `person_digests`, `index_dirty`, `frozen_only`.
- `derived/memory/period-cursors.sqlite` (new, `user_version` 2): `period_cursors`, `chat_months`, `chats`,
  `exchange_months`, `history_months`, `closeness_days`, `style_targets` (style sample text), `persona_inputs`. Kept
  out of exports (`DERIVED_STORES`).
- `LIFE_STATE_DIR/memory/addon-cursors.json`: no longer read or written. The file left on his Mac is harmless; the
  migration deletes it.
- `exchange-counts.json`, `mentions`, `recorded-days`: same file shapes; recounted from the cursor on first run.
- `bun life memory rebuild-derived [--only <name>]` rebuilds any of them under the lock.

## Stored (B-MIGRATION rows, owner OK on the list)

| Store | What | Migration |
|---|---|---|
| `memory/appointment-events.jsonl` | ids made with the deleted legacy arrival recipe in `byAppointment` keys and `occurrence.arrivalId` | count lines whose id ≠ `arrivalIdOf` of their arrival; > 0 → rewrite old → new once, under the lock |
| his Google Calendar (Life's events only) | events published without `lifeTiming` (matched before only by the legacy unzoned rule) | count; > 0 → stamp `lifeTiming`/`lifeStart`/`lifeZone` once |

Nothing in `memory/` JSONL, the archive, `imports/` or `truth/` changes shape. `fact-checks.jsonl` and
`fact-check-answers.jsonl` stay as they are (frozen; read through the index's `answered_checks`).
