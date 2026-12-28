# Delete Archived Computer Call Recordings & Remove Retained Read/Dedup Layer [DONE]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/delete-archived-computer-calls
PRs: https://github.com/eric-edouard/life/pull/6216
Work-Outcome: Delete all archived `computer:*` call recordings and audio files via an idempotent backed-up forward migration, preserve every previously deleted computer-call twin in `memory/corrections.jsonl` before removing `twin-deletions`, propagate removals to paired phones and Life's derived voice store (`watch/voice.sqlite` v4 -> v5), and remove the entire retained read/dedup layer (`isComputer`, `heard_turns`, `twin-deletions`, `COMPUTER_ANCHOR_ID`, `computerPackets`, `rawPages.codec = "computer"`, SQL exclusions, and `"computer:"` route literals) while preserving every Pendant, Omi (`android-omi-`), and `import:` recording and person intact.

## Objective

Following PRs #6205/#6207/#6210 (which nuked computer call capture and computer mic permission while keeping archived `computer:*` calls readable pending owner approval), the owner explicitly decided on 28 Dec 2026: **"I don’t want to keep them"**.

Delete the stored `computer:*` recordings (~490 jobs / ~59 conversations / 17,588 raw pages / 689 turns / 622 voice samples + audio files under `AUDIO_DIR/{blocks,fragments,pages}/computer:*`) safely behind a recoverable pre-change snapshot of both the database and removed audio, preserve any prior owner deletions of computer speech so their Pendant twins never reappear, propagate conversation/chapter/job/turn removals to paired phones and Life's derived `watch/voice.sqlite`, and remove every remaining trace of `computer:*` read/dedup code from the codebase.

## Scope & Design

### 1. Preserve prior twin deletions before destroying the mapping (Category C, `startup-admission.ts`)
- Previously, `deleteFromMemory` deliberately omitted Pendant twin turn refs when the owner deleted a computer call turn (`jm:0`), cut a computer turn (`cut.ref = "jm:0"`), or deleted a computer conversation-day (`unit_<conv>_<day>`), relying on `twin-deletions.ts` to hide the overlapping Pendant turn dynamically at read time.
- Add a small self-contained idempotent forward migration `preserveComputerCallTwinDeletions({ commit, dataDir, machineDir, stateDir, now })` in `apps/server/src/memory/corrections/preserve-computer-twin-deletions.ts`, run from `apps/server/src/host/updates/startup-admission.ts` **before** `watch/voice.sqlite` refolds to v5 and **before** the voice server starts and purges `archive.sqlite`:
  - Checkout guard: skips/refuses if `isPathInAppState(stateDir)` or `isPathInAppMachineDir(dataDir)` when running from a git checkout.
  - Instant no-op when `memory/corrections.jsonl` does not exist or has zero voice-relevant `deleted` entries (no `unit_*` refs and no `job:turn` refs/cuts).
  - **Incomplete or missing projection guard (never silently destroy the mapping!):**
    - If `<stateDir>/watch/voice.sqlite` exists:
      - Check `pragma user_version`: if `>= 5` (already migrated past v4), instant no-op.
      - Check `feed_state.refolding`: if `refolding !== 0` (partially refolded / not caught up, matching `isCaughtUp` in `voice-store.ts:139`), **throw an explicit error** refusing startup admission so the incomplete projection cannot silently lose twin deletions before the archive purge runs.
    - If `<stateDir>/watch/voice.sqlite` does NOT exist:
      - Check `existsSync(join(machineDir, "voice", "archive.sqlite"))` (existence check only — never opens or reads `archive.sqlite`, preserving the REST boundary): if a voice archive exists while `watch/voice.sqlite` is missing and `corrections.jsonl` contains voice deletions, **throw an explicit error** refusing to drop the twin-deletion mapping until the voice store is present and caught up. If no voice archive exists, safe no-op.
  - Reads `<stateDir>/watch/voice.sqlite` read-only (`openReadOnly`) and zones from `<dataDir>/memory/zones.jsonl` (never global `OWNER_DATA_DIR`).
  - Preserves the **EXACT** query from `apps/server/src/voice-server/voice-turns.ts:583-675`: `SAME_ASK_S = 2` (2 seconds), `TWINS`, `SHARES_HALF`, `SHARED_DAYS`, `IS_COPY`, the per-source fallback (`not exists (... x.source_id = k.source_id and IS_COPY(t, x))`), and `readConversationsNearComputer` to map every `deleted` correction `ref`, `cut`, and `unit_<conv>_<day>` conversation-day hitting a `computer:*` turn/conversation to its overlapping non-computer (Pendant) twin turns (`turnRef(twinJob, twinTurn, twinAt)`).
  - Filters out any twin turn whose `refKeyOf` is already in `deletions.refs` (100% idempotent across retries).
  - When `missingTwinRefs.length > 0`: acquires `memory-lock` (`locked`), re-reads `corrections.jsonl` under lock to avoid duplicates, appends ONE `kind: "deleted"` `WritableCorrection` line (`refs: missingTwinRefs`, `cuts: []`, `oldHashes: []`, `shown: []`, `said: "preserved-computer-twin-deletions"`, `withSources: false`, `schemaVersion: 1`, `at: new Date(now()).toISOString()`), and commits `memory/corrections.jsonl` via `commitMemory` when `commit` is true (mirroring `convertDailyTodoLimit`).
  - Registers the migration writer in `.claude/rules/memory.md`.

### 2. Recoverable pre-change snapshot, checkout isolation & forward archive migration (`packages/voice-db` — Category C)
- **Drizzle SQL migration** (`packages/voice-db/src/migrations/<ts>_drop_computer_from_conversation_jobs.sql`, matching Drizzle journal + snapshot):
  - Recreates `conversation_jobs` view using `android-omi-` ONLY (`isOwnRecorderSql` without `computer:`).
- **Pre-migration snapshot & checkout guard BEFORE Drizzle `migrate()` (`packages/voice-db/src/index.ts`):**
  - Before `migrate(db)` runs any DDL or DML, `prepareComputerCallPurge($client)` safely inspects `sqlite_master` + target tables (`sources`, `raw_pages`, `page_pieces`, `timeline_spans`, `backup_files`, `speech_fragments`, `transcription_jobs`, `conversations`, `button_presses`, `hey_life_wake`, plus `conversations.id like '00000000-0000-8001-8000-%'`) to check whether any `computer:*` row exists.
  - If **0 rows**: instant no-op (zero backup, zero marker file, zero disk cost on fresh installs and already-migrated DBs).
  - If **>0 rows** and `$client.filename !== ":memory:"`:
    1. **Checkout isolation:** checks `isPathInAppMachineDir($client.filename)` and throws immediately if a git checkout tries to mutate Life.app's live archive.
    2. **Fresh unique pre-change snapshot (never reusing an unrelated backup via `backUpDb`):** creates a unique sibling backup directory `<dir>/archive.before-delete-computer-calls.<iso>.<uuid>/` and copies the pre-DDL/pre-DML `archive.sqlite` atomically into `<backupDir>/archive.sqlite` via `copyDb` (`.partial` + `renameSync`).
    3. **Resumable audio purge manifest:** collects all distinct non-null audio keys belonging to `computer:*` rows across **all 4 audio-referencing tables** (`backup_files.key` where `source_id` is `computer:*`, `transcription_jobs.object_key`, `speech_fragments.object_key`, `raw_pages.object_key`) and writes `<dir>/computer-call-audio-purge.pending.json` atomically (`.partial` + `renameSync`) containing `{ backupDir, createdAt, keys }` BEFORE committing the DB purge.
- **Idempotent DB purge (`purgeComputerCallData(db)` in `packages/voice-db/src/index.ts`, run right after Drizzle `migrate()`):**
  - Re-checks whether any `computer:*` row exists; if 0, instant no-op.
  - Also enforces `isPathInAppMachineDir($client.filename)` before mutating.
  - Runs ONE `BEGIN IMMEDIATE` transaction (`$client.transaction(...).immediate()`):
    - Materializes target job IDs (`transcription_jobs` where `source_id >= 'computer:' and source_id < 'computer;'`) and conversation IDs (`conversations` where `(source_id >= 'computer:' and source_id < 'computer;') or id like '00000000-0000-8001-8000-%'`).
    - Appends `change_log` tombstones (`kind`, `ref`, `at`) for every deleted `conversation`, `chapter`, `job`, and `turn` (`job_id || ':' || turn_index`) so paired phones and Life's derived store remove them on their next `GET /changes` sync.
    - Deletes rows in strict FK-safe order (with `PRAGMA foreign_keys = ON`):
      1. `voice_profiles` referencing `voice_samples` of deleted jobs/conversations (preserves `people` and all non-computer samples!)
      2. `voice_samples` of deleted jobs/conversations
      3. `speaker_assignments` of deleted jobs
      4. `search_passages` of deleted conversations/jobs (FK cascades `search_passage_people`; `search_text_delete` trigger updates FTS5 `search_text` automatically)
      5. `search_index` of deleted conversations
      6. `chapters` of deleted conversations
      7. `intelligence_runs` of deleted conversations (FK cascades `intelligence_calls`)
      8. `turns` of deleted jobs
      9. `transcripts` of deleted jobs
      10. `speech_fragments` of `computer:*` sources or deleted jobs
      11. `transcription_jobs` of deleted jobs
      12. `conversations` of deleted conversations
      13. `raw_pages`, `page_pieces`, `timeline_spans`, `backup_files`, `button_presses`, `hey_life_wake`, `sources` of `computer:*` sources
  - Note: `memory/` (`units/`, `observations/`, `episodes/`) remains append-only per `.claude/rules/memory.md`; `unit-words.ts` (`transcripts()`) already handles 404 on missing voice jobs gracefully (`status === 404 -> []`).

### 3. Shared-key-safe, symlink-safe, recoverable & resumable audio cleanup (`audio-store.ts`, `index.ts`, `export.ts`) + spool cleanup (`startup-admission.ts`)
- **`removeComputerCallAudio(databasePath, audioDir, { preserveBackup?: boolean })`** (state-driven — does NOT rely on `migrateDb`'s return value, so crashes after DB commit and `settleArchive` imports both finish cleanly!):
  - **Checkout isolation:** checks BOTH `isPathInAppMachineDir(audioDir)` AND `isPathInAppMachineDir(databasePath)` independently and refuses to mutate live app directories from a git checkout.
  - **Candidate discovery (union of pending manifest + safe directory scan):**
    1. Reads `<dirname(databasePath)>/computer-call-audio-purge.pending.json` if present (`{ backupDir, keys }`).
    2. Scans `audioDir/{blocks,fragments,pages}` for entries starting with `computer:`, checking `lstat` on `{blocks,fragments,pages}`, each `computer:*` directory, and every file inside — **never following symlinks** (any symlinked dir or file is skipped immediately!).
  - If zero candidates, no pending manifest, and no empty `computer:*` dirs -> instant no-op.
  - **Shared-key protection across ALL 4 tables:** calls `readReferencedAudioKeys(databasePath)` (`apps/voice-server/src/store/archive.ts:58`, which queries `backup_files where kind in ('pack','source_db') and pruned_at is null`, `transcription_jobs.object_key`, `speech_fragments.object_key`, `raw_pages.object_key`). **Every** candidate key (whether from the manifest or directory scan) is checked against `referenced`; any key still referenced by ANY surviving row is **preserved untouched**!
  - **Path containment + symlink safety:** resolves `keyPath(audioDir, key)`, verifies via `lstat` that no segment inside `audioDir` is a symlink and that `realpath(dirname(target))` stays strictly within `realpath(audioDir)`.
  - **Recoverable move (or unlink after archive import):**
    - Normal boot (`preserveBackup: true`, default): moves each unreferenced file into `<backupDir>/audio/<key>` (using `backupDir` from the pending manifest, or creating a sibling `archive.before-delete-computer-calls-audio.<iso>.<uuid>/` if cleaning orphan files without a manifest) via atomic `rename` (with cross-device `copyFile + rm` fallback). This removes every `computer:*` file from `AUDIO_DIR` immediately with zero extra disk space on the same volume while keeping the pre-change DB + audio snapshot 100% restorable!
    - Archive import (`apps/voice-server/src/backup/export.ts` — crash-safe for BOTH `kept === false` and `kept === true`!):
      1. `settleArchive(side.db, m)` runs `migrateDb(db)` on `side.db`, purging `computer:*` rows and writing `<dirname(side.db)>/computer-call-audio-purge.pending.json` (containing ALL deleted keys, including any outside `blocks/fragments/pages`).
      2. `side.audio` is NOT modified before `rename(side.db, databasePath)` — so `verifyAudio(side.db, side.audio, m.files)` passes AND if the import crashes after `rename(side.audio, audioDir)` but before `rename(side.db, databasePath)`, `audioDir` still matches `m.files` completely so retry hits `audioThere() === true` (`kept = true`) cleanly without `OccupiedError`!
      3. Immediately before `rename(side.db, databasePath)`, if `<dirname(side.db)>/computer-call-audio-purge.pending.json` exists, persist its keys atomically to `<dirname(databasePath)>/computer-call-audio-purge.pending.json` (with `backupDir: null`, indicating unlink on restore).
      4. `rename(side.db, databasePath)` is the **import commit point** (placed at the end of the `"nothing was changed"` `try` block). Once `rename(side.db, databasePath)` succeeds (for BOTH `kept === false` and `kept === true`), call `await removeComputerCallAudio(databasePath, audioDir, { preserveBackup: false })` inside a separate best-effort `try/catch` **outside** the rollback catch: any cleanup failure is reported without failing the already-committed import (never throwing `"nothing was changed"` after the DB is installed), and `computer-call-audio-purge.pending.json` remains beside `databasePath` so the next `voice-server` boot resumes and deletes every remaining key (including keys outside scanned directories)!
  - Removes now-empty non-symlink `computer:*` subdirectories via `rmdir` ONLY (never `rm -rf`, so any dir containing a shared/referenced or symlinked file stays intact).
  - Removes `computer-call-audio-purge.pending.json` ONLY once all unreferenced candidates succeeded — if the process crashes mid-cleanup, the next boot resumes cleanly from the same manifest and `backupDir`!
  - Called in `apps/voice-server/src/index.ts` right after `migrateDb(db)` (errors reported via `reportError(db, "remove computer call audio", error)` without crashing boot) and in `apps/voice-server/src/backup/export.ts` right after `rename(side.db, databasePath)`.
- **Host spool cleanup (`apps/server/src/host/updates/startup-admission.ts`):**
  - Update `retireCallSoundSpool` -> `removeCallSoundSpools`: now that the owner explicitly does not want to keep computer call recordings, delete known call-sound files (`sent.json`, `*.part`, and `CALL_SOUND_PAGE` files `^\d{12}-\d+$`) inside `<machineDir>/call-sound` and any previously retired `<machineDir>/call-sound.retired-*` directories, removing each directory via `rmdir` once empty, while still preserving any unrecognized non-call-sound files, guarding `isPathInAppMachineDir`, and logging without blocking startup on FS errors.

### 4. Feed propagation (`GET /changes` `removed`) & derived `watch/voice.sqlite` sync + v5 refold (Category B)
- **`apps/voice-server/src/reads/feed.ts`:**
  - Add `...gone("conversation", conversationRows)` to `removed` in `feed()`. Both iOS (`LibraryCache.swift:38`, `removedKinds["conversation"] = "conversations"`) and Life host (`voice-server-feed.ts:167`) handle `removed` entries with `kind === "conversation"`.
- **`apps/server/src/voice-server/voice-server-feed.ts`:**
  - Fix `drop(db, r)` so ordinary removed jobs (`r.kind === "job" && r.firstPage === undefined`) delete the row from `transcription_jobs` (returning its stored `capture_start` as the touched instant) **only when withdrawals and live rows do not take precedence**:
    - Skip if `r.ref` is present in `page.jobs` or has a withdrawal (`r.kind === "job" && r.firstPage !== undefined`) on the same page (`withdrawnIds.has(r.ref)`).
    - Skip if the existing row in `transcription_jobs` already has `state = "withdrawn"` (handles split-page replay where withdrawal arrived on an earlier page and an ordinary job tombstone arrives on a later page; reverse split-page order naturally upserts `state = "withdrawn"` via `jobRowsOf`).
    - Withdrawn jobs (`r.kind === "job" && r.firstPage !== undefined`) keep their exact existing behavior in `jobRowsOf` (`state = "withdrawn"` so the phone re-uploads its pages).
- **`apps/server/src/voice-server/voice-store.ts`:**
  - Bump `STORE_VERSION` `4 -> 5` so existing `watch/voice.sqlite` stores refold cleanly from cursor 0 (preserving `seen_at`, `marks`, `button_presses` via the existing `refold_turn_seen` path).
  - Delete `IS_COMPUTER`, `SHARED_DAYS`, `SHARES_HALF`, `SAME_SPEECH_S`, `openHeardTurns` (`heard_turns` temp view), and `computer_jobs` partial index.

### 5. Remove the entire retained read/dedup layer (zero leftover literals outside migrations/negative tests)
- **`packages/voice-db/src/schema/sources-and-pages.ts`:**
  - Delete `isComputer`, `isComputerSql`.
  - Remove `"computer"` from `rawPages.codec` enum (`["limitless", "omi"]`) and `PROCESSED_CODECS` (`["limitless", "omi"]`).
  - Simplify `isOwnRecorder` / `isOwnRecorderSql` to `android-omi-` ONLY.
  - Simplify `isPendant` to `sql`${sources.id} not like 'import:%'``.
- **`apps/voice-server/`:**
  - `src/routes/common.ts` & `src/routes/timeline.ts` & `src/routes/backup.ts` & `src/routes/pages.ts` & `src/routes/speech.ts` & `src/thin-phone/pages.ts`:
    - Replace `SourceId` + `WritableSourceId` with a single positive supported-source grammar grounded in existing accepted IDs (Pendant deviceIDs have no colons; imports use `import:<ImportedRecordingId>`):
      `/^(?!\.{1,2}$)(?:import:[A-Za-z0-9._-]{1,121}|[A-Za-z0-9._-]{1,128})$/`
    - Zero `"computer:"` literal in `SourceId`, routes, or `openapi.json`! Regenerate `apps/voice-server/openapi.json`.
  - `src/store/wake-reads.ts:48`: remove `sql\`coalesce(${transcriptionJobs.sourceId}, '') not like 'computer:%'\``.
  - `src/store/transcript-rows.ts:84`: remove `sql\`${turnRows.jobId} not in (select id from transcription_jobs where source_id >= 'computer:' ...)\``.
  - `src/cut/grouping.ts`: delete `COMPUTER_ANCHOR_ID` (`8001`) and `isComputer` branch.
  - `src/cut/cutter.test.ts:476`: remove the `"computer:mac-1"` assertion.
  - `src/thin-phone/page-rules.ts` & `page-labels.ts`: delete `computerPackets` and `"computer"` branch.
  - `src/store/quiet-ranges.ts`: remove `isComputer` guards (`quietForSource`, `quietForTurns`, `hasQuietIn`).
  - `src/store/jobs.ts:228`: clean comment referencing `heard_turns`.
  - Delete `src/thin-phone/computer-calls.test.ts` (keep positive/negative `SourceId` tests in `own-recorders.test.ts` / route contract tests).
- **`apps/server/src/`:**
  - `voice-server/{voice-turns,voice-server-conversations,voice-server-speakers,voice-server-speech}.ts`: query `turns` directly instead of `heard_turns`; delete `storedTurnsBetween` (callers `hear-press.ts` & `marked-wake-ends.ts` use `turnsBetween`), `isTurnHeard`, `hasComputerRecordings`, `computerTwinsOf`, `readConversationsNearComputer`, `isComputer` on `VoiceTurn`.
  - `voice-server/voice-server-feed.ts` & `host/watcher/hear-wake-words.ts`: remove `IS_COMPUTER` / `isComputer` checks.
  - Delete `memory/units/twin-deletions.ts`, `memory/units/twin-deletions.test.ts`, `host/watcher/call-heard-twice.test.ts`.
  - Remove `turnsWithDeletedTwin` / `readTwinDeletions` / `readTwinsOfDeleted` / `TwinDeletions` from `memory/units/{unit-words,voice-units,gather}.ts`, `memory/delete-from-memory.ts`, `memory/index/voice-deletion-scope.ts`, `memory/search/search.ts`, `memory/reads/changes.ts`, `memory/people/conversation-summaries.ts`, `memory/needs-owner/voice-owner-requests.ts`, `events/event-channels.ts`, `host/agents/action-log.ts`.
- **Gates, rules, floorplan & docs:**
  - Delete `scripts/gates/heard-turns.test.ts` and remove from `scripts/gates/static-tests.json`.
  - Clean `.claude/rules/{memory,sources}.md`, `docs/{glossary,sources}.md`, `docs/voice/{voice-source,decisions}.md`, `apps/voice-server/AGENTS.md`, `floorplan/descriptions/{host.memory.units,voice.storage}.json`, `floorplan/how/deletion.json`, and update `scripts/gates/approved-drift.json` (`const:STORE_VERSION` `4 -> 5`, etc.).

## Risks & Verification

- **Strict exposure:** destructive migration on `archive.sqlite` + `AUDIO_DIR`, `memory/corrections.jsonl` twin-deletion preservation migration, Drizzle view migration, `GET /changes` `removed` contract, `openapi.json`, `watch/voice.sqlite` `STORE_VERSION` bump + incremental `job` tombstone handling, `scripts/gates/static-tests.json`, and deletion of `twin-deletions` / `heard_turns`. Requires independent plan review (`plan-review`) before editing and independent strict PR review (`review-strict`) before landing.
- **Verification checks:**
  1. **Twin deletion preservation (`scripts/gates/data-migration-gate.test.ts`):**
     - Seed v4 `watch/voice.sqlite` with overlapping computer + Pendant turns (including a 2 s `SAME_ASK_S` near-match + per-source fallback case) and `memory/corrections.jsonl` with all three deletion shapes: (a) direct computer turn `ref`, (b) `cut` on computer turn, (c) computer conversation-day `unit_<conv>_<day>`.
     - Run `preserveComputerCallTwinDeletions` -> appends ONE `deleted` correction containing the Pendant twin turn refs; running it twice is a no-op; after v4 -> v5 refold and `twin-deletions` removal, Pendant twin turns remain hidden across `deletionsNow()`, `readRequiredTranscript`, `spokenLines`, and `shownVoiceHitsOf`.
     - Verify safety guards: partially refolded `watch/voice.sqlite` (`feed_state.refolding = 1`) throws explicitly; missing `watch/voice.sqlite` with an existing voice archive and voice deletions in `corrections.jsonl` throws explicitly; already-v5 store or zero voice deletions is a no-op.
  2. **Archive purge, pre-change backup, restore, shared keys, symlinks, crash recovery & `importArchive` (`scripts/gates/data-migration-gate.test.ts` + `apps/voice-server/src/backup/export.test.ts`):**
     - Seed synthetic `archive.sqlite` with full `computer:<uuid>` graph (including `voice_profiles` linked to a shared `people` row, `search_passages` + FTS5 `search_text`, `backup_files`, `button_presses`, `hey_life_wake`) + Pendant + `android-omi-*` + `import:*` rows/files.
     - Verify unique pre-DDL backup directory is created BEFORE Drizzle `migrate()` (never silently reusing an unrelated prior backup file) and holds both `archive.sqlite` and moved `computer:*` audio files; verify full restore of DB + audio yields the exact pre-migration state.
     - Verify 100% of `computer:*` rows and unreferenced `computer:*` audio files are removed with `PRAGMA foreign_keys = ON`, `PRAGMA integrity_check = ok`, and FTS5 intact, while 100% of Pendant, `android-omi-*`, `import:*`, and `people` rows/profiles/files survive untouched.
     - Verify shared-key safety: an audio file referenced by ANY surviving row (`backup_files`, `transcription_jobs`, `speech_fragments`, or `raw_pages`) is NEVER deleted or moved, even if it lives under `computer:*`!
     - Verify symlink safety: a symlinked `computer:*` directory or file pointing outside `AUDIO_DIR` (or to a Pendant directory) is NEVER followed or deleted!
     - Verify crash-after-DB-commit resumability: run `migrateDb` (DB commits + pending manifest written), simulate crash before audio cleanup finishes, then run `removeComputerCallAudio` on a fresh start -> cleans all remaining unreferenced audio files into the same `backupDir` and removes the pending manifest.
     - Verify checkout isolation: both `migrateDb` and `removeComputerCallAudio` refuse to mutate paths resolving inside `APP_MACHINE_DIR` when running from a git checkout.
     - Verify `importArchive` / `settleArchive` across ALL 4 paths (including a `computer:*` key outside `blocks/fragments/pages`, e.g. `jobs/<sha>.ogg`): (a) normal import (`kept = false`) purges DB + unreferenced audio and preserves Pendant/Omi/import audio; (b) interrupted import after `audioDir` installation but before `databasePath` replacement retries cleanly with `kept = true` (no `OccupiedError` in `audioThere`) and cleans up all `computer:*` audio including non-prefix keys; (c) injected post-commit audio cleanup failure against a bootstrap destination (`replaceBootstrap: true`) still succeeds the committed import (never throws `"nothing was changed"`), keeps `computer-call-audio-purge.pending.json` beside `databasePath`, and a subsequent `removeComputerCallAudio` boot pass finishes deleting all unreferenced keys!
     - Verify idempotency: running `migrateDb` + `removeComputerCallAudio` a second time creates zero backups, zero new `change_log` rows, and touches zero files.
  3. **Feed & host sync (`apps/voice-server/src/reads/feed-contract.test.ts` & `apps/server/src/voice-server/voice-server-feed.test.ts`):**
     - Test prepopulated incremental store receiving `removed` for `conversation`, ordinary `job` (deleted from `transcription_jobs`), withdrawn `job` (`firstPage` present -> kept as `state = "withdrawn"`), and `turn` — including BOTH same-page (ordinary tombstone + withdrawal for same job ID) AND split-page (both orders) replay proving withdrawal precedence!
     - Test cursor-zero v4 -> v5 refold preserving `seen_at`, `marks`, `button_presses`, multi-page pagination (`more: true` -> `more: false`), and interrupted replay mid-refold followed by successful resume (`verifyReplay`).
  4. **Positive `SourceId` grammar, spool cleanup & regressions:**
     - Test `SourceId` accepts Pendant IDs, `android-omi-*`, `server`, `import:<oldId>`, and rejects `computer:<id>` / other colon prefixes across routes (`apps/voice-server/src/wire.test.ts`, `own-recorders.test.ts`, `voice-server-contract.test.ts`).
     - Test `removeCallSoundSpools` deletes known call-sound files in `call-sound` and `call-sound.retired-*` while preserving unrecognized files and checkout isolation.
  5. **Hosted CI & repo-wide grep:**
     - Hosted CI `Static checks (Linux)` (`group=static`) AND `voice` (`group=voice`) green on exact head SHA.
     - Repo-wide grep confirming zero leftover `isComputer`, `IS_COMPUTER`, `heard_turns`, `twin-deletions`, `COMPUTER_ANCHOR_ID`, `computerPackets`, or `"computer:"` outside Git history, forward migration/upgrade code, and negative/migration tests.

## Milestones

- [x] Independent plan review · M1
- [x] Preserve twin deletions & build voice-db migration, backup, purge and audio cleanup · M2
- [x] Remove voice-server retained read/dedup layer, tighten SourceId & regenerate OpenAPI · M3
- [x] Remove host heard-turns/twin-deletions, fix feed job removal & bump voice.sqlite v5 · M4
- [x] Update spool cleanup, gates, docs, floorplan & full migration/sync tests · M5
- [x] Hosted CI, independent strict PR review, land on main & intent-verifier PASS · M6

## Outcome

Implemented across PR #6216 (`t3/delete-archived-computer-calls`):

- **Twin deletion preservation before upgrade:** Pure read-only resolver (`apps/server/src/memory/units/computer-twin-deletions-read.ts`) + locked writer in `delete-from-memory.ts`, gated on `watch/cursor.json` (`more !== true`, `SEQ` grammar `seq` or `seq.began` with exact `cursorSeq === archive.maxSeq` read via `voice-server archive-seq` in `apps/server/src/voice-server/voice-archive-seq.ts`) and `feed_state.refolding === 0`, wired into both normal startup admission and staged restores (`move-restore.ts` -> `restore.ts` -> `migrateStagedRestore`).
- **Voice-DB purge & recoverable snapshot:** Pre-DDL backup (`archive.before-delete-computer-calls.<stamp>.<uuid>/archive.sqlite`), Drizzle migration narrowing `conversation_jobs` to `android-omi-`, FK-safe transaction purging `computer:*` rows and appending `change_log` tombstones (`conversation`, `chapter`, `job`, `turn`), plus `GET /changes` emitting conversation removals.
- **Audio & archive import safety:** Shared-key-safe (all 4 audio-referencing tables), symlink-safe, resumable `removeComputerCallAudio`; `importArchive` stamps `side.db` with a unique SQLite `application_id` matched against `import-audio.staged.json` so an intervening boot against a missing, empty, or populated bootstrap DB leaves staged audio untouched for retry; missing, symlinked, or freshly recreated empty audio roots retain `computer-call-audio-purge.pending.json` until the populated root returns; `isCheckoutInAppMachineDir` in `helper-environment.ts` guards `APP_MACHINE_DIR` without importing `paths.ts` in voice-server workers.
- **Retained read/dedup layer removed:** Deleted `isComputer`/`IS_COMPUTER`, `heard_turns`, `twin-deletions`, `COMPUTER_ANCHOR_ID`, `computerPackets`, `rawPages.codec = "computer"`, SQL exclusions, and `"computer:"` route literals (positive `SourceId` grammar in `routes/common.ts`, regenerated `openapi.json`); bumped `watch/voice.sqlite` `STORE_VERSION` `4 -> 5` with withdrawal-precedence job tombstone handling; upgraded spool cleanup to delete known call-sound files across active & retired spools while preserving unrecognized files/symlinks.
