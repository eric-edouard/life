# Life repo: verified architecture audit (origin/main dcde58ed6)

## 1. Ratings

| Area | Auditor | Skeptic | Final /10 | Why |
|---|---|---|---|---|
| Capture (sources/, apify, web-search, payments, todo-list) | 6.5 | 6.5 | **6.5** | The layering and the send and to-do contracts are strong. Adding a source still means editing two registries, and about 6 call sites branch on source names. |
| Voice capture (voice server, Mac helper, speech service, host/voice.ts) | 6 | 6 | **6** | The boundary is clean and enforced, and services.ts is a real composition root. src/ is flat, the summary and chapter vocabulary is dead, and one process has three names. |
| Memory pipeline (memory/ minus matters/) | 5 | 5 | **5** | Files are well commented and tested, but 126 flat files have no seams. memory-files.ts is a hub with 127 importers, memory/ and matters/ import each other, and deletion is applied by convention. |
| Matters (memory/matters/) | 5 | 5 | **5** | The event log, its fold and the index are good. The retired `Matter` snapshot is still the working type, model fields are lost on the round trip, and "is it open" has three answers. |
| Desk (desk/) | 5.5 | 6 | **5.5** | There is one turn path and a clean runtime contract. The store is split across layers, #2443 is half done, the wake rule is spread over 3 folders, and the subfolders form a mesh. |
| Host and foundations (host/, core/, records/, models/, personal/) | 5 | 5 | **5** | The lower layers are pure and checked by fallow. host/ is 80 flat files, and about 7k of its lines are the desk's read model pushed down so host can read it. |
| iPhone and clients (ios Kit/Life/extensions, apps/mac) | 6 | 6.5 | **6.5** | The Kit/app split, the wire fixtures and the design caps hold. There are two owners of "what is open", two pairings, extensions built from hand-picked files, and an untested Mac app. |
| Extension points (connector, door, plugin, add-ons, skills, scripts) | 5.5 | 6 | **6** | There is one `tool()` wrapper, one send guard and shared writers. Nine write tools are described twice, roles are checked by tool-name strings, and both tool surfaces are closures close to 800 lines. |

## 2. Overall: 5.5 / 10

- The layer rule (core → records → models → memory → personal → host → desk) holds everywhere and is enforced. That is the repo's real asset.
- Inside each layer the folders are flat and have no seams: sources/ 44, voice src 73 (+19 routes), memory/ 126, matters/ 28, host/ 80, desk/runtimes 28, scripts/ 49. Filename prefixes stand in for folders, and folder-level cycles (memory↔matters, door↔main-session, store→door) pass a check that only sees file cycles.
- The desk's store has no single owner. Its schema and writers are in desk/store, while its row types, readers, rules and the events feed are in host/ (95 imports of desk-read from desk). That is the largest structural misplacement in the repo.
- Legacy and compat paths outlive the "no pilot users: clean path" and "best architecture over migrations" rulings. Examples: the `Matter` snapshot as the working type, legacy arrival ids, the Personal agent and `project`, chapters and summaries, `lifelog`, `rechecked`, migrations re-run on every start, and the retired GitHub source.
- Rules are kept by convention, not by structure: "never branch on a source's name", deletion applied at read, roles checked by tool-name strings, write-ness kept in a hand list, and the 800-line cap dodged through exceptions, files at 795-800 lines, and lines over 1,500 characters.

## 3. Cross-cutting themes

1. **Flat mega-folders with prefix clusters.** sources/ (capture-7), voice src/ (voice-1), memory/ (memory-1), matters/ (matters-7), host/ (host-2), desk/runtimes and test files at the desk's top level (desk-9), scripts/ (ext-9), and the root of iOS Life/ (ios-10). Same cure everywhere: subfolders named for what they do, plus a fallow zone for each.
2. **The desk store's model lives in the wrong layer.** desk-1 and host-1 are the same finding seen from two areas: host/desk-read.ts:31, desk-shape.ts, move-read.ts, events*.ts; two openers in desk-store.ts:344 and desk-read.ts:713; raw SQL in 9 host files. desk/door/agent-actions.ts holding the assignment lifecycle (desk-5, ext-3) is the same problem one layer up.
3. **Legacy paths kept against the clean-path ruling.**
   - The matters snapshot (matters-1, 6, 9).
   - Arrival ids (memory-7, arrival-appointments.ts:99-240, which still shapes live matching at :169-181).
   - #2443 leftovers (desk-2, agent-changes.ts:382-391).
   - Chapters in the voice server and in Life's units (voice-2, units.ts:178, gather.ts:101).
   - `rechecked` (schema/index.ts:402).
   - `lifelog` (ios-9).
   - The relationshipReads strip (settings.ts:373).
   - migrateRevertFix (archive.ts:337).
   - 8 migrations run on every start (migrate.ts:780).
   - GitHub (capture-9).
4. **Names and string lists instead of capabilities and data.**
   - Source-name branches: bridged.ts:599, memory/sources.ts:225, units.ts:461-487, passages.ts:42, integrations.ts:175, contact-people.ts:185, payment-slip.ts:32, nightly.ts:198, naming-day.ts:131.
   - Role by tool name: turn-refusal.ts:166.
   - Write-ness in a hand list: core/names.ts:38 CONNECTOR_WRITES.
   - Data-ness by name prefix: door-mcp.ts:172.
   - None of these has a guard test.
5. **The same concept worked out two or more ways.**
   - Matter status three ways (matters-3) and the raising-line guard twice (matter-state.ts:510 and matter-events.ts:242).
   - Accent folding six times (memory-6).
   - The owner-zone rule on both sides of the voice boundary (diagnostics.ts:505 and zones.ts:40).
   - Nine write tools defined twice (ext-1).
   - Hand-copied wire models on the Mac (ios-8).
   - Two phone pairings with two fences (ios missed item).
   - Two registries per network (capture-3).
   - Exports entering three ways (capture-5).
   - Two matter write paths (matters-4).
6. **The size cap is gamed.**
   - Cap exceptions in imports.test.ts: voice-server.ts 840 (:77), people.ts 1,177 (:63), schema 1,064 (:64), jobs.test 1,102.
   - Files sitting at 795-800 lines: migrate 799, jobs 798, mail 797, matrix 800, who 800, replay-matters-migrate 800, question-cases 799.
   - mcp.ts has 34 lines over 300 characters.
7. **Test fixtures in production folders.** sources/store-fixtures.ts, payments/backend-fixture.ts, memory/record-fixtures.ts, decisions-test-inputs.ts, matters/test-matters.ts, host/http/mcp-phone-reads-fixture.ts, mcp-test-harness.ts, wire-fixture.ts, core/aura-fixture.ts, and the desk fakes. test-data/ already exists for these.
8. **Naming drift from the glossary.**
   - speech service / identity / speaker recognition (voice-7).
   - summaries and chapters (voice-2).
   - card vs decision, as in readCard (desk-8).
   - fold vs merge, and "Now" meaning four things (matters-8).
   - probably_done vs ending_unconfirmed.
   - dictation meaning two things (voice-3).
   - people.ts vs who.ts (memory-10).
   - `polling` where the rule wants `isPolling` (host-9).
   - glossary.md:378, which contradicts the code.

## 4. Verified findings by area

Format: [severity][effort] title: fix (refs).

### Capture
1. [H][M] Descriptors are assembled in memory/sources.ts (662 lines, about 60 imports), away from their readers, in two styles: each reader exports its own Descriptor, as `bridgedSource` already does, and the registry becomes an ordered list (memory/sources.ts:105-466, bridged.ts:584).
2. [H][M] Calls are handled by name branches across four layers, with four `readEnded*` functions: make `callNotice` Network data, delete line-calls.ts, and have the WhatsApp reader emit a reconciled `phoneCall`. Move callSpanOf's rule and its regression cases with it (line-calls.ts:13, bridged.ts:599, units.ts:461-487, passages.ts:42).
3. [M][M] Setup, reach and features branch on source names in at least 6 call sites, with no guard: add descriptor capabilities (`setupBy`, `truthHandle`), derive reach's APPS from `chatLinkOf`, ask "is the photos source on" rather than its name, and add a test that fails on `.name === "<source>"` outside sources/ (integrations.ts:175, contact-people.ts:185, payment-slip.ts:32, nightly.ts:198, naming-day.ts:131, reach.ts:44).
4. [M][S] Two registries per network, joined by name: add `bridge?: Network` and always set `integration` on the descriptor (integrations.ts:114, :514, archive.ts:312-328).
5. [M][M] Exports enter three ways: give the descriptor one `exports: {detect, copy}` part and a single `bun life import`. Keep `archive whatsapp` (an archive-store write) separate (imports.ts:249, :337, archive.ts:434-515).
6. [M][M] voice-server.ts is a god file at 840 lines with 41 exports, pinned by a cap exception: split it into sources/voice-server/ (contract, feed, store, places, corrections), move pushIdOf to core/push.ts, and delete the exception (imports.test.ts:77).
7. [M][M] sources/ is a flat grab-bag (matrix.ts 800, mail.ts 797, fixtures included): create bridges/ (split matrix into homeserver, bridge-login, send), mail/ (mime.ts out of mail.ts), voice-server/ and apple/. Move store-fixtures and payments/backend-fixture to test-data/, and export the openStore and toAppleNs helpers deliberately.
8. [L][S] Positional `undefined` threading, with `before` in a different position per reader: make every reader `(since, before?, deps={})` and give readArchived an options object (memory/sources.ts:156, :218, :297, :384, archived.ts:126).
9. [L][S] The retired GitHub source keeps `isWorkTracker` alive: make it stored-only like git once its units' text is confirmed, delete github.ts and the `isWorkTracker` checks, and file a debt issue for migrateRevertFix (contract.ts:165, events.ts:730, arrival-gate.ts:42, archive.ts:337).

### Voice capture
1. [H][L] src/ is flat (73 files plus 19 routes, about 18.7k lines): create domain folders capture/, transcription/, conversations/, speakers/, voice-naming/, mac/ and upkeep/, rename voices/ to voice-map-page/, and add a routes→domains imports test.
2. [H][M] The summary and chapter vocabulary has outlived the feature: rename the state and the roll, drop `chapterLatency` and `lastSummaryAt`, and rename Summaries.swift to ModelSignIn. The `summarized` state change is a wire change, so update Kit and the fixtures in the same PR (voices-call.ts:7-16, conversation-state.ts:66/161, status.ts:94/143/237, latency.ts:67).
3. [M][M] Frozen chapter units form a second voice-unit shape inside Life's memory (skeptic): fold them into conversation-day units with one migration, with his OK (units.ts:178-181, gather.ts:101-143, words.ts:177, delete-from-memory.ts:445).
4. [M][M] people.ts is 1,177 lines and the schema 1,064, both cap-listed: split into a speakers/ folder (samples, profiles, recognize, upkeep, owner-actions), split the schema by table group, and remove both exceptions.
5. [M][M] The thin-phone pipeline (2,178 lines) is a second port of Kit's rules for a parked Android client: decide to delete it (and record that in docs/decisions.md) or own it in a thin-phone/ folder (page-rules.ts:1-5, apps/voice-server/AGENTS.md:16).
6. [M][M] One process has three names (speech service, identity, speaker recognition): rename to the speech service across the folder, env vars, launchd child, port and secret with a settings migration on his OK, rename mac-quiet to mac-helper, and give the transcriber switch one name (host/voice.ts:51-61, :149, :217).
7. [M][M] jobs.ts is 798 lines with its worker as a 400-line closure, and its tests sit at 783-800: move the webhook and reconcile code to scribe-webhook.ts and split the tests along the same seams.
8. [M][S] Owner-zone logic is duplicated across the boundary, and the voice server bounds his days itself (skeptic): move zoneAt into core/, or name this as a deliberate exception (diagnostics.ts:505-531, config.ts:20-38, people.ts:882).
9. [L-M][S] Hearing a clip is orchestrated twice inside routes, and "dictation" names two concepts: add `hearClip` with the claim as a parameter, and rename src/dictation.ts to mac-dictation.ts (routes/voice-notes.ts:79-130, routes/dictation.ts:72-130).
10. [L][S] config.ts is a grab-bag: keep it to env and tuning, move singleFlight and uuidOf out, and give the owner zone one module.
11. [L][M] The Mac helper socket is kept in step by hand, and the Codex home is hardcoded in Swift: add fixtures/mac-socket frames, move the Helper logic into QuietCore, and pass the Codex home through the env (Summaries.swift:6-10, host/voice.ts:527).
12. [L][S] Dead `rechecked` column and an upgrade of Life's voice store: drop the column in a migration (his OK) and delete the store upgrade. Remove the chapters table once rollback is impossible (schema/index.ts:402, voice-server.ts:205-207).
13. [L][S] host/voice.ts (738 lines) mixes the launch env, secrets, status and CLI: split into host/voice/{launch,jobs,cli}.ts.

Dropped: voice-5. The split between the server's roll and Life's voice naming is documented at glossary.md:224.

### Memory pipeline
1. [H][L] memory-files.ts is a god hub (825 lines, 107 exports, 127 importers): split into memory-paths, per-record store readers, observation-status, ledger-read and commit-memory, and move latestBy to core. Do this first.
2. [H][L] memory/ and matters/ import each other (19 files one way, 24 the other): order pipeline/people/places/store ← matters ← cards ← reads, raise the files that read matters, and add fallow zones.
3. [H][XL] 126 flat files doing about 11 jobs, with 114 files imported directly from above: create pipeline/, people/, places/, appointments/, pages/, deletions/, cards/, reads/ and store/, after items 1 and 2.
4. [M][L] Deletion is applied at read by convention in 53 files, and readObservations and readEpisodes return raw rows: add a lint-style test against raw reads first, then make the store readers the gate where layering allows (memory-files.ts:133-141, :216, :232).
5. [M][M] Compat path for legacy arrival ids, which also drives live matching: one migration rewriting ids and published windows (his OK), then delete the legacy functions and legacyWallStart, plus the stale arrival-reader mentions (arrival-appointments.ts:99-240, :169-181, zones.ts:118, arrival-intake.ts:13/29).
6. [M][M] The decisions seam leaks: move draft*, hand-edit, answered-himself, your-move, opening-part and needs into decisions/ (or cards/) so every decisions.jsonl writer is in one folder.
7. [M][L] God functions, with 4 files at or over 800 lines: break extract() (293 lines) and episodes() (264) into phases, give each BUILDERS kind its own file, and split words, units and who (extract.ts:462, episodes.ts:468, decisions.ts:208).
8. [M][M] units.ts and words.ts are grab-bags, and accent folding is written 6 times: add one `foldedOf` in records/, split units into unit-building and call-lines, split words into model-lines and search hits, and review the 4 ponytail notes in units.ts and in draft-send.ts.
9. [M][S] Misplaced files: spends.ts to models/, access.ts and screen-blocks.ts to host/, tally.ts to scripts/, fixtures to test-data/. email.ts stays, since architecture.md:237 assigns it to memory, but LIFE_MAIL leaves units.ts:25.
10. [M][S] memory/ owns personal/'s storage paths (skeptic): move HISTORIES and historyPath into personal/ (memory-files.ts:86-89).
11. [L][S] Confusing names: merge home-arrival.ts into arrival-home.ts (later-until-home.ts), rename people.ts to inferred-people.ts, and split who.ts.

### Matters
1. [H][XL] The retired `Matter` snapshot is the working type (60 importers vs 20), and every write and read converts through "legacy" functions: make `MatterNow` the one shape, have the observer's reducers return events, delete matterOfNow, matterNowOfLegacy and the legacyEventsOf diff, and dismantle matter-state.ts (613 lines) (matter-legacy.ts:93/238, matter-carry.ts:351, matter-store.ts:49-88).
2. [H][M] The round trip loses `benefit` and `delayCost` and makes up `endingAskedAt`, `policyHash` and `matterKey`: either carry them in events or drop them from the prompt (a prompt bump, his OK), and add a field-preservation test now (matter-carry.ts:164-178, matter-legacy.ts:213-245, prompt v11:134).
3. [H][L] "Is it open" has three derivations plus a nightly patch: one status function over MatterNow, a `step_ended` event written when a step ends, then delete close-retired-matters.ts, legacyLifecycleOf and isBeyondRaised (matter-events.ts:356, matter-legacy.ts:32, matters.ts:574-610).
4. [M][M] Two write paths into one log, with admission applied only on one: a single appendMatterEvent(s) API. Moving the offer mark to its own `notified` event is a cheap first step (arrival-route.ts:413, matter-store.ts:328).
5. [M][M] Seven read entry points, and some fold the whole log: findMatter through readMatterByIdIndexed with a whole-log fallback for closed matters, make projectMatterLog private, and add an import guard (open-matter.ts:114, gate.ts:454, matter-store.ts:425).
6. [M][M] Migration-only code sits in the live files: move it into host/matter-log-move.ts with a dated deletion and a debt issue (matter-carry.ts:373-528, matter-store.ts:97-215, migrate.ts:790).
7. [M][M] Flat folder with 4 files near the cap: store/, observe/ and book/ (after item 1), rename matters.ts to matter-book.ts, move matter-eval.ts (whose header promises diffing that does not exist) to scripts/ and test-matters.ts to test-data/.
8. [L][S] "Now" and "fold" are overloaded, the glossary contradicts the code, and probably_done lingers: rename readMatterNow to readMergedInto and matter-folds.ts to matter-merges.ts, fix glossary.md:378 (liveMatterBook, ending_unconfirmed), and remove probably_done from comments (decisions.ts:231, decision-context.ts:71).
9. [L][S] The step-ref hold fallback and the `project` column have no D1 date: backfill matter_id (a store step, his OK) or link the fallback to #2061 (held-matters.ts:4-36, desk-read.ts:473).

### Desk
1. [H][L] The store is split between desk/store and host/ (see Host 1): one desk-store module below host owns the schema, types, readers, writers, shape checks and steps, with one opener (desk-store.ts:344, desk-read.ts:713).
2. [H][L] #2443 is half done (agent.project, role personal, agentForOf, stale docs, the old-form agentChange compat path): delete them, drop the column and role through a store step (his OK), rewrite desk.md and the glossary, and point the agentForOf callers (matter-list.ts:518) at selectWorkerOf (desk-store.ts:84/102, agent-changes.ts:79-98/382-391, mcp.ts:534, desk-clock.ts:667).
3. [H][M] The wake rule is spread over door/, wakes/ and the clock: move it into wakes/wake-rule.ts and wakes/wake-due.ts (agent-wait.ts:42-201, steer-running-turns.ts:39-110, desk-clock.ts:430-664).
4. [M][L] The subfolders form a mesh, and agent-actions.ts (780 lines, 44 imports) is the assignment service misfiled: declare a folder order in fallow, add desk/assignments/ and desk/decisions/, move send-guard below, and move writeDoorFile out of the store (desk-store.ts:29-30).
5. [M][M] Every agent gets all 31 tools, and roles are refused by name: choose tools by role at registration and keep only turn-state refusals (see Extension points 2).
6. [M][M] desk-clock.ts is a god file whose tick doc has drifted: desk-tick.ts lists the steps only, and the polls and dispatch go to wakes/.
7. [M][S] A store step is edited in four places: an ordered STORE_STEPS registry (with stepMatterWork's inline predicate in it), a derived isOldShape, retired old steps, and a report when the helper parks with the lock held (desk-helper.ts:112-152).
8. [L][M] Decision logic has no home: create desk/decisions/ (gate, spending stop, ask and withdraw, answer polling), and rename readCard and cardId.
9. [L][S] runtimes/ is flat with fakes mixed in: split into runtimes/{claude,codex,pi}/, with fakes and test helpers in desk/test-support/.
10. [L][M] Long turn functions, and a reminder send inside settlement with an admitted race: split answerNow, and make the reminder its own turn step (main-session.ts:370-550, settle-agent-turn.ts:~439).

### Host and foundations
1. [H][XL] About 6.9k lines of the desk's read model live in host/ (desk-read, desk-shape, move-read, events*, agents-now, asks, life-thread...), and desk imports 47 host files: add a new zone between personal and host and keep desk/store as the only writer. This is the same work as Desk 1.
2. [H][L] host/ is 80 flat files covering 7+ concerns: create cli/, jobs/, integrations/, decisions/, outputs/, reads/ and events/ (six event files) after item 1, and update architecture.md:239.
3. [M][M] One-time migrations pile up and run on every CLI start under the lock: give each step a dated id, have a sweep flag old ones, and delete steps that have run. Keep desk store steps a separate mechanism (an AGENTS.md invariant), and move the run off every command's path (migrate.ts:780-799, cli.ts:596).
4. [M][M] runNight is 188 lines with three failure policies chosen inline: make the night an ordered steps array with `onFail` as data and a shared context (nightly.ts:577-765).
5. [M][M] Connector tools are registered in two styles, and mcp.ts is 780 lines with 34 lines over 300 characters: give each tool family its own registrar file with a reads/writes flag, move descriptions out of the closure, and add a line-length cap (mcp.ts:228-718).
6. [M][S] core/ and models/ hold desk-only code, and core is voice's import surface without saying so: move session-exchanges and the agent-context knobs to desk (piRouteOf stays in models), and document or isolate the core files voice may import.
7. [M][M] models/llm.ts is 792 lines and holds every provider: create models/providers/{claude,codex,api}.ts and quota.ts. event-poll and channel-events-poll are a concept split, not debt.
8. [L][S] Test fixtures and harnesses sit in production folders: move them to test-data/connector/.
9. [L][S] Generic names: command.ts to memory-command.ts, health.ts to watch-health.ts (`isPolling`), events.ts to connector-events.ts, and move relation-words.ts into memory/.

### iPhone and clients
1. [H][L] Two owners of "what is open" (the OutsideThread path and ThreadAsks.openedAskStack, with VoicesRow also mutating it): one navigation truth, with the opened ask derived from the door path and the settled and evidence flags kept on the Shown entry (OutsideThread.swift:82, ThreadAsks.swift:18-110, VoicesRow.swift:142/156).
2. [M][L] Two pairings and two fences for one Mac (DeviceToken with SyncStore's generation, LifeToken with PairingGeneration), and two pair flows (skeptic): one pairing record and one generation (SyncStore.swift:282/468, LifeStore.swift:739).
3. [M][M] AskFullScreenView holds a resolution state machine as four flags: add a Kit `AskPage` with a Phase enum and test it (AskFullScreenView.swift:45-49, :326-366).
4. [M][L] LifeStore (764+155 lines) mixes reads, actions, offline and pairing, and the app has no unit-test bundle: split along its MARK sections, move decisions into Kit, and add a small app test bundle.
5. [M][M] Global ServerClient.production and LiveWords.shared bypass the pairing fence, and DesignSystem does network I/O: SyncStore vends the fenced client, FieldDictation receives its `words` closure, and the DEBUG offline wiring is written once (SyncStore.swift:515-542, DictationField.swift:82/168).
6. [M][S] LifeConnector depends on the voice Library for a 12-line protocol: add a `Wire` target (Package.swift:100).
7. [M][M] Extensions compile hand-picked app files: move the extension-safe pieces into a LifeUI target, and Keychain and LifeToken into Kit next to Credentials (project.yml:220-283).
8. [M][M] The Mac app hand-copies wire models with no tests, and its giant files mix model and view: decode them from the shared wire fixtures, split Setup and NetworkSignIn, and add LifeAppTests.
9. [M][M] Retired `lifelog` key, scheme, cache read and export format: delete the compat paths now, together with the pairing-links.json:176 fixture case, and rename the storage and export format with a migration (his OK) (LifeApp.swift:249/261, PairLink.swift:16).
10. [M][M] ServerAPI holds about 780 lines of dictation and gesture logic: add a Dictation module, and move the contract test into LifeConnectorTests.
11. [L][S] The Life/ folder layout: Root/, Pendant/, Health/, Life/Life to Connector/, Onboarding/ and DesignSystem/Catalog/, with the project.yml paths updated in the same change.

Dropped: ios-11. The glance is derived from the one snapshot.

### Extension points
1. [H][M] Nine write tools are defined twice, their prose is drifting, and the request_decision preview policy is split: one definition per tool over a `Caller` adapter, which also resolves "his word" once. Decide the paired-agent preview once (mcp.ts:542-565, door-mcp.ts:305-330).
2. [H][M] Role, write-ness and data-ness are three hand-kept name lists: MAIN_TOOLS, CONNECTOR_WRITES (the send guard relies on it) and the `read_` name prefix. Each tool declares `roles`, `writes` and `isData`, registration filters by role, and the door gets a description budget test (turn-refusal.ts:166, names.ts:38, send-guard.ts:79, door-mcp.ts:172).
3. [M][M] desk/door/ holds the assignment lifecycle, causing folder cycles: see Desk 4. Note agent-moves.ts at 728 lines and door/ at 7.4k lines.
4. [M][S] Server code imports the plugin's source by relative path, and the plugin hardcodes the port: move the shared contract into a packages/door-wire module (send-guard.ts:10, pi-extension.ts:9, hooks/door.ts:12).
5. [M][S] The add-on gate is scattered over 8 hasAddOn sites, including page-format.ts:50: make injection the only gate, fix the add-ons.ts:5 comment, decide what `relationships` is, and drop the relationshipReads strip.
6. [M] mcp.ts and door-mcp.ts are giant closures. This is merged into items 1 and 2 and Host 5, not counted separately.
7. [L][S] Skills live in three folders: one folder for shipped skills, added to architecture.md, and fix the glossary at :168.
8. [L][M] scripts/ is flat, with two files at the cap: create gate/, build/, replay/, evals/ and phone/, and update the fallow glob.
9. [L][S] tools/t3-life-poc is a second orchestrator: give it an end date and an issue, then fold its lessons into desk and delete it.
10. [L][S] tool() takes 7 positional arguments, and server modes are kept in WeakSets: pass an options object and a server mode record. Moving the door to Hono is optional.

## 5. Fix plan (independent workstreams, by value and risk)

Owner OK = needs his yes (a stored-data migration, a prompt bump, or a policy). Strict = a strict path under AGENTS.md: plan review, never fast.

| # | Workstream | Contents | Strict? | Owner OK? |
|---|---|---|---|---|
| 1 | **Guards first** (cheap, stops the erosion) | Fallow zones for each existing subfolder. No source-name branches outside sources/. No raw reads of memory words (Memory 4, step 1). Retire cap exceptions as their files split. A line-length cap. A door description budget. Fixtures moved to test-data/ everywhere. | No | No |
| 2 | **Desk store zone** | Host 1 / Desk 1: a new zone with schema, types, readers, rules and events matching. Desk 7 STORE_STEPS registry with one opener. Then host-6's desk-only code out of core and models. | Yes: desk/, host/http (events feed), store steps | No (no data changes) |
| 3 | **Finish #2443 and order the desk** | Desk 2 (with agent-changes compat), Desk 3, 6, 4, 8, 9, 10. Matters 9. | Yes: desk/ | Yes: the store step dropping `agent.project`, `role personal` and step refs |
| 4 | **One tool definition** | Extension points 1, 2, 4, 10; Host 5; Desk 5. CONNECTOR_WRITES becomes derived. | Yes: host/http, desk/door, send-guard | Yes: the paired-agent preview policy |
| 5 | **Matters: one shape** | Order: Matters 4 (offer mark) → 2 (field test) → 3 (`step_ended`) → 1 → 5 → 6 → 7 → 8. | Yes: memory writers, prompts/ | Yes: the prompt bump for benefit and delayCost and the ask semantics |
| 6 | **Memory seams** | Memory 1 (memory-files split) → 2 (one-way order, fallow zones) → 6 (decisions/cards) → 3 (folders) → 7, 8, 9, 10, 11. Rides after workstream 5 to avoid churn in matters/. | Partly: moving the decision writers and draft-send is a send path and a memory writer | No |
| 7 | **Legacy data migrations** (one batch, one list for his OK) | Arrival ids and published windows (Memory 5). Frozen chapters into day units (Voice 3), then drop Life's chapters table. `rechecked` (Voice 12). The `lifelog` storage and export format (iPhone 9). Identity to speech service in settings and secrets (Voice 6). Matter step refs (if not done in workstream 3). | Yes: migrations, memory writers | **Yes: all of it** |
| 8 | **Capture contract** | Capture 1 → 4 → 2 (with call regression cases) → 3 → 5 → 8 → 9. | Partly: each source's `send` and the units.ts call lines | Only if GitHub's stored units change shape |
| 9 | **Mechanical splits** (low risk, parallel) | Capture 6 and 7; Voice 1, 4, 7, 9, 10, 13; Host 7 (llm.ts); Extension points 8; Voice 2's renames (with Kit fixtures); Voice 9 dictation. | No, except voice wire fixtures | No |
| 10 | **Host shell** | Host 2 (after workstream 2), 3 (dated step ids, off every command's path), 4 (night as data), 9. Extension points 5 and 7. | host/http for events; migrate.ts | No (deleting steps that already ran is not a data change) |
| 11 | **iPhone and Mac** | iPhone 6 (Wire target) → 5 → 7 → 1 → 2 (one pairing) → 3 → 4 → 10 → 11; iPhone 8 (Mac). Delete the lifelog compat paths now. | No | Only for the lifelog storage rename (in workstream 7) |
| 12 | **Decisions to make** (no code until decided) | Voice 5 (delete or own the thin-phone pipeline), Extension points 9 (end date for the t3-life-poc trial). | No | Yes: whether Android stays parked |

Order:
- Do 1 → 2 → 3/4 → 5 → 6 for the largest structural gain.
- 8, 9 and 11 can run in parallel at any time.
- 7 waits on one consolidated list for his OK.
## 6. The owner's decisions (8 Dec 2026)

- Order: as proposed, 1 → 2 → 3/4 → 5 → 6, with 8, 9 and 11 in parallel.
- Stored-data migrations (workstream 7): yes to the whole batch. The cleanest codebase still wins ("no pilot users: clean
  path"); each migration still runs from the app under the lock, never by hand or from a worktree.
- The thin-phone pipeline (Voice 5): keep and own it. Android is in the pipeline: move it into its own `thin-phone/` folder
  with an owner, never delete it.
- t3-life-poc (Extension points 9): deleted (#2583); its watcher was stopped on his Mac.
