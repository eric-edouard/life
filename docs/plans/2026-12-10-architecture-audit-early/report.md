# Life repo: verified architecture audit (origin/main 0c5f2e137, 10 Dec 2026)

This audit covers 41 commits since the 9 Dec night audit (9c68594e7). It drops three findings the skeptic showed do not hold: capture-8, desk-9 and ios-3. Where a skeptic corrected a count or a line, the corrected version is used. Skeptic "missed" items are numbered `<area>-mN`. Matters (memory/matters/) was not one of this pass's areas, so it is covered only where other areas touch it.

## 1. Ratings

| Area | Auditor | Skeptic | Final /10 | Scale | Reuse | Modularity | Gating | Why |
|---|---|---|---|---|---|---|---|---|
| Capture (sources/, apify, web-search, payments, todo-list) | 6 | 6 | **6** | 4 | 6 | 6 | 6 | The contract and registry are strong and gated. But source reads scan whole archive tables, the night reads every year through them, and the phone and notes copies re-read whole stores every 5 s. |
| Voice capture (voice server, mac-quiet, identity, Life's voice contract) | 6 | 6 | **6** | 4 | 6 | 6 | 6 | The REST boundary is clean and pinned. But search, the daily backup and the naming queue all grow with history. Life calls with the phone's all-powerful token, and src/ is flat with no zones. |
| Memory pipeline (memory/ minus matters/) | 4 | 5 | **5** | 4 | 5 | 4 | 5 | The invariants hold: one deletion door, append-only ledgers, gated model calls. But it is 139 flat files in one zone with cyclic sub-folders. The decision fold re-runs over all history every 5 s while the lock is held, and any write rebuilds the whole search index. |
| Desk (desk/, desk-store/) | 6 | 6 | **6** | 4 | 6 | 6 | 6 | One runtime core, one pure send guard and an ordered tick, all zone-gated. But the event, session and thread tables are never pruned and are scanned on the tick. Card reads are O(all cards) several times per tick with an N+1. SQL sits in 33 files. |
| Host and foundations (host/, core/, records/, models/, personal/) | 5.5 | 5.5 | **5.5** | 4 | 6 | 5 | 6 | The layers between folders are gated. But host/ is a flat 95-file sink (it was 81), the action log builds all of history to return 50 rows, readAppended copies whole folds, and three release-migration mechanisms coexist. |
| iPhone and clients (apps/ios, apps/mac) | 6.5 | 6.5 | **6.5** | 8 | 6.5 | 6 | 6.5 | Screens are held at zero literals by the gate, and the wire is fixture-tested. But LifeConnector has grown to 16.5k lines, DesignSystem/ escapes the literal rules, and the phone hard-codes server option ids. |
| Extension points (connector, door, plugin, add-ons, scripts) | 7 | 7 | **7** | 5 | 7 | 6 | 6 | One `tool()` registrar, one definition per shared write, budgets gated. But door policy is keyed on tool-name strings, tool names in prose are unchecked, and add-ons rely on the whole-history night read. |

The cap rule holds everywhere: each final rating is at most 2 above the lowest of its four angles. Every area's scale rating except iPhone's is at or below 5, so scale is now the binding constraint.

## 2. Overall: 6 / 10 (unchanged)

- **Shape.** Layering *between* folders is machine-checked and holds: fallow zones, the cycle test, desk isolation, send-path pins, and the voice→core allow list. Layering *inside* folders is still unordered: memory/ has 139 files, host/ 95, sources/ 84, scripts/ 122, voice src root 67 and LifeConnector root 26. Only desk/ has ordered sub-zones.
- **Top problem: scale.** Every server area has a hot path that is O(all history). These include `readWithPeople(new Date(0))` each night (nightly.ts:404), the decision fold during the lock (decisions.ts:495,558), the whole search-index rebuild on any memory write (index-writer.ts:404), voice search and the daily backup, desk event-table scans, and the action log. None of this is gated.
- **Second: no owner per store.** Desk SQL is spread across 33 files. corrections.jsonl is read two ways, and append-only ledgers go through `rowsOf`. host/ domain files reach into host/http. Memory readers reach into individual source internals.
- **Third: one concept, two paths.** Night steps are wired twice (runNight and command.ts), there are three release-migration mechanisms, three sha256 helpers, two email regexes, and two meanings of `isOn`. "Ask" means a card on the phone, and "check" means a decision in host.
- **Progress since 9 Dec.** Both invariant gaps are closed: migrations no longer run from worktrees, and apps/edge is deleted. The matter index landed (#2908, #2918). The wait write appears to be unified. LifeConnector (+3.6k lines), host/ (+14 files), memory/ (+5) and scripts/ (+14) all grew.

## 2a. Gates to add (deduplicated, ranked by regressions blocked)

Give each gate its own `scripts/*.test.ts` file, so gate batches run in parallel. Only `scripts/retiring.json`, `.fallowrc.json` and `scripts/imports.test.ts` are shared, and batches that touch those are ordered.

| Id | What it checks | Where in `bun run check` | Areas |
|---|---|---|---|
| gate-1 | **Whole-history read ratchet.** A known-callers list that may only shrink, plus `retiring.json` must-be-empty searches, for: `new Date(0)` passed to readWithPeople, a descriptor `read`, `readScreen` or `tables()`; `readUnits()` with no day; `readObservations`, `readEpisodes`, `episodesWhere(() => true)`, `observationsNow` and `agentQuestionsNow` (counted per folder, desk included); `readLedger()` whole; voice `.from(T).all()` with no `.where`. CLI rebuild steps go on a named allowlist. | `scripts/whole-reads.test.ts` (tests step) | capture, memory, desk, host, ext, voice |
| gate-2 | **Query-plan gate.** Opens each store's schema in memory and runs EXPLAIN QUERY PLAN on every statement: every SOURCES descriptor's read, readEnded, callsWith, incoming and readSentTo; desk-store and desk queries naming event, turn, session or thread_entry; voice's search, jobs and conversation_jobs. Fails on `SCAN <big table>` or on a correlated per-row subquery, outside an allowlist. Generalises messaging-query-plans.test.ts. | `scripts/query-plans.test.ts` plus an extended `sources/messaging-query-plans.test.ts` | capture, desk, voice |
| gate-3 | **20x read-path budgets** (counted rows parsed and queries run, never wall time). Covers: openDecisionsNow and read_day over 20x seeded observations and episodes; read_action_log {limit 50} over 200k agent acts; each keptStores() copy run twice on an unchanged fixture; voice rank() at 400k passages; the naming queue; a desk tick with 100k cards. Also checks that consumed desk events past retention leave no rows, and that bounded caches stay bounded. | `apps/server/src/test-data/scale-*.test.ts` plus voice `search.test.ts` | memory, host, capture, desk, voice |
| gate-4 | **Zones and cycles where none exist.** Adds fallow zones for apps/voice (db, routes, logic, speakers, thin-phone), for the host sub-folders, and for host/http as its own zone. Only http/**, cli.ts and gateway.ts may import it, with today's importers allowlisted. Adds one zone per memory sub-folder as memory-4 lands. Adds a test that no apps/server/src file imports `@voice/`. Extends the cycle test to apps/voice, including type-only edges. | `.fallowrc.json` plus `scripts/imports.test.ts` | voice, host, memory |
| gate-5 | **Size, width and function caps.** Top-level files per folder, frozen at today's count and only allowed to go down (host 95, memory 139, sources 84, voice src root 67, scripts 122, LifeConnector root 26). A per-function line limit of about 150 (the old linter `noExcessiveLinesPerFunction`). A line budget per Kit target. A 250-line cap on mac-quiet main.swift. Files exempt from the 800-line total cap must shrink each release. | the old lint config plus `scripts/folder-width.test.ts` | all |
| gate-6 | **Narrow public surfaces.** Outside sources/, only contract.ts, archived.ts, networks.ts, voice-server/* and a shrinking allowlist may be imported. A core/ file with importers in only one layer needs a reason. DesignSystem/ and LifeUI/ may not import ServerAPI, MacLink, Capture or Upload, or name LifeStore, SyncStore or CaptureStore. No runtime names (`pi-terminal`, `"claude"`, `openrouter`) under desk/ outside runtimes/. | `scripts/surfaces.test.ts` | capture, host, iOS, desk |
| gate-7 | **Name and vocabulary scans.** Every backticked tool name in skills, tool says, mcp.ts instructions, prompts/ and the glossary must be registered. No `name === "` under desk/door. No SourceName literal compared with === or passed to `isSourceOn` outside a list. No exported async `*Of` functions. No `rowsOf` on append-only constants. No `check` identifiers for decisions in host/. No `(Thread)?Ask(s|Row|List|FullScreenView)` Swift types. Every option or step id the phone names must appear in a server-written fixture. | `scripts/names.test.ts` plus `scripts/tool-names.test.ts` | ext, capture, memory, host, iOS |
| gate-8 | **SQL and writer location.** Extends the DESK_SQL scan to desk/** outside store/ and the named owner writers (e.g. assignment-writes.ts), with a shrinking allowlist. Pins one reader for each ledger file. | `scripts/imports.test.ts` | desk, ext, memory |
| gate-9 | **Migration and legacy countdown.** Every runReleaseMigrations step goes through onMemoryOnce. Each step and each legacy path has a dated `retiring.json` entry: legacyWallStart, legacyArrivalIdOf, voice-store ADDED_COLUMNS, migrateDecisionEventTags, OldJob, chapterLatency, `jobId`, and the SPENT compat join. | `scripts/migrations.test.ts` plus `retiring.json` | host, memory, voice, iOS, desk |
| gate-10 | **Swift design-system scan, extended.** Runs the full RULES over DesignSystem/ and LifeUI/ (exempting only Palette, Metrics, Typography and Motion) with caps that only go down. Adds Widgets/, Watch/, NotificationService/ and apps/mac/Sources at today's counts. Adds a `Task.sleep(for: .milliseconds(<n>))` rule and a raw `cornerRadius: Metrics.Radius.block)` rule outside Pieces.swift. | `scripts/design-system.test.ts` | iOS |
| gate-11 | **Duplicates.** fallow's duplication detector at a low threshold over sources/**, memory/** and voice src. One sha256 helper across the voice boundary: a test that host and voice hash a token identically. | `.fallowrc.json` plus `scripts/one-helper.test.ts` | capture, voice, memory |
| gate-12 | **Plugin release and add-on wiring.** Fails when the hash of apps/claude-plugin/{hooks,skills,.mcp.json} changes but plugin.json's version does not. Every AddOn key must appear in one add-on step list. | `scripts/plugin-release.test.ts` | ext |

## 2b. Scale at 20 years (first thing to break per area, ranked across the repo)

1. **Memory.** The decision fold during the lock (memory-m1). decisionsAndKeyNow drops its cache every 5 s while any run holds the lock (decisions.ts:495,558-575). During a night run that is longer at 20x, every phone poll, connector read and watcher icon pass re-runs observationStatusOf over every observation and episodesNow over every episode. Close behind: any memory/ write triggers a full search-index drop and rebuild under the lock (index-writer.ts:205,334,404).
2. **Capture, host and ext (one root cause).** `readWithPeople(new Date(0))` each night (nightly.ts:404, closeness.ts:419-436). Every chat and mail event ever is loaded into one array, then feeds exchange counts, mentions, communicationStyles (:685), personas (personas.ts:480,506) and histories. Night time and RAM grow linearly until the night overruns and holds the lock into the day. readScreen(new Date(0)) at nightly.ts:209 adds to it.
3. **Voice.** The daily backup (voice-m1): VACUUM INTO, the whole file read into memory on the event loop, then a whole upload (backup.ts:62-98). At 20x that is about 1.2 GB of embeddings every day, whether or not anyone searches. Then search scans every embedding synchronously (search.ts:268-279) and stalls ingest and ACKs.
4. **Desk.** The `event` table is never pruned and is scanned on every 30 s poll and every answer (arrival-route.ts:323, desk-writes.ts:200, agent-reads.ts:153, thread-reads.ts:63). Cards are rebuilt 5+ times per tick, with one SQL query per card (decision-asks.ts:31-46, hand-out-tick.ts:144-152). Spend reads group the whole session table (desk-turn-reads.ts:12-13).
5. **Host.** readActionLog builds seven full logs and runs one desk query per agent act ever written, to return 50 rows (action-log.ts:300-318, agent-reads.ts:112-121). readAppended copies the whole fold on every growth and keeps it resident (core/files.ts:347-399). Every app start re-parses the biggest ledgers for migrations that already ran (migrate.ts isDue).
6. **Capture (second).** copyPhone and copyNotes re-read their whole stores every 5 s (phone.ts:35-57, notes.ts:327-341). Source reads have no `at` index, so read(since) is a SCAN (archived.ts:353-354,384-386; whatsapp.ts:615-616; screen.ts:181; phone.ts:62).
7. **Ext.** Inherits item 2: personas and histories recompute and diff every closed month for every paged person (histories.ts:228-233).
8. **iPhone.** PictureCache.shown is an unbounded in-memory dictionary (PictureCache.swift:11), so jetsam is a risk in long sessions. Everything else is paged.

## 3. Cross-cutting themes

1. **Reads and folds that grow with all of history.** This is the new dominant theme.
   - capture-1, capture-2, capture-3, capture-m2
   - memory-1, memory-2, memory-3, memory-m1, memory-m2
   - host-1, host-2, host-5, host-7
   - desk-1, desk-2, desk-m1, desk-m3
   - voice-1, voice-2, voice-5, voice-m1
   - ext-1
   - Root: memory.md's "Reading" rule has no gate (gate-1, gate-2, gate-3).
2. **Flat mega-folders with one zone, and files parked under the 800 cap.**
   - Folders: memory-4 (139 files), host-3 (95), voice-4 (67 at the root), capture (84; the folder move itself was dropped, the width gate stays), ext-8 (scripts 122), ios-1 (LifeConnector 16.5k).
   - Files at the cap: messages-app 800, whatsapp 797, nightly 792, bridged 786, Decision.swift 786, desk-read 774, main-session 773, host/voice 755, words 851 and memory-files 823 (both frozen by TOTAL_LINE_CAPS), question-cases 800.
3. **Stores without one owner.**
   - desk-3 and ext-9: SQL in 33 desk files.
   - memory-6 and memory-m3: corrections.jsonl read two ways, append-only files read with rowsOf.
   - capture-4: memory reads source internals.
   - host-4 and host-m2: domain files import host/http.
   - voice-3: Life's access list kept on the wrong side of the boundary.
4. **Policy keyed on names instead of capabilities.**
   - ext-2: door tool names.
   - capture-4: isSourceOn("screen"/"mail"/…).
   - desk-4: pi and claude process names in moves/.
   - desk-6: an `isOwn` boolean threaded 86 times.
   - ios-m1: server option ids hard-coded on the phone.
   - ext-7: ROLE_LINES keyed by a joined string.
5. **Legacy and compat paths with no countdown.**
   - memory-9: legacy arrival ids, 4th audit running.
   - voice-7 and voice-m3: ADDED_COLUMNS plus a chapters keepalive.
   - voice-5: `jobId` for the Oct 15 build.
   - host-7 and host-m1: three migration mechanisms, one of them a network call per sync.
   - desk-m1: the SPENT compat join.
   - ios-10: OldJob.
   - Carried: chapterLatency (status.ts:94) and the plotly bundle in src/voices.
6. **Two ways to do one thing.**
   - host-6 and ext-m2: night steps wired twice.
   - voice-m2: three sha256 helpers.
   - capture-10: two email regexes.
   - ios-5: two meanings of isOn.
   - capture-5: three MessagingReads over two archive shapes.
   - desk-7: 25 ad hoc runtime lookups.
   - host-2 and memory-6: three JSONL reading mechanisms.
7. **Naming drift.**
   - host-10: "check" for a decision.
   - ios-7: "Ask" for a card.
   - voice-4: four meanings of "voice(s)".
   - ext-8: "door" for PR helpers.
   - memory-7: async `*Of`, seven `shownOf`, local `rowsOf`.
   - command.ts is a vague name (host-6).

## 4. Verified findings by area

Format: [severity][effort] title: fix (refs). Dropped: capture-8, desk-9, ios-3.

### Capture
- capture-1 [H][M] **Source reads filter on `at` with no `at` index, so each read is a SCAN.** Fix: add `(at)` / `(at, chat)` indexes to the Matrix-shaped archives, whatsapp, screen events and phone calls (his OK). The plan test (gate-2) is the more valuable half (archived.ts:353-354,384-386; whatsapp.ts:615-616; screen.ts:181,362; phone.ts:62).
- capture-2 [H][L] **The contract has only window reads, so the night re-reads every year.** Fix: one cursor read (`changedSince`) for derived folds, with incremental counts, mentions and styles. The command.ts sites are CLI rebuilds and go on the allowlist (closeness.ts:419-436, nightly.ts:404, personas.ts:480).
- capture-m2 [H][S] **readScreen(new Date(0)) when there is no cursor, on the densest table.** Fix: give it a stored cursor, covered by gate-1 (nightly.ts:209, screen.ts:362).
- capture-3 [M][S] **copyPhone and copyNotes re-read whole stores every 5 s.** Fix: a stat gate (core/file-trigger.ts) or a ZDATE checkpoint, plus a latest-version table for notes (phone.ts:35-57, notes.ts:327-341, host/archive.ts:366-373).
- capture-m3 [M][S] **The Matrix read keeps a correlated per-row max(rowid), while WhatsApp's read was rewritten and gated to have none.** Fix: port the windowed rank approach to SHOWN_VERSIONS and add the same plan test (archived.ts:384-386, whatsapp-window.test.ts:146).
- capture-4 [M][M] **Memory, host and desk import source internals and switch on source names.** Fix: isMailAddress and shownPhoneOf go to core/handles.ts; add capabilities (activity, ownAddresses, sentDates, lidPhones); gate-6 (who.ts:19, historical-zones.ts:9-10, naming-day.ts:7, payment-slip.ts:2, host-sessions.ts:9, nightly.ts:205,286).
- capture-m1 [M][S] **readWhatsappLidPhones is uncached and re-reads two stores on every Messaging call.** Fix: memoize it per request context or on the stores' mtimes (whatsapp.ts:150; whatsapp-chats.ts:256,287,434,478,588,599).
- capture-6 [M][M] **Files at the cap, including a 431-line closure.** Fix: split messages-app into send, automation and source; whatsapp into ids, calls and archive; move calls into bridge-calls.ts and MIME parsing into mail-mime.ts (messages-app.ts:157-588, whatsapp.ts, bridged.ts, mail.ts:225-440).
- capture-5 [M-L][XL] **Two archive shapes and three MessagingReads.** chat-reads.ts already shares the primitives. Fix: share the remaining glue; converging WhatsApp onto the Matrix shape needs a new table and his OK (whatsapp-chats.ts:474, bridged-chats.ts:562).
- capture-7 [L][M] **Calls come through three hooks, and readSentTo sits on non-mail kinds.** Fix: a `mail` variant and one `calls` sub-object (contract.ts:307,394,396,399).
- capture-9 [L][S] **The to-do read refolds every to-do line in the ledger.** Fix: an incremental todoItemsOf and an O(1) lagLeftOf (inbound.ts:125,139,144).
- capture-10 [L][S] **Two email regexes that differ.** Fix: one isMailAddress in core. The withMissingTablesEmpty "leak" claim was wrong (gmail.ts:48, contacts.ts:53).

### Voice capture
- voice-7 + voice-m3 [H][S] **Life's derived voice store upgrades by try/catch ALTER, and rows folded before an upgrade keep NULL forever. That is a correctness bug.** Fix: a `user_version` that drops the store and refolds from since=0; delete ADDED_COLUMNS, the title drop and the chapters keepalive (voice-store.ts:17-71).
- voice-m1 [H][M] **The daily backup VACUUMs, reads and uploads the whole archive on the event loop.** Fix: incremental restic over a WAL-consistent copy, streamed off the loop, leaving the rebuildable embeddings out (backup.ts:62-98).
- voice-1 [H][L] **Search scans every embedding synchronously.** Fix: an ANN index behind rank(), a Worker as a stopgap, and a 400k test (search.ts:268-279).
- voice-2 [H][L] **The naming queue and voice map rebuild from all history on any change.** Fix: a stored incremental queue table, recency-bounded eligibility, and readClip by job id (naming-queue.ts:413,471,508-560; naming-clips.ts:82).
- voice-m2 [M][S] **Three sha256 helpers, and the token hash crosses the boundary with no test pinning it.** Fix: both sides use core/hash, plus a cross-boundary test (voice config.ts:248, host/voice.ts:120).
- voice-3 [M][M] **Life uses the phone's device token, and its access lists sit on the wrong side.** Fix: mint a lifeToken and LIFE_TOKEN_HASH with one Life scope published as `x-scope`; derive VOICE_SERVER_READS/WRITES from it; keep MAP, READ and CORRECTIONS for their existing minters (voice-server-call.ts:42-44,90-105; host/voice.ts:139-160; app.ts:62).
- voice-5 [M][S] **/blocks returns every job's pages, plus a compat `jobId`.** Fix: `?from=` over the indexed first_page/last_page columns; drop jobId (cutter.ts:669-701, routes/speech.ts:62, Uploader.swift:357,420).
- voice-10 [M][S] **No zones for apps/voice, and nothing checks Life→voice imports.** Fix: gate-4 (.fallowrc.json, imports.test.ts:708-720).
- voice-6 [M][M] **host/voice.ts does five jobs in 755 lines.** Fix: split into launch-plan, voice-jobs, voice-secrets and recordings; move pairing into host/http (host/voice.ts).
- voice-4 [M][M] **src/ root has 67 files, with speaker and naming code outside speakers/; config.ts is a grab bag.** Fix: stage folders, then split config.ts (config.ts:23-38,248,259).
- voice-9 [L][S] **Type-level cycles, plus 31 raw time literals.** Fix: mac-protocol.ts and naming-card.ts, and MIN/DAY from core/clock (mac-socket.ts:56-63, quiet-ranges.ts:26, naming-queue.ts:33).
- voice-8 [L][M] **mac-quiet's 510-line Helper is untested.** Fix: move the outbox and socket state machine into QuietCore with tests (main.swift:122-635).

### Memory pipeline
- memory-m1 [H][S] **The decisions cache is discarded every 5 s while the lock is held, so every read re-folds all history during the night.** Fix: serve the last good fold during the lock, keyed on file stamps rather than a random key (decisions.ts:495,558-575).
- memory-2 [H][L] **Any memory/ write rebuilds the whole search index under the lock.** Fix: per-input offsets, partial row rewrites, and a full rebuild only on a schema change (index-writer.ts:205,334-357,404-439).
- memory-3 [H][L] **Night steps read all history.** Fix: per-month exchange counts with a cursor, per-person storage, and unit-scoped extract, episodes and pages (exchange-counts.ts:138-144,180; extract.ts:507-510; episodes.ts:330; pages.ts:517-522).
- memory-1 [M-H][XL] **Status and episode folds over all history whenever the key changes.** Settled-card caching already exists, so step 2 is dropped. Fix: index rows for observation status and episode days; day-ranged reads through episode_days; delete episodesWhere's predicate form (who.ts:606-611, memory-files.ts:214,784; read-day.ts:262; payments-read.ts:36).
- memory-4 [H][XL] **139 flat files in one zone, with cyclic decisions/ and matters/.** Fix: ordered sub-folders, one zone per PR; push the shared types down (words.ts:26,28; .fallowrc.json:69-70).
- memory-6 + memory-m3 [M][M] **Three JSONL readers; append-only ledgers re-parsed whole; corrections.jsonl read two ways.** Fix: a per-file kind table and one readLedger (memory-files.ts:365,420,432,637,662,722,726,731,754; ref-kinds.ts:70; who.ts:475-479).
- memory-5 [M][M] **memory-files.ts: 823 lines, 106 exports, 137 importers.** Fix: split into memory-paths, memory-reads, observation-status and data-repo.
- memory-m2 [M][S] **keptReader and readAppended hold every day and month parsed with no eviction (about 50 MB at 20 years, plus about 7k stats per call).** Fix: an LRU bound, and month-indexed stats (core/files.ts:90-106; memory-files.ts:214-232,780).
- memory-7 [M][M] **words.ts (851 lines) is a grab bag; async `*Of` names; seven `shownOf` and local `rowsOf` with other meanings.** Fix: split into unit-lines, fetch-words, search-hits and chats-read, and rename (words.ts:250-837; email.ts:125; read-person-page.ts:494).
- memory-8 [M][M] **Presentation and sends live in the pipeline.** Fix: email.ts goes to host/; one sends/ seam above decisions/ (email.ts, draft-send*.ts, decision-send.ts).
- memory-10 [M][M] **The read-path and seam rules are held by review alone.** Fix: gates 1, 3, 4 and 7.
- memory-9 [L][S] **Legacy wall-clock time and arrival ids are a second path.** Fix: one migration (his OK), delete the helpers, and gate-9 (zones.ts:118,131; arrival-appointments.ts:98-239).

### Desk
- desk-1 [H][M] **The event table is unbounded and scanned on hot paths.** Fix: indexes on event_id and (name, received_at), plus retention after the turn_input ref cleanup, as one store step (desk-schema.ts:60-69,116; desk-writes.ts:109,200; arrival-route.ts:323).
- desk-2 + desk-m2 [H][M] **Cards are rebuilt 5+ times per tick, with an N+1 owner query and an O(n²) settle loop.** Fix: owner-keyed card reads from the store, one snapshot per tick, a cursor-bounded sent window, and settle only moving cards (agent-questions.ts:125-153; decision-asks.ts:31-46; hand-out-tick.ts:144-152; desk-polls.ts:57-84).
- desk-m1 [M][S] **Every spend read groups the whole session table, for a compat join.** Fix: backfill turn.model or turn.runtime with a store step (his OK), then delete the join (desk-turn-reads.ts:12-13).
- desk-m3 [M][M] **turn, session and thread_entry_file are append-only and read whole.** Fix: windowed reads and retention for files (ask-files.ts:133; thread-reads.ts:97-102; life-thread.ts:593).
- desk-3 [M-H][L] **SQL sits in 33 desk files.** Fix: named writers per owning domain (assignment-writes stays, per desk.md:135), no raw SQL in moves/, agent-turns/settle or main-session, every read in desk-store/, plus gate-8 (main-session.ts:567; agent-moves.ts).
- desk-4 [M][S] **Taking a session back from the Mac knows runtime internals.** Fix: `takeBack` on the contract, implemented in runtimes/ (continue-on-mac.ts:83-131).
- desk-5 [M][S] **settle-agent-turn.ts also builds sessions and records spend.** Fix: move session building to assignments/session-agent.ts and spend to agent-turns/turn-spend.ts. Importers are wake-due.ts:26 and continue-on-mac.ts:20.
- desk-6 [M-L][M] **The `isOwn` boolean is threaded through every runtime.** Fix: one SessionPolicy value, keeping desk.md:141-143's list of where second-Life limits live.
- desk-7 [L][S] **25 ad hoc `runtimes[name]` lookups.** Fix: a `runtimeOf` helper, and make `paused` required.
- desk-8 [L][M] **Two folders named "store", a 774-line desk-read, and 25 root tests.** Fix: rename one store folder while keeping the read/write split (architecture.md:242); split desk-read per table; move the tests beside their folders.

### Host and foundations
- host-1 [H][M] **The action log builds all of history and runs one desk query per act.** Fix: per-source reverse cursors merged k-way, one turn join, monthly agent-acts files (action-log.ts:97-111,300-318; agent-reads.ts:112-121).
- host-5 [H][M] **The night reads every year.** This is the same root cause as capture-2, memory-3 and ext-1, fixed together (nightly.ts:403-407,685; personas.ts:480,506).
- host-2 [H][L] **readAppended copies the whole fold on every growth and keeps it resident.** Fix: a cursor list plus a bounded-index fold (core/files.ts:347-399; 11 callers).
- host-3 [H][L] **host/ is 95 flat files.** Fix: sub-folders (messaging, decisions, agents, matters, jobs, commands) as zones; move matter-waits and done-seen down. done-seen needs mac-access moved or injected.
- host-7 + host-m1 [M][S] **Three migration mechanisms. One re-parses ledgers every start; one lists every calendar event from 2000 to 2100 on every sync.** Fix: everything through onMemoryOnce, plus gate-9; move repair files to host/migrations/ (migrate.ts:17-27,412-422,506-517; appointments-calendar.ts:298-305).
- host-6 + ext-m1 + ext-m2 [M][M] **Night steps exist twice: runNight's 194 lines and command.ts's HANDLERS. The CLI's personas ignores the add-on switch.** Fix: one NIGHT_STEPS list with a shared ctx; rename command.ts to memory-command.ts (nightly.ts:599-792; command.ts:174-404).
- host-4 + host-m2 [M][S] **Domain files reach into host/http.** Fix: host/pairing.ts out of oauth.ts; Caller and ToolCall to their own module; openInBrowser to core/platform; a connector-address module for voice.ts (chat-marks.ts:20; settings-gate.ts:29; mac-steps.ts:23,31; voice.ts:40-41).
- host-8 + host-m3 [M][S] **core/ holds single-layer modules.** Fix: session-exchanges goes to desk/moves, web-fetch to desk/runtimes/pi (no events/ importer exists), mac-step-catalog and setting-sections to host; agent-acts and owner-changes schemas to records/.
- host-9 [L][M] **records/ mixes stored records with wire and UI vocabulary.** Fix: a sibling wire/ zone. matter-version stays with the matters epic (26 importers).
- host-10 [L][S] **"check" for decision.** Fix: rename (inbox.ts:110; glossary.md:51,426).

### iPhone and clients
- ios-1 [H][L] **LifeConnector: 107 files, 16.5k lines, linked whole into the extensions.** Fix: split into LifeWire, LifeTransport and LifeConnector; rename SettingsView and InstructionsView to *Read; add a per-target budget (project.yml:86,243,285,308).
- ios-2 [H][M] **DesignSystem/ holds organisms and controllers and is exempt from the literal rules.** Fix: atom and molecule tiers under the full RULES; organisms to their features (the catalog sample may import them); FieldDictationRun to Dictation/ (design-system.test.ts:16,46-51; DictationField.swift:83).
- ios-m1 [M][M] **Server option and step ids are hard-coded in views and Kit.** Fix: the server sends flags (`startsAgent`, `takesPerson`), or one Kit enum plus a fixture test (VoicesRow.swift:224,265; AskLook.swift:119,158; Decision.swift:602,643).
- ios-6 [M][S] **The block surface is composed by hand at 32 sites.** Fix: one `.blockSurface` modifier plus a capped rule.
- ios-5 + ios-m3 [M][S] **isOn: the Mac means "on", the phone means "working".** Fix: rename the phone's to `isWorking` per glossary.md:70; better, the Mac depends on Kit Wire (Mac Integration.swift:36; phone Integration.swift:41).
- ios-4 [M][M] **RootView has 16 onChange; onboarding is a 21-@State machine with 11 literal sleeps.** Fix: an AppCoordinator, a Kit OnboardingFlow, named Motion values.
- ios-7 [M][M] **"Ask" names a card.** Fix: rename the card side to Card*; keep Ask* for the Ask Life field (glossary.md:53,369).
- ios-m2 [M][M] **Files parked under the cap; Decision carries answer policy.** Fix: move policy to a Kit DecisionAnswers (xOf) (Decision.swift:585-643; SourceStore 783).
- ios-8 [M][M] **SetupParts.swift is a grab bag, and the Mac is outside the design scan.** Fix: CloudFolder to LifeAppWire, Flow and AIPick to LifeAppCore, Brand spacing and radius, gate-10.
- ios-9 [L][S] **Narrowed: ReadCache.oldest is dead, and PictureCache.shown is unbounded in memory.** Fix: delete it; use NSCache.
- ios-10 [L][S] **The old upload handover code is still live.** Fix: after checking that jobs = 0 on his phone, delete it and drop `parts` in a forward migration (Uploader.swift:49; Uploader+Backup.swift:55,83-85,159-187).

### Extension points
- ext-1 [H][L] **Add-ons depend on the whole-history night read.** Same root cause as capture-2 and host-5; the cursor must cover every consumer of everyYear, communicationStyles included (personas.ts:477-506; histories.ts:228-233).
- ext-2 [M][S] **Door policy is keyed on tool-name strings.** Fix: policy fields on the tool definition, plus a ban test (turn-refusal.ts:47-52,110-117; door-mcp.ts:174,184).
- ext-3 [M][S] **shared-write.ts holds request_decision's typed-card logic.** Fix: move it into decision-tools.ts or typed-card.ts (shared-write.ts:31,120,163,214,224).
- ext-4 [M][S] **Tool names in prose are unchecked.** Fix: gate-7; the glossary door line points at door-mcp.ts (glossary.md:221; rebill/SKILL.md:11).
- ext-5 [M][M] **Add-ons have no single list.** Fix: an addOnSteps list called once by the night, plus gate-12.
- ext-6 [L-M][S] **personas.ts and histories.ts mix pure and I/O code.** Fix: split out *-window.ts after ext-1.
- ext-7 [L][S] **Hand-kept lists; ROLE_LINES silently returns nothing for an unknown role combination.** Fix: derive SHARED_AT_DOOR; a role lookup that throws (door-mcp.ts:53-76).
- ext-8 [L][M] **scripts/ is 122 flat files; door-helpers.ts is misnamed.** Fix: kind folders; pr-body.ts; split question-cases.ts.
- ext-9 [L][M] **The door writes desk SQL.** This is part of desk-3. First decide whether writes are store-only or layer-local and fix architecture.md, then markTurnInputApplied (turn-refusal.ts:99).

## 5. Ranked fixes

Angles: S = scale, R = reuse, M = modularity, G = gating. Risk: D = data correctness, Sc = scale at 20 years, O = other.

| # | Id | Angles lifted | Risk | Effort | Files |
|---|---|---|---|---|---|
| 1 | gate-1 | G in 6 areas | Sc | S | scripts/whole-reads.test.ts, scripts/retiring.json |
| 2 | gate-2 | G in capture, desk, voice | Sc | S | scripts/query-plans.test.ts, sources/messaging-query-plans.test.ts |
| 3 | voice-7 + voice-m3 | S, R (voice) | D | S | sources/voice-server/voice-store.ts, voice-server-feed.test.ts |
| 4 | voice-m2 | R (voice), G | D (phone lockout) | S | apps/voice/.../config.ts, host/voice.ts, core/hash.ts |
| 5 | memory-m1 | S (memory, desk, host) | Sc | S | memory/decisions/decisions.ts |
| 6 | gate-4 | G and M in voice, host, memory | O | S | .fallowrc.json, scripts/imports.test.ts |
| 7 | gate-7 + gate-12 | G in 5 areas | O | S | scripts/names.test.ts, scripts/tool-names.test.ts, scripts/plugin-release.test.ts |
| 8 | gate-9 | G in host, memory, voice, iOS, desk | O | S | scripts/migrations.test.ts, retiring.json |
| 9 | host-7 + host-m1 | S, R (host) | Sc (start cost, calendar calls) | S | host/migrate.ts, host/appointments-calendar.ts, host/repair-fix3a-closes.ts |
| 10 | capture-3 + capture-m1 | S (capture) | Sc | S | sources/phone/phone.ts, notes.ts, whatsapp.ts, whatsapp-chats.ts |
| 11 | desk-1 | S, G (desk) | Sc | M | desk-store/desk-schema.ts, desk/store/store-step.ts, desk-writes.ts, desk-tick.ts |
| 12 | desk-2 + desk-m2 | S, R (desk) | Sc | M | desk/decisions/*, desk/wakes/desk-polls.ts, hand-out-tick.ts, moves/agent-moves.ts, desk-store/desk-read.ts, memory/decisions/agent-questions.ts |
| 13 | capture-1 + capture-m3 | S (capture) | Sc | M | sources/archive/archived.ts, whatsapp.ts, screen.ts, phone.ts |
| 14 | gate-3 | G, proves S in 5 areas | Sc | M | test-data/scale-*.test.ts, voice search.test.ts |
| 15 | host-6 + ext-m1 + ext-m2 | R, M (host, ext) | O | M | host/nightly.ts, host/command.ts → memory-command.ts, host/cli.ts |
| 16 | night cursor: capture-2 + capture-m2 + host-5 + memory-3 (counts, mentions) + ext-1 + ext-m3 | S in capture, host, memory, ext | Sc | L | sources/shared/contract.ts, memory/sources.ts, closeness.ts, exchange-counts.ts, mentions.ts, communication-styles.ts, host/nightly.ts, personal/personas.ts, personal/histories.ts |
| 17 | voice-m1 | S (voice) | Sc | M | apps/voice/.../backup.ts, restic.ts |
| 18 | host-1 | S (host) | Sc | M | host/action-log.ts, desk-store/agent-reads.ts, core/agent-acts.ts, core/paths.ts |
| 19 | memory-2 | S (memory) | Sc | L | memory/index-writer.ts, index-rows.ts, delete-from-memory.ts, historical-collection.ts, host/watch.ts, host/nightly.ts |
| 20 | gate-5 + gate-11 | G, M in all areas | O | S | the old lint config, scripts/folder-width.test.ts, .fallowrc.json |
| 21 | gate-6 | G, M in capture, host, iOS, desk | O | S | scripts/surfaces.test.ts |
| 22 | gate-8 | G (desk, ext, memory) | O | S | scripts/imports.test.ts |
| 23 | gate-10 | G (iOS) | O | S | scripts/design-system.test.ts |
| 24 | voice-5 | S (voice, iOS) | Sc | S | cutter.ts, routes/speech.ts, openapi.json, Uploader.swift, ServerClient+Upload.swift, fixtures/wire |
| 25 | memory-5 + memory-6 + memory-m3 + memory-m2 | S, R, M (memory) | Sc | M | memory/memory-files.ts, who.ts, ref-kinds.ts, core/files.ts, docs/helpers.md |
| 26 | voice-1 | S (voice) | Sc | L | search.ts, packages/db schema and migrations, core/embedder.ts |
| 27 | voice-2 | S (voice) | Sc | L | naming-queue.ts, naming-clips.ts, naming-cache.ts, speakers/assignments.ts, db schema |
| 28 | desk-m1 | S (desk) | Sc | S | desk-store/desk-turn-reads.ts, desk/store/store-step.ts |
| 29 | memory-1 | S (memory, desk, host) | Sc | XL | memory-files successor, who.ts, decisions/decisions.ts, read-day.ts, search.ts, payments-read.ts, person-episodes.ts, index-writer.ts |
| 30 | memory-3 (extract, episodes, pages part) | S (memory) | Sc | M | memory/extract.ts, episodes.ts, pages.ts |
| 31 | host-2 | S (host, memory) | Sc | L | core/files.ts, matters/matter-events.ts, matter-store.ts, decisions/agent-question-state.ts, instructions.ts, read-replies.ts, coverage.ts, core/owner-changes.ts |
| 32 | voice-3 | M (voice) | O (security) | M | host/voice.ts, voice-server-call.ts, voice-server-contract.test.ts, apps/voice app.ts, config.ts, openapi.json |
| 33 | ext-2 + ext-3 + ext-7 | M, R (ext) | O | S | desk/door/turn-refusal.ts, door-mcp.ts, door-tool.ts, work-tools.ts, host/http/tools/shared-write.ts, decision-tools.ts, core/names.ts, connector-tools.test.ts |
| 34 | desk-4 + desk-5 + desk-7 | M, R (desk) | O | S | runtimes/contract.ts, runtime-fallback.ts, moves/continue-on-mac.ts, pi-terminal.ts, claude-sessions.ts, settle-agent-turn.ts, wake-due.ts, main-session.ts, agent-moves.ts, agent-changes.ts |
| 35 | host-4 + host-m2 + host-8 + host-10 | M (host) | O | S | host/http/oauth.ts → host/pairing.ts, mcp-tool.ts, chat-marks.ts, settings-gate.ts, mac-steps.ts, voice.ts, core/* moves, inbox.ts, glossary.md |
| 36 | capture-4 + capture-10 | M, R (capture) | O | M | sources/shared/contract.ts, gmail.ts, contacts.ts, archived.ts, memory/who.ts, historical-zones.ts, activity-days.ts, naming-day.ts, screen-blocks.ts, payment-slip.ts, host/nightly.ts, desk/runtimes/host-sessions.ts |
| 37 | memory-9 | R (memory) | O | S | memory/zones.ts, arrival-appointments.ts, read-appointments.ts, appointments.ts, host/migrate.ts |
| 38 | ios-5 + ios-m1 | R (iOS) | O (silent break on a server rename) | M | Mac Integration.swift, Kit Integration.swift, Decision.swift, VoicesRow.swift, AskLook.swift, AskActionsSection.swift, ChatStrip.swift, server decision wire |
| 39 | ios-2 + ios-6 | R, M (iOS) | O | M | Life/DesignSystem/*, Shared/Metrics.swift |
| 40 | ios-9 + ios-10 | S (iOS) | O | S | ReadCache.swift, PictureCache.swift, Upload/* |
| 41 | voice-6 | M (voice, host) | O | M | host/voice.ts, voice.test.ts, cli.ts, host/http/mac-link.ts |
| 42 | voice-9 + voice-4 | M, R (voice) | O | M | apps/voice-server/src/** |
| 43 | ext-5 + ext-6 | M (ext) | O | M | personal/*, host/nightly.ts, core/add-ons.ts, architecture.md |
| 44 | desk-3 + ext-9 | M (desk, ext) | O | L | desk/moves/*, agent-turns/settle-agent-turn.ts, main-session/*, runtimes/runtime-fallback.ts, desk/store/*, desk-store/* |
| 45 | memory-8 + memory-7 | M (memory) | O | M | memory/email.ts, draft-send*.ts, draft-unsend.ts, draft-contest.ts, answered-himself.ts, hand-edit.ts, decisions/decision-send.ts, words.ts, search.ts, host/report.ts |
| 46 | capture-6 + capture-7 | M (capture) | O | M | messages-app.ts, whatsapp.ts, bridged.ts, mail.ts, bridge-calls.ts, phone.ts, mail-sources.ts, memory/sources.ts |
| 47 | ios-1 | M (iOS) | O | L | Kit/Package.swift, LifeConnector/**, project.yml |
| 48 | desk-6 + desk-8 | M (desk) | O | M | desk-helper.ts, runtimes/**, desk-store/desk-read.ts, root tests |
| 49 | capture-9 | S (capture) | Sc (small) | S | todo-list/todo-items-from-ledger.ts, host/inbound.ts, todo-list-read.ts |
| 50 | ios-4 + ios-7 + ios-m2 | M (iOS) | O | M | RootView.swift, Onboarding/*, Motion.swift, ThreadAsks.swift, Items/*, Decision.swift, glossary.md |
| 51 | ios-8 | M (iOS) | O | M | apps/mac/Sources/** |
| 52 | voice-8 | M (voice) | O | M | mac-quiet main.swift, QuietCore, QuietCoreTests |
| 53 | host-3 | M (host) | O | L | host/*.ts, .fallowrc.json, architecture.md |
| 54 | memory-4 | M (memory) | O | XL | memory/**, .fallowrc.json, architecture.md |
| 55 | host-9 | M (host) | O | M | records/* |
| 56 | capture-5 | R (capture) | O | XL | chat-reads.ts, whatsapp-chats.ts, bridged-chats.ts, imessage-chats.ts |
| 57 | ext-8 | M (ext) | O | M | scripts/** (moves) |

## 6. Proposed batches

Strict = touches desk/, host/http/, send paths, memory writers, migrations or prompts/. OK = needs the owner's yes. Batches are in priority order; gates come first.

| Batch | Title | Fixes | Files | Track | OK? | Waits on | Parallel with |
|---|---|---|---|---|---|---|---|
| G1 | Whole-history read ratchet | gate-1 | scripts/whole-reads.test.ts, retiring.json | default | no | none | G2, G3, G5, G7 |
| G2 | Query-plan gate | gate-2 | scripts/query-plans.test.ts, messaging-query-plans.test.ts | default | no | none | G1, G3, G5, G7 |
| G3 | Zones and cycles | gate-4 | .fallowrc.json, imports.test.ts | default | no | none | G1, G2, G5, G7 |
| G4 | Migration and legacy countdown | gate-9 | scripts/migrations.test.ts, retiring.json | default | no | G1 (retiring.json) | G2, G5, G7 |
| G5 | Names and plugin release | gate-7, gate-12 | scripts/names.test.ts, tool-names.test.ts, plugin-release.test.ts, glossary.md | default | no | none | G1-G4, G7 |
| G6 | Width, function and duplicate caps; SQL location | gate-5, gate-11, gate-8 | the old lint config, scripts/folder-width.test.ts, .fallowrc.json, imports.test.ts | default | no | G3 | G4, G7 |
| G7 | Surfaces and Swift design system | gate-6, gate-10 | scripts/surfaces.test.ts, design-system.test.ts | default | no | none | all gates |
| G8 | 20x budget tests (ratcheted at today's counts) | gate-3 | test-data/scale-*.test.ts, voice search.test.ts | default | no | G1 | G4-G7 |
| B1 | Voice store correctness and one hash | voice-7, voice-m3, voice-m2 | voice-store.ts, voice-server-feed.test.ts, voice config.ts, host/voice.ts, core/hash.ts | default | no (derived store) | G4 | B2, B3, B4 |
| B2 | Decision reads during the lock | memory-m1 | memory/decisions/decisions.ts | default | no | G1 | B1, B3, B4 |
| B3 | Migrations: one mechanism | host-7, host-m1, memory-9 | host/migrate.ts, appointments-calendar.ts, repair-fix3a-closes.ts, memory/zones.ts, arrival-appointments.ts, read-appointments.ts, appointments.ts | strict | **yes** (the arrival-id migration) | G4 | B1, B2, B4 |
| B4 | Copy gates | capture-3, capture-m1 | phone.ts, notes.ts, whatsapp.ts, whatsapp-chats.ts | default | no | G2 | B1-B3, B5 |
| B5 | Desk event table | desk-1, desk-m3 | desk-schema.ts, store-step.ts, desk-writes.ts, desk-tick.ts, thread-reads.ts, ask-files.ts | strict | **yes** (retention deletes stored rows) | G2 | B4, B7 |
| B6 | Desk card reads | desk-2, desk-m2 | desk/decisions/*, wakes/*, moves/agent-moves.ts, desk-read.ts, memory/decisions/agent-questions.ts | strict | no | B2, B5 (desk-tick.ts) | B7 |
| B7 | Archive at-index and Matrix window | capture-1, capture-m3 | archived.ts, whatsapp.ts, screen.ts, phone.ts | default | **yes** (new archive indexes) | B4 (whatsapp.ts, phone.ts) | B5, B6 |
| B8 | One night-step list | host-6, ext-m1, ext-m2 | host/nightly.ts, command.ts → memory-command.ts, cli.ts | default | no | B3 (cli touches) | B5-B7 |
| B9a | Night cursor I: counts, mentions, screen | capture-2, capture-m2, host-5, memory-3 (counts) | sources/shared/contract.ts, memory/sources.ts, closeness.ts, exchange-counts.ts, mentions.ts, nightly.ts | strict | no | B8, G1 | B10, B11 |
| B9b | Night cursor II: styles, personas, histories | ext-1, ext-m3 | communication-styles.ts, personal/personas.ts, histories.ts, nightly.ts | strict | no | B9a | B10, B11 |
| B10 | Voice backup and blocks window | voice-m1, voice-5 | backup.ts, cutter.ts, routes/speech.ts, openapi.json, Uploader.swift, fixtures/wire | default | no | none | B9, B11 |
| B11 | Action log by cursor | host-1 | action-log.ts, agent-reads.ts, core/agent-acts.ts, core/paths.ts | default | no | G8 | B9, B10 |
| B12 | Incremental search index | memory-2 | index-writer.ts, index-rows.ts, delete-from-memory.ts, historical-collection.ts, host/watch.ts, nightly.ts | strict | no | B9b (nightly.ts) | B13, B14 |
| B13 | Memory store split and one ledger reader | memory-5, memory-6, memory-m3, memory-m2 | memory-files.ts, who.ts, ref-kinds.ts, core/files.ts, helpers.md | strict | no | B2 | B14 |
| B14 | Voice search ANN | voice-1 | search.ts, packages/db, core/embedder.ts | default | no (derived voice index) | B1 | B12, B13, B15 |
| B15 | Voice naming queue | voice-2 | naming-*.ts, speakers/assignments.ts, packages/db | default | no | B14 (db schema) | B12, B13 |
| B16 | Spend compat backfill | desk-m1 | desk-turn-reads.ts, store-step.ts | strict | **yes** (store backfill) | B5 (store-step.ts) | B12-B15 |
| B17a | Status index I: observations | memory-1 (observations) | memory-reads successor, who.ts, decisions.ts, index-writer.ts | strict | no | B12, B13, B6 | B18 |
| B17b | Status index II: episode days and day-ranged reads | memory-1 (episodes), memory-3 (extract, episodes, pages) | read-day.ts, search.ts, payments-read.ts, person-episodes.ts, extract.ts, episodes.ts, pages.ts | strict | no | B17a | B18 |
| B18 | readAppended split | host-2 | core/files.ts, matters/matter-events.ts, matter-store.ts, agent-question-state.ts, instructions.ts, read-replies.ts, coverage.ts, owner-changes.ts | strict | no | B11, B13 | B17 |
| B19 | Door policy on definitions | ext-2, ext-3, ext-7 | desk/door/*, host/http/tools/shared-write.ts, decision-tools.ts, core/names.ts | strict | no | G5 | B20, B22 |
| B20 | Desk small seams | desk-4, desk-5, desk-7 | runtimes/contract.ts, runtime-fallback.ts, continue-on-mac.ts, settle-agent-turn.ts, wake-due.ts, main-session.ts, agent-moves.ts, agent-changes.ts | strict | no | B6 | B19, B21 |
| B21 | Host seams | host-4, host-m2, host-8, host-10 | host/http/oauth.ts, mcp-tool.ts, host/pairing.ts, chat-marks.ts, settings-gate.ts, mac-steps.ts, voice.ts, core/* moves, inbox.ts, glossary.md | strict | no | B1 (host/voice.ts) | B19, B20 |
| B22 | Voice token scope | voice-3 | host/voice.ts, voice-server-call.ts, contract test, apps/voice app.ts, config.ts, openapi.json | default | no | B21 (host/voice.ts), B10 (openapi) | B19, B20 |
| B23 | Capture public surface | capture-4, capture-10 | contract.ts, gmail.ts, contacts.ts, archived.ts, memory readers, nightly.ts, host-sessions.ts | strict (desk/) | no | B9b, B7, G7 | B24 |
| B24 | Phone wire meanings | ios-5, ios-m1 | Integration.swift x2, Decision.swift, views, server decision wire, fixtures | default | no | G5 | B23 |
| B25 | Design-system tiers and block surface | ios-2, ios-6 | Life/DesignSystem/*, Shared/Metrics.swift | default | no | G7 | B24, B26 |
| B26 | Phone caches and old upload | ios-9, ios-10 | ReadCache.swift, PictureCache.swift, Upload/* | default | **yes** (confirm jobs = 0 on his phone) | none | B24, B25 |
| B27 | host/voice split | voice-6 | host/voice.ts, voice.test.ts, cli.ts, host/http/mac-link.ts | strict (host/http) | no | B22 | B28 |
| B28 | Voice layout and cycles | voice-9, voice-4 | apps/voice-server/src/** | default | no | B14, B15, G3 | B27 |
| B29 | Add-on steps | ext-5, ext-6 | personal/*, nightly.ts, core/add-ons.ts, architecture.md | default | no | B9b | B28 |
| B30 | Desk SQL owners (2 PRs) | desk-3, ext-9 | desk/moves, agent-turns, main-session, runtimes, store, desk-store | strict | no | B19, B20, G6 | B31 |
| B31 | Sends seam and words split | memory-8, memory-7 | memory/email.ts, draft-*.ts, decisions/decision-send.ts, words.ts, search.ts, host/report.ts | strict | no | B17b (search.ts) | B30 |
| B32 | Capture splits | capture-6, capture-7 | messages-app.ts, whatsapp.ts, bridged.ts, mail.ts, bridge-calls.ts, phone.ts, mail-sources.ts, memory/sources.ts | strict (each source's send) | no | B7, B23 | B33 |
| B33 | LifeConnector split | ios-1 | Kit/Package.swift, LifeConnector/**, project.yml | default | no | B24, B26 | B32 |
| B34 | Desk policy and folders | desk-6, desk-8 | desk-helper.ts, runtimes/**, desk-read.ts, root tests, .fallowrc.json | strict | no | B30 | B35 |
| B35 | Small scale leftover | capture-9 | todo-list/*, host/inbound.ts, todo-list-read.ts | default | no | none | any |
| B36 | iPhone controllers and names | ios-4, ios-7, ios-m2 | RootView.swift, Onboarding/*, Motion.swift, Items/*, ThreadAsks.swift, Decision.swift, glossary.md | default | no (glossary decision first) | B33 | B37 |
| B37 | Mac setup | ios-8 | apps/mac/Sources/** | default | no | G7, B24 | B36 |
| B38 | mac-quiet tests | voice-8 | mac-quiet/** | default | no | none | any |
| B39 | host/ sub-folders (pure moves, one zone per PR) | host-3, host-9 | host/*.ts, records/*, .fallowrc.json, architecture.md | strict (host/http moves) | no | B21, B27, B29, B23, B11 | B40 |
| B40 | memory/ sub-folders (one zone per PR) | memory-4 | memory/**, .fallowrc.json, architecture.md | strict | no | B13, B17b, B31 | B39 |
| B41 | Messaging shared glue | capture-5 | chat-reads.ts, *-chats.ts | default | **yes** if WhatsApp converges (new table) | B32 | B40 |
| B42 | scripts/ folders | ext-8 | scripts/** | default | no | every gate batch | none (last) |

## 7. Since the last audit (9 Dec night, 9c68594e7 → 0c5f2e137, 41 commits)

This audit adds the scale, reuse, modularity and gating angles. The new 4/10 scale ratings, not regressions, explain most of the rating moves.

| Area | Old | New | Fixed | Still open | Worse or new |
|---|---|---|---|---|---|
| Capture | 6 | 6 | Nothing structural found. | Two export paths, voice-server client inside sources/, isSourceOn by name (now 9+ sites, capture-4), archived.ts grab bag, Descriptor flat bag (capture-7), files at the cap (whatsapp 764→797), mail-address readers. | No `at` index, so source reads SCAN (capture-1). Whole-history night read (capture-2). 5 s whole-store copies (capture-3). Uncached lid phones (capture-m1). messages-app at exactly 800. |
| Voice | 6.5 | 6 | host/voice.ts 779→755. | Flat src/ (4), config grab bag (4), mac-socket cycles (9), chapters metric (status.ts:94), plotly bundle in src/voices, three names. | Search, backup and naming queue O(history) (1, m1, 2). Life uses the phone's device token (3). voice-store NULL-forever bug (7/m3). Three sha256 helpers (m2). /blocks unbounded (5). No zones (10). |
| Memory | 5 | 5 | The check→decision rename in memory is mostly done; matter index reads landed (#2908, #2918). | Flat folder 134→139 (4). memory-files 825→823 and words 852→851, both still frozen (5, 7). Two-way imports with decisions/ and matters/ (4). Legacy arrival id (9, fourth audit). email.ts in memory (8). Night ceilings (3). | The decisions cache is dropped every 5 s under the lock (m1). Whole index rebuild on any write (2). Append-only ledgers via rowsOf (6). Unbounded parse caches (m2). |
| Matters | 4 | not audited | Matter index, PR 2 and PR 3a. | Retired-snapshot write model and pins in two stores: not re-checked this pass. | n/a |
| Desk | 6.5 | 6 | The wait write is now in desk-writes with wait-contract.test (desk-2 old appears fixed). Root tests unchanged (25). | SQL spread (3, now 33 files). Desk type in desk-writes (55 importers). Session config in the settle file (5). Desk.embedder and matter-net still present (desk-writes.ts:43-44). main-session 773. | The event table is never pruned and is scanned (1). Card N+1 and O(n²) settle every tick (2, m2). Spend compat join (m1). Runtime internals in moves/ (4). The rating drops on scale. |
| Host | 6 | 5.5 | **Invariant fixed:** release migrations run only from app starts (cli.ts:606 runs only migrateSettingsFile; imports.test.ts:369 pins runReleaseMigrations). | runNight at 792 (6). One-shot migrations re-parse every start (7). core/ misplacements (8). records/ wire mixing (9). | host/ 81→95 files (3). Action log O(history) (1). readAppended copies (2). A third migration mechanism making calendar calls (m1). host→http reach (4, m2). |
| iPhone and clients | 6.5 | 6.5 | Pairing optionals mostly gone (`clientID: String?` 24→8). Three tap paths: the skeptic showed the goal is not dropped, so it is closed as a non-bug. | isOn split (5). DesignSystem grab bag (2). "Ask" naming (7). SetupParts (8). | LifeConnector 12.9k→16.5k lines and 86→107 files (1). Literal ids from the server (m1). The block surface at 32 sites (6). Literal sleeps (4). Unbounded PictureCache (9). |
| Extension points | 6.5 | 7 | **Invariant fixed:** apps/edge deleted (no apps/edge, so nothing to name in SECURITY.md). | Door policy on tool-name strings (2, carried). Add-on wiring (5). scripts/ 108→122 (8). Door SQL (9). | Typed-card logic inside the contract file (3). Unchecked tool names in prose (4). The CLI runs personas with the add-on off (m2). Whole-history add-on reads (1). |

**Net.** Both invariant gaps from 9 Dec are closed, the matter index landed, and the wait write appears unified. Nothing structural moved in capture, voice, memory's folder shape or host's folder shape, and the flat folders grew. The new scale angle exposes the repo's real weakness: every server area has an O(history) hot path, and none is gated. Land gates G1 to G8 first, then B1 to B9 (correctness, then the lock-held decision fold, the desk tick and the night cursor). Those move scale from 4 toward 7 in five areas.