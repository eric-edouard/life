# Life repo: verified architecture audit (origin/main 37e76424d, 9 Dec 2026)

## 1. Ratings

| Area | Auditor | Skeptic | Final /10 | Why |
|---|---|---|---|---|
| Capture (sources/, apify, web-search, payments, todo-list) | 6.5 | 6 | **6** | The descriptor contract and the four capability folders are clean, and layering holds. But about 25 memory/host files reach past the contract into per-source internals, the registry itself lives in memory/, and exports enter three ways. |
| Voice capture (voice server, Mac helper, speech service, Life contract) | 6.5 | 6 | **6** | The REST boundary is clean and drift-tested. Inside, src/ is 67 flat modules, the retired summaries pipeline still names the code, and the privacy-critical watermark shares a 472-line closure with the model-call queue. |
| Memory pipeline (memory/ minus matters/) | 4.5 | 5 | **5** | Files are disciplined and tested one by one. But 126 flat files, an 825-line hub with 127 importers, and two-way imports with matters/ and decisions/ hide where the pipeline ends. |
| Matters (memory/matters/) | 5 | 5 | **5** | The event log, its fold and the index are good. Writers and most readers still round-trip through the retired `Matter` snapshot, his pins have two stores, and there are two status rules. |
| Desk (desk/) | 6.5 | 6 | **6** | There is one turn lifecycle, one runtime driver and ordered fallow zones. But two wake loops and two "who holds this matter" records remain from #2443, and a matter watch can't be cleared (a real bug). |
| Host and foundations (host/, core/, records/, models/, personal/) | 5.5 | 6 | **6** | The lower layers are small and enforced. host/ is still 69 flat files in one zone, the night runs its steps three ways, and background cadences live in three schedulers. |
| iPhone and clients (ios, apps/mac) | 6.5 | 6.5 | **6.5** | Kit's graph and wire fixtures are clean. The app target has two onboarding state machines, a 617-line RootView router, a pairing coordinator in a Settings file, and no unit tests. |
| Extension points (connector, door, plugin, add-ons, scripts) | 6.5 | 6.5 | **6.5** | `tool()` and `sharedWrite` really are single definitions. There are still four tool shapes plus a hand list on the door, refusal rules keyed on tool-name strings, and a 97-file flat scripts/. |

## 2. Overall: 6 / 10 (was 5.5)

- The layer rule holds and is machine-checked everywhere. Since 8 Dec the desk became the model: desk-store/ owns its read model, wakes, assignments and decisions have homes, and the folders are ordered fallow zones (#2660).
- That discipline stops at the desk. memory/ (126 files), host/ (69), sources/ (43), matters/, voice src/ (67) and scripts/ (97) are still flat. Inside each there is one zone and no order, so folder-level cycles (memory↔matters↔decisions, host root↔status/) pass the check.
- The biggest debt is half-finished moves to a new model: the `Matter` snapshot behind the matter log, pins in two stores, two wake loops, two holder records, legacy arrival ids, chapter and summary vocabulary, and `lifelog`. Each one leaves "two ways to do one thing".
- Contracts exist but are bypassed by side doors: per-source imports and `isSourceOn("<name>")`, add-on checks spread across memory, tool-name string checks at the door, and setup choices copied into three clients.
- Docs drift from the code: desk.md and the glossary describe retired concepts, architecture.md describes the retired matter store and omits memory/decisions/, and memory.md contradicts architecture.md on the night's read budget.

## 3. Cross-cutting themes

1. **Flat mega-folders, while the desk shows the cure.**
   - memory/ has 126 files (memory-1) and host/ has 69 (host-1).
   - sources/ has 43 (capture-2) and voice src/ has 67 (voice-1).
   - matters/ is a 58-file flat folder (matters overview) and scripts/ has 97 entries (ext-9).
   - Kit LifeConnector has 25 files at its root (clients-7) and Life/DesignSystem is a grab bag (clients-5).
   - The cure already exists: desk's ordered fallow zones (#2660, .fallowrc.json).
2. **Half-finished model migrations leave a second path.**
   - Matters: `Matter` vs `MatterNow` (matters-1, host-2), pins in corrections and the log (matters-2), and two status rules (matters-3).
   - Desk: two wake loops (desk-1) and two holder records (desk-2).
   - Memory: the arrival-id alias (arrival-appointments.ts:99-239).
   - Voice: chapters and summaries (voice-2).
   - Phone: `lifelog` (clients-11).
3. **Contracts bypassed by name.**
   - Sources: `isSourceOn("<name>")` at 9 sites plus about 25 per-source imports (capture-1), and the registry sits in memory (capture missed item).
   - Door: tool-name checks at turn-refusal.ts:47-52 (ext-2), and nine hand-listed writes at door-mcp.ts:159-171 (ext-1).
   - Add-ons: about 9 `hasAddOn` sites (ext-4).
   - Setup choices are copied into the Mac and Windows clients (clients-8).
4. **Schema evolution and scheduling have no single home.**
   - Store migrations live in 4 places: host/migrate.ts (799 lines), archive.ts migrateRevertFix (capture-8), voice-store.ts ad-hoc ALTERs (capture missed item), and desk store steps (the only clean one).
   - Background cadences live in 3 places: watch.ts interval jobs, nightly runNight, and the desk tick (host missed item).
5. **Same concept, two answers.**
   - Integration `isOn` on Mac vs phone (clients-9).
   - Two onboarding state machines (clients-1).
   - Two archive shapes (capture-7).
   - Whole-log fold vs index for a by-id read (matters-4, delete-from-memory.ts:343-347).
   - The owner zone mirrored in the voice server (voice-5).
   - `isMailAddress` living in a send file (capture-1).
6. **Docs and glossary drift.**
   - desk.md:73/102/127 and glossary.md:78/290-291 (desk-3).
   - glossary.md:409-411 matter status (matters missed item).
   - glossary "reader" and "archive" (capture-10).
   - architecture.md: memory row and omitted memory/decisions (memory and host missed items).
   - memory.md:150 vs architecture.md:114/116 (memory missed item).
   - Speech service vs speaker recognition (voice-6).
7. **Hubs and files at the cap.**
   - memory-files.ts: 825 lines, 127 importers. zones.ts: 121 importers, with a disk read hidden in pure math. words.ts: 852 lines.
   - Voice config.ts: 39 importers.
   - Files at 785-800 lines: matrix 800, who 800, decisions 799, migrate 799, replay-matters-migrate 800, question-cases 800, delete-from-memory 796, episodes 791, matter-observer 789, watch 787, draft-send 785.
8. **Policy as booleans and globals.**
   - `isMainSession`/`isOwn`/`isAsk`/`isCompact` flags are interpreted per runtime, and Codex ignores the main-session policy (desk-5).
   - Voice module globals for the zone and switches (voice-4).
   - Descriptor carries 5 boolean flags (capture-6).

## 4. Verified findings by area

Format: [severity][effort] title: fix (refs).

### Capture
1. [H][L] The source contract is bypassed by direct per-source imports and 9 `isSourceOn("<name>")` calls. Promote file bytes, handle aliases and mail ids to Descriptor capabilities, move `isMailAddress` to core or records, and add an imports.test allow-list (message-files.ts:16-17, who.ts:469, gmail.ts:49).
2. [H][M] The registry lives in memory/ and depends on memory internals (memory/sources.ts:23-27 imports message-files, deletions, told-life, agent-source). Split a pure SOURCES list at the sources layer from the memory-side wrappers. This is the root of item 1.
3. [H][M] Exports enter three ways, plus a one-off CLI. Add an `ExportDoor.readKept` hook that the archive loop iterates, make paused-imports iterate descriptors, and stop doors knowing each other (instagram-export.ts:499, whatsapp-export.ts:16/293, host/archive.ts:433-514, paused-imports.ts:12-60).
4. [H][M] The flat sources/ folder has descriptors in a different place per source and non-readers among the readers. Move to per-source folders with `source.ts`, move google-calendar-events to calendar/, and move photo-descriptions next to its writer (messages-app.ts:268).
5. [M][M] matrix.ts sits at 800 lines and mixes reads, login and send, and Gmail imports Apple Mail's MIME parser. Split into bridges/{homeserver,login,send} and mail/mime.ts, and split whatsapp.ts too.
6. [M][M] voice-server/ is a client and writer filed under "sources", with 63 outside importers and its own store migrations. Make it a capability folder with a contract, keep only the descriptor in sources/, and move push and corrections out (voice-store.ts:17-65).
7. [M][M] Descriptor is a flat bag of optional fields, and only `voice` is discriminated. Use a real per-kind union, and replace `retired` plus a missing `read` with `lifecycle` (contract.ts:226-286, github.ts:63/84).
8. [M][L] There are two archive shapes, and the shared one is named `matrixArchive`. Rename it now, unify WhatsApp only with his yes, and meanwhile derive the REVERT_FIX_STORES columns from the schema (archived.ts:251/298, host/archive.ts:310-327).
9. [L][S] The one-time migrateRevertFix runs on every start. Delete it once the log shows it ran (host/archive.ts:336-421, :454).
10. [L][S] The Apple epoch helpers live in the iMessage reader. Move them to apple-time.ts (imessage.ts:24-28).
11. [L][S] "reader" means two concepts, and the glossary's "archive" entry is stale. Add a "source read" word and list every archived store (glossary.md:254/310, architecture.md:232).

Dropped: capture-11 (sources.test.ts:26 already checks both directions).

### Voice capture
1. [H][M] mac-socket.ts is a 472-line closure holding both the dictation watermark and the LLM slot queue. Split it into socket, mac-watch.ts and mac-calls.ts, and drop the legacy ping/pong (mac-socket.ts:1-34, :187, :670).
2. [H][L] The retired summaries pipeline still names and shapes the code, and chapters are still served. Drop chapterLatency and the health field, stop serving chapters/title/TLDR, rename the intelligence tables and runs (his OK), and rename Summaries.swift (status.ts:94, routes/sync.ts:72-113, intelligence.ts).
3. [H][L] src/ is 67 flat modules. Create transcription/, conversations/, voices/, mac/, push/ and ops/ (speakers/ imports ../voice-vectors).
4. [M][M] mac-quiet's main.swift is 677 untested lines carrying the helper's half of the watermark protocol. Move that into QuietCore with tests (skeptic).
5. [M][M] config.ts (39 importers) and diagnostics.ts (590 lines) are grab-bags, with a duplicate hash and a mirrored zoneAt. Split them, and use core/hash `digest` (config.ts:248/259, diagnostics.ts:506-527).
6. [M][M] The zone and the switches are module globals set as a side effect of crash-report code. Make them values owned by services() (config.ts:24, switches.ts:42, diagnostics.ts:529).
7. [M][M] Life's sources/voice-server/ also holds push, speech and corrections imported by desk and host. Keep the readers there and move the rest to its layer (skeptic; voice-server-push.ts importers).
8. [M][M] One process has three names. Settle one glossary word first (glossary.md:447), then rename the folder, env, launchd child and secret (his OK), and rename mac-quiet to mac-helper.
9. [M][S] "dictation" names two concepts in sibling files. Rename to mac-dictation.ts and routes/field-dictation.ts.
10. [M][S] host/voice.ts (738 lines) mixes jobs and CLI, and the owner-only reader lives in a source client. Move readOwnerOnly and readVoiceSecrets to core/secret.ts, and split into voice-jobs and voice-command.
11. [L][M] cutter 728, grouping 702 and naming-queue 647 are near the cap on the archive-correctness path. Split them before the next feature (skeptic).
12. [L][S] Test harnesses (testing.ts 581, job-bench.ts) and vendored plotly sit among the source files. Move them to test-data/ and vendor/, and rename voices/ to voice-map-page/.

Dropped: voice-10 (push-relay's isolation is already pinned by imports.test.ts:526-550).

### Memory pipeline
1. [H][M] memory-files.ts is an 825-line god module with 107 exports and 127 importers. Split it into store/paths, commit, observation-status, corrections, ledger-reads and verdicts, and move latestBy to core.
2. [H][L] Two-way folder imports: about 19 top-level files import matters/ (28 import back), and 15 import decisions/ (19 back). Make the order pipeline → matters → decisions → reads and enforce it with fallow zones (extract.ts:20, instructions.ts:12, index-writer.ts:25, draft-send.ts:22).
3. [H][XL] 126 flat files and one zone (.fallowrc.json:61-62). Create ordered store/, pipeline/, people/, time/, search/, pages/, deletions/, decisions/ and reads/ zones.
4. [M][M] Card code is spread over the top level and decisions/, with decisions.jsonl writers in three places. Move draft*, hand-edit, answered-himself, your-move, needs, access, payment-slip and later-time into decisions/ (memory.md:51-53).
5. [M][M] extract() is 294 lines and episodes() about 283. Split each into planner, runner and result-to-lines (extract.ts:462-755, episodes.ts:502-785).
6. [M][M] words.ts is 852 lines doing five jobs. Split it into source-lines, fetch, hits and chats, and move repliesOwed to open-items.
7. [M][S] architecture.md omits memory/decisions/ and still describes retired files (arrival-reader.ts, links.ts, matter-directions.ts) as current. Fix architecture.md:110/237, glossary.md:266 and the stale arrival-intake.ts:15/30 comments (skeptic).
8. [M][S] The rules contradict each other on the night's read budget: memory.md:150 vs architecture.md:114/116. Name the exceptions in one place (skeptic, from memory-8).
9. [L][S] Names break the rules: home-arrival vs arrival-home, people.ts, moves.ts, about 22 async `xOf` functions, and `zones()`. Merge and rename to readX.
10. [L][S] Files in the wrong layer: move email.ts and source-use.ts to host, tally.ts to scripts, and LIFE_MAIL to core settings (units.ts:26).
11. [L][L] Many files sit at the cap, and zones.ts hides a disk read in pure math (`wall(iso, tz = zoneAt(iso))`, zones.ts:76/91). Make tz explicit and split by job.

Dropped: memory-7 as written (legacyWallStart is live for WhatsApp imports, zones.ts:129-132; the arrival-id alias part is tracked in §6) and memory-8 as written (documented decision; its real point is item 8).

### Matters
1. [H][XL] Live writers and readers round-trip through the retired `Matter` snapshot, losing step text, owes and ids. Make MatterNow the only in-memory shape, have writers emit narrow events with a revision precondition, and shrink matter-legacy and matter-carry to migration code (matter-store.ts:49-66, matter-legacy.ts:236; 30 importers of records/matter-version).
2. [H][L] His pins are written to two stores, and the book reads the step-keyed one. Read pins from the fold, backfill once (his OK), and drop the dual write (correct-matter.ts:531-543, matters.ts:130-200).
3. [M][M] The model stages still read through a full fold: readMattersNow has 13 hot-path callers, and every write folds the log 3+ times. Route by-id reads through readMatterByIdIndexed, keep merges and closed state in the index, and have the gate fold once (matter-store.ts:234/254-283/425, matter-folds.ts:15).
4. [M][M] There are two status rules, displayStatusOf is dead, and the glossary contradicts itself. Delete displayStatusOf now (S), then keep one rule over MatterNow and fix glossary.md:409-411.
5. [M][M] matter-list.ts calls itself "reads only" but holds the desk hand-out gate and worker choice. Split out matter-hand-out.ts and move dueAtOf to matter-state.
6. [M][S] matter-store.ts mixes the writer, the versions history and the hidden-closure gate. Split it into matter-version-history.ts and matter-delivery.ts.
7. [L][S] Adapters translate MatterNow back to Matter for one helper. Make subjectOfMatter take MatterNow (matter-direct.ts:21-31, matter-talk-read.ts:24-41, matter-list.ts:488). This is the cheap first slice of item 1.
8. [L][S] One by-id lookup is done two ways in one expression. Use the index only (delete-from-memory.ts:343-347, skeptic).
9. [L][S] The desk's end check keeps a step-matched fallback and builds the whole book each tick. Prove no assignment lacks matter_id, or backfill by store step (desk/wakes/matter-net.ts:91-110).
10. [L][S] Names collide: matter-folds means merges, and MatterStepNow, MatterNowStep and MatterStep sit side by side. Rename to matter-merges, BookStep and matter-upsert.
11. [L][M] Four files are at 710-789 lines. These shrink with items 1-4. Until then, split matters.ts into book and pins.

Dropped: matters-5 (the replay script is load-bearing while any replay window starts before 4 Dec).

### Desk
1. [H][S] **Bug:** a matter watch can't be cleared from the desk. writeMatterWatch returns early for a time-only or places-only wait and never runs on finish or close, so matter.woke keeps firing on replaced triggers. Emit a clearing watch event (assignment-writes.ts:169-176, matter-carry.ts:44-54) (skeptic).
2. [H][L] Two wake loops test the same set_wait, reconciled by a dedup and a fixed tick order. Keep the matter watch as the only subject for matter assignments, then delete hasAgentEvent and rawMessageIdOf (desk-polls.ts:90-140, host/matter-waits.ts:33-39, arrival-route.ts:166-209).
3. [H][L] Two records say who holds a matter. Choose matter_work or the assignment, and put the reads in one file (move-read.ts:335-349, registered-agents.ts:423-430).
4. [M][S] desk.md and the glossary contradict the code (openOneOffProject, "the fold", a "pure" wake-rule). Rewrite them (desk.md:73/102/127, glossary.md:78/290-291).
5. [M][S] Matter-log writes from the desk are not in memory.md's writer list. Name them there, or route them through one memory-side writer (assignment-writes.ts:177, door/open-matter.ts) (skeptic).
6. [M][M] Retired paths: the skipped DispatchResult, WakeWhy person/meaning, Desk.embedder, the keyless Stop and the matter-net name. Delete them, and narrow (don't delete) the anchor fallbacks (run-agent-turn.ts:168/353, event-queue.ts:21, main-session.ts:634).
7. [M][M] Main-session policy and second-Life handling are booleans each runtime interprets, and Codex ignores the main-session allowlist. Resolve them once into Agent data (`tools`, `isolation`, `purpose`) (contract.ts:108-112/148, session-runtime.ts:274-280).
8. [M][S] Session assembly sits in settle-agent-turn.ts, close is split across 3 files, and `Desk` lives in the write module. Move them (settle-agent-turn.ts:107-178, recover-agent-turns.ts:91, desk-writes.ts:39).
9. [M][M] runAgentTurn takes 7 optional hooks, used in disjoint halves by 2 callers. Give it two entry points over the shared core, and slim answerNow (run-agent-turn.ts:170-209, main-session.ts:453-579).
10. [L][S] pi-runtime.ts is a grab-bag. Move Claude-file reading to claude-settings.ts and the provider to pi-provider.ts, and make piLaunchOf pure.

Dropped: desk-9 (life-entry.ts and the wake-rule zone are documented; the rest is cosmetic).

### Host and foundations
1. [H][L] host/ is 69 flat files in one zone with two-way root↔status/ imports. Move the four *-health files into status/ first, then create integrations/, reads/, doors/, outputs/, jobs/ and cli/ zones (.fallowrc.json:77-78, status/snapshot.ts:13-25, report.ts:29-30).
2. [H][L] `Matter` (records/matter-version.ts, labelled legacy) is still the live type, and the live enums share its file. Move the enums out and migrate readers to MatterNow (same work as Matters 1).
3. [M][M] runNight runs its steps three ways, and the same .catch is copied outside it as well (nightly.ts:272-449). Make the night an ordered `{name, run, isFatal, isOn}` list.
4. [M][M] Three schedulers (watch.ts:547-763 intervals, nightly, desk tick) with no table of what runs when. Give watch an ordered job list and document the cadences in one place (skeptic).
5. [M][S] architecture.md's memory row still calls matter versions the store (skeptic). Fix it in the same PR as the Matters work.
6. [M][S] matter-waits.ts is a matter-log writer filed in host. Move it to events/ (matter-watch.ts).
7. [M][S] Write doors and the CLI import the MCP transport (ToolCall) and a connector tool file. Move ToolCall down, put askDesk in asks.ts, and move readRepoFolder to a read file (correct-matter.ts:49, cli.ts:52, coding-worktree.ts:8).
8. [M][M] The CLI is a 444-line literal with inline flows, plus a second dispatcher in command.ts. Use per-module `xCommand`s, and rename to memory-command.ts.
9. [L][S] core/ holds host-only and desk-only code. Move service.ts and owner-changes.ts to host, and session-exchanges.ts to desk/runtimes after checking pi's loader.
10. [L][S] records/ holds wire and UI contracts. Widen its doc row, or add a wire/ zone (downgraded: the shared JSON is deliberate, design-catalog.ts:6-8).
11. [L][M] migrate 799, watch 787, nightly 776 and setup.js 1,038 lines. These shrink with items 3, 4 and 6 and the step deletions.

Dropped: host-7 as written (no evidence of which steps ran; don't build a second framework. Confirm on the install, then delete). host-8 kept only as item 10.

### iPhone and clients
1. [H][L] Two onboarding surfaces keep diverging copies of one access-step state machine. Move it into one model in OnboardingStore or Kit (OnboardingView.swift:43-45/435, OnboardingFlowView.swift:43-52/426).
2. [H][M] RootView is a 617-line router with untested branching. Move route dispatch to one type with the pairing check done once, and move destination choice into Kit (RootView.swift:201-255, :434-475).
3. [H][M] The PairOffer coordinator lives in a Settings view file and is untested. Move it to Connector/ or Kit with tests (PairingCard.swift:12-176).
4. [M][M] DecisionNotification is a 30-function namespace, and its stamp check guards non-decision routes. Split out PairingStamp and PushedCards (DecisionNotification.swift:122/362/400).
5. [M][M] DesignSystem is a grab bag exempt from the caps, the exemptions name dead paths, and DictationField reaches SyncStore and ServerAPI. Move the screen code out and fix the exemptions (design-system.test.ts:16-22, DictationField.swift:83/177).
6. [M][M] Setup choices are copied in the Mac app, the Windows page and a dead `fallbackLocalLanguages`. Serve them from the helper (SetupWindow.swift:111-119, setup.js:25-48/205-230, SetupLanguages.swift:7).
7. [M][S] Two Integration models give `isOn` opposite meanings. Pick one meaning or have the server send it (LifeAppWire/Integration.swift:35 vs Kit Integration.swift:41).
8. [M][M] LifeConnector holds phone permissions and UI catalogs at a flat root. Add subfolders, and move PhoneAccess out (Onboarding.swift:32).
9. [M][S] Link routing (ScreenLink, LinkAction) lives in Kit's Incidents module. Move it to its own module (Incidents/LinkAction.swift:1-40) (skeptic).
10. [M][M] The 21k-line app target has no unit tests. Enforce "screen decisions move into Kit as tested pure types" (project.yml:413).
11. [L][S] SetupParts.swift is 744 lines with a Decodable outside LifeAppWire. Split it up.
12. [L][S] The retired "lifelog" root is a repeated literal. Add one PhoneStorage.root constant now and rename on disk later (his OK) (LifeStore.swift:95, Restore.swift:25-69).

Dropped: clients-4 (two credentials are the documented voice boundary; the shared step is covered by item 3).

### Extension points
1. [H][L] Four tool shapes, a hand-kept list of nine door writes tied only by a test, and `surfaces` restated on 22 reads. Use one LifeTool record filtered by surface and role, with `reads` as the default for read access (mcp-tool.ts:61-80, shared-write.ts:57-77, door-tool.ts:16-31, door-mcp.ts:159-171).
2. [M][M] Door admission matches tool names, and the re-check repeats name literals. Declare a `gate` on each tool and keep one in-transaction admit step (turn-refusal.ts:47-52, door-mcp.ts:123/139, work-tools.ts:65/94).
3. [M][S] The plugin↔desk wire is defined twice, imported by a deep relative path, and the plugin hard-codes the doors dir (a silent breakage risk). Export Door, SESSION_ID and the dir from hooks/door.ts and use a workspace alias (door-keys.ts:29/37, door.ts:63/67, send-guard.ts:10).
4. [M][M] The main-session endpoint is a 6-way union keyed by which field is present. Use a discriminated `kind`, which also touches the phone (main-session-wire.ts:209-232, desk-door.ts:72-91).
5. [M][M] scripts/ has 97 entries, and two files sit at exactly 800 lines. Create check/, replay/, release/, design/ and bench/, and update the check-scope paths.
6. [L-M][S] Add-ons have about 9 hand-wired sites and a stale comment. Fix core/add-ons.ts:5 and loop over personal's night steps. No full registry.
7. [L-M][S] `tool()` is 137 lines. Extract the caller and progress builder (mcp-tool.ts:264-400).
8. [L][S] The tick's agent-change applier sits in door/. Move it to assignments/ and rename `start` (agent-changes.ts, desk-tick.ts:119).
9. [L][S] A stale connector header and string surgery on URLs. Add `doorUrlOf`, and rename the near-synonym predicates (mcp.ts:21-23, connector-reads.ts:13-21).
10. [L][S] Desk concepts (DoorRole, the door replay rule) live in host. Move them with item 1 (shared-write.ts:38-40, mcp-tool.ts:353).

## 5. Fix plan (independent workstreams, by value and risk)

Strict = AGENTS.md strict path (plan review, never fast). Owner OK = needs his yes on the list. The 8 Dec "yes to the whole legacy-migration batch" covers workstream J's kind, but new items still go on the list.

| # | Workstream | Contents (in order) | Strict? | Owner OK? |
|---|---|---|---|---|
| A | **Guards and docs** (cheap, first) | Folder-level cycle check for memory↔matters↔decisions and host root↔status. imports.test allow-list for sources/ outside the contract. Remove dead design-system exemptions. Doc fixes: Desk 4, Matters 4's glossary, Memory 7 and 8, Host 5, Capture 11, Voice 8's glossary word. Delete displayStatusOf. | No | No |
| B | **Desk: one wake loop, one holder** | Desk 1 (bug) → 2 → 3 → 5 → 6 → 8 → 9 → 7; Matters 9; Host 6 (matter-waits to events/). | Yes: desk/, memory writers | Yes, if a store step drops a column or backfills matter_id |
| C | **Matters: one shape** | Matters 7 → 8 → 3 → 1 (with Host 2) → 2 → 5, 6, 10, 11. | Yes: memory writers | Yes: the pins backfill into the log |
| D | **Memory seams** (after C) | Memory 2 (zones) → 1 → 4 → 3 → 5, 6, 9, 10, 11. | Partly: draft-send, decisions.jsonl writers | No |
| E | **Capture contract** | Capture 2 (registry split) → 1 → 3 → 7 → 4, 5, 10 → 8 (rename only) → 9. | Partly: each source's `send` when files move | Yes, only for WhatsApp archive-shape unification (archive invariant) |
| F | **Voice server** | Voice 1 and 4 (privacy: watermark split plus QuietCore tests) → 9 → 5, 6 → 7 (with Capture 6) → 3, 10, 11, 12. | No (voice wire fixtures for the chapters change) | Yes: intelligence table renames, stop serving chapters, speech-service secret rename |
| G | **Host shell** | Host 1 (status/ first, then zones) → 3, 4 (one step-list shape for night and watch) → 7, 8, 9, 10; delete confirmed-run migrations and migrateRevertFix (Capture 9). | Yes: host/http (ToolCall move), migrations | No (deleting steps already run is not a data change) |
| H | **One tool definition** | Ext 1 → 2 → 10 → 3 → 7, 8, 9; Ext 4 with the phone; Desk 7 (Codex main-session policy); Ext 5, 6. | Yes: host/http, desk/door, send-guard | No |
| I | **iPhone and Mac** | Clients 3 → 2 → 4 → 1 → 5 → 9 → 8 → 7 → 6 → 11 → 12 (constant only) → 10 as the ongoing rule. | No | Only the lifelog on-disk rename (J) |
| J | **Data migrations batch** (one list) | Arrival-id alias (memory, §6). Pins into the log (C). matter_id backfill (B). Voice intelligence tables (F). Speech-service secret (F). lifelog storage and export format (I). WhatsApp archive shape (E, separate explicit yes). | Yes | **Yes, all** |

Order: A → B and C (C before D) → D. E, F, G, H and I run in parallel. J is one consolidated list for his yes, run from the app under the lock.

## 6. Since the last audit (8 Dec → 9 Dec)

| Area | Old | New | Fixed | Still open | Worse or new |
|---|---|---|---|---|---|
| Capture | 6.5 | 6 | 1 registry slimmed (memory/sources.ts 662→263, readers export descriptors). 2 call name-branches (line-calls.ts gone). 6 voice-server.ts god file (split into voice-server/). 9 GitHub `isWorkTracker` gone. 4 mostly (`bridge`/`integration` fields on the descriptor). | 3 name branches (now 9 `isSourceOn("name")`). 5 exports three ways. 7 flat folder (matrix 800, mail 738). 8 positional args not re-checked. | Registry still in memory with internals (new). voice-server/ is a misfiled client with 63 importers. Two encodings of "retired". |
| Voice | 6 | 6 | 4 people.ts and schema caps (speakers/, exceptions gone). 5 thin-phone kept and foldered (owner). 7 jobs.ts 798→496. 9 hearClip (hear-routed.ts). 12 `rechecked` gone. | 1 flat src. 2 summary vocabulary. 6 three names. 8 owner zone mirrored. 9 dictation naming. 10 config grab-bag. 11 helper socket untested (main.swift 677). 13 host/voice.ts 738. 3 frozen chapter units not re-checked. | mac-socket two-protocol closure (new finding). |
| Memory | 5 | 5 | None verified. | 1 memory-files (825/107/127, unchanged). 2 memory↔matters. 3 flat (126). 5 arrival-id alias (open despite the 8 Dec yes). 6 decisions seam. 7 god functions. 8 accent folding (NFD in about 8 files) and words.ts 852. 9 tally, LIFE_MAIL. 11 names. 4 and 10 not re-checked. | Two-way decisions/ imports and doc omissions now visible. |
| Matters | 5 | 5 | None verified. | 1 snapshot working type (30 importers). 2 round-trip loss. 3 status twice. 4 two write paths. 5 whole-log folds (13 hot callers). 6 migration code in live files. 7 flat. 8 names (probably_done in matter-filter.ts). 9 step fallback. | Pins in two stores (new). Glossary self-contradiction. |
| Desk | 5.5 | 6 | 1 store owned by desk-store/. 3 wake rule (wakes/wake-rule, wake-due). 4 mesh (#2660 ordered zones, assignments/). 6 desk-clock gone. 7 STORE_STEPS. 8 desk/decisions/. 9 runtimes split. 5 partly (MAIN_TOOLS gone, roles declared). | 2 #2443 docs and legacy anchors. 10 answerNow long. 5 tool-name refusals. | Two wake loops and two holder records exposed. **Watch-not-cleared bug.** |
| Host | 5 | 6 | 1 desk read model moved out. 5 mcp.ts 780→160 with tools/ families. 7 llm.ts 792→292 with providers/. | 2 flat (80→69). 3 migrations each start (narrowed). 4 runNight. 6 session-exchanges in core. 9 command.ts name. 8 fixtures not re-checked. | Three schedulers. Stale matter-store doc. |
| iPhone and clients | 6.5 | 6.5 | 6 Wire target. 10 FieldDictation module. 11 Life/ folders (Root, Connector, Onboarding...). 7 LifeUI target. 3 likely (AskViewResolution in Kit). 8 partly (LifeAppWire with fixtures). | 4 no app tests and LifeStore. 5 DesignSystem I/O (DictationField). 9 lifelog. 1 not re-checked. | Two onboarding machines, RootView router, PairOffer misfiled, Integration `isOn` split (new). 2 two pairings: now judged by design and dropped. |
| Extension points | 6 | 6.5 | 1 nine writes defined twice (sharedWrite). 3 lifecycle out of door/ (assignments/). 9 t3-life-poc deleted (#2583). 2 partly (MAIN_TOOLS gone). | 2 name lists (CONNECTOR_WRITES, turn-refusal names). 4 plugin relative import. 5 add-on gate. 10 tool() (now a 137-line function). 7 skills not re-checked. | scripts/ grew (counted 49 then, 97 entries now). Four tool shapes plus the door hand list. |

Net: workstreams 2, 3, 4 (partly) and 9 (partly) from the 8 Dec plan landed, mostly in the desk, host and extension areas. Workstream 5 (matters) and workstream 6 (memory) have not started, so those two areas stand still at 5.