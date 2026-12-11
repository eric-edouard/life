# W2A cards and matters data changes

No stored shape changes: `decisions.jsonl` and `matter-log.jsonl` keep their lines and fields; nothing to migrate,
backfill or re-run through a model.

## Derived (rebuilt on open, nothing to migrate)

- `derived/memory/matter-index.sqlite`: `INDEX_VERSION` 15 → 16. The `matters` table gains `changed_at` (the matter's
  last event instant, ms) and the index `matters_by_changed (status, changed_at)`, so the sweep reads open and closing
  matters plus those closed within the reopen window, never the whole closed history. Rebuilt once from the log on
  first open.
- `derived/memory/index.sqlite`: same tables; a card's `is_settled` now puts his answer first (an answered card whose
  act has no outcome yet is unsettled even if withdrawn or seen since), as the read does. Rows refold as their cards
  get new lines.

## What the logs gain from now on (no rewrite of old lines)

- `decisions.jsonl`: his new answer to a card whose earlier answer was voided only at read (a look that never
  finished, a send whose turn never came) first appends that void's outcome line (`done-seen` or `send-failed`), so the
  stored fold keeps the new answer.
