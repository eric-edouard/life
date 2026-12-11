# B-MATTERS data changes

No stored shape changes: `MatterEvent`, `MatterNow` and `matter-log.jsonl` keep their fields; nothing to migrate,
backfill or re-run through a model.

## Derived (rebuilt on open, nothing to migrate)

- `derived/memory/matter-index.sqlite`: `INDEX_VERSION` 14 → 15. Same tables and columns; the fold now refuses
  Life's `revised` and `watch` events that change no field of their matter (his own are never refused), so the stored
  rows are rebuilt once from the log on first open. A newer-version index is rebuilt too (it was kept before).
- `LIFE_STATE_DIR/watch/matter-seen.json`: same shape; written after each screened chunk instead of once per tick.

## What the log gains from now on (no rewrite of old lines)

- A failed sweep look's `revised` keeps the matter's policy hash (never an empty one).
- The writer refuses a draft on a busy index (`busy`); the tick retries next time, nothing is written.

## For the end-of-rebuild migration's dry run

- Old lines that the new no-op rule would refuse stay in the log and still fold as before up to the rebuild; the
  rebuilt index applies the rule to them. Count them in the dry run (`revised`/`watch` by `code` or `model` changing no
  field), per matter, so the owner sees the number before the switch.
