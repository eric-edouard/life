# W1-ENGINE data changes

Derived stores only; nothing in `memory/`, the archive, `imports/` or `truth/` changes shape. No migration, no
backfill: each store is rebuilt from its JSONL on first open by the new code.

- `derived/memory/index.sqlite`: `user_version` 2 → 3. `file_cursors` and `state_stamps` become the projection
  engine's `projection_cursors` and `projection_stamps` (same columns, same stamp keys). Rebuilt on first open.
- `derived/memory/matter-index.sqlite`: `user_version` 13 → 14. The `meta` row is gone; the log's cursor and the
  `deletions` stamp live in `projection_cursors` and `projection_stamps`. Rebuilt on first open.
- Stored refusal words (`decisions.jsonl` outcome lines) are unchanged byte for byte.
