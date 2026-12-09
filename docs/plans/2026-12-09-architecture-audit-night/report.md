# Life repo: verified architecture audit (origin/main 9c68594e7, 9 Dec 2026, night pass)

This covers 111 commits since the evening audit (083e9034a). Six findings were dropped because the skeptic showed they don't hold: voice-1, memory-10, desk-2, desk-5 (the zone half), ext-2 and ext-6. The skeptic's corrected counts are used throughout. Credible "missed" items are added and tagged *(missed)*. Items tagged *(carried)* are from the evening audit: I checked them on this head, and they are still open.

## 1. Ratings

| Area | Auditor | Skeptic | Final /10 | Why |
|---|---|---|---|---|
| Capture (sources/, apify, web-search, payments, todo-list) | 6.5 | 6 | **6** | The contract and layering hold, and the small capability folders are exemplary. But a new source needs about 5 edits (descriptor, enum, LISTED, setting row, reach.ts). sources/ also holds non-sources: the voice server's whole client (109 importers) and the contact-key rule. Exports, his mail addresses and file bytes each work two ways. |
| Voice capture | 6.5 | 6.5 | **6.5** | The contract is now pinned both ways (VOICE_SERVER_WRITES test) and the ping watermark is fixed. Still: 67 flat modules, a 454-line macSocket closure, legacy chapter metrics, three names for one process, and a config grab-bag. |
| Memory pipeline (memory/ minus matters/) | 5 | 5.5 | **5** | Files are readable one at a time, but 134 flat files sit in one zone. memory, matters and decisions import each other both ways. memory-files.ts has 135 importers. decisions.ts is both the bottom and the top of the order. corrections.jsonl has two writers and its writers are not listed. |
| Matters | 4 | 4 | **4** | The event log and index are sound. But the retired `Matter` snapshot is still the live write model. There are about 9 read entry points over 3 shapes, pins live in two stores, whole-log folds break the index rule, and the live admission gate sits in the migration's carry file. |
| Desk | 7 | 6.5 | **6.5** | One runtime driver, a tick that reads as an ordered list, and enforced zones. anchorsOf, WakeWhy and the watch bug are fixed. Still: runAgentTurn is two modes behind 13 hooks, SQL is spread outside store/ (the wait write appears 3 times, 2 copies skip wait_events), and there are 4 "close assignment" doors. |
| Host and foundations | 6 | 6 | **6** | core, records, models and personal are small and point one way. host/ is 81 flat files in one zone, three orchestrators sit at the cap, and every `bun life` command runs release migrations on the live memory, worktrees included, which breaks an invariant. |
| iPhone and clients | 6.5 | 6.5 | **6.5** | Kit is a clean DAG with heavy tests. But LifeConnector is a 12.9k-line catch-all. The Mac and the phone disagree on `Integration.isOn`. Pairing is passed as loose optionals. Three ways to answer a tap drop the shown goal. |
| Extension points | 7 | 7 | **6.5** | One `tool()` registrar and a clean plugin. Still: four tool shapes with casts, host knows the desk's door mode and roles, the door hand-rolls HTTP and the connector calls it over loopback, and the edge Worker is still unnamed in SECURITY.md *(carried; checked: no Cloudflare or edge line)*. |

## 2. Overall: 6 / 10 (unchanged)

- Layering between folders is machine-checked and holds. Inside the big folders there is still no order: memory/ (134 plus decisions 23), host/ (81), sources/ (83 entries), voice src/ (67), matters/ (57), scripts/ (108), LifeConnector (86). Only desk/ has ordered sub-zones.
- The #2443 matter-log move is still the biggest debt and has not started. Writers produce the legacy `Matter`, round-trip adapters sit in between, three "open" predicates disagree, pins live in two stores and readers fold the whole log. It spreads into desk (matter-net fallback), host (every-start migrations) and memory (two-way imports).
- One invariant is broken in code: `cli.ts:581` runs the memory-rewriting migrations from any checkout. The edge Worker is still not named in SECURITY.md.
- The same concept is answered twice in every area: export landing, his mail addresses, `isOn` on Mac and phone, pins, the wait write, close-assignment doors, tool shapes, add-on wiring.
- Real progress since the evening: anchorsOf split, WakeWhy deleted, displayStatusOf deleted, the watch can now be cleared (`writeMatterWatch(…, null)`), the voice write list is pinned, the ping watermark is closed, and a debt burndown of 54 issues landed (#2801).

## 3. Cross-cutting themes

1. **Flat mega-folders with one fallow zone.** memory-1 (134 files), host-1 (81), capture-2/6/11 (sources/ grab-bag), voice-2 (67), matters-7 (matter-list grab-bag), ios-1 (LifeConnector, 25 files loose at its root), ios-5 (DesignSystem), ext-11 (scripts/ 108). The template is desk's 14 ordered zones (.fallowrc.json, architecture.md:262-278).
2. **Half-finished migrations leave a live second path.**
   - Matters: the Matter→MatterNow→Matter round trip (matters-1), pins (matters-3), the every-start matter migrations (matters-5, host-4).
   - Memory: the legacy arrival id read on every sync (memory-6, raised in three audits now).
   - Voice: chapters are still served and parsed (voice-5).
   - Desk: dated fallbacks (desk-10) and matter-net's book branch (desk-6).
   - Extensions: edge "until #137" (ext-10).
3. **One concept, two or more answers.**
   - Capture: export landing (capture-3), his mail addresses (capture-4), file bytes by ref sniffing (capture-8).
   - Matters: three "open" rules (matters-2), about 9 read entry points (matters missed).
   - Desk: four close-assignment doors and three copies of the wait write (desk missed).
   - iPhone: `Integration.isOn` (ios-2), three tap→answer builders (ios missed).
   - Extensions: four tool shapes (ext-1), two door-admission implementations (ext-3).
   - Host: two readers of his name in people.yaml (host-8).
4. **Writers not centralised on strict paths.**
   - decisions.jsonl has 13 appends in 7 files (memory-4).
   - corrections.jsonl has two writers and no entry in memory.md (memory missed).
   - Desk SQL sits outside store/ (desk-3).
   - The live matter admission gate sits in the migration's carry module (matters missed).
5. **Upper-layer concepts leak down.** The runtime contract knows the main session (desk-8). Host knows the door mode and DoorRole (ext-5, ext missed). core/ carries single-consumer feature code (host-5). zones.ts does disk and voice-server reads inside time math (memory-5). records/ imports iOS resources (host-6).
6. **Files at the cap.** memory-files 825, words 852, who 800, host/watch 795, nightly 792, matter-list 781, voice.ts 779, main-session 773, whatsapp 764, bridged-chats 756. Tests: whatsapp.test 805, gmail-archive.test 788. Scripts: replay-matters-migrate and question-cases are exactly 800. The cap delays splits rather than forcing them.
7. **Docs and glossary drift.**
   - glossary.md:416 (matter row) and helpers.md:9 point at the retired store.
   - glossary.md:350 gives "fold" three meanings.
   - Voice's process has three names, in the glossary too (glossary.md:255/484).
   - "reader" has two meanings (architecture.md:237).
   - "ask" means a card on the phone (glossary.md:166).
   - edge #137 is stale.

## 4. Verified findings by area

Format: [severity][effort] title: fix (refs).

### Capture
1. [H][M] **A descriptor lives in four kinds of place, and a new source needs about 5 edits.** The edits are the enum, the descriptor, LISTED, the setting row and reach.ts's APPS table *(missed)*. The labels already disagree ("Mail" vs "Apple Mail"). Fix: one `sources/<name>/source.ts` per source; fold bridged-sources into bridgedSource; a test pinning setting-rows to SourceName.options; derive reach handles from a descriptor capability (messages-app.ts:270, bridged-sources.ts:15-24, core/setting-rows.json:584/612, memory/reach.ts:44-56).
2. [H][M] **The voice server's whole REST client sits in sources/voice-server/ (22 entries, 3.5k lines, 109 outside references).** Fix: make it a capability folder beside apify/. Keep only voiceSource and its feed in sources/. Move voice-store.ts next to the watcher.
3. [M][M] **An export lands in the archive two ways.** Instagram uses writesArchive; WhatsApp is imported by name in host/archive.ts. Fix: one way, either writesArchive or a generic `AppStore.readExports` (contract.ts:257, instagram-export.ts:499, host/archive.ts:31/391/425-467).
4. [M][S] **Two "one readers" of his own mail addresses, with different definitions** (gog token vs archive accounts), so the send guard and the event matcher can disagree. Fix: readOwnMailAccounts becomes the only reader and addresses derive from it (mail.ts:107-124, mail-accounts.ts:13-42, events/event-match.ts:49/72).
5. [M][M] **sources/archived.ts is a grab-bag** of stamps, display helpers, the Matrix schema and backfill cursors, with 30 exports and about 45 importers. Gmail is built with `matrixArchive`. Fix: split it into archive-store, chat-names and bridged-schema; rename together with a glossary line (archived.ts, gmail-archive.ts:66).
6. [M][M] **Apple Health copies outside the AppStore contract, and watch.ts turns it on by name.** connect-google does the same for gmail *(missed)*, and in total 9 non-test `isSourceOn("<name>")` sites remain. Fix: give Apple Health a `store.copy`, and add a `turnsOnWhen` capability (host/watch.ts:38-41/109-110, host/connect-google.ts:96-103, memory/contact-people.ts:185, memory/who.ts:469).
7. [M][S] **File bytes are found by sniffing Gmail and Mail ref shapes in memory/.** Fix: a descriptor `fileBytesOf` (memory/message-files.ts:16-17/166/188/533).
8. [M][L] **The Descriptor is a flat bag of about 34 optional members.** Fix: start with one exported `isConversation(kind)` used everywhere (memory/sources.ts:133, events/events.ts:193, find-refs.ts:215, host/archive.ts:197). Add the `conversation?` sub-part later.
9. [L][S] **Retirement is said three ways, and kind "repo" exists only for git.** Fix: make `retired` the single signal (github.ts:44-86, contract.ts:345-351).
10. [L][M] **The three chat-store readers repeat one skeleton, and the files sit at the cap.** Fix: move parse/withArchive into chat-reads.ts; split whatsapp.ts into reader, copier and bridge-ids; split whatsapp.test (805) and gmail-archive.test (788) along with them (whatsapp-chats.ts:95/98, bridged-chats.ts:123/144).
11. [L][S] **The contact-key rule lives in the Contacts reader (17 importers).** Fix: move it to records/ or core/. Say "source file" in architecture.md:237 so that "reader" keeps its glossary meaning (contacts.ts:35-66).
12. [L][S] **Fixtures sit in todo-list/, and the backend's verbs break the readX rule.** Fix: move gog.json and remctl.json to test-data/; rename to readTodoListBackend and the like.

### Voice capture
1. [H][M] **macSocket is one 454-line closure holding both the model-call scheduler and the privacy watermark.** It has type cycles with providers and quiet-ranges, and the Swift Helper class (about 470 lines) mirrors it. Fix: split into transport, mac/watermark.ts and mac/model-calls.ts, with a leaf types file; split Helper into MicWatcher, SocketLink and LLMRunner in QuietCore (mac-socket.ts:201-654, main.swift:122-594).
2. [H][M] **src/ has 67 flat modules, and speaker code is split.** naming-queue.ts (647 lines) and the voice-* math sit outside speakers/. Fix: pure moves into transcription/, mac/, speakers/, voices-runs/, push/, archive/ and conversations/, each with a fallow zone.
3. [M][S] **Chapters are no longer written, but the metric, the parse path and the "intelligence" name remain.** Fix: drop chapterLatency from /status and openapi.json; keep one `readLegacySummary`; mark the `chapters` output read legacy *(missed)*; rename the module (latency.ts:64-78, status.ts:94, feed.ts:133, voices-call.ts:80, intelligence.ts:1).
4. [M][M] **Long closure factories.** pageLabeler is 408 lines, pageProcessor 379, jobBench 234, healthRoutes 208. Fix: lift the pure rules out, starting with the thin-phone ones.
5. [M][M] **One process has three names** (speaker recognition, speech service, identity), the glossary mixes them too, and "voice" is overloaded. Fix: one glossary word each, rename the code, and a host migration for the labels (his OK) (glossary.md:255/483-484, host/voice.ts:52).
6. [M][S] **config.ts is a grab-bag with 38 importers.** Fix: env only; sha256Hex to core/hash; singleFlight to its own file; tables next to their users. The owner-zone move is optional, because it never bounds a day.
7. [L][S] **Model ids are a literal beside Life's tables.** Fix: a shared core/ table (providers.ts:12-15). This is the part of voice-1 that holds.
8. [L][S] **About 900 lines of test support sit in production src/.** Fix: move testing.ts, job-bench.ts and recognize-fixture.ts to test-support/ and extend imports.test.
9. [L][S] **host/voice.ts is 779 lines.** Fix: split it into voice-launch.ts and voice-cli.ts.
10. [L][S] **A 4.3 MB vendored plotly bundle sits in src/voices/** *(missed)*. Fix: move it to assets/ (routes/voice-page.ts:2-5).
11. [L][S] **Six redundant "one replica" ponytails.** Fix: one sentence in services.ts.

### Memory pipeline
1. [H][XL] **One zone, about 11 jobs, 134 flat files.** Fix: ordered subfolders store → time → people (voice-naming/) → pipeline → pages → matters → cards → reads, one zone per PR, as pure moves (.fallowrc.json:69-72, architecture.md:242).
2. [H][L] **memory, matters/ and decisions/ import each other both ways.** decisions/decisions.ts (703 lines, 46 import lines) is the real top of memory, yet it lives beside the ledger shapes at the bottom *(missed)*. Fix: move agent-question-lines.ts down to store/; pass the matter-confirmed ids into extract(); split decisions/ into cards/ (writers) and reads/ (decisionsNow) (extract.ts:20/501, instructions.ts:12, index-writer.ts:17, communication-styles.ts:13/219).
3. [H][M] **memory-files.ts: 825 lines, 107 exports, 135 importers.** Fix: split by job (paths, unit and episode reads, observation status, corrections, ledger, verdicts, commit); move latestBy to core; drop the cap exception (imports.test.ts:76).
4. [M][M] **decisions.jsonl has 13 append sites in 7 files, and corrections.jsonl has two writers that memory.md doesn't list.** pages.ts skips the stamp *(missed)*. Fix: one append call site per ledger, keeping the narrow parses; route pages.ts through recordCorrection; list both in memory.md:16-60; move the 10 card files into cards/ (pages.ts:584, memory-files.ts:627).
5. [M][L] **zones.ts (124 importers) hides a disk stat and a voice-server read inside time arithmetic.** Fix: pure math to core with a required tz; readZones, readZoneHere and noteZone in memory/time (zones.ts:9/28/76/91).
6. [M][M] **The legacy arrival id is remapped on every sync** (third audit in a row), and `ridesOn.matters` has no removal trigger. Fix: one migration (his OK), then delete the legacy* helpers; a debt issue for `matters` (arrival-appointments.ts:99-239, appointments.ts:112, life-decisions.ts:294).
7. [M][L] **God functions:** extract() 293 lines, episodes() 272, namingOf 179, buildOne 165. words.ts (852 lines) is a grab-bag. Fix: plan → run → lines for each step; split words.ts; move repliesOwed into open-items; rename `zones()`, `transcripts()` and `plain` (the part of memory-10 that holds).
8. [M][M] **Voice naming is about 3k lines under two prefixes.** Fix: memory/people/voice-naming/ with one prefix, and a header for naming-day.ts.
9. [L][M] **Connector and CLI reads live in the pipeline, tally.ts is used only by scripts, and LIFE_MAIL is imported from the mail renderer.** Fix: a reads/ zone; tally to scripts/; the sender constants to core/names (units.ts:27).
10. [L][S] **Two ceilings break the "a night reads only what is new" rule** (exchange-counts.ts:140-145, memory-files.ts:784-785). Fix: give exchange counts a cursor, or name both exceptions in memory.md.

### Matters
1. [H][XL] **The retired `Matter` snapshot is the live write model.** Every write goes Matter → MatterNow → diff → events, and every read goes back through matterOfNow, which makes up endingAskedAt, `offered` and policyHash. records/matter-version has 30 importers. Fix: writers emit MatterEvent[] with an expected revision, and readers take MatterNow. **First move the live admission gate (isAdmittedOf/isTouched) out of matter-carry.ts** *(missed)* (matter-store.ts:35-66, matter-carry.ts:410-440, matter-legacy.ts:174-288).
2. [H][L] **Three "open" predicates, plus local isOpen copies** (matter-state.ts:32, matter-observer.ts:165, memory/rule-matches.ts:24, matter-sweep.ts:349/377, matter-filter.ts:120, matters.ts:531, matter-eval.ts:324). Fix: one lifecycle predicate on MatterNow. **Keep closeRetiredMatters as the one place that closes a matter** (a documented decision with regression case matter-open-after-steps-ended). Delete legacyLifecycleOf and matter-net's book fallback.
3. [H][L] **Pins are dual-written to corrections and the log, and the book reads only the corrections.** Fix: the log's pin events become the one store; backfill (his OK); delete the pin re-grouping (correct-matter.ts:512-561, matters.ts:133-168/377-480).
4. [M][M] **Single-matter and open-matter reads fold the whole log, against memory.md:50.** About 9 read entry points over 3 shapes *(missed)*: one matter-net tick folds twice, and the connector converts three times. Fix: one index-backed readMatter(id), merges kept in the index, open readers on readOpenMattersIndexed, and two public reads (matter-store.ts:425, open-matter.ts:113, matter-sweep.ts:221/255, matter-arrival.ts:404, matter-catch.ts:111).
5. [M][M] **Migration code runs on every start and sits in live files.** Fix: a done marker in state; move carryLegacy*, the version-history reads and matter-log-move into one migration module (after item 1's gate move); delete replay-matters-migrate.ts when its window passes (host/migrate.ts:653-654, matter-store.ts:96-222/345-416).
6. [M][S] **Names and docs point the wrong way:** matter-folds holds merges, readMatterNow vs readMattersNow, matter-net, reopenMatterVersion, glossary.md:350/416, helpers.md:9 *(missed)*. Fix: rename to matter-merges, readMergedInto, over-matter-ends and reopenMatter, and rewrite the doc rows.
7. [M][M] **matter-list.ts (781 lines) says "Reads only" but holds the hand-out gate, worker choice and offers.** Fix: split it into matter-reads.ts and matter-hand-out.ts.
8. [L][S] **Adapter duplication around subjects** (matter-direct.ts:21-38, matter-list.ts:507-520). Fix: one subjectOf(MatterNow) and one hasLiveEffect.
9. [L][S] **matter-eval.ts (678 lines) is used only by a script, readDueWatchesIndexed is dead, and a doc comment is misplaced** (matter-state.ts:35-36).
10. [L][M] **Long orchestrators** (observeMatter 130 lines, sweepMatters 125, runMatterArrival 107). These shrink once item 1 lands.

### Desk
1. [H][M] **runAgentTurn is two modes behind 13 options**, and its two callers use disjoint halves. Fix: keep the shared claim and settle; add runWakeTurn and runAskTurn (run-agent-turn.ts:170-215, wake-due.ts:155-185, main-session.ts:506-580).
2. [H][M] **Store writes sit outside store/.** The wait SQL appears three times (two moves copies and test-desk.ts:53), and the two moves copies skip wait_events, which is a correctness risk *(missed)*. Agent-row SQL is duplicated, and assignment-writes.ts is a second writes home. Fix: named store functions (markDueNow with a test, setAgentRuntime, turn-row writers, setAgentBrief) and a test for SQL locations (agent-moves.ts:197/364, agent-changes.ts:223, runtime-fallback.ts:48, main-session.ts:565).
3. [M][S] **Four doors close an assignment, and two of them claim to be "the one way".** The tick's closer lives in a restart-recovery file *(missed)*. Fix: one closer in store/, re-exported nowhere else (desk-writes.ts:372, recover-agent-turns.ts:95, assignment-writes.ts:252/266).
4. [M][S] **Session config is built in the settle file, and the main session's config has two authors** (one rulesOf call is thrown away). Fix: agent-turns/session-agent.ts owns the main branch (settle-agent-turn.ts:82-183, main-session.ts:229).
5. [M][S] **matter-net.ts is named for a retired feature, keeps a legacy book branch, and Desk.embedder is dead.** Fix: delete embedder; rename to over-matters.ts; drop the book branch after a live-store count (matter-net.ts:22-24/78-110, desk-writes.ts:43-44).
6. [M][S] **main-session.ts is 773 lines with (ask, entry, say, handle, asked) threaded positionally** (the part of desk-2 that holds). Fix: one AskRun object; move stored-answer replay and stop into their own file. The two steer paths stay, per desk.md:24/167-170.
7. [L][S] **Optional transaction hooks in setWait**, a small copy of item 1 *(missed)* (assignment-writes.ts:204). Fix: explicit entries.
8. [L][S] **The runtime contract carries isMainSession and the pi-only routeSpeed.** Fix: capability flags derived in session-agent (contract.ts:113/116, pi-runtime.ts:289-547).
9. [L][S] **Misfiled folders** (the part of desk-5 that holds). agent-changes.ts holds all of his agent changes inside moves/, and the hand-out sits in wakes/. Fix: a changes/ folder, and move the hand-out beside assignments. The lone zones stay, since desk.md:128/138 documents them.
10. [L][S] **The Desk type lives in desk-writes.ts (52 importers).** Fix: store/desk.ts, plus matter-work and session writes split out.
11. [L][S] **Two dated compatibility branches have no issue.** Fix: one issue each with a live-store query (spoken-and-told-ask-intake.ts:262-275, recover-agent-turns.ts:230).
12. [L][S] **25 root tests (5.2k lines).** Fix: move them next to the code they test; keep scenario tests at the root.

### Host and foundations
1. [H][S] **Invariant broken:** `cli.ts:581` runs migrateSettings before every command from any checkout. The memory steps have no app-state guard, so a worktree's `bun life memory …` rewrites live memory/ *(missed)*. Fix: run the release steps only from the app's start under the lock, or guard them like migrateSettingsFile. Rename the function runReleaseMigrations (host/migrate.ts:641-653).
2. [H][L] **host/ is 81 flat files in one zone.** Fix: reads/, doors/, integrations/, outputs/, jobs/ and cli/ zones, ordered, as pure moves (.fallowrc.json:86-87).
3. [H][M] **The architecture doc's definition of host is wrong:** most of host is host-agnostic read models. Fix: a reads sub-zone or layer between desk-store and host; rewrite architecture.md:246; move core/service.ts into host.
4. [H][M] **Orchestrators sit at the cap,** and the whole top tier of host is 630-795 lines *(missed)*. runNight sets `steps.at` by hand. Fix: a night-steps list shaped like desk-tick; a watch-passes list; move status() out; split voice.ts; split the other 630+ files that mix a domain with an argv entry (nightly.ts:599, watch.ts:771, bridges.ts:706, chat-sync.ts:620).
5. [M][S] **Nine one-shot migrations run every time, with their carriers.** Fix: delete each step once it has run; matter-log-move and its imports.test.ts:551 exemption go with them.
6. [M][M] **core/ holds single-consumer features.** session-exchanges and web-fetch (stale header) are used only by the desk; service only by host. The owner-change and agent-act logs have no single record home *(missed)*. Fix: move them, and put the OwnerChange and AgentAct schemas in records/.
7. [M][M] **records/ holds wire contracts and iOS resources.** Fix: a wire/ zone at the same tier; move the shared JSON out of apps/ios; relation-words to memory. read-reply's retired reads are correct and stay (design-catalog.ts:2-3).
8. [M][S] **"status", "health" and "gate" are overloaded.** Fix: settings-gate.ts → change-setting.ts; health.ts → watcher-health.ts; `bun life status` prints Life's status.
9. [L][S] **Two readers of people.yaml.** Fix: one pure parse in records/truth.ts (models/prompt-parts.ts:51-58, memory/read-truth.ts:108).
10. [L][M] **Command entries are spread across about 10 files, with mixed argv parsing.** Fix: a host/cli/ folder with parseArgs everywhere; command.ts → cli/memory-command.ts.

### iPhone and clients
1. [H][L] **LifeConnector does everything: 86 files, 12.9k lines, 25 loose at its root.** Fix: split wire plus transport (LifeWire) from the @Observable stores (LifeThread); put the root files in subfolders. **Navigation stays in Kit**, per apps/ios/AGENTS.md:19.
2. [H][M] **The Mac and the phone decode Integration separately, and `isOn` means opposite things.** The Mac also hand-writes the tolerant decoder four times. Fix: a shared low-floor wire package; the glossary meaning for isOn; the phone's meaning renamed `isUp` (apps/mac/…/Integration.swift:36, Kit/…/Integration.swift:41).
3. [M][M] **Three ways to answer a tap,** and two of them drop the shown goal on Hand over *(missed)*. Fix: route every tap through Decision.answer and make AnswerRequest's initializer internal to Kit (Decision.swift:574, AskFullScreenView.swift:533, ItemRow.swift:55).
4. [M][M] **Pairing travels as loose optionals.** It silently falls back to the current pairing (against glossary.md:565), `queueIfOutOfReach: Bool?` has three states, and 24 `clientID: String?` parameters. Fix: one non-optional PairedLife and an `enum Delivery` (LifeStore+Actions.swift:44-157, LifeAPI.swift:60-135).
5. [M][M] **RootView and AskFullScreenView hold controller logic.** Fix: FieldTarget routing and AskPageState in Kit (RootView.swift:479-518, AskFullScreenView.swift:46-75/510-549).
6. [M][M] **Feature views and a model sit in DesignSystem; copy lives in Kit, LifeUI and Shared** *(missed: Onboarding.swift:4-20)*. Fix: move ChatListRow and friends, ThreadItemRow/ItemState and FieldDictationRun out; one copy home. Palette, Metrics and Catalog stay, as documented.
7. [M][S] **The Mac decodes helper answers outside LifeAppWire, untested, and SetupParts.swift is a grab-bag.** Fix: move CloudFolder and Voice into HelperAnswers.swift; Flow and AIPick into LifeAppCore (SetupParts.swift:607-714, SetupWindow.swift:310/415).
8. [M][L] **Naming:** "ask" means a card; Kit Health, Incidents and OwnerSettings hold other things. Fix: a glossary decision first (it touches dated design picks), then the rename.
9. [L][M] **App-layer logic is tested only through E2E** (LifeStore answer sequencing with a 1-second sleep, SyncStore 568 lines, CaptureStore 523). Fix: push the state machines into Kit as reducers.

### Extension points
1. [H][S] **The edge Worker is still not named in SECURITY.md** *(carried; grep finds no Cloudflare or edge line)*, and its anchor #137 closed on 1 Dec. This breaks the audit-test invariant. Fix: delete apps/edge with tailscale.ts (hostedbyme Bundle D), or name it in SECURITY.md with his OK (edge.ts:3, architecture.md:195/295).
2. [M][M] **Four tool shapes, two adapters, two `as unknown as` casts.** Fix: one ToolDefinition with a surface-aware caller. registerEvents stays outside, since it is protocol handlers (mcp-tool.ts:61-85, shared-write.ts:58-77/136, door-tool.ts:16-31, door-mcp.ts:145-154).
3. [M][M] **Host owns the desk's concepts.** `mode: "door"`, DoorRole and surface checks sit inside the shared `run` bodies *(missed)*, and tool() is 128 lines. Fix: policy flags plus per-surface wording and refusals on the WriteCaller the desk builds; split tool() into register and callPipeline (mcp-tool.ts:239/264-392, shared-write.ts:37/44, agent-tools.ts:118, todo-list-tools.ts:56).
4. [M][M] **The door is a hand-routed Bun.serve that also serves the connector's main-session path, and the connector reaches it over loopback** *(missed)*. It also rebuilds a whole MCP server per request *(missed)*. Fix: a Hono app; a main-session-route module; an injected port or a documented contract; cache servers per agent (desk-door.ts:37/140-205, agent-tools.ts:32).
5. [M][S] **Door admission has two implementations and gates on string tool names.** Fix: a caller `admit()` bound to def.name; per-tool flags on the definition (door-mcp.ts:121-127, turn-refusal.ts:47-52/128-148).
6. [M][S] **Add-ons have no contract, and one injection is written twice.** Fix: a `situationInputsOf()` first; a registry only if a fourth add-on comes (nightly.ts:690, command.ts:423).
7. [L][S] **The server imports the plugin's hooks/door.ts, and the doors path is never compared.** Fix: rename it to a door-wire.ts contract; assert `doorsDirOf(homedir()) === DOORS_DIR` (send-guard.ts:11, pi-extension.ts:9, door.ts:63, life-plugin.test.ts:67).
8. [L][M] **scripts/ is flat (108 entries), with two files at exactly 800 lines.** Fix: split into checks/, release/, replay/, bench/ and design/; split question-cases.ts.
9. [L][S] **Skills reach Claude only.** Fix: decide first, then add a glossary line; no new infrastructure yet.
10. [L][S] **Tool pages have no version or review lane.** This is the surviving part of ext-6: the exception is documented, and pages are built from runtime values.

## 5. Fix plan (independent PR trains, by value and risk)

Strict = AGENTS.md strict path. Owner OK = he must say yes to the list.

| # | Workstream | Contents, in order | Strict? | Owner OK? |
|---|---|---|---|---|
| A | **Invariants and bugs first** (small) | Host 1 (migrations only from the app). Ext 1 (edge: delete, or a SECURITY line). Desk 2's markDueNow with wait_events, plus a regression. iOS 3 (taps drop the shown goal). Capture 4 (one mail-address reader). Memory 4's corrections writer, plus the memory.md list. | Yes: migrations, desk/, memory writers, the connector's answer path | Edge, if it stays |
| B | **Matters: one model** | Move the admission gate out of carry → Matters 1 → 2 → 4 → 3 → 5 → 6, 7, 8, 9, 10. Desk 5 (matter-net) rides along. | Yes: memory writers, migrations | Yes: pins backfill, end of the matter-versions history |
| C | **Memory seams** (after B's writers) | Memory 3 → 4 (append doors) → 2 (ledger down, extract without matters, split decisions.ts) → 1 (zones, one per PR) → 5 → 8 → 7 → 9, 10. | Yes: decisions.jsonl writers, draft-send moves, index-writer | No (moves only). Memory 6's arrival migration goes to I |
| D | **Desk spine** | Desk 2 (store owns the SQL, plus a location test) → 3 (one closer) → 1 (runWakeTurn/runAskTurn) → 4 + 8 (session-agent) → 6, 7 → 9, 10, 11, 12. | Yes: desk/ | No |
| E | **Host shell** | Host 5 (delete ran steps) → 4 (night-steps list, top-tier splits) → 2 + 3 (zones, reads sub-zone, doc) → 6, 7 → 8, 9, 10. | Yes: host/http (reads move), migrations | No |
| F | **Connector and door** | Ext 3 (policy on the caller) → 2 (one tool shape) → 5 → 4 (Hono door, main-session route) → 7 → 6, 8. | Yes: host/http, desk/door | No |
| G | **Capture** | Capture 1's setting-rows test (cheap half) → 2 (voice-server client out) → 3 → 7 → 6 → 5 → 1 (per-source folders) → 8 → 10, 11, 9, 12. | Partly: each source's `send` moves with its folder | No (archive files untouched) |
| H | **Voice server** | Voice 3 → 1 → 6 → 2 → 4 → 7, 8, 9, 10, 11. | No | The voice 5 rename goes to I |
| I | **Data migrations batch** (one list for his yes, run from the app under the lock) | Arrival-id recipe (Memory 6). Pins into the log (B). Speech-service labels and secret (Voice 5). Any store step D needs. | Yes | **Yes, all** |
| J | **iPhone and Mac** | iOS 2 (shared wire, isOn) → 4 → 5 → 1 (split LifeConnector) → 7 → 6 → 9 → 8 (rename, after a glossary decision). | No | No |

Order: A now. B before C. D, E, G, H and J run in parallel. F follows D's store work. I is one batched list.

## 6. Since the last audit (evening, 083e9034a → 9c68594e7, 111 commits)

| Area | Old | New | Fixed | Still open | Worse or new |
|---|---|---|---|---|---|
| Capture | 6.5 | 6 | Partly: the 54-issue burndown (#2801). Lid maps not re-verified: three readers still exist (whatsapp.ts:91/98/134). | Flat folder (3), whatsapp and mail near the cap (4), mail accounts read twice (5, now judged medium: two definitions), copied parse/withArchive (7), glossary archive line (8), Apple Health by name (9 nit, now medium). | The voice-server client is misfiled with 109 importers. Two export-landing paths. File bytes sniffed in memory/. Fifth wiring place (reach.ts). Two test files over or at the cap. |
| Voice | 6 | 6.5 | Ping/pong watermark (mac-socket.ts:17 "never… on a ping"). The write set is pinned (VOICE_SERVER_WRITES test). Freeze fix (#2844). | mac-socket closure (1), flat src (4), config (5), three names (6), voice.ts 779 (7, grew from 738), near-cap tests. | Chapters metric and parse path still served. 4.3 MB vendored bundle in src/. Long thin-phone factories. |
| Memory | 5 | 5 | Not much. Icon picks moved to memory/icon-picks.jsonl (#2795). check→decision rename mostly done (checksKeyOf survives in 2 comments). | Flat folder (1), memory-files 825 (2), card spread (4), arrival-id alias (5, third audit), words 852 (6), god night steps (8), files at the cap (9), email in memory (10). | decisions.ts as the top of memory. 13 decisions.jsonl appends. corrections.jsonl has two writers. zones.ts reads disk inside time math. Read-all ceilings against the rule. |
| Matters | 5 | 4 | displayStatusOf deleted. | Snapshot model (1, 28→30 importers), three open rules (2), pins in two stores (4), whole-log reads (6), migration code (9), names (10), docs (11), sizes (12). | The live admission gate sits in the migration's carry module. About 9 read entry points. matter-list 781. Stale helpers.md. Rating lowered for no progress and wider measured spread. |
| Desk | 6 | 6.5 | Watch clearing (writeMatterWatch takes `null`). anchorsOf split (0 sites left). WakeWhy deleted. | Two wake loops (2, now documented in desk.md:195). SQL spread (4). Folder misfiles (6, partly). Desk in desk-writes (8). Root tests (9). Big files (11). | runAgentTurn's 13-hook fork. Wait write ×3 with wait_events skipped. Four close-assignment doors. Desk.embedder dead. Session config in the settle file. |
| Host | 6 | 6 | Settings gate: one writer (#2805, #2821). | Flat root 77→81 (1). runNight (3). matter-log-move exemption (4). records/ mixing (5). core misplacements (6). | Migrations run from any worktree (invariant). The doc's host definition. The whole top tier is near the cap. status/health/gate names. Two people.yaml readers. CLI spread. |
| iPhone and clients | 6.5 | 6.5 | Settings and messaging work landed. Onboarding, RootView and LifeStore were not re-raised in this pass (not re-verified). | LifeConnector (now 86 files and 12.9k lines, from 65 and 10.1k). Mac Integration decoder (12, now a high: isOn opposite). "Ask" double meaning (5). DesignSystem (6). No app tests. Setup in SetupWindow. | Pairing optionals. Three tap→answer paths drop the goal. Copy in three modules. Mac helper answers decoded untested. |
| Extension points | 6.5 | 6.5 | The send guard's file list and the events stream landed (#2794) without new shapes. | Edge not in SECURITY.md (1, invariant, unchanged). Four tool shapes (2). Surface branches (3). Plugin path unpinned (4). Skills (6). scripts (9, 99→108). Name gates (10, now medium). | The door is a hand-rolled HTTP server, plus a loopback call from the connector. MCP server rebuilt per request. Add-on injection duplicated. |

Net: the evening's workstream A partly landed (watch clearing, the voice watermark and the write pin), and so did the desk's anchor split. B's matter-version burndown and C/E (matters, memory) have not started, so the overall score holds at 6. Two invariant gaps should lead the next train: migrations from a worktree (new) and the edge Worker (carried).

The previous report is at /Users/ericedouard/Work/life/.claude/worktrees/audit-2026-12-09-night/docs/plans/2026-12-09-architecture-audit-evening/report.md.
