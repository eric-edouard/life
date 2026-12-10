# One final archive migration

10 December 2026. **Plan only: no owner data inspected, copied or changed; no migration or model run performed.**

This is the one rebuild release's data conversion, not a new interpretation of the owner's life. Existing records,
identities, evidence, deletions, answers and send outcomes retain their meaning. The already agreed matters recompute
is the only model work; its results must meet the existing behaviour cases, not redefine admission or closure.
No compatibility reader, alias, old prompt fallback or migration-on-read remains after conversion.

## Sources and boundary

The inventory is the union of `docs/plans/2026-12-10-rebuild-data-changes.md` at these exact refs, including shared
lines once, not merely the changes relative to a branch's merge base:

| Source | Commit |
|---|---|
| `origin/main` (M) | `c917eae65335d0178c1f773c57b8f95985c9368e` |
| `origin/t3/batch-h9-foundations-relay-tooling` (H9) | `cd2a22d6cce0589a5d0b05962b91e65786e2a5ce` |
| `origin/t3/incremental-ledger-reader` (I) | `b5910dd20453772adb9c7e6a31328cc3f8233bfb` |
| `origin/h1/relay-signup-proof` (H1) | `06509d3cfbaacf2848f289021cd33a20d88a9bbc` |
| `origin/t3/batch-h8-kit-phone-mac` (H8) | `b4797783c8b443b7aca0d44f29aab7b06e14571f` |

Also read: `docs/plans/2026-12-09-matters-full-migration/{plan,why-it-stopped-short}.md` on M, and the final
`docs/plans/2026-12-10-matters-delete-first.md` at `bf2cd1a96fc50c4a411ebbdbc11c03fdcb88e47b` (PR #2978).
The 10 December delete-first rulings supersede the older plan's pin migration, notified no-op reader, and old-model
compatibility. Counts below are quoted from those documents, **not newly verified owner counts**. Approval uses
fresh aggregate counts from the later copy proof. Implementation must reconcile the final merged schema with this
inventory before release; the voice-store discrepancy below is already identified.

Paths beginning `derived/` in the change list mean `LIFE_STATE_DIR/`, not necessarily the checkout's derived folder.
Memory and capture archives are under `LIFE_OWNER_DATA_DIR`; phone and voice-server stores belong to those apps.
Life never opens the voice server's database as a second API: its own migration component owns that database.
The final release coordinates those components as one conversion, not independent live cutovers.

## Inventory

**Map** means preserve authoritative records and map their shape; **rebuild** means derived data only; **keep** means
no conversion. Code paths below are under `apps/server/src/` unless prefixed otherwise. Source labels name the
branch supplying the new reader, even where that branch's change-list repeats a shared line.

| Source / line | Store or file | Old → new; exact mapping | Treatment | New-shape reader / owner |
|---|---|---|---|---|
| M, retired release steps | `host/migrate.ts` (code) | Seven startup steps and `runReleaseMigrations` removed → one bounded final conversion; do not revive recurring startup rewrites | No stored rows | App startup barrier proposed below; historical functions at `fd16cd81f^:apps/server/src/host/migrate.ts` define mappings |
| M, historical settings | State `settings.json` | Delete only retired top-level `agents`, `notifications`, `aura`; preserve all other values | Map; already reported run, detect rather than assume | M `core/settings.ts`, `core/setting-definitions.ts` |
| H9, settings | State `settings.json` | Delete nested `desk.handOut`, `desk.asksAnsweredBy`, `personal.relationshipReads`, `voice.backups`; missing keys are no-ops | Map | H9 `core/settings.ts` strict schema |
| M, historical corrections | `memory/corrections.jsonl` | `not-worth-naming` → `decision-dismissed` with `name:<key>`; `check-dismissed` → `decision-dismissed`; in deleted corrections' `shown` and `keptMatterVersions[].key`, `attention:` → `matter:`; preserve ids, words, time, order and unrelated fields | Map; already reported run | M `memory/deletions.ts`, `memory/decisions/decisions.ts` |
| M, historical decision names | `memory/ledger.jsonl`, `memory/complaints.jsonl` | Complaint `card` field → `decision`; complaint kind `decision` → `agent question` where the retired transforms specify; never rename arbitrary string contents or unrelated ledger kinds | Map; preserve line counts/offset ordering | M `memory/complaint-record.ts`, `host/complaints.ts`; I `memory/memory-store.ts` ledger projection |
| M, historical machine marks (inside retired steps) | State `watch/{seen-cards,seen-decisions,attention-seen,matter-seen}.json` | Copy old-name marks to new-name target only if absent; never overwrite a newer target or delete original backup; reconcile any conflicting values before conversion | Must-map notification state if old files exist | M watcher notification readers; historical `moveSeenDecisions` and `migrateMatterNames` define precedence |
| M, historical draft files | `memory/decisions.jsonl` | Asked/revised draft's `file` object → `files: [file]`; preserve existing array; refuse conflicting dual fields rather than discard one; attachment bytes, paths and hashes unchanged | Map; already reported run | M `memory/decisions/agent-questions.ts`, `memory/draft-send.ts` |
| M, historical cited senders | Old `memory/matter-log.jsonl` | Backfill cited-message senders from the cited raw record only when absent; never guess from summary text; preserve old log bytes in pre-rebuild file, normalize its staged input for clean carry instead | Map only in staging/carry; already reported run | M `records/matter-event.ts`, `memory/matters/matter-reread.ts` |
| M, pending calendar tags | Configured Life Google calendar | Private `lifeOutput=card` → `lifeOutput=decision`, `lifeDecision` gets old `lifeCard`; empty `lifeCard` because gog cannot remove the property; every other event field unchanged | Must-map external metadata; never proven run | M `host/decision-event-calendar.ts` |
| M, quick suggestions | State `quick-suggestions/*.json` | Old cache key → `messaging-quick-suggestions.v2`; delete this cache only, regenerate on next open | Rebuild; no send or push | M `host/quick-suggestions.ts` |
| M, derived voice | State `watch/voice.sqlite` and its `cursor.json` | Listed v1 removes `conversations.title`, empty `chapters`/`jobs`, adds `conversations.closed` and job `state, source_id, first_page, last_page, capture_start, capture_end`; retain marks and `turns.seen_at` | Mixed: must-map marks/seen state; feed rows rebuildable, see discrepancy below | M `sources/voice-server/{voice-store,voice-server-feed,voice-server-speech}.ts` |
| M, voice queue/search indexes | Voice server SQLite | Apply `queue_and_search_indexes`: `transcripts_excerpts_due`, `conversations_live_started`, `events_name_at`, `transcription_jobs_state_created` replacing `transcription_jobs_state`; no row edits | Index rebuild | M `apps/voice/packages/db/src/migrations/20261210033714_queue_and_search_indexes.sql`, schema and server queue/search readers |
| M, voice clusters | Voice server SQLite | Add `search_clusters`, nullable `search_passages.cluster`, and `search_passages_cluster` index from same SQL; old passages retain embeddings, null cluster until ordinary search sweep | Additive derived schema; no model training during conversion | M `apps/voice/packages/db/src/schema/conversations-and-runs.ts`, server search |
| M, unused voice data | Voice server SQLite | `quick_transcriptions` (reported 22), `subscription_usage` (2), `transcripts.scribe_words_at` (343 set), `speaker_assignments.rechecked` (154 set) → **keep whole** | Keep; no DROP, no reader is not permission to erase | M schema/history; no current consumer per change list |
| M, old naming output | Voice `intelligence_runs` before prompt v6 | Keep `speakerKinds` and all reported 581 runs unchanged; no prompt bump or re-hearing | Must preserve | M `apps/voice/apps/server/src/naming/naming-queue.ts`, `heardOf` |
| M, H5 WhatsApp index | `archive/whatsapp.sqlite` | `CREATE INDEX IF NOT EXISTS messages_by_at ON messages(at)` | Index only; same file and rows | M `sources/whatsapp-window.ts` |
| M, H5 bridged index | `archive/{line,instagram,messenger,telegram,linkedin,github}.sqlite` if present | Same `messages_by_at` statement for every listed bridged store, including retired GitHub; never create an absent archive | Index only | M `sources/archived.ts` `LATEST_VERSIONS`, ended bridged-call reader |
| M, H5 Gmail index | `archive/gmail.sqlite` | `DROP INDEX IF EXISTS messages_at`; create `messages_by_at ON messages(at)` if absent; no duplicate time index | Index only | M Gmail window readers via `sources/archived.ts` |
| M, H5 Notes at | `archive/notes.sqlite` | `CREATE INDEX IF NOT EXISTS versions_by_at ON versions(at)` | Index only | M Apple Notes reader |
| M, H5 Notes seenAt | `archive/notes.sqlite` | `CREATE INDEX IF NOT EXISTS versions_by_seenAt ON versions(seenAt)` | Index only | M Apple Notes deletion/restore reader |
| M, H5 phone index | `archive/phone.sqlite` | `CREATE INDEX IF NOT EXISTS calls_by_at ON calls(at)` | Index only | M phone and ended-call readers |
| M, H5 screen index | `archive/screen.sqlite` | `CREATE INDEX IF NOT EXISTS events_by_at ON events(at)` | Index only | M screen window reader |
| I, unified index | State `memory/index.sqlite` | Version 2: add `file_cursors`, `state_stamps`, `episode_lines`, `episode_units`, `episode_people_raw`, `observation_lines`, `obs_subjects_raw`, `extracted_lines`, `supersession_lines`, `unit_lines`, `unit_people_raw`, `unit_quotes`, `ledger_lines`, `decision_lines`, `decision_cards`, `decision_refs`; retain projected search tables; remove `rebuilt` | Rebuild whole disposable index on version mismatch/corruption; never delete source JSONL | I `memory/{memory-store,chat-search-index}.ts` |
| I, old quote index | State `memory/unit-quotes.sqlite*` | Unit quotes now in unified `unit_quotes`; remove exactly old DB and its WAL/SHM sidecars with connections closed | Rebuild | I `memory/memory-store.ts` |
| I, add-on cursors | State `memory/addon-cursors.json` | New schemaVersion 1: messaging cursors, mail stamps, reply/correction FileCursors, pending-month backlog and opaque person-month digests; no writing text | Rebuild from sources; preserve summaries; no automatic paid replay on missing cursor | I `personal/{addon-cursors,histories}.ts` |
| H1, voice authentication | State `voice-quiet/secrets.json` | Add random `lifeToken` only if absent, retain existing secrets; host passes hash as `LIFE_TOKEN_HASH`; Life stops authenticating with `deviceToken` | Map/add secret atomically; never print or regenerate on retry | H1 `host/voice.ts:mintVoiceSecrets`, `sources/voice-server/voice-server-call.ts` |
| H8, phone library | Phone `library.sqlite` | Drop `feed_text` virtual search table and `feed_rows_conversation` index using existing library migration; retain feed rows, cursor, outbox and download state | Drop only unused derived search structures | H8 `apps/voice/apps/ios/Kit/Sources/Library/LibraryStore.swift`; `LibraryCacheTests.swift` |
| M, matters set-aside | `memory/matter-log.jsonl` | Preserve whole old log as `memory/matter-log.pre-rebuild.jsonl`; refuse pre-existing destination on first run; clean new log from last 60 days' raw sources via `screenChunks` | Preserve original; recompute agreed derived readings | M `memory/matters/{matter-catch,matter-observer,matter-events}.ts`; temporary recompute runner proposed |
| M, matters delivery | State `memory/matter-deliveries.json` | `notified` log events → explicit delivered-at-baseline mark for every recomputed/carried open matter; missing file also reads delivered now | Rebuild baseline, not migrate notification events | M `memory/matters/matter-delivery.ts`, gate readers |
| M, retired matter events | New `memory/matter-log.jsonl` | No `notified`, `legacy`, `pin` or `legacy` closure proof; retain those bytes only in pre-rebuild input | Fresh event format, no compatibility parser | M `records/matter-event.ts`, `memory/matters/matter-events.ts` after final removal |
| M, new matter fields | New `memory/matter-log.jsonl` | Fresh `closed.why: quiet`, `closing.ask`, `closing.nextLook`, extraction-produced `step_ended`; use current writers and raw evidence, not guessed backfills | Recompute under unchanged 7-day quiet and held-ending rules | M `memory/{extract,matters/matter-events,matters/matter-sweep}.ts` |
| M, non-observer matters | Pre-rebuild → new log | Carry every still-open `origin: ask` (reported 10) and `origin: agent` (43); deterministic `matterIdOf`, preserve owner/agent words and evidence, no retired event kinds; closed remain retired | Must-map, not replace with model guesses; deduplicate against recompute by explicit old→new id map | M `records/matter-event.ts`, index and `desk/door/open-matter.ts` |
| M, old matter controls | `memory/corrections.jsonl` | Keep historical `move-ended` and all unrelated corrections, especially deletions/instructions; drop only pre-rebuild matter `deferred` Laters and `matter-*` overrides, never non-matter Later cards | Explicit approved exception to line-count preservation; report counts by kind and exact predicate | M `memory/matters/{move-ended,held-matters}.ts`, decision Later readers |
| M, desk assignments | State `desk/desk.sqlite` | Reported 6 open matter assignments: close 4 desk-opened; rebind or recreate 2 owner-opened to carried matters, preserving owner words/history and one live assignment | Must-map via desk store step; not raw SQL from migration script | M `desk/store/store-step.ts`, `desk-store/agent-reads.ts`, `desk/wakes/matter-net.ts` |
| M, matter wire/index | State `memory/matter-index.sqlite`, wire | `probably_done` → `closing`, `sourceRef` → `ref`, `ownerHoldsSince` → `control` + `heldSince`, add `reopenedAt`; current `INDEX_VERSION` | Rebuild index from clean log; wire has no historical file to rewrite | M `memory/matters/matter-index*.ts`, `host/matter-talk-read.ts`, iOS `Models/Matter.swift` |

### Known schema discrepancy to resolve in implementation

The shared change-list's derived voice entry says version 1 and refusal of unversioned stores. At M,
`sources/voice-server/voice-store.ts` actually uses **STORE_VERSION = 3**, preserves `marks` and stages `seen_at` in
`refold_turn_seen`, resets the cursor, refolds feed tables, and blocks memory reads with `requireCaughtUp` while
`feed_state.refolding` is true. **Do not stamp 1 into a version-3 store or pretend the list describes the final DDL.**
Use the final merged opener's schema and refold protocol, preserving all marks/seen state, then prove full feed
catch-up and row identity before resuming readers. Preserve any nonempty supposedly unwritten `chapters`/`jobs`
in backup and stop for reconciliation rather than silently discard them. Copy proof must use the voice server's
recorded/local feed only, never the stopped production server. No changes to frozen voice chapter units in memory.

## One conversion in code

Implement one dated coordinator in `apps/server/src/host/migrate.ts` with narrowly owned component functions.
The installed app runs it before starting any watcher, desk, archive copier, connector or lock-free appender.
Use positive live guard `!isCheckout && isOwnLife(dir)`; a checkout can target **only an explicitly marked copy**.
The migration is not a CLI task for the owner. A diagnostic dry-run and copy harness call the same implementation;
commands below are proposed interfaces, not features that exist today.

The coordinator holds `memory-lock.ts:locked` for memory conversion and publication (no `unlockedFor`), and startup
remains parked throughout all components. The desk changes only through a dated `STORE_STEPS` step, behind its
SQLite backup and transaction; the desk does not acquire memory's lock itself. The voice server uses its own DB
migration runner; the phone uses its library migrator. Never import voice DB code into Life to bypass REST.
Capture archive files remain at their original paths: only the approved index DDL runs in place, transactionally,
with no table/row migration, move or wipe. The additive voice search table needs explicit approval below.

1. **Preflight, no writes:** validate final reader schemas, expected old shapes, space for backup + staging + WAL,
   stopped writer barrier and data repo without a remote. Count proposed changes, unexpected kinds and unresolved
   refs. Read raw settings before strict validation. Dry-run prints aggregate before/after counts by file/table,
   retained/dropped/mapped categories, schema versions, SQL operations and estimated model work; no text, ids,
   credentials, calendar edits, model calls, cache deletion or marker creation. Refuse unknown/ambiguous shapes.
2. **Backup:** retain a dated complete file manifest, hashes, JSONL copies, SQLite `.backup` snapshots, settings and
   relevant state outside mutable targets. Commit memory before conversion in its local-only data repo. Store
   recovery state privately outside GitHub. Never move/wipe archive files or rewrite `truth/` or `imports/`.
3. **Stage deterministic maps:** apply historical shape conversions conditionally, settings removals and secret
   addition, with `writeWhole`/atomic replacements. Preserve each JSONL's count and order except the specifically
   approved correction drops and fresh matter log. Detect malformed records and torn UTF-8 tails by bytes; fail
   without dropping data, preserve original bytes for diagnosis. No migration means reparsing and pretty-printing
   every unchanged line. Frozen units, source exports, original attachments and send history stay unchanged.
4. **Component stores:** apply capture index DDL and voice additive migration through their owners; perform voice
   projection catch-up. Apply the phone migration on its own local store when that app starts, as a recorded
   component of this release; do not claim phone completion from Mac success. Build fresh derived indexes only
   after authoritative files are published. No background model sweep is launched by the conversion.
5. **Matters:** first time one day-chunk, report cost/ETA, then prove three days on a copy before the approved 60-day
   run. Use frozen bounds and clock, raw source deletions applied, `screenChunks`, the selected model, checkpointed
   outputs and deterministic ids. Keep the pre-rebuild log untouched; stage the fresh log beside it. Carry still-open
   owner/agent matters through a deterministic old→new id manifest, verify all references and assignments, preserve
   settled `move-ended` rows, drop only approved controls. No closes based solely on Life's summaries. Stop on
   unmapped owner work, collisions, quota ceiling or failed behaviour checks. Never mark a failed chunk complete.
6. **Publish and baseline:** after validation, set aside old matter log exactly once; if destination exists with no
   matching migration journal, refuse. On an interrupted run, verify the journal's hashes and resume, never rename
   over it. Publish staged files atomically; run the desk step against the validated id map; baseline delivery marks
   for **all** open matters including carried ones at the frozen cutover time, and rebuild affected indexes/cursors.
   Until all phases validate, ordinary helpers remain parked. Commit converted memory locally after validation.
7. **Calendar:** separate external checkpoint within this one conversion, under appointments sync's lock, only
   after explicit approval. Query the configured calendar for private `lifeOutput=card`, paginate fully over the
   old migrator's 2000–2100 interval and document its bounds; retag only matches, preserve event IDs/content/times/
   guests/reminders. Refuse missing or conflicting `lifeCard`/`lifeDecision`, never invent an id. Requery after writes;
   failures remain pending. The 9 Dec keyring timeout is **not proof of completion**. Copy proof uses a fake calendar
   adapter, never Google. Local success and external completion have separate status; no final done marker until
   both and required component proofs pass. No event create/delete/send occurs.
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

1. Allocate private directories for `backup`, `trial/data`, `trial/state`, `trial/voice` and `trial/phone` (mode 700).
   Record source→destination manifest and permissions locally. Copy ordinary files with `cp -p`: all relevant
   `memory/` JSONL and folders, `truth/`, imports required by readers, state settings/cursors/marks and secret files.
   Copy the data repo's local history if needed for its commit invariant, preserving **no remote**. Never add a remote.
2. For **each SQLite** in the manifest (capture archive DBs, memory SQLite, state voice/desk/index DBs and authorized
   voice/phone snapshots), use the SQLite backup API, not `cp` of DB/WAL/SHM. Exact per-file pattern:

   ```sh
   # Variables are reviewed manifest entries, not default owner paths. Paths must contain no SQL quote/newline.
   sqlite3 "$source_db" ".backup '$backup_db'"
   sqlite3 "$backup_db" 'PRAGMA integrity_check; PRAGMA foreign_key_check;'
   sqlite3 "$backup_db" ".backup '$trial_db'"
   cp -p "$source_jsonl" "$backup_jsonl"
   cp -p "$backup_jsonl" "$trial_jsonl"
   ```

   Create parents first. Inventory every database by format, including SQLite files without a `.sqlite` suffix;
   exclude their sidecars from ordinary-file copying. Phone snapshot must be acquired via its app/device-authorized
   backup path; no assumption that its library lives on the Mac. Preserve secret files privately, never log values.
3. Before importing Life modules, set **both** `LIFE_OWNER_DATA_DIR="$trial/data"` and
   `LIFE_STATE_DIR="$trial/state"`; configure the voice server and phone test adapters to their trial stores.
   Canonicalize every resolved path and reject any production path, symlink escape or live machine-store fallback.
   All Google, send, push, scheduler and dispatch adapters are fake/offline; no production network credentials are
   used. Reads that normally reach local Mac databases use supplied copy adapters or fail closed.
4. The proposed `scripts/final-archive-migration-proof.ts` harness invokes the same coordinator:

   ```sh
   LIFE_OWNER_DATA_DIR="$trial/data" LIFE_STATE_DIR="$trial/state" \
     bun scripts/final-archive-migration-proof.ts --dry-run
   LIFE_OWNER_DATA_DIR="$trial/data" LIFE_STATE_DIR="$trial/state" \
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
8. Apply again and compare hashes/counts: zero second-run changes and zero second-run model calls. Inject crashes
   before/after every publish and journal write, rerun and prove same output; test lock contention, pre-existing
   pre-rebuild destination, unexpected schema, nonempty legacy voice tables, disk full, corrupt/truncated JSONL,
   unresolved carried matter and calendar partial failure. Read original copies again to prove they were untouched.

Required synthetic regression cases in the implementation: `final-migration-dry-run-no-writes`,
`final-migration-idempotent-resume`, `final-migration-preserves-jsonl-positions`,
`final-migration-preserves-archive-rows`, `final-migration-preserves-voice-marks`,
`final-migration-carries-owner-and-agent-matters`, `final-migration-preserves-move-ended`,
`final-migration-rebinds-owner-assignments`, `final-migration-no-startup-pushes`,
`final-migration-calendar-retag-pending`, and `final-migration-refuses-live-checkout`.
Keep existing matter cases from #2978, especially reopen/deletion/held-ending, incoming-only watches, raw proof and
7-day quiet behaviour. Do not remove cases beyond the five already approved there. Report the existing producer
cases and bounded replay results, not a claimed new full-history proof.

## Owner's OK list

This draft is **not permission to run**. Present these together with measured copy counts and cost before the app
is allowed to execute; the owner answers in conversation, never a review queue:

- Back up the stores and convert the listed settings, old record names and draft attachments without changing their content.
- Add the listed archive indexes in place and the voice search table/column; keep unused voice data and old naming runs.
- Preserve voice marks and seen history while refolding its feed; remove only the listed disposable indexes and caches.
- Preserve the old matters log, recompute 60 days within the quoted quota, and carry every still-open matter from the owner and his agents.
- Remove only old matter Later/override corrections, keep settled thread rows, close desk-created assignments and retain/rebind owner-created work; show the exact counts first.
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
No success claim is made from missing logs, an empty local marker, or a process exit code. The voice version/list
mismatch, quota estimate, final component availability and owner approval must be resolved before execution.

## Debt plan

Track: strict (migration).
Inventory: union of five pinned change-list refs above; `git show` each whole file, `git grep` branch readers,
`rg` migration/schema/calendar paths; both 9 December matter documents and final #2978 plan read.
Shape: one app-owned conversion with component-owned SQLite steps, one startup barrier and no compatibility readers.
State: proposed local phase journal, approval digest, preserved backups and old→new matter id map; no new memory facts.
Deletes: implementation removes only listed rebuildable caches, obsolete schema structures, approved old matter controls,
and temporary migration/recompute code after proven completion; this PR deletes no data or code.
Behavior: preserve source meaning, owner work, settled rows, deletion semantics, send outcomes and existing product cases;
only the already agreed matters recompute and specified delivery baseline alter derived readings/state.
Net lines: this PR adds this plan only; implementation line budget follows its concrete inventory and plan review.
Regression case: none: documentation-only plan; required implementation regression cases are listed above.
