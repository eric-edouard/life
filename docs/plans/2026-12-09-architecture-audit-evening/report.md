# Life repo: verified architecture audit (origin/main 083e9034a, 9 Dec 2026, second pass)

## 1. Ratings

| Area | Auditor | Skeptic | Final /10 | Why |
|---|---|---|---|---|
| Capture (sources/, apify, web-search, payments, todo-list) | 7 | 7 | **6.5** | No code branches on a source's name, and a new source takes about 3 files. But sources/ is a flat 47-file folder, nothing says when a capability belongs on the descriptor and when it is a direct reader, and three WhatsApp @lid maps already put different names into stored units. |
| Voice capture (voice server, mac-quiet, speech service, Life contract) | 6 | 6 | **6** | The REST boundary is clean and drift-tested. But src/ has 67 flat files, mac-socket.ts is a 470-line closure doing two jobs, a legacy ping path can advance the privacy watermark, and nothing guards the list of writes Life may send. |
| Memory pipeline (memory/ minus matters/) | 5 | 5 | **5** | Files have headers and tests, and the step harness is shared. But 132 flat files sit in one fallow zone around an 825-line hub, imports run both ways with matters/ and decisions/, and the check→decision rename is half done. |
| Matters (memory/matters/) | 5 | 5 | **5** | The event log, its fold and the index are sound. But there are three models of a matter, three rules for "open", pins in two stores, and a nightly reconcile that leaves finished matters open (and their watches live) for up to a day. |
| Desk (desk/) | 6.5 | 6 | **6** | One runtime contract, one turn lifecycle and 14 enforced zones. But two wake loops still handle one wait, legacy anchors leak into 23 call sites, SQL is spread over about 20 files, and the watch-not-cleared bug from this morning's audit is still in the code. |
| Host and foundations (host/, core/, records/, models/, personal/) | 6 | 6.5 | **6** | The lower layers are small and enforced. But the host/ root grew to 77 flat files, the night still runs its steps four ways, and the "legacy" `Matter` type has 28 importers and no tracking issue. |
| iPhone and clients (ios, apps/mac) | 6.5 | 6.5 | **6.5** | Kit is layered and tested. The app target has two onboarding state machines, a router in RootView, a god LifeStore split across extensions, a 10k-line LifeConnector and "Ask" used for two concepts. |
| Extension points (connector, door, plugin, add-ons, skills, scripts, edge) | 6.5 | 6.5 | **6.5** | `tool()` is the only registrar and reads exist once. But there are four tool shapes, a hand-kept door list that silently drops new shared writes, dead skills still shipped, and an edge Worker that SECURITY.md does not name. |

## 2. Overall: 6 / 10 (unchanged since this morning)

- Layering between folders holds and is machine-checked: no wrong-way import passes fallow and imports.test. The desk's ordered zones are still the only folder with an internal order.
- Inside the big folders there is still no order: memory/ (132 files), host/ (77, up from 69), sources/ (47), voice src/ (67), matters/ (58), scripts/ (99), LifeConnector (65). Folder-level cycles (memory↔matters↔decisions) pass the check.
- The biggest debt is still the half-finished #2443 move. There are three matter models, three "open" rules, pins in two stores, two wake loops, legacy anchors, and the legacy `Matter` with 28 importers and no open issue. Every one of these leaves two ways to do one thing, and two of them now cause wrong behaviour: a watch that can't be cleared, and wakes up to a day late.
- Rules are written but not pinned. Nothing enforces the write list to the voice server, the door's shared-write list, the plugin's doors path, SQL staying inside desk/store, or "what leaves the Mac" for the edge Worker.
- Today's 25 PRs paid down host, desk, capture and voice debt (migrations deleted, matrix split, paused imports through ExportDoor, Codex main session slim). Memory and matters work has not started, so those two areas stay at 5.

## 3. Cross-cutting themes

1. **Flat mega-folders with one zone each.** These are memory-1 (132 files), host-1 (77), capture-1 (47), voice-3 (67), matters-6 (58), ext-8 (scripts, 99), ios-7 (LifeConnector, 65 files) and ios-4 (DesignSystem). The desk's 14 ordered zones (`.fallowrc.json`) are the template.
2. **Half-finished migrations leave a second path.**
   - Matters: `Matter`/`MatterNow`/`MatterView` (matters-1, host-4), pins (matters-3), and status or open rules (matters-2 and its missed items).
   - Desk: two wake loops (desk-1) and anchors (desk-2).
   - Memory: arrival-id alias (memory-4) and check→decision (memory-7 and missed items).
   - Voice: ping/pong watermark (voice-4) and "identity" vs "speech service" (voice-6).
   - Extensions: one-off projects (ext-5) and edge "until #137" (ext-10).
3. **Rules held only by docs or hand lists.**
   - Voice writes: `call` takes a free method (voice-1 and the missed item).
   - Shared writes reach the door only by hand (ext-1 and the missed item).
   - The doors dir is hard-coded (ext-4).
   - SQL sits outside desk/store (desk-3 and the missed item).
   - The edge Worker is missing from SECURITY.md (ext-10).
   - No rule says descriptor capability vs direct reader (capture missed item).
4. **Same concept, several answers.**
   - Three @lid maps (capture-3) and two mail-account memos (capture-8).
   - Three "open" rules and two safe-reopen rules (matters).
   - Two onboarding machines (ios-1) and two URLError tables (ios-6).
   - Two Integration decoders (mac-1) and four SHA-256 helpers (voice-7).
   - Two test-seam styles (host-10).
5. **Hubs and files at the cap.**
   - memory-files.ts: 825 lines, 93+46 importers. words.ts: 852. Voice config.ts: 59 importers.
   - At 700 lines or more: who 800, episodes 791, draft-send 785, agent-moves 771, whatsapp 766, matter-list 757, bridged-chats 756, extract 755, host/voice.ts 738.
   - Tests at 783-805: whatsapp.test 805, mac-llm.test 800, stage2b-reliability 783.
   - The cap postpones splits rather than causing them.
6. **Docs and glossary drift.**
   - glossary: :245 identity, :343 check, :196 promote, :406/:436 matter, :282 archive, :319-320 playbook, retired one-off rows.
   - architecture.md:237 says the matter store is versions.
   - desk.md:126 and :182 say "pure wake-rule" and "one wake loop".
   - Stale headers: send-guard.ts:3-5, mcp.ts:21-24, web-fetch.ts:3-4, arrival-intake.ts:13-30.
7. **Desk state and side effects in the wrong layer.** These are gate.ts:375 writing arrival-home (memory missed item), DoorRole in host (ext-2), host-sessions.ts runtime specifics (desk-4) and session-exchanges.ts/web-fetch.ts in core (host missed item).

## 4. Verified findings by area

Format: [severity][effort] title: fix (refs).

### Capture
1. [H][S] **Three @lid→phone maps reach stored units.** Read-path naming uses the address-book map, who.ts uses the bridge map and chat keys use the merged map, so a lid resolves differently per path and the wrong name stays in the edit-free memory. Fix: keep one merged `readLidPhones` and make the other two private; add a regression case (whatsapp.ts:93/100/137/293/336/550/677, who.ts:473, whatsapp-chats.ts:257/290).
2. [M][S] **No rule says when a capability goes on the Descriptor and when it is a source's own reader imported directly.** 48 sources/ modules are imported from outside. Write the rule in sources.md and contract.ts, then add an imports allow-list (memory/sources.ts:84-90, contract.ts:245-357).
3. [M][L] **Flat folder.** WhatsApp is spread over 6 files, mail and gmail over 6, and the iMessage descriptor sits in messages-app.ts:270. Move to sources/whatsapp/, mail/ and imessage/, with one inner layout. The bridge family stays flat per the architecture.md:252 ruling.
4. [L-M][M] **Readers near the cap mix copy, read and side concerns.** Extract a pure mail/mime.ts first (mail.ts:225-433), then split whatsapp.ts (766) and gmail-archive.ts (731) into copy and read.
5. [L][S] **Mail accounts are read in two modules with two memos.** `mailAccounts` reads disk without the readX name, and recipients are parsed 3 times. Use one accounts file, rename it, and add one `recipientsOf` (mail.ts:82-130/593/603, mail-accounts.ts:44, contract.ts:370).
6. [L][S] **A stale ponytail forces a full scan on `chat||'/'||id`.** The chat-prefixed indexes now exist. Query `chat=? and id=?` after confirming gmail and github have the index. Delete the voice-store upgrade ponytails once they have run (archived.ts:228, whatsapp.ts:586, archived.ts:320, voice-store.ts:60-62).
7. [L][S] **The archive shape is passed as a typed `key` union, with twin EXPORT_ROW constants and copied parse/withArchive helpers.** Use one shape constant per shape in archived.ts and one `withArchive` (archived.ts:249/331-333/378/390, whatsapp-chats.ts:95/98, bridged-chats.ts:123/144).
8. [L][S] **Naming drift.** "actions output/setting" vs `todoList` (todo-list/backend.ts:8/15/30, host/cli.ts:70), and the glossary archive line lacks phone, screen and gmail (glossary.md:282).
9. [nit] ended-calls.ts:94 re-declares `Descriptor["readEnded"]`. watch.ts:108 turns on "apple-health" by name.

Dropped: capture-2 as written (direct readers are allowed), capture-5 (Apple Health is a watch copy and Gmail auto-on is an owner ruling), capture-6 (the flags mean different things), capture-11.

### Voice capture
1. [H][L] **mac-socket.ts:202-674 is one closure holding both the watermark protocol and the LLM slot queue.** It has a type cycle with providers and quiet-ranges, and main.swift (677 lines, untested) mirrors it. Split it into mac-link, mac-watermark and mac-calls, and move the helper's socket and outbox into QuietCore with tests.
2. [M][S] **Fail-open legacy ping/pong.** `heard` advances the watermark by the clock until orderedProof is set, and the current helper always sends hello with `at`. Delete the branch, bump the protocol, and add a test that a ping before any heartbeat leaves the watermark unchanged (mac-socket.ts:15/187/497-501/670).
3. [M][S] **Life's writes skip writeVoiceServer, and nothing pins the write set.** `call` takes a free method. PUT /switches and the paid voice-note POST go through bare `call`, skipping the log and refuseOutwardInCopy. Make `call` read-only, name these two as writes, and add a test listing every non-GET (host/voice.ts:657, chat-voice-notes.ts:69-74, voice-server-call.ts:70-103, architecture.md:21-23). The device-token part is a documented decision; dropped.
4. [M][M] **src/ has 67 flat files, and about 11 speaker files sit outside speakers/.** testing.ts (fan-in 54) and job-bench.ts sit among production code. Move to transcription/, summaries/, speakers/, mac/, push/, ops/ and testing/. Also move routes/apple-health.ts's inline DB logic into src/ and split routes/health.ts.
5. [M][M] **config.ts is a grab bag imported by 59 files.** It holds prices, a mutable ownerZone and build, tuning tables, the Env schema, hashing and singleFlight. Keep only Env/loadConfig there, put the owner zone in one module, and put the tables beside their consumers (config.ts:8-287, diagnostics.ts:509-531).
6. [M][M] **"identity" vs "speech service".** The folder, launchd child, port, env and minted secret all say identity. Rename to the glossary word through a host/voice.ts migration (his OK). Fix glossary.md:245 (host/voice.ts:51/55/60/149-150).
7. [M][M] **host/voice.ts is 738 lines** mixing the launchd table, secret minting, status, an 11-subcommand CLI and voice-server writes. Split it into launcher, CLI and writes (skeptic).
8. [L][S] **Dangling "rebuild P3/P4/P7" header references, and SHA-256 computed four ways.** Point the references at live docs, and add `sha256Hex` to core/hash (grouping.ts:1, services.ts:61, backup.ts:1, packages/db schema/sources-and-pages.ts:143, config.ts:249, cutter.ts:459, routes/dictation.ts:49, host/voice.ts:118).
9. [L][S] **sources/voice-server/ mixes `voice-server-*` and `voice-*` prefixes, and `call` takes 5 positional parameters.** Pick one prefix (names must stay unique) and use an options object.
10. [L][S] **Five test files at 783-800 lines.** Split them by behaviour. Watch cutter 728, grouping 702 and mac-socket 674.

Dropped: voice-8 as architecture (documented), kept as a tidy-up in item 4.

### Memory pipeline
1. [H][XL] **132 flat files in one zone with two-way imports to matters/ and decisions/.** The pipeline reads its own downstream at extract.ts:501. Start with ordered zones store ← people ← pipeline ← matters ← cards ← reads, and cut extract→matters first (.fallowrc.json:61-62).
2. [H][M] **memory-files.ts (825 lines, 93 internal and 46 external importers) holds paths for both storage classes, ledger readers, observation status, the episode fold, verdicts and commitMemory.** Split into memory-paths, derived-paths, observation-status, episode reads, ledger, verdicts, and commit beside memory-lock (imports.test.ts:77).
3. [M][S] **The check→decision rename (glossary.md:343, 6 Dec) is half done.** Finish it before any folder move (`checksKeyOf` decisions.ts:507, answer-decision.ts ×29, decisions.ts ×24, voice-guesses.ts:401; glossary 393-398 needs the same pass).
4. [M][M] **Card, draft and send code is split between the top level and decisions/, crossing both ways on a strict send path.** Make one cards/ folder (draft-send.ts:22; decisions→draft ×9, draft-send ×8).
5. [M][M] **The legacy arrival-id recipe and wall-clock alias are remapped on every read.** Ship one migration covering ledger ids and his calendar's Life events (his OK), then delete the six legacy helpers (zones.ts:117-122, arrival-appointments.ts:99-240, appointments.ts:112, read-appointments.ts:103).
6. [M][M] **words.ts (852 lines) is a grab bag, and its search fallback runs only from tests.** Positional `false, undefined` flags. Move chatHits/mailHits into search with ranking required, and pass the passage readers an options object (words.ts:607-616, search.ts:390, passages.ts:566/626).
7. [M][S] **The gate writes desk state through memory.** gate.ts:375 calls `recordArrivalHome` (arrival-home.ts:45-69), which reads voice places and writes HOME_ARRIVAL. Move the write to a desk tick or host job, and keep `laterUntilOf` in memory (skeptic).
8. [M][M] **God night steps.** extract() is 294 lines and episodes() 279, with six `let` counters. Use plan/read/drive, sharing a lookup context only if it really is the same (extract.ts:462, episodes.ts:502-548).
9. [M][M] **Fourteen files are at 700 lines or more** (who 800, episodes 791, draft-send 785, …). Plan the who.ts and draft-send.ts splits now (skeptic).
10. [M][S] **Host-only code lives in memory/.** Move email.ts beside report.ts with LIFE_MAIL in core/names, and move schedule, source-use and imports to host. This changes a documented row (architecture.md:237; units.ts:27).
11. [L][S] **Cycle-dodging files with mirror names.** Rename home-arrival/arrival-home, move picture paths into person-pictures, readCloseness into closeness.ts, and inline person-episode-titles.
12. [L][M] **Naming convention breaks.** readMe parses, and load* is outside the convention (19 non-test sites). Twelve async `*Of` functions should become readX. Add a lint for async `*Of` exports (read-truth.ts:73/96/122, words.ts:432).
13. [L][S] **Stale or garbled comments** (arrival-intake.ts:13-15/30, zones.ts:125-128).

### Matters
1. [H][XL] **Writers and most readers go through the retired `Matter` snapshot**, diffed into events and folded back (matter-legacy.ts:16-18, matter-store.ts:49-66/234-247, matter-controls.ts:146-217; 28 importers of records/matter-version). Use MatterNow only, have writers emit narrow events, and do subjectOfMatter and the controls' return types first.
2. [H][L] **Three "open" rules.** These are `isOpen` (matter-state.ts:32, which the writers use), `matterPhaseOf` (matters.ts:582-614) and the log's lifecycle. displayStatusOf is still dead (matter-events.ts:362), the wire returns both vocabularies (matter-talk-read.ts:24-46), and glossary.md:436 defines it twice. Let the log decide, and delete displayStatusOf now.
3. [H][M] **Step endings reach the log only nightly.** close-retired-matters.ts:9-11 runs from nightly.ts, so the index, readOpenMattersIndexed and the matter-waits watches keep a finished matter open, and can wake an agent, for up to a day. Write `step_ended` at the to-do and observation writers (skeptic).
4. [H][L] **Pins live in two stores, and the book reads the step-keyed copy** (correct-matter.ts:483-513, matters.ts:130-200/337/702). Read pins from the fold by id, backfill once (his OK), and drop the dual write.
5. [M][M] **The safe-reopen rule is written twice, once per model** (matter-state.ts:151/371 vs matter-events.ts:75/233-236). If they disagree, a write is silently dropped. Keep one rule, in the fold (skeptic).
6. [M][M] **Five read entry points, and whole-log folds on every write** (matters.ts:234 `episodesWhere(() => true)`, matter-events.ts:567-580, matter-store.ts:54/65/425, matter-folds.ts:16; 5 ponytails name the same ceiling). Keep merges and closed state in the index, fold per matter on write, and keep two public reads.
7. [M][M] **11 files in desk/, host/ and memory/ write the log through two paths with two evidence checks** (unsupportedEventOf vs appendCarriedEvents matter-events.ts:597-612). Add one matters/matter-writes.ts with typed operations, and list it in memory.md.
8. [M][M] **The flat 58-file folder.** matter-list.ts calls itself "Reads only" but holds the hand-out gate (:421/:545/:604), subjectOfMatter sits in matter-filter.ts, and matter-eval.ts (635 lines) is used only by a script. Split into log/, pipeline/, book/ and hand-out/, and move the eval out.
9. [M][M] **Migration code lives in live files.** matter-carry's carry and history branches, matter-store's versions history, `lone`, and migrate.ts:636-637 running every start. Move it to host/migrations/matter-log/, keeping the deletion preview's history read.
10. [M][S] **Name collisions.** matter-folds means merges, readMatterNow vs readMattersNow, three step types, and six meanings of `matterOf`. liveMatterBook survives. Rename them.
11. [L][S] **Docs.** architecture.md:237 and glossary.md:406/426/436 describe the retired store, and the correctMatter docstring is detached (correct-matter.ts:494-502).
12. [L][S] **Files at 710-757 lines.** They shrink with items 1-4. Until then, split matters.ts into book and pins.

### Desk
1. [H][S] **Bug, carried over and still open:** a matter watch can't be cleared. `writeMatterWatch` returns early when `watchOfWait` is undefined (time-only or places-only waits) and never runs on finish or close. assignment-writes.ts is unchanged since 37e76424d (assignment-writes.ts:169-185, matter-carry.ts:39-54). Emit a clearing watch event.
2. [H][L] **Two wake loops for one set_wait.** It writes both an assignment wait and a matter watch, polled separately, with a dedupe and a tick order that compensate (assignment-writes.ts:226/233, desk-polls.ts:90-153, host/matter-waits.ts, arrival-route.ts:176/357-380, desk-tick.ts:153; desk.md:182 says there is one loop). Choose one owner, delete the dedupe, and add a one-wake-per-message regression.
3. [H][M] **anchorsOf returns matter_id as an anchor**, so 23 callers treat "has a matter" as "has anchors", and four "else legacy anchors" fallbacks remain (desk-read.ts:427-433, event-queue.ts:41, agent-moves.ts:283, decision-home.ts:32, matter-net.ts:69-80; store-step.ts:45-49 kept them). Split it into matterOf and intentionAnchorsOf now, then a store step closes the unmapped ones.
4. [M][M] **SQL is spread over about 20 files.** There are about 105 writes, only 23 in store/desk-writes.ts, plus 53 `.query<` reads in 28 files. Duplicate agent-row UPDATEs sit at runtime-fallback.ts:48 vs agent-moves.ts:374, and runtime-fallback.ts:194 vs agent-changes.ts:172. Add setAgentPlace and the like, then an imports.test rule keeping SQL inside desk/store and desk-store.
5. [M][S] **host-sessions.ts (412 lines) is mostly Codex-only and Claude-only code in the shared runtimes layer.** Move those parts into codex/ and claude/.
6. [M][M] **Folders misstate layers.** contract.ts and wake-rule.ts are lone zones, matter-net.ts holds closers, and agent-changes.ts is a tick step filed in door/ (.fallowrc.json:89/97, desk-tick.ts:120). Give the zones folders, move the closers, and move agent-changes.ts to moves/.
7. [L-M][S] **The tick isolates failures in only 4 of about 24 steps**, so a throw in applyAgentChanges, handOutNext or pollMessages skips wakeDue (desk-tick.ts:120-165). Use a `step(name, fn)` wrapper.
8. [L-M][S] **Desk lives in store/desk-writes.ts:39 with about 63 importers.** Move it to desk/store/desk.ts. The WeakMap registries are a coherent pattern; leave them.
9. [L][S] **25 top-level test files (4,962 lines)** and plan-stage names (stage2b-reliability 783). Move them beside their code and rename by behaviour.
10. [L][S] **Dead code.** WakeWhy person/meaning (event-queue.ts:21-54), and keyless Stop (main-session.ts:111/618-645) once the connector schema is checked.
11. [L][S] **agent-moves.ts (771) and main-session.ts (730) mix jobs.** Split out move-delta.ts and the ask registry.
12. [L][S] **Stale texts.** The send-guard header (send-guard.ts:3-5), "pure" wake-rule.ts that runs SQL (desk.md:126), and `promote`/promotion in glossary.md:196/322.

### Host and foundations
1. [H][L] **The host/ root is 77 flat files and 23.4k lines**, up from 69 after Messaging A's chat-* files. Move into jobs/, doors (grouped with the reads they serve, e.g. a cards folder), integrations/, status/ (absorbing the *-health files) and cli/, and list them in architecture.md:241.
2. [H][L] **records/matter-version.ts is labelled "Legacy" but is the working type of 28 files, with no tracking issue since #2443 closed.** Open a burndown issue measured by importer count. The same work as Matters 1.
3. [M][M] **runNight (nightly.ts:588-776) runs steps four ways** (`steps.at`+await, `steps.step`, `.catch(log)`, `rec.error` at :147-214), and step names disagree with their logs. Use an ordered `{name, run, onFailure, when}` list.
4. [M][S] **migrateMatterLog "stays due" forever.** That keeps matter-log-move.ts's raw desk SQL and its imports.test.ts:447 exemption with no end date. Add a done marker, then delete both (migrate.ts:492, matter-log-move.ts:21-60).
5. [M][M] **records/ holds non-records.** observation.ts has 14 schemas (Correction at :233-447), plus relation-words.ts and answer-blocks.ts. Split them, and declare the shared iOS JSON path in architecture.md (design-catalog.ts:2-3 is deliberate).
6. [L][S] **session-exchanges.ts (desk and replay only) and web-fetch.ts (pi only) sit in core.** web-fetch.ts:3-4 cites a dead events channel. Move both to desk/runtimes.
7. [L][S] **Write doors import the transport type** ToolCall (answer-result.ts:66, correct-matter.ts:43, change-registered-agent.ts:23), and init.ts doubles as a utility (listRow, isEmpty). Move them down.
8. [L][M] **Two test-seam styles.** Deps bags wrap `clock()` in chat-sync, chat-fold, chat-files-routes, backup and network-sign-in. Add a one-line rule to one-way.md, then trim.
9. [nit] command.ts's shared 33-key OPTIONS bag (:63-96).

Dropped: host-2 (Card is already a leaf), host-5 (removal practice exists; item 4 is the residue), host-7 as written (only item 6 survives), host-8 (a proper port), host-11.

### iPhone and clients
1. [H][M] **Two onboarding state machines with different rules.** `location == .half` counts as approved in one and not the other, and discoverPendant gets a kind in one and not the other. There are two refresh and two celebrate functions, and 24 dev-replay branches sit in views (OnboardingFlowView.swift:553/564/577/594 vs OnboardingView.swift:468/486/502/532). Use one tested access machine in OnboardingStore or Kit.
2. [M][M] **RootView (596 lines, 13 handlers) is the router.** Calls to the paired-Life check repeat (RootView:208/242, AskFullScreenView:98, MatterFullScreenView:279, LifeStore+Actions:16). Add `LifeStore.isPaired` and a door router beside LinkAction.
3. [M][M] **LifeStore is a god store** of 887 lines over 3 files with about 63 members (LifeStore.swift, +Actions, +Asks). Split pairing, reads and answers into Kit-testable types (skeptic).
4. [M][L] **LifeConnector is 65 files and 10.1k lines**, mixing the MCP client with thread presentation, PhoneAccess and catalogs, and Decision.swift is 767 lines. Split out a LifeThread module and split Decision into wire and Shown.
5. [M][M] **"Ask" means both a card and Ask Life's input** (AskFullScreenView/AskRow vs AskField/AskComposer; glossary:47/158/191). Pick one word per concept, then rename the code and the glossary.
6. [M][M] **DesignSystem holds models and screens.** FieldDictationRun (DictationField.swift:83), onboarding stages (OnboardingFlowPrimitives 720), DevVariantPicker, LaunchSplashView and SettingsBlock (AskComponents:208). Move only those out (the folder is deliberate under design-system.test.ts:15-16). Merge RightFlow with FlowLayout.
7. [M][S] **Answer blocks have three homes** (LifeUI/CardBlocks and LifeWords, Thread/BlockViews, DesignSystem/*Block), and the LifeWords header is wrong. Pick one (skeptic).
8. [L][S] **The composer is spread over four folders** (Field/, DesignSystem/AskComposer and DictationField, Dictation/). Give it one Composer/ folder (skeptic).
9. [L][S] **Two URLError tables disagree** (ServerClient.swift:186 vs MCPError.swift:60-77). Add one `MacLinkFailure.of` and keep both generation counters.
10. [L][S] **ServerAPI depends on Library and owns the outbox replay** (Package.swift:84, Outbox.swift:16/107). Move it to Upload.
11. [L][S] **Folder misfiles.** Pendant/Permissions, Pendant/LocationRecorder, Root/HealthReporter and IncidentNotifier, Connection/ vs Connector/, and Kit Health vs Apple Health.
12. [L][S] **The Mac Integration decoder diverges** (`group: String`). Cross-decode one fixture, and move `Setup` out of SetupWindow.swift.
13. [L][S] **library.sqlite still writes feed_text that nothing queries, and CachedPerson has no reader.** Drop those only. The cache stays per ios/AGENTS.md:77-78, and Restore.swift:161 reads it.

### Extension points
1. [H][S] **The edge Worker says "a bridge until #137", but #137 closed on 1 Dec, and SECURITY.md never names Cloudflare.** This breaks the "what leaves the Mac" invariant and the audit test. Delete apps/edge, or name it in SECURITY.md with a live reason (edge.ts:3, architecture.md:290, tasks.md:298, check.ts:91).
2. [H][M] **Four tool shapes and two `as unknown as` casts**, and both the door and its test hand-list the 9 shared writes, so a tenth would silently stay connector-only (mcp-tool.ts:61-75, shared-write.ts:57-77, door-tool.ts:16-31, door-mcp.ts:159-171, shared-writes.test.ts:105-121). First step: one exported SHARED_WRITES array filtered by doorRoles in both. Then default `reads` for read tools.
3. [M][M] **Run bodies branch on `caller.surface === "door"`, and replay is keyed on `mode !== "door"`** (todo-list-tools.ts:56-64, agent-tools.ts:118-125, mcp-tool.ts:358). Put the surface wording and refusals on WriteCaller. DoorRole has to stay in host while SharedWrite declares roles.
4. [M][S] **The plugin hard-codes the doors dir and no test pins it to SECRET_DIRS.deskDoors.** Its header says it holds no Life rule, yet it holds FILE_TOOLS (door.ts:33-64, secret.ts:74, life-plugin.test.ts:67). Pin the path and fix the header. The deep import is documented (architecture.md:286).
5. [M][S] **Dead one-off-project branch.** Every first turn renders PLAYBOOK plus empty goal and notes, the oneOff parts are never chosen, and the playbook and code-for-a-project skills still ship to pi (first-turns.ts:12-35, first-turn.v1.md:1-3, pi-runtime.ts:236-240). Delete them; the prompt bump needs his OK. Also drop the retired glossary rows.
6. [M][M] **Shipped skills reach only pi.** rebill lives in the plugin and no desk worker sees it, and Codex disables skills (codex-app-runtime.ts:71/86, rebill SKILL.md:3, glossary:195). Use one shipped skills folder loaded by every runtime.
7. [M][S] **mcp.ts:21-24's header lists 2 connector writes; there are 12** (core/names.ts:39-52). Point it at acts-and-sends.md (skeptic).
8. [L-M][S] **agent-changes.ts (a tick step) sits in door/.** Move it to moves/ and rename `start` (agent-changes.ts:97, desk-tick.ts:27; flagged on both 8 Dec and 9 Dec).
9. [L-M][M] **scripts/ has 99 entries, and question-cases.ts and replay-matters-migrate.ts are exactly 800 lines.** Split those two first, then make folders.
10. [nit] Name gates at turn-refusal.ts:47-52 and door-mcp.ts:123/139.

Dropped: ext-3 (CONNECTOR_WRITES is a documented, pinned mirror for the standalone hook bundle) and ext-9 (add-ons comment means the settings key; host importing personal is the right direction).

## 5. Fix plan (independent workstreams, by value and risk)

Strict = AGENTS.md strict path. Owner OK = needs his yes on the list.

| # | Workstream | Contents (in order) | Strict? | Owner OK? |
|---|---|---|---|---|
| A | **Bugs and invariants first** (small, highest value) | Desk 1 (watch clearing). Ext 1 (edge: delete or name in SECURITY.md). Capture 1 (one lid map plus regression). Voice 2 (ping/pong watermark plus protocol bump). Voice 3 (`call` read-only, pinned write list). Matters 3 (step_ended at the source writers). | Yes: desk/, memory writers (to-do/observation writers) | Edge: if the Worker stays, the SECURITY line needs his OK |
| B | **Guards and docs** | SHARED_WRITES array (Ext 2 first step). Plugin doors-path test (Ext 4). Desk SQL-in-store imports rule (Desk 4). Async `*Of` lint (Memory 12). Desk tick step wrapper (Desk 7). Doc fixes: Desk 12, Ext 7, Matters 11, Memory 13, Capture 8, Voice 8, glossary check/promote/identity/playbook rows. Delete displayStatusOf, WakeWhy and the Ext 5 skills (prompt bump: OK). Open the matter-version burndown issue (Host 2). | Partly: host/http (SHARED_WRITES), desk/ | Prompt bump only |
| C | **Matters: one model** | Matters 10 → 1 (with Host 2) → 2 → 5 → 4 → 7 → 6 → 9 → 8, 12. | Yes: memory writers, migrations | Yes: pins backfill |
| D | **Desk: one wake loop, clean anchors** | Desk 3 (split anchorsOf) → 2 (with Matters 7) → store step for unmapped anchors → 4 → 5, 6, 8, 10, 11, 9. Memory 7 (arrival-home off the gate). | Yes: desk/ | Yes, if the store step closes or converts assignments |
| E | **Memory seams** (after C's writer lands) | Memory 3 (finish check→decision) → 2 → 1 (zones, cut extract→matters) → 4 → 10, 11 → 6, 8, 9, 12. | Partly: draft-send, decisions.jsonl writers | No |
| F | **Host shell** | Host 4 (done marker, drop exemption) → 3 (night list) → 1 (role folders, status/ first) → 5, 6, 7, 8. | Yes: host/http (ToolCall), migrations | No |
| G | **Capture tidy** | Capture 2 (the rule) → 6 → 5 → 4 (mail/mime) → 3 (per-source folders) → 7, 9. | Partly: each source's `send` moves with its folder | No (archive files untouched) |
| H | **Voice server** | Voice 1 (mac-socket split plus QuietCore tests) → 5 → 7 → 4 → 9, 8, 10. Voice 6 into J. | No | Speech-service rename (J) |
| I | **Tools and extensions** | Ext 2 (one tool record) → 3 → 6 → 8 → 9. | Yes: host/http, desk/door | No |
| J | **iPhone and Mac** | iOS 1 → 2 → 3 → 5 (rename) → 4 → 6, 7, 8 → 9 → 10, 11, 12, 13. | No | No (library.sqlite is a phone cache; a store step only) |
| K | **Data migrations batch** (one list for his yes) | Arrival-id recipe plus calendar Life events (Memory 5). Pins into the log (C). Anchor store step (D). identity → speech-service secret and plist (Voice 6). Items carried from the 9 Dec morning list (voice intelligence tables, lifelog rename). | Yes | **Yes, all** |

Order: A now, then B. C before E. D can run beside C once Desk 3 lands. F, G, H, I and J run in parallel. K is one list run from the app under the lock.

## 6. Since the last audit (9 Dec morning, 37e76424d → 083e9034a, 25 PRs)

| Area | Old | New | Fixed | Still open | Worse or new |
|---|---|---|---|---|---|
| Capture | 6 | 6.5 | 9 migrateRevertFix deleted (#2689). 5 matrix.ts split into matrix-* (#2689 era). 3 partly: paused imports via `ExportDoor.paused` (#2702). | 4 flat folder (47; bridges flat by ruling). 5 mail MIME, whatsapp 766. 6 voice-server misfiled (now naming only). 8 archive shapes (downgraded to low). 11 glossary archive. 2 registry in memory (not re-checked). 10 apple epoch (not re-checked). | Lid-map split reaches stored units (new, high). No descriptor-vs-reader rule. Duplicated mail-account memos. Stale archive index ponytail. Old 1 (isSourceOn, now 10 sites) and old 7 (descriptor flags) re-judged by design. |
| Voice | 6 | 6 | None structural (voice rename migration deleted in #2689). | 1 mac-socket (674, unchanged). 3 flat src (67). 4 main.swift untested. 5 config (59 importers). 6 mutable owner zone. 8 three names. 10 host/voice.ts 738. 11 near-cap files. 12 test harnesses in src. 2 chapters still served (routes/sync.ts, not re-raised). | Unguarded write set (/switches, voice-note POST). Dangling rebuild-P refs. Four SHA-256 helpers. Ping/pong now its own finding. |
| Memory | 5 | 5 | Partly: #2704 and #2717 bound day records and read the matter book once a night (old 8 budget work, not re-verified). | 1 memory-files 825. 2 two-way imports. 3 flat (126→132). 4 card spread. 5 god functions. 6 words 852. 7 stale comments. 9 names. 10 email/source-use in memory. 11 files at cap. Arrival-id alias. | Gate writes arrival-home. check→decision rename half done. 14 files at 700 lines or more. |
| Matters | 5 | 5 | None. | 1 snapshot (28 importers). 2 pins in two stores. 3 whole-log folds. 4 displayStatusOf still dead. 5 hand-out gate in "reads only". 6 store/history mix. 7 subjectOfMatter. 9 step fallback (now Desk 3). 10 names. 11 sizes. | Third "open" rule (isOpen). Duplicate safe-reopen rule. Day-late step endings keep watches live. |
| Desk | 6 | 6 | 7 partly: Codex main session slim (#2670, codex-app-runtime.ts:163). Desk burndowns #2683/#2684 (names, homes, tests). | **1 watch-not-cleared bug (code unchanged).** 2 two wake loops. 4 docs. 5 log writers not listed. 6 WakeWhy, keyless Stop, matter-net name. 8 Desk in desk-writes. 3 holder records, 9 runAgentTurn hooks and 10 pi-runtime not re-checked. | SQL in about 20 files (writes) and 28 (reads). anchorsOf conflation (23 sites). host-sessions runtime specifics. Uneven tick isolation. |
| Host | 6 | 6 | 11 migrate.ts 799→638 (two finished migrations deleted, #2689). | 2 legacy `Matter` (no issue). 3 runNight (now 4 ways). 5 arch doc. 6 matter-waits in host. 7 ToolCall. 9 session-exchanges in core. 10 records. 4 three schedulers (not re-raised). | Flat root 69→77 (Messaging A). matter-log-move exemption with no end. Deps-bag seams. Old 8 (CLI) dropped. |
| iPhone and clients | 6.5 | 6.5 | Small: RootView 617→596. #2687/#2688/#2708 (copy, link close, glass). | 1 onboarding machines. 2 RootView router. 3 PairOffer still in Settings/PairingCard.swift. 5 DesignSystem. 7 Integration decoders. 8 LifeConnector (now 65 files and 10k lines). 10 no app tests. 4, 9, 11 and 12 not re-checked. | LifeStore god store. "Ask" double meaning. Answer blocks in 3 homes. Composer in 4 folders. ServerAPI→Library. Two URLError tables. |
| Extension points | 6.5 | 6.5 | #2710 retired the outside asks answerer (one fewer door path). | 1 four tool shapes plus hand list. 3 plugin path (now unpinned and pinned to nothing). 5 scripts (97→99). 8 agent-changes in door (flagged twice). 9 stale mcp.ts header. 10 DoorRole (re-framed). 2 name gates (now a nit). 6 add-ons (re-judged by design). | Edge Worker not in SECURITY.md (invariant). Dead playbook skills shipped. Skills reach only pi. Test hand-lists shared writes too. |

Net: this morning's workstreams G (host migrations), E (capture: matrix split, paused imports) and parts of B (desk burndowns) moved. C (matters) and D (memory) have not started, so the overall score holds at 6. The morning's one confirmed bug, a watch that can't be cleared, is still open and should lead the next train.