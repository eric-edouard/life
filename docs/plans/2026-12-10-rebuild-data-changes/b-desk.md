# B-DESK data changes (10 Dec 2026)

The desk store (`LIFE_STATE_DIR/desk/desk.sqlite`, `desk-store/desk-schema.ts`).

- **Versioned by `pragma user_version` (0..3).** Store step n is `STORE_STEPS[n - 1]` (`desk/store/store-step.ts`), run
  by the desk helper at its start, each behind its dated `desk-before-<step id>-*.sqlite` copy, in one transaction that
  also stamps n. Steps are kept forever. `openDesk` makes a fresh store from `SCHEMA` stamped 3 and no longer runs
  `SCHEMA` on an existing store: it refuses one below 3, missing a table of `SCHEMA` or with other columns
  (`NOT_MIGRATED`). The handle it returns is query-only; only the store's writes (`writing`) write.
- **Written baseline:** version 0 is the shape before the 9 Dec 2026 steps (`isBeforeDeskAnchors`' shape). A copy older
  than that (its columns or tables match no version) is refused (`NOT_MIGRATED`), never misread. An unstamped store
  runs only the steps its `isBefore` probes say it needs, then is stamped: the owner's store maps through the same steps
  it would have run before, rows as those steps map them (step 1 desk-anchors binds anchors to matters and closes
  unmapped assignments; step 2 ask-told renames `ask.spoken` events to `ask.told`). Each step's `desk.store_step` log
  line says whether it ran (`ran`) or only stamped. At Wave 5 the steps run before the matters recompute (step 1 reads
  `memory/matter-log.jsonl`).
- **Step 3 (store indexes):** `event_by_assignment_name`, `turn_by_session_ended`, `turn_by_assignment_started`,
  `thread_entry_by_turn`, `thread_entry_reacted_at` (expression, partial), `main_question_by_assignment`,
  `decision_owner_by_assignment`, `life_work_follow_untold` (partial), `assignment_by_opened`,
  `thread_entry_settings_offer`, `assignment_by_closed_matter`. Indexes only: no row maps; SQLite builds them from the existing rows.
- **Rows, no shape change.** A turn's handed events (`turn_input`, source `event`) are written in its claim, no longer
  when it begins; a turn that never began has them deleted when it ends. Life's compaction of a session is a claimed
  `turn` row (cause `compaction`) open while it runs, ended with its usage (a restart cuts it), instead of a row
  written already ended after it; `continued_on_mac` stays the one spend-only cause. A store from before reads the same:
  an older compaction row is an ended one.
- No table or column added or dropped, no row deleted by these lines.
