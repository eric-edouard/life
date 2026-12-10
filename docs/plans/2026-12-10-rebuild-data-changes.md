# Rebuild data changes (10 Dec 2026)

Every change to a stored shape during the architecture rebuild is recorded here (what changed, and how the owner's existing data maps to it) so one final migration can be written at the end of the rebuild.

- **Retired startup release steps deleted (`apps/server/src/host/migrate.ts`):** removed all seven one-time release steps (`migrateSettingsFile`, `migrateCorrections`, `migrateMatterNames`, `migrateDecisionNames`, `migrateDraftFiles`, `migrateMessageSenders`, `migrateDecisionEventTags`) and `runReleaseMigrations` under the rebuild ruling.
  - **Already run on owner's data (historical mapping if older pre-Dec-2026 copies are replayed/restored):** drop retired `settings.json` keys (`agents`, `notifications`, `aura`); rewrite `corrections.jsonl` (`not-worth-naming` -> `decision-dismissed` `name:<key>`, `check-dismissed` -> `decision-dismissed`, `attention:` -> `matter:`); rewrite `ledger.jsonl`/`complaints.jsonl` (`card`/`decision` kinds); rewrite `decisions.jsonl` (`draft.file` -> `draft.files`); backfill `matter-log.jsonl` cited-message senders.
  - **PENDING for final archive migration (`calendar.migrate.decision_tags` / `migrateDecisionEventTags`):** NO proof this ran on the owner's Google Calendar (only a 9 Dec keyring-timeout failure in logs). Final migration must still retag existing calendar events with private extended property `lifeOutput=card` to `lifeOutput=decision` (and `lifeDecision`).
- `derived/quick-suggestions/*.json` (rebuildable cache): its key names `messaging-quick-suggestions.v2` (v1's text,
  edited in place by #2947, renamed unchanged), so every cached suggestion is made again on next open. Map: nothing;
  delete the folder or let the 14-day sweep take the old files.
# Rebuild data changes

Every change to a stored shape during the 10 Dec 2026 rebuild, one line each: what changed, and how the owner's
existing data maps to it. The final archive migration is written once, from this list.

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
# 2026-12-10 Rebuild Data Changes

Tracked schema and stored-data changes for the 2026-12-10 architecture rebuild (owner ruling: Life is stopped, existing live archive files on disk are never mutated in place, and the final rebuild migration copies existing stores into the rebuilt schemas).

## Capture Archive Schemas (Batch H5)

Each entry below adds leading timestamp indexes to a rebuilt archive schema in [archive-store.ts](../../apps/server/src/sources/archive-store.ts) and [archived.ts](../../apps/server/src/sources/archived.ts). Existing archive SQLite files on disk stay untouched; the final rebuild migration opens each new archive through its `archive-store.ts` opener (which creates the indexed schema) and copies rows from the old archive into it.

- `archive/whatsapp.sqlite`: add `messages_by_at on messages (at)` so windowed reads (`whatsapp-window.ts`) seek instead of full-scanning `messages_by_chat_at`; final migration copies `messages`, `message_details`, and `phone_calls` into a fresh `openWhatsapp` store.
- `archive/<bridged>.sqlite` (LINE, Instagram, Messenger, Telegram, LinkedIn, plus retired `github.sqlite`): add `messages_by_at on messages (at)` in `matrixArchive` so `LATEST_VERSIONS` and `readEndedBridgedCalls` seek by time instead of scanning `messages`; final migration copies `messages`, `files`, `reactions`, `stickers`, `message_details`, `copied`, and `cutover` into a fresh `openBridged` store.
- `archive/gmail.sqlite`: consolidate `messages_at` into `matrixArchive`'s shared `messages_by_at on messages (at)` (eliminating duplicate `(at)` index DDL); final migration copies `messages`, `files`, and `cursors` into a fresh `openGmail` store.
- `archive/notes.sqlite`: add `versions_by_at on versions (at)` and `versions_by_seenAt on versions (seenAt)` so `readAppleNotes` seeks live edits and deletions/restores via index union instead of scanning `versions`; final migration copies `versions` into a fresh `openNotes` store.
- `archive/phone.sqlite`: add `calls_by_at on calls (at)` so `readPhone` and `readEndedPhoneCalls` seek by call timestamp instead of scanning `calls`; final migration copies `calls` into a fresh `openPhone` store.
- `archive/screen.sqlite`: add `events_by_at on events (at)` so `readScreen` seeks the `[since - 1d, before + 1d)` window instead of scanning `events`; final migration copies `events` into a fresh `openScreen` store.
