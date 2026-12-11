# W3-D1 data changes (PR #3079)

No stored shape changes: `MatterEvent`, `MatterNow` and `matter-log.jsonl` keep their fields; `read-replies/`,
`people-inferred.jsonl` and `corrections.jsonl` keep their writers' output (only the writers' files moved). Nothing to
migrate, backfill or re-run through a model.

## Derived (rebuilt on open, nothing to migrate)

- `derived/memory/matter-index.sqlite`: `INDEX_VERSION` 16 → 17. The fold keeps a watch's `since` when the same watch
  comes again, so rows are rebuilt once from the log; a new partial index, `matters_by_feedback`, holds the matters he
  marked (`feedback`), which the arrival pass reads beside open and recently closed ones.
