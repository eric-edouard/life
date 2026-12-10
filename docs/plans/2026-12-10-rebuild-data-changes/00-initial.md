# Rebuild data changes (10 Dec 2026)

Every change to a stored shape during the architecture rebuild is recorded here (what changed, and how the owner's existing data maps to it) so one final migration can be written at the end of the rebuild.

- **Retired startup release steps deleted (`apps/server/src/host/migrate.ts`):** removed all seven one-time release steps (`migrateSettingsFile`, `migrateCorrections`, `migrateMatterNames`, `migrateDecisionNames`, `migrateDraftFiles`, `migrateMessageSenders`, `migrateDecisionEventTags`) and `runReleaseMigrations` under the rebuild ruling.
  - **Already run on owner's data (historical mapping if older pre-Dec-2026 copies are replayed/restored):** drop retired `settings.json` keys (`agents`, `notifications`, `aura`); rewrite `corrections.jsonl` (`not-worth-naming` -> `decision-dismissed` `name:<key>`, `check-dismissed` -> `decision-dismissed`, `attention:` -> `matter:`); rewrite `ledger.jsonl`/`complaints.jsonl` (`card`/`decision` kinds); rewrite `decisions.jsonl` (`draft.file` -> `draft.files`); backfill `matter-log.jsonl` cited-message senders.
  - **PENDING for final archive migration (`calendar.migrate.decision_tags` / `migrateDecisionEventTags`):** NO proof this ran on the owner's Google Calendar (only a 9 Dec keyring-timeout failure in logs). Final migration must still retag existing calendar events with private extended property `lifeOutput=card` to `lifeOutput=decision` (and `lifeDecision`).
- `derived/quick-suggestions/*.json` (rebuildable cache): its key names `messaging-quick-suggestions.v2` (v1's text,
  edited in place by #2947, renamed unchanged), so every cached suggestion is made again on next open. Map: nothing;
  delete the folder or let the 14-day sweep take the old files.
- Phone `library.sqlite`: the `feed_text` search table and the `feed_rows_conversation` index are dropped (a library
  migration); no screen read them. The feed's rows, cursor and outbox stay as they are; nothing re-downloads.

- Life's derived voice store (`derived/watch/voice.sqlite`): versioned by `PRAGMA user_version` (1); an unversioned
  file throws at open. The existing file maps as is: drop `conversations.title` and the unwritten `chapters` and `jobs`
  tables, add any missing `conversations.closed` and `transcription_jobs` columns (`state`, `source_id`, `first_page`,
  `last_page`, `capture_start`, `capture_end`), keep every row (marks and `turns.seen_at` are Life's own), then stamp 1.
- Voice archive indexes (migration `queue_and_search_indexes`): `transcripts_excerpts_due`, `conversations_live_started`,
  `events_name_at`, and `transcription_jobs_state_created` replacing `transcription_jobs_state`. Indexes only: no row
  maps; SQLite builds them from the existing rows.
- Voice archive `search_clusters` table and `search_passages.cluster` column: derived search data. Existing passages
  start with a null cluster and the next search sweep trains the model's clusters from their stored embeddings and
  fills it; nothing to map.
- Voice archive columns and tables no code reads or writes any more (kept whole, no `DROP`; the final migration
  decides each): `quick_transcriptions` (a table, 22 rows), `subscription_usage` (2 rows), `transcripts.scribe_words_at`
  (343 rows set, the 29 Oct 2026 Thai re-hearing), `speaker_assignments.rechecked` (154 rows set, rechecks since
  removed). Counts from a copy of the archive, 10 Dec 2026.
- Voice archive `intelligence_runs` of prompt versions before 6 still carry `speakerKinds` (581 runs): the naming
  queue reads them (`naming-queue.ts` `heardOf`), so they map as is.
## Capture Archive Indexes (Batch H5)

Live archive openers in [archive-store.ts](../../apps/server/src/sources/archive-store.ts) and [archived.ts](../../apps/server/src/sources/archived.ts) keep `main`'s exact DDL so routine copy passes never migrate or alter the owner's existing live archive files. The one final rebuild migration applies each index change below (one line per index) when migrating the archive stores; `source-query-plans.test.ts` applies the same statements to its disposable fixtures:

- `archive/whatsapp.sqlite`: `create index if not exists messages_by_at on messages (at);` so windowed reads (`whatsapp-window.ts`) seek instead of full-scanning `messages_by_chat_at`.
- `archive/<bridged>.sqlite` (LINE, Instagram, Messenger, Telegram, LinkedIn, plus retired `github.sqlite`): `create index if not exists messages_by_at on messages (at);` so `LATEST_VERSIONS` and `readEndedBridgedCalls` seek by time instead of scanning `messages`.
- `archive/gmail.sqlite`: `drop index if exists messages_at; create index if not exists messages_by_at on messages (at);` so Gmail drops the old `messages_at` index and creates `messages_by_at` without leaving a duplicate `(at)` index.
- `archive/notes.sqlite` (`at`): `create index if not exists versions_by_at on versions (at);` so `readAppleNotes` seeks live edits by time instead of scanning `versions`.
- `archive/notes.sqlite` (`seenAt`): `create index if not exists versions_by_seenAt on versions (seenAt);` so `readAppleNotes` seeks deletions and restores by `seenAt` via index union instead of scanning `versions`.
- `archive/phone.sqlite`: `create index if not exists calls_by_at on calls (at);` so `readPhone` and `readEndedPhoneCalls` seek by call timestamp instead of scanning `calls`.
- `archive/screen.sqlite`: `create index if not exists events_by_at on events (at);` so `readScreen` seeks the `[since - 1d, before + 1d)` window instead of scanning `events`.
| Area / Epic | Stored shape changed | How existing owner data maps in the final archive migration |
|---|---|---|
| Matters (#2881) | Set aside `memory/matter-log.jsonl` as `memory/matter-log.pre-rebuild.jsonl`, under memory's lock, refusing if `matter-log.pre-rebuild.jsonl` already exists | Preserves the old log untouched on disk as input (committing `memory/` before and after under the lock); the final migration builds a clean `memory/matter-log.jsonl` from raw sources over the last 60 days (reusing `matter-catch.ts`'s `screenChunks`, script deleted after the run). |
| Matters (#2881) | `derived/memory/matter-deliveries.json` added; `notified` log events retired | Final migration baselines `derived/memory/matter-deliveries.json` to "delivered now" for all recomputed open matters (missing file also reads as "delivered now") so restarting Life pushes nothing en masse. |
| Matters (#2881) | `notified`, `legacy`, and `pin` event kinds and `"legacy"` closure proof removed from `records/matter-event.ts` | None exist in the recomputed `memory/matter-log.jsonl`. |
| Matters (#2881) | New `matter-log.jsonl` fields & producer writes: `closed.why: "quiet"` (7-day quiet auto-close), `closing.ask` and `closing.nextLook` (Look 1 / Look 2 held endings), and `step_ended` lines now emitted by `extract.ts` (replacing `closeRetiredMatters`) | Produced fresh by the 60-day recompute; no pre-rebuild lines need backfilling. |
| Matters (#2881) | 10 owner-opened (`origin: "ask"`) and 43 code-opened (`origin: "agent"`) matters in `matter-log.pre-rebuild.jsonl` | After the 60-day recompute, carry over every still-open matter opened by the owner (10) or his agents (43) as clean events (deterministic IDs via `matterIdOf`, no `notified`/`legacy`/`pin`); closed ones stay retired in `pre-rebuild`. |
| Matters (#2881) | Pre-rebuild `deferred` Laters & `matter-*` overrides vs historical `move-ended` in `corrections.jsonl` | Keep historical `move-ended` lines (`docs/product.md:114` settled thread pages); explicitly drop only pre-rebuild `deferred` matter Laters and `matter-*` overrides. |
| Matters (#2881) | Desk's 6 open matter assignments (4 opened by desk, 2 by owner) | Close the 4 desk-opened assignments (hand-out reopens on recomputed matters); re-bind or recreate the 2 owner-opened assignments onto their carried owner-opened matters. |
| Matters (#2881) | Wire & index: `probably_done` → `closing`, `sourceRef` → `ref`, `ownerHoldsSince` → `control` + `heldSince`, `MatterNow.reopenedAt` added, `INDEX_VERSION` bumped | Derived SQLite `matter-index.sqlite` rebuilds automatically on first read of the fresh log. |
## H2 incremental reader: derived stores

One line per stored table, store, or derived path changed during the rebuild (all rebuildable derived files under `LIFE_STATE_DIR/memory/`; no `memory/` JSONL records or `truth/` files change shape).

- `derived/memory/index.sqlite` (bumped to `PRAGMA user_version = 2`): unified cursor-maintained SQLite store adding `file_cursors`, `state_stamps`, `episode_lines`, `episode_units`, `episode_people_raw`, `observation_lines`, `obs_subjects_raw`, `extracted_lines`, `supersession_lines`, `unit_lines`, `unit_people_raw`, `unit_quotes`, `ledger_lines`, `decision_lines`, `decision_cards`, and `decision_refs` alongside existing projected search tables; drops the legacy `rebuilt` table; any version mismatch or corrupt file deletes and rebuilds cleanly.
- `derived/memory/unit-quotes.sqlite` (removed): folded into `unit_quotes` inside `derived/memory/index.sqlite`; delete any stale `unit-quotes.sqlite*` files on rebuild.
- `derived/memory/addon-cursors.json` (new, `schemaVersion = 1`, rebuildable, excluded from export): stores `MessagingReads` cursors, mail archive stamps, `read-replies/` and `corrections.jsonl` `FileCursor`s, `pendingMonths` cap backlog, and opaque per-`(person, month)` input digests (no summaries or text of his writing).
Every change to a stored shape during the architecture rebuild, one line each: what changed, and how the owner's
existing data maps to it. The final archive migration is written once, from this list.

- `settings.json`: the retired keys `desk.handOut`, `desk.asksAnsweredBy`, `personal.relationshipReads` and
  `voice.backups` are no longer dropped at the read; the strict schema refuses them. Map: delete those four keys.
- `voice-quiet/secrets.json`: adds `lifeToken` (minted automatically by `host/voice.ts:mintVoiceSecrets()` on next voice start; passed to the voice server as `LIFE_TOKEN_HASH`; Life drops `deviceToken` authentication in `voice-server-call.ts`).
