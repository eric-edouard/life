# One final archive migration

10 December 2026. **Plan only: no owner data inspected, copied or changed; no migration or model run performed.**

This is the one rebuild release's data conversion, not a new interpretation of the owner's life. Existing records,
identities, evidence, deletions, answers and send outcomes retain their meaning. The already agreed matters recompute
is the only model work; its results must meet the existing behaviour cases, not redefine admission or closure.
No compatibility reader, alias, old prompt fallback or migration-on-read remains after conversion.

## Sources and boundary

The inventory is `docs/plans/2026-12-10-rebuild-data-changes/` (a folder) on `origin/main` at
`cd2f2e7ec`, after every rebuild PR (H1–H9, Matters #2993) merged: `00-initial.md` and the correcting
`01-voice-store-v3.md`. One row (machine marks) is not in that list: it is derived from the retired steps at
`fd16cd81f^:apps/server/src/host/migrate.ts:212-327`, whose new names main still reads
(`host/decision-push.ts:46`, `memory/matters/matter-arrival.ts:53`).

Also read: `docs/plans/2026-12-09-matters-full-migration/{plan,why-it-stopped-short}.md`. The 10 December
delete-first rulings (PR #2978; its plan doc is not on main) supersede that plan in three ways this plan relies on:
pins are dropped, not migrated; there is no notified no-op reader; there is no old-model compatibility. Counts below
are quoted from those documents, **not newly verified owner counts**. Approval uses fresh aggregate counts from the
later copy proof.

Paths beginning `derived/` in the change list mean `LIFE_STATE_DIR/`, not necessarily the checkout's derived folder.
Memory is under `LIFE_OWNER_DATA_DIR`, and the capture archive is under `LIFE_MACHINE_DIR/archive` (`sources/archive/archived.ts`);
phone and voice-server stores belong to those apps.
Life never opens the voice server's database as a second API: its own migration component owns that database.
The final release coordinates those components as one conversion, not independent live cutovers.

## Inventory

See the [12 December reader audit](2026-12-12-legacy-readers.md) for additional cases to count before approval.

**Map** means preserve authoritative records and map their shape; **rebuild** means derived data only; **keep** means
no conversion. Code paths below are under `apps/server/src/` unless prefixed otherwise. Source labels name the
branch supplying the new reader, even where that branch's change-list repeats a shared line.

| Source / line | Store or file | Old → new; exact mapping | Treatment | New-shape reader / owner |
|---|---|---|---|---|
| M, retired release steps | `host/migrate.ts` (code) | Eight retired startup rewrites from `fd16cd81f^:apps/server/src/host/migrate.ts`: dry run counts old-shape lines with one predicate each (`isOldCorrection`, `attention:` keys, old decision names, `OLD_FILE`, missing senders, seen-decisions file, old calendar tags, all 7 retired settings keys); count 0 → recorded with no rewrite code; count > 0 → that rewrite and its test only | Count first, rewrite only if count > 0 | App startup barrier proposed below; `final-migration-replays-retired-release-steps` asserts the 8 counts |
| M, historical settings | State `settings.json` | Delete only retired top-level `agents`, `notifications`, `aura`; preserve all other values | Map; already reported run, detect rather than assume | M `core/settings.ts`, `core/setting-definitions.ts` |
| H9, settings | State `settings.json` | Delete nested `desk.handOut`, `desk.asksAnsweredBy`, `personal.relationshipReads`, `voice.backups`; missing keys are no-ops | Map | H9 `core/settings.ts` strict schema |
| M, historical corrections | `memory/corrections.jsonl` | `not-worth-naming` → `decision-dismissed` with `name:<key>`; `check-dismissed` → `decision-dismissed`; in deleted corrections' `shown` and `keptMatterVersions[].key`, `attention:` → `matter:`; preserve ids, words, time, order and unrelated fields | Map; already reported run | M `memory/deletions.ts`, `memory/decisions/decisions.ts` |
| M, historical decision names | `memory/ledger.jsonl`, `memory/complaints.jsonl` | Complaint `card` field → `decision`; complaint kind `decision` → `agent question` where the retired transforms specify; never rename arbitrary string contents or unrelated ledger kinds | Map; preserve line counts/offset ordering | M `memory/complaint-record.ts`, `host/complaints.ts`; I `memory/memory-store.ts` ledger projection |
| M, historical machine marks (inside retired steps) | State `watch/{seen-cards,seen-decisions,attention-seen,matter-seen}.json` | Copy old-name marks to new-name target only if absent; never overwrite a newer target or delete original backup; reconcile any conflicting values before conversion | Must-map notification state if old files exist | M watcher notification readers; historical `moveSeenDecisions` and `migrateMatterNames` define precedence |
| M, historical draft files | `memory/decisions.jsonl` | Asked/revised draft's `file` object → `files: [file]`; preserve existing array; refuse conflicting dual fields rather than discard one; attachment bytes, paths and hashes unchanged | Map; already reported run | M `memory/decisions/agent-questions.ts`, `memory/draft-send.ts` |
| M, historical cited senders | Old `memory/matter-log.jsonl` | Backfill cited-message senders from the cited raw record only when absent; never guess from summary text; preserve old log bytes in pre-rebuild file, normalize its staged input for clean carry instead | Map only in staging/carry; already reported run | M `records/matter-event.ts`, `memory/matters/matter-reread.ts` |
| M, pending calendar tags | Configured Life Google calendar | Private `lifeOutput=card` → `lifeOutput=decision`, `lifeDecision` gets old `lifeCard`; empty `lifeCard` because gog cannot remove the property; every other event field unchanged | Must-map external metadata; never proven run | M `host/decision-event-calendar.ts` |
| M, quick suggestions | State `quick-suggestions/*.json` | Old cache key → `messaging-quick-suggestions.v2`; delete this cache only, regenerate on next open | Automatic, verify only: the 14-day sweep clears old files; deleting the folder is optional | M `host/quick-suggestions.ts` |
| M, derived voice | State `watch/voice.sqlite` and its `cursor.json` | Version 3 (`voice-store.ts:18`, #2958): the opener drops `chapters`, `jobs` and the feed tables on its first writable open, keeps `marks`, stages `turns.seen_at` in `refold_turn_seen`, resets the cursor and sets `feed_state.refolding`; the feed refolds from an empty cursor | Automatic, verify only: back up before any open; accept a store already at 3; prove every stored turn's `seen_at` survives | M `sources/voice-server/{voice-store,voice-server-feed,voice-server-speech}.ts` |
| M, voice queue/search indexes | Voice server SQLite | Apply `queue_and_search_indexes`: `transcripts_excerpts_due`, `conversations_live_started`, `events_name_at`, `transcription_jobs_state_created` replacing `transcription_jobs_state`; no row edits | Automatic, verify only (voice server's own SQL migrations) | M `packages/voice-db/src/migrations/20261210033714_queue_and_search_indexes.sql`, schema and server queue/search readers |
| M, voice clusters | Voice server SQLite | Add `search_clusters`, nullable `search_passages.cluster`, and `search_passages_cluster` index from same SQL; old passages retain embeddings, null cluster until ordinary search sweep | Automatic, verify only (same SQL migration); no model training during conversion | M `packages/voice-db/src/schema/conversations-and-runs.ts`, server search |
| M, unused voice data | Voice server SQLite | `quick_transcriptions` (reported 22), `subscription_usage` (2), `transcripts.scribe_words_at` (343 set), `speaker_assignments.rechecked` (154 set) → **keep whole** | Keep (an owner choice in the OK list); no DROP | M schema/history; no current consumer per change list |
| M, old naming output | Voice `intelligence_runs` before prompt v6 | Keep `speakerKinds` and all reported 581 runs unchanged; no prompt bump or re-hearing | Must preserve | M `apps/voice-server/src/naming/naming-queue.ts`, `heardOf` |
| M, H5 WhatsApp index | `archive/whatsapp.sqlite` | `CREATE INDEX IF NOT EXISTS messages_by_at ON messages(at)` | Index only; same file and rows | M `sources/whatsapp/whatsapp-window.ts` |
| M, H5 bridged index | `archive/{line,instagram,messenger,telegram,linkedin,github}.sqlite` if present | Same `messages_by_at` statement for every listed bridged store, including retired GitHub; never create an absent archive | Index only | M `sources/archive/archived.ts` `LATEST_VERSIONS`, ended bridged-call reader |
| M, H5 Gmail index | `archive/gmail.sqlite` | `DROP INDEX IF EXISTS messages_at`; create `messages_by_at ON messages(at)` if absent; no duplicate time index | Index only | M Gmail window readers via `sources/archive/archived.ts` |
| M, H5 Notes at | `archive/notes.sqlite` | `CREATE INDEX IF NOT EXISTS versions_by_at ON versions(at)` | Index only | M Apple Notes reader |
| M, H5 Notes seenAt | `archive/notes.sqlite` | `CREATE INDEX IF NOT EXISTS versions_by_seenAt ON versions(seenAt)` | Index only | M Apple Notes deletion/restore reader |
| M, H5 phone index | `archive/phone.sqlite` | `CREATE INDEX IF NOT EXISTS calls_by_at ON calls(at)` | Index only | M phone and ended-call readers |
| M, H5 screen index | `archive/screen.sqlite` | `CREATE INDEX IF NOT EXISTS events_by_at ON events(at)` | Index only | M screen window reader |
| I, unified index | State `memory/index.sqlite` | Version 2: add `file_cursors`, `state_stamps`, `episode_lines`, `episode_units`, `episode_people_raw`, `observation_lines`, `obs_subjects_raw`, `extracted_lines`, `supersession_lines`, `unit_lines`, `unit_people_raw`, `unit_quotes`, `ledger_lines`, `decision_lines`, `decision_cards`, `decision_refs`; retain projected search tables; remove `rebuilt` | Automatic, verify only (`memory/memory-store.ts:215-223` rebuilds on version mismatch); never delete source JSONL | I `memory/{memory-store,chat-search-index}.ts` |
| I, old quote index | State `memory/unit-quotes.sqlite*` | Unit quotes now in unified `unit_quotes`; remove exactly old DB and its WAL/SHM sidecars with connections closed | Automatic, verify only (`memory-store.ts:221`) | I `memory/memory-store.ts` |
| I, add-on cursors | State `memory/addon-cursors.json` | New schemaVersion 1: messaging cursors, mail stamps, reply/correction FileCursors, pending-month backlog and opaque person-month digests; no writing text | Rebuild from sources; preserve summaries; no paid replay on a reset cursor: proven by the zero-model-call check below, not assumed | I `personal/{addon-cursors,histories}.ts` |
| H1, voice authentication | State `voice-quiet/secrets.json` | Add random `lifeToken` only if absent, retain existing secrets; host passes hash as `LIFE_TOKEN_HASH`; Life stops authenticating with `deviceToken` | Automatic, verify only (`host/voice.ts:66` `mintVoiceSecrets`); no second minter; never print | H1 `host/voice.ts:mintVoiceSecrets`, `sources/voice-server/voice-server-call.ts` |
| H8, phone library | Phone `library.sqlite` | Drop `feed_text` virtual search table and `feed_rows_conversation` index using existing library migration; retain feed rows, cursor, outbox and download state | Automatic, verify only (the library migrator) | H8 `apps/ios/Kit/Sources/Library/LibraryStore.swift`; `LibraryCacheTests.swift` |
| M, matters set-aside | `memory/matter-log.jsonl` | Preserve whole old log as `memory/matter-log.pre-rebuild.jsonl`; refuse pre-existing destination on first run; clean new log from last 60 days' raw sources via `screenChunks` (`matter-arrival.ts`) | Preserve original; recompute agreed derived readings | M `memory/matters/{matter-arrival,matter-catch,matter-observer,matter-events}.ts`; temporary recompute runner proposed |
| M, matters delivery | State `memory/matter-deliveries.json` | `notified` log events → explicit delivered-at-baseline mark for every recomputed/carried open matter; missing file also reads delivered now | Rebuild baseline, not migrate notification events | M `memory/matters/matter-delivery.ts`, gate readers |
| M, retired matter events | New `memory/matter-log.jsonl` | No `notified`, `legacy`, `pin` or `legacy` closure proof; retain those bytes only in pre-rebuild input | Fresh event format, no compatibility parser | M `records/matter-event.ts`, `memory/matters/matter-events.ts` after final removal |
| M, new matter fields | New `memory/matter-log.jsonl` | Fresh `closed.why: quiet`, `closing.ask`, `closing.nextLook`, extraction-produced `step_ended`; use current writers and raw evidence, not guessed backfills | Recompute under unchanged 7-day quiet and held-ending rules | M `memory/{extract,matters/matter-events,matters/matter-sweep}.ts` |
| M, non-observer matters | Pre-rebuild → new log | Carry every still-open `origin: ask` (reported 10) and `origin: agent` (43); deterministic `matterIdOf`, preserve owner/agent words and evidence, no retired event kinds; closed remain retired | Must-map, not replace with model guesses; ids unchanged; deduplicate against the recompute by id | M `records/matter-event.ts`, index and `desk/door/open-matter.ts` |
| M, old matter controls | `memory/corrections.jsonl` | Keep historical `move-ended`, `matter-reopened` (explicitly kept), and all unrelated corrections, especially deletions/instructions; drop **exactly** `RETIRED_MATTER_CORRECTION_KINDS` (`records/observation.ts`) plus `deferred` lines matching a named matter test (carrying a `matter` field or a matter-card ref), never non-matter Later cards; delete parse-only legacy schemas in the same change | Explicit approved exception to line-count preservation; report counts by kind and exact predicate. `writeWhole` changes the file's inode and offsets, resetting the corrections FileCursor in `addon-cursors.json` (`personal/addon-cursors.ts:34-41`) and the memory index's file cursors: the migration seeds those cursors at the new end, and the proof asserts zero model calls on the first histories pass | M `memory/matters/{move-ended,held-matters}.ts`, `memory/retirements.ts`, decision Later readers |
| M, desk assignments | State `desk/desk.sqlite` | Reported 6 open matter assignments: 2 owner-opened keep their carried matter (ids unchanged); 4 desk-opened close via the desk's own missing-matter rule unless the recompute reproduces their matter | No store step, no raw SQL; verify on the copy | M `desk/wakes/matter-net.ts`, `records/matter-event.ts:50` |
| M, matter wire/index | State `memory/matter-index.sqlite`, wire | `probably_done` → `closing`, `sourceRef` → `ref`, `ownerHoldsSince` → `control` + `heldSince`, add `reopenedAt`; current `INDEX_VERSION` | Automatic, verify only (rebuilds on `INDEX_VERSION`); wire has no historical file to rewrite | M `memory/matters/matter-index*.ts`, `host/matter-talk-read.ts`, iOS `Models/Matter.swift` |

### Voice store: version 3 (resolved)

`00-initial.md` says version 1; main is version 3 (`sources/voice-server/voice-store.ts:18`, #2958, which added no
data-changes line; corrected in `01-voice-store-v3.md`). **Never stamp 1.** The opener drops `chapters` and `jobs`
unconditionally on the first writable open by any process (`voice-store.ts:52-56`), including a `bun life` read from
a worktree, so it may already have happened; "stop for reconciliation" cannot be honoured. Instead:

1. Back up `watch/voice.sqlite` (SQLite backup API) before anything opens it writable.
2. Preflight with the read-only `readStore` (`voice-store.ts:121`): count existing `chapters` and `jobs` rows before the first writable open, check which voice-server SQL migrations are already applied, and accept a store already at version 3.
3. The backup is the preservation of any `chapters`/`jobs` rows.
4. Order inside the barrier: hold the voice server start until the owner OKs `search_clusters` (preflight checks if already applied); mint the voice token (automatic, `host/voice.ts:66`), start the voice server (its own SQL migrations run), then the coordinator runs the voice-feed replay step (`voice-server-feed.ts`) while `watch` remains parked until `feed_state.refolding = 0` (`voice-server-feed.ts:258-265`), then matters.
5. A turn the replay does not return loses its `seen_at` (`refold_turn_seen` is cleared at the end,
   `voice-server-feed.ts:260`). The proof counts seen turns before and after and requires the replay to cover every
   stored turn.

Copy proof uses the voice server's recorded/local feed only, never the stopped production server. No changes to
frozen voice chapter units in memory.

## One conversion in code

Implement one dated coordinator in `apps/server/src/host/final-migration.ts` (not `host/migrate.ts`: the ratchet in
`scripts/migrations.test.ts:7-11` keeps that file retired) with narrowly owned component functions, deleted with the step.
The installed app runs it before starting any watcher, desk, archive copier, connector or lock-free appender.
Use the positive live guard from `core/platform.ts`: `isAppState(LIFE_STATE_DIR) && isAppArchive(archive) && isOwnLife(dir)`; a checkout can target **only an explicitly marked copy**.
The migration is not a CLI task for the owner. A diagnostic dry-run and copy harness call the same implementation;
commands below are proposed interfaces, not features that exist today.

The coordinator holds, for the whole run, every service lock in `SERVICES` (`archive`, `gateway`, `watch`, `desk`,
`chat-sync`: `hold`, `core/lock.ts`; `docs/operations.md:82`), `memory-lock.ts:locked` (no `unlockedFor`), and the
night's own `NIGHT_LOCK`; preflight refuses if any lock is held or if any `com.ericedouard.life*` launchd job is loaded
(the voice server holds no service lock, yet its store is migrated). Every worktree shares the live data, so a narrower
lock is not enough. Startup remains parked throughout local components. No desk store step is needed: matters are carried with their ids unchanged (`matterIdOf` is a pure function of key
and primary source, `records/matter-event.ts:50`), so owner-opened assignments keep their matter. The desk closes an
assignment whose matter is gone by itself (`matterEndOutcomeOf`, `desk/wakes/matter-net.ts`: a missing matter closes
with `MATTER_MISSING_OUTCOME`), so a desk-opened assignment whose matter the recompute does not reproduce closes on
the desk's first tick; one it reproduces (same key and source, same id) stays, as before. (`runStoreSteps` takes no
input, `desk/store/store-step.ts:179-216`, so it could not receive an id map anyway.) The voice server uses its own DB
migration runner; the phone uses its library migrator. Never import voice DB code into Life to bypass REST.
Capture archive files remain at their original paths: only the approved index DDL runs in place, transactionally,
with no table/row migration, move or wipe. Today these statements exist only inline in
`memory/source-query-plans.test.ts:172-328`, and the openers omit them, so a new install never gets them. The
implementing PR adds one exported statement list to the openers' schema (the existing pattern: `reactions_by_at` in
`sources/archive/archived.ts:449`), used by the openers, this step and the test alike; only Gmail's
`DROP INDEX IF EXISTS messages_at` is a one-time step. The additive voice search table needs explicit approval below.

1. **Preflight, no writes:** validate final reader schemas, expected old shapes, space for backup + staging + WAL,
   stopped writer barrier (all locks free and 0 `com.ericedouard.life*` launchd jobs loaded) and data repo without a
   remote. Count proposed changes, the 8 retired `host/migrate.ts` predicates (including all 7 retired settings keys),
   `chapters`/`jobs` rows in `watch/voice.sqlite`, which voice-server SQL migrations are already applied, every matter
   that would flip open → closed on replay (sent to the owner before the run), unexpected kinds and unresolved
   refs. Read raw settings before strict validation. Dry-run prints aggregate before/after counts by file/table,
   retained/dropped/mapped categories, schema versions, SQL operations and estimated model work; no text, ids,
   credentials, calendar edits, model calls, cache deletion or marker creation. Refuse unknown/ambiguous shapes.
2. **Backup:** retain a dated complete file manifest, hashes, JSONL copies, SQLite `.backup` snapshots, settings and
   relevant state outside mutable targets. Commit memory before conversion in its local-only data repo. Store
   recovery state privately outside GitHub. Never move/wipe archive files or rewrite `truth/` or `imports/`.
3. **Stage deterministic maps:** apply historical shape conversions conditionally, settings removals and secret
   addition, with `writeWhole`/atomic replacements. Preserve each JSONL's count and order except the specifically
   approved correction drops and fresh matter log. Detect malformed records and torn UTF-8 tails by bytes; fail
   without dropping data, preserve original bytes for diagnosis. Unchanged files are not rewritten: no reparsing or
   pretty-printing of unchanged lines. Frozen units, source exports, original attachments and send history stay unchanged.
4. **Component stores:** apply capture index DDL (from the single exported opener statement list) and hold the voice
   server start until the owner OKs `search_clusters` (then let its own migrator run and run the coordinator's voice
   feed replay while `watch` stays parked). The phone is outside the coordinator and migrates on its own next update via
   its existing `LibraryStore` migrator (never blocks the Mac's restart; do not claim phone completion from Mac success).
   Build fresh derived indexes only after authoritative files are published. No background model sweep is launched by the conversion.
5. **Matters:** the 60-day recompute is a resumable step after Life restarts, not inside the barrier: Life starts on an
   empty matter log (a missing deliveries file already reads "delivered now") with carried matters published, so a
   quota stop never leaves Life down. First time one day-chunk, report cost/ETA, then prove three days on a copy before the approved 60-day
   run. Use frozen bounds and clock, raw source deletions applied, `screenChunks`, the selected model, checkpointed
   outputs and deterministic ids. Keep the pre-rebuild log untouched; stage the fresh log beside it. Carry still-open
   owner/agent matters with ids unchanged, verify all references and assignments, preserve
   settled `move-ended` rows, drop only approved controls. No closes based solely on Life's summaries. Stop on
   unmapped owner work, collisions, quota ceiling or failed behaviour checks. Never mark a failed chunk complete.
6. **Publish and baseline:** after validation, set aside old matter log exactly once; if destination exists with no
   matching migration journal, refuse. On an interrupted run, verify the journal's hashes and resume, never rename
   over it. Publish staged files atomically; baseline delivery marks
   for **all** open matters including carried ones at the frozen cutover time, and rebuild affected indexes/cursors.
   Until all phases validate, ordinary helpers remain parked. Commit converted memory locally after validation.
7. **Calendar:** the adapter still exists (`googleCalendar(...).retag`, `retagArgsOf`, `host/google-calendar.ts:59,137`);
   only the selection step is gone. The PR re-adds it from `fd16cd81f^:apps/server/src/host/migrate.ts:410-443`
   (`migrateDecisionEventTags`) and deletes it with the step; no new call, so `SECURITY.md` is unchanged. A separate
   external checkpoint within this one conversion, under appointments sync's lock, only
   after explicit approval. Query the configured calendar for private `lifeOutput=card`, paginate fully over the
   old migrator's 2000–2100 interval and document its bounds; retag only matches, preserve event IDs/content/times/
   guests/reminders. Refuse missing or conflicting `lifeCard`/`lifeDecision`, never invent an id (deliberate: the old step wrote an empty
   `lifeDecision` when `lifeCard` was missing). Requery after writes;
   failures remain pending and retry on each app start until a requery is clean (never blocks the Mac's restart). The 9 Dec keyring timeout is **not proof of completion**. Copy proof uses a fake calendar
   adapter, never Google. Local success lifts the local startup barrier on local proof; external calendar completion is
   tracked separately until clean. No event create/delete/send occurs.
8. **Finish:** validate all readers, commit the completion receipt with input/output hashes and aggregate counts
   privately, resume only once the barrier passes. Second run is a no-op, including tokens, matters, assignments
   and calendar tags. Remove the temporary recompute runner and one-time migration code only after proven app-run
   completion; retained backups and original log remain. No compatibility readers are introduced meanwhile.

There is no cross-file/cross-app transaction: a durable phase journal plus parked readers is the atomicity boundary.
Each SQLite phase uses one transaction; each JSONL publication uses `writeWhole`. Journal checkpoints follow durable
writes; after a crash inspect target hashes to distinguish applied-but-uncheckpointed writes. The journal and
backups are local state, not new facts in memory. Preflight never treats a marker alone as proof.

## Proof on a copy, after separate authorization

**Do not execute these instructions in this plan task.** No path under the owner's directories has been opened.
The implementer supplies reviewed absolute source paths and a private destination; never discover them by a broad
home-directory scan. Keep Life and all writers stopped for a consistent multi-store snapshot.

1. Allocate private directories for `backup`, `trial/data`, `trial/state`, `trial/machine` and `trial/voice` (mode 700;
   no `trial/phone` — prove the phone change with `LibraryCacheTests` on a fixture).
   Record source→destination manifest and permissions locally. Copy ordinary files with `cp -p`: all relevant
   `memory/` JSONL and folders, `truth/`, imports required by readers, state settings/cursors/marks and secret files.
   Copy the data repo's local history if needed for its commit invariant, preserving **no remote**. Never add a remote.
2. For **each SQLite** in the manifest (capture archive DBs into `trial/machine/archive`, memory SQLite, state voice/desk/index DBs and authorized
   voice snapshot), use the SQLite backup API, not `cp` of DB/WAL/SHM. Exact per-file pattern:

   ```sh
   # Variables are reviewed manifest entries, not default owner paths. Paths must contain no SQL quote/newline.
   sqlite3 "$source_db" ".backup '$backup_db'"
   sqlite3 "$backup_db" 'PRAGMA integrity_check; PRAGMA foreign_key_check;'
   sqlite3 "$backup_db" ".backup '$trial_db'"
   cp -p "$source_jsonl" "$backup_jsonl"
   cp -p "$backup_jsonl" "$trial_jsonl"
   ```

   Create parents first. Inventory every database by format, including SQLite files without a `.sqlite` suffix;
   exclude their sidecars from ordinary-file copying. Preserve secret files privately, never log values.
3. Before importing Life modules, set **all three** env vars: `LIFE_OWNER_DATA_DIR="$trial/data"`,
   `LIFE_STATE_DIR="$trial/state"`, and `LIFE_MACHINE_DIR="$trial/machine"` (the real app run sets **none** of them:
   `core/platform.ts` throws if `LIFE_MACHINE_DIR` is set on his own Life); configure the voice server test adapter to
   its trial store.
   Canonicalize every resolved path and reject any production path, symlink escape or live machine-store fallback.
   All Google, send, push, scheduler and dispatch adapters are fake/offline; no production network credentials are
   used. Reads that normally reach local Mac databases use supplied copy adapters or fail closed.
4. The proposed `scripts/final-archive-migration-proof.ts` harness invokes the same coordinator:

   ```sh
   LIFE_OWNER_DATA_DIR="$trial/data" LIFE_STATE_DIR="$trial/state" LIFE_MACHINE_DIR="$trial/machine" \
     bun scripts/final-archive-migration-proof.ts --dry-run
   LIFE_OWNER_DATA_DIR="$trial/data" LIFE_STATE_DIR="$trial/state" LIFE_MACHINE_DIR="$trial/machine" \
     bun scripts/final-archive-migration-proof.ts --apply
   ```

   These are implementation requirements, **not currently runnable commands**. Start synthetic/offline; authorize
   and budget a one-day then three-day real-copy trial before a 60-day model run. Keep results as they land; estimate
   concurrency from provider limits and machine load, without running concurrent DB writers. A dry-run proves no
   source/target hash changes, including SQLite files, caches and settings.
5. Compare before/after counts for **every table** in every mapped SQLite; archive source rows and voice old naming
   rows remain equal, and integrity/FK checks are clean. Compare content digests keyed by stable primary keys for
   untouched tables/columns, not counts alone. Compare all JSONL counts/order and immutable bytes; corrections'
   count delta equals the exact approved drop list; new matter counts reconcile to recomputed + carried − proven
   duplicates. Old matter-log hash equals pre-rebuild hash. `move-ended`, deleted corrections, ledger order/line
   positions, marks, `seen_at`, attachment hashes, phone cursor/outbox and all send outcomes retain their meaning.
6. Open with actual final readers: strict settings, unified memory index v2, current caught-up voice store,
   matter index/current event parser, desk schema/store-step and phone `LibraryStore`. Verify expected index DDL and
   window query plans (`source-query-plans.test.ts`). Verify no full-feed phone download, no missing owner assignment,
   no spontaneous dispatch/send, and zero initial notification burst. A marked-but-not-caught-up voice store fails.
7. With the same copy env and offline adapters, exercise documented CLI reads using synthetic/copy-selected refs:
   `bun life memory day <fixture-day>`, `observation <fixture-obs-id>`, `fetch <fixture-unit-id>`, `decisions`,
   and bounded `search <fixture-word> --from <fixture-day> --to <fixture-day>`. Assert expected content/refs and
   deletions, not merely exit codes; do not run `episodes`, `extract`, `--force` or any model backfill for these reads.
8. Voice: seen-turn count before = after, and the replay covers every stored turn. Add-ons: zero model calls on the
   first histories pass after the corrections conversion.
9. Apply again and compare hashes/counts: zero second-run changes and zero second-run model calls. Inject crashes
   before/after every publish and journal write, rerun and prove same output; test lock contention, pre-existing
   pre-rebuild destination, unexpected schema, nonempty legacy voice tables, disk full, corrupt/truncated JSONL,
   unresolved carried matter and calendar partial failure. Read original copies again to prove they were untouched.

Required synthetic regression cases in the implementation, one per risk: `final-migration-dry-run-no-writes`,
`final-migration-idempotent-resume`, `final-migration-preserves-archive-rows`, `final-migration-preserves-voice-seen`,
`final-migration-carries-owner-and-agent-matters`, `final-migration-refuses-live-checkout`, and
`final-migration-replays-retired-release-steps` (asserting the 8 retired `host/migrate.ts` counts including all 7 retired
settings keys). Prove the phone `LibraryStore` migration with `LibraryCacheTests` on a fixture.
Keep existing matter cases from #2978, especially reopen/deletion/held-ending, incoming-only watches, raw proof and
7-day quiet behaviour. Do not remove cases beyond the five already approved there. Report the existing producer
cases and bounded replay results, not a claimed new full-history proof.

## Owner's OK list

This draft is **not permission to run**. Present these together with measured copy counts and cost before the app
is allowed to execute; the owner answers in conversation, never a review queue:

- Back up the stores and convert the listed settings, old record names and draft attachments without changing their content.
- Add the listed archive indexes in place and the voice search table/column; keep old naming runs.
- Choice: keep the unused voice tables (`quick_transcriptions`, `subscription_usage`, two columns) whole, or drop them.
- Preserve voice marks and seen history while refolding its feed; remove only the listed disposable indexes and caches.
- Preserve the old matters log and carry every still-open matter from the owner and his agents; restart Life on that
  log, then recompute 60 days as a resumable step after restart (measured ETA and quota from the one-day trial shown
  here first). Until it finishes, matters show only the carried ones.
- Remove only old matter Later/override corrections, keep settled thread rows, let the desk close desk-created assignments whose matter is gone and keep owner-created work on its carried matter; show the exact counts first.
- Baseline open matters as already delivered, add the voice token, and let the phone drop its unused search structures without re-downloading its library.
- Retag only the matching Life calendar events; this part remains pending until Google confirms the result.

## Risks and rollback

Backups are retained until the owner approves their disposal, never automatically pruned by this conversion.
The capture archive's original files are never moved or wiped; raw rows are never rewritten. For index failure,
roll back the SQLite transaction or reverse only the new index DDL after comparing the retained snapshot; do not
replace a live archive file. Voice additive DDL preserves existing rows; any restore is through its owning component
while stopped, under separate recovery approval. Frozen chapter units, `truth/` and imports remain untouched.

If validation fails, keep all helpers parked and resume from the journal or restore **mutable non-archive** targets
from the dated backup while stopped, keeping the failed outputs for diagnosis. Restore data and state together,
including log, delivery marks, desk bindings, voice marks/cursor and local data commits; never restore only an index
and assume authoritative data rolled back. Keep both software builds and their matching snapshots. A phone that
has completed its own migration is tracked separately, not rolled back by swapping Mac code.

External calendar changes cannot roll back with local files. Keep private per-event prior properties/etag and
outcomes; re-query before any recovery edit, and stop on concurrent user changes. Never delete/recreate events.
No success claim is made from missing logs, an empty local marker, or a process exit code. The quota estimate, final component availability and owner approval must be resolved before execution.

## Debt plan

Track: strict (migration).
Inventory: `docs/plans/2026-12-10-rebuild-data-changes/` on main at `cd2f2e7ec`; `git show` each whole file, `git grep` branch readers,
`rg` migration/schema/calendar paths; both 9 December matter documents and final #2978 plan read.
Shape: one app-owned conversion with component-owned SQLite steps, one startup barrier and no compatibility readers.
State: proposed local phase journal, approval digest and preserved backups; no new memory facts.
Deletes: implementation removes only listed rebuildable caches, obsolete schema structures, approved old matter controls,
and temporary migration/recompute code after proven completion; this PR deletes no data or code.
Behavior: preserve source meaning, owner work, settled rows, deletion semantics, send outcomes and existing product cases;
only the already agreed matters recompute and specified delivery baseline alter derived readings/state.
Net lines: this PR adds this plan only; implementation line budget follows its concrete inventory and plan review.
Regression case: none: documentation-only plan; required implementation regression cases are listed above.
