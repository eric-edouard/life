# Rebuild behaviour audit (Opus, blind) — 10 Dec 2026

Range: `0d69a96ff` (before H3 #2981) → `27b2fa5d4` (after H2 #2992). 1,459 files, +53,437 / −38,500.
Method: per-area `git diff`, then a "net" filter that drops every removed line re-added verbatim anywhere in the range
(moves between files), so what was read is logic that truly changed. Regression-case ids were diffed repo-wide
(`case <id>` / `Regression case: <id>`), and every test removed without a same-named replacement was listed per area.
Owner rulings used as the yardstick: the 10 Dec rebuild invariants (plumbing only, every feature kept, data model may
change shape never meaning, history unlimited) and the approved behaviour changes (agent guard limits: refuse unknown
tool fields, page big reads, cap held polls; wider model-quota guard; web relay auto-deploy; near-exact indexed voice
search; "Mark as read/unread"; matters delete-first; Android parked).

Severity: HIGH = a feature or guard is lost or wrong in normal use; MED = a real behaviour change in some cases or a
silent drift from a documented decision; LOW = observability, edge cases, copy.

---

## 1. decisions — MINOR_DRIFT

**Preserving refactors**
- `readAll` folds `decisions.jsonl` incrementally through new `decision-store.ts` tables in `derived/memory/index.sqlite`
  (`decision_lines/cards/refs`); full Zod validation and JS settlement still run (`agent-question-state.ts`).
- New scoped reads `readOpenAgentQuestions`, `readAgentQuestionById`, `readAgentQuestionsForRefs` replace whole-log
  `agentQuestionsNow()` in the inbox, hand-edit, payment-slip, later-time, deletions and answered-himself.
- The three big prompt strings (`DECISION_SELF_CHECK`, `DECISION_RULES`, the `ask/<page>` pages) moved to
  `prompts/decision-self-check.v1.md`, `decision-rules.v1.md`, `ask-pages.v1.md`. Checked word by word against the
  old template literals: identical apart from escaping.
- `channelNameOf` now derives from `SOURCES`: checked every network, `gmail`/`mail` → "Mail", `imessage` → "iMessage";
  same output.
- `decisions.ts` inbox read split into scoped projections (`decision-poll-slices.ts`); 5 s locked-read reuse kept
  (`LOCKED_READ_MS`), now in a `BoundedCache(4)`; test `h2-decisions-locked-reuse` is stronger than the old one.
- Budget "Raise" now returns the `changeSetting` result line instead of `[]` (more information, same act).

**Approved behaviour changes**
- `cardVersion` stale-card refusal (H1 "cardVersion"): `answer-decision.ts` now throws `STALE_DECISION` for any acting
  answer whose `cardVersion` is missing or differs (Later is exempt). Phone wiring checked: `Decision.answer(_:)`,
  naming answers, `ItemRow`, `CardFullScreenView`, `DraftChangeSection`, `ChatComposer`, `ChatPageSends`,
  `MessagingStore`, `ChatSends` and notification answers (card re-read before answering) all pass it. Matches intent.

**Unintended / breaking**
- MED `apps/server/src/memory/decisions/answer-decision.ts` (stale check) + `host/http/tools/decision-tools.ts:163`
  `answer_decision` `says`: BEFORE an agent answering in his chat (Claude via the connector, `bun life memory
  answer-decision`) needed only `ref` + `options`. AFTER every acting answer without `cardVersion` is refused. The
  field is described in the Zod schema, but neither `read_inbox`'s nor `answer_decision`'s `says` text tells the model
  to copy `cardVersion` from the card it read. Impact: "answer it for me" in a connector chat fails until the model
  happens to send the field. Fix is one clause in the `says`.

**Questionable**
- `readOpenAgentQuestions` prefilters cards with an SQL "settled" heuristic (`decision-store.ts` `nextSettledOf`: e.g.
  `answered` with no act option → settled) before the JS settlement. Two definitions of "settled" can drift; any card
  state that reopens through a line kind not listed there would never reach the inbox. `memory-store.test.ts` has a
  parity test for the current kinds; worth a comment naming the JS side as the one truth.
- Inbox `complaints` (caretaker's "being fixed") now receive only open cards (`decisions.ts:638`), before all cards.
  Reads as intended (only an open caretaker card is shown) but is a narrowing.

**Tests**
- `decisions-key.test.ts` "the checks" replaced by a stronger locked-reuse test. No coverage lost.

---

## 2. matters — MINOR_DRIFT (approved delete-first rebuild; several drifts beyond "plumbing")

**Preserving / approved**
- Snapshot model deleted (`matter-state`, `matter-store`, `matter-legacy`, `matter-carry`, `matter-snapshot-attention`,
  `matter-eval`), all reads on `MatterNow` and the event log. Approved (matters delete-first, 10 Dec).
- Observer prompt `memory-matter-observer.v11` → `v12`: new action vocabulary (`open`/`revise`/`closing`/`close`/
  `reopen`), same bars (concrete need, one ending one matter, marks by him, projects, privacy); the read-shapes list moved
  to the output section. 3 rounds / 12 reads kept (`MAX_OBSERVER_ROUNDS`, `MAX_READS`).
- Kept per owner ruling: `QUIET_DAYS = 7`, benefit/delayCost, move-ended history, holds.
- Delivery marks moved out of the log (`notified` events) into `derived/.../matter-deliveries.json`
  (`matter-delivery.ts`): a data-model change; should be on the rebuild data-changes list.

**Unintended / breaking**
- MED `apps/server/src/memory/matters/matter-events.ts:118-170` + deleted `close-retired-matters.ts`: BEFORE a matter
  closed only when the night's `closeRetiredMatters` decided it (documented decision, case
  `matter-open-after-steps-ended`; the 9 Dec architecture audit said "keep closeRetiredMatters as the one place that
  closes a matter"). AFTER any `step_ended` (owner, code, observer) fold-closes the matter at read once its last
  actionable step ends. Because it is a fold, replaying his existing log may now read matters closed that were open.
  The regression case was rewritten to the new meaning.
- MED same deletion: BEFORE when a matter's ended steps were all link endings (`by: "link"`), the night wrote
  `closing` (asks him whether it is done). AFTER link endings exist only in the derived view and nothing writes a close
  or closing for them: such a matter stays open.
- MED `matter-arrival.ts`: BEFORE `MAX_CHUNKS_PER_TICK = 4` and `MAX_CHUNK_CHARS = 48_000`. AFTER no per-tick cap and
  24,000-char chunks. After a backlog (Life restarting after the pause) one tick screens every chunk, each a model call:
  twice the calls for the same text, all in one tick. Quota-burst risk on restart.
- LOW `matter-arrival.ts` `screenChunks`: BEFORE a throwing chunk logged `run.error` (`step: "matter.arrival"`).
  AFTER `catch { break; }`: silent.
- LOW `matter-arrival.ts`: appointment candidates were marked seen only once all their items were screened
  (`settled`); now they are read and marked before screening.
- LOW `matter-catch.ts`: `MAX_CATCH_CHUNKS` 25 → 20; `UNIT_BLIND` also skips `all:` and `area:` rules.
- LOW `matter-controls.ts` `stepEndingsOf`: a code-ended step with only a derived proof ref is now skipped (no
  `step_ended` written).
- LOW `matter-list.ts` `waitingIdsOf`: the `!s.isClosing` filter dropped (closing steps' due dates now count as waiting).

**Tests**
- 133 test names gone (snapshot-model tests). 24 named regression ids left their original files; all 24 are still
  named somewhere, most folded into combined tests (`matter-events.test.ts:531` "rehomed fold guards",
  `matter-observer.test.ts:305` six ids in one test, `matter-gate-now.test.ts:99`).
- Weakened: `observer-namesake-relative` was an eval fixture (`matter-eval.test.ts`); now only asserts the v12 prompt
  still contains the rule (`matter-observer.test.ts:306`). The model behaviour is no longer exercised.

---

## 3. memory (top-level `apps/server/src/memory/*.ts`) — MINOR_DRIFT

**Preserving refactors**
- One derived store `derived/memory/index.sqlite` (`memory-store.ts`) now holds units, quotes (`unit_quotes`, replacing
  `unit-quotes.sqlite`, old file removed at open), episodes, observations, supersessions, the ledger and decisions;
  `memory-reads.ts`/`ledger-store.ts` read it. Append-only `memory/` files are untouched; only derived files change.
- `normalize`/`nameKey` moved to `unit-names.ts` over `core/fold-text.ts` (`withoutMarks` = the same `\p{M}` strip):
  same output, so stored ids and slugs are unaffected.
- `deleteFromMemory`: the search for `about` and the shown add-on keys (personas, histories, situations) are now
  injected by the host (`host/deletion-door.ts`), with an in-process default; same preview/write contract.
- `lidPhonesNow` generalised to each enabled source's `handleAliases` (WhatsApp still the only one); still empty when
  WhatsApp is off.
- `readAppended` folds switched to `{ inPlace: true }` (complaints, coverage, told-life, instructions, read-replies,
  icon picks, appointments): same results, no copy per line.
- `lifeVoice` read moved to `prompts/life-voice.v1.md` through the prompt registry.

**Unintended / breaking**
- LOW-MED `apps/server/src/memory/search.ts` (unranged search): BEFORE episode candidates came from every live episode
  file with corrections applied (`episodesWhere` → `episodeTextNow`). AFTER, with no `from`/`to`, they come from the
  index's `searched_texts` rows for indexed episodes. An episode written since the last reindex, or one whose text a
  correction changed since, is not searchable (or is searched by its old text) until the index catches up.
  Ranged searches still read live episodes.

**Questionable**
- `index-writer.ts` `readStaleness` (truth newer than the index, or any indexed `memory/` file newer → rebuild) is gone;
  freshness is now per-file cursors (`file_cursors`, `state_stamps`). Worth one check that a `truth/` edit still
  triggers the re-derivation of name-dependent rows (`index-writer.ts:370` compares `newestIn(TRUTH)`).

**Tests**
- Gone: `index-writer.test.ts` "the index is stale when indexed memory/ inputs or truth/ change…" and "stored search
  hashes keep the exact ranked text and pre-hash indexes rebuild"; `unit-quotes.test.ts` (quote-day-index);
  `historical-collection-search.test.ts` "an index from before units.chat…". The new `memory-store.test.ts` and
  `shape-drift-isolation.test.ts` cover the store, but the truth-staleness case has no direct successor.
- `situations.test.ts` case kept (renamed, now also covers injected refs).

---

## 4. addons (`apps/server/src/personal/**`) — CLEAN

- New `addon-cursors.ts` (`state/memory/addon-cursors.json`, derived): per-person month digests decide which history
  months to rebuild; every input is still read, and a month is rebuilt whenever its input digest or the stored
  `inputs` differ — the same rule as before (`built.get(month)?.inputs !== m.inputs`), plus skipping unchanged people.
  Approved (H2 "add-on cursors").
- Personas: skip all reads when no paged person is due (`REBUILD_AFTER` 7 d kept); due rule unchanged.
- `personal-add-ons.ts` gathers the add-on parts and the shown keys deletions need (moved from memory).
- No tests removed.

---

## 5. capture (`sources/*.ts`, to-do list, payments, Apify, web search) — CLEAN

- Big files split by job (`archive-store.ts`, `gmail-copy.ts`, `whatsapp-copy.ts`, `notes-copy.ts`, `imessage-source.ts`,
  `mail-mime.ts`, `matrix-service.ts`, `bridged-copy.ts`, `messages-app-automation.ts`). The copy SQL, the
  `QUIET_MS` wait for notes, the WhatsApp call-history copy (type 59), `IN_PLACE_MS` 7 d and `ALWAYS_MS` are all
  present verbatim in their new homes.
- Archive schema: every `create table`/`create index` statement in the archive code is identical before and after
  (compared case-insensitively). No new archive table.
- `incoming` reads now carry `limit INCOMING_LIMIT` (501 = `MAX_PAGE` + 1). `events.ts` `readNewMessages` already cut
  pages at `MAX_PAGE` and sets `isCut`/`end` to resume, so the cursor still drains the backlog page by page. Same
  outcome, bounded memory.
- `chatDays` removed from source descriptors: it was never read. `mail-mime.ts` memo bounded to 2,000 parsed `.emlx`.
- No tests removed.

---

## 6. voice (voice server, db, identity, Life's voice reader) — CLEAN

**Preserving refactors**
- Server split into stage folders (`cut/`, `intelligence/`, `mac/`, `naming/`, `phone/`, `push/`, `reads/`,
  `transcribe/`, `backup/`, `speakers/`); compiled-binary worker list updated to the new paths
  (`build-server.ts:30-32`, `worker-urls.ts`), so the VAD, voice-map and archive-copy workers still ship.
- Chapters reads moved to `intelligence/old-chapters.ts` (feed, turns, status latency): same SQL.
- The speaker-clip "is this turn on the map" guard moved into `naming-queue.ts:654` `isTurnOnMap`; same 403/404.
- Shared `Instant`/`Sha256`/token-hash Zod types replace per-file copies.
- One migration `20261210033714_queue_and_search_indexes.sql`: indexes only (drops `transcription_jobs_state`, adds
  partial/compound ones, adds capture-window columns for search). No row deleted (history-unlimited ruling holds).

**Approved behaviour changes**
- Life's voice token (H1): Life now calls voice with its own scoped `lifeToken` (`LIFE_TOKEN_HASH`) instead of the
  phone's device token; 8 routes moved from `device` to `life` scope. `host/voice.ts` mints `lifeToken` when missing
  (`MINTED`), and the device token still opens every route (`app.ts` `tokens`), so the phone is unaffected.
- Near-exact indexed voice search (`reads/search-clusters.ts`, a cluster index over passages). Approved.
- Push relay moved to `apps/push-relay` (see relay).

**Unintended / breaking** — none found.

**Questionable**
- First launch after the rebuild depends on `lifeToken` being minted before Life's first voice read; until then reads
  fail with "voice server not set up". Ordering only; self-heals.

**Tests**
- Gone with `testing.ts` `undoNewestMigrations`: "the one-time reopen recovers expired samples…" (naming/excerpts),
  "credits used up, the 24 Oct migration…" (jobs-speech), "the upgrade fails each Scribe send the old worker put back"
  (scribe-dispatch). The migration code itself is still there; only its recovery tests went (acceptable under the
  no-compatibility ruling, but those paths are now unexercised).
- `location.test.ts` "a wall-clock time in a zone, across daylight saving": `zonedInstant` was unused and deleted.
- `voice-reader-route-contract` kept and strengthened (non-device scope required).

---

## 7. desk (`desk/**` runtimes, wakes, store; `desk-store/`; `events/`) — MINOR_DRIFT

**Preserving refactors**
- Every desk SQL write moved into `desk/store/*-writes.ts` (agent sessions, moves, threads, turns) and reads into
  `desk-store/` (H3 "store SQL ownership"): the statements are the same rows, columns and conditions.
- Decision → assignment lookup batched (`desk-store/decision-owner-reads.ts` `decisionAssignmentsOf`) with the same
  fallback chain as before (`decision_owner` row → card's `assignment` → the agent's first assignment).
- `sessionAgentOf` moved to `assignments/session-agent.ts`; the main session still defaults to `low` effort
  (`MAIN_EFFORT`).
- Main-session prompt text `ANSWER_FIRST` and `MATTER_WORDS` moved to `prompts/answer-first.v1.md` and
  `matter-words.v1.md`: checked identical. `owner-rule.v1.md` likewise.
- Door keys: session-ref check now `SESSION_ID` from `claude-plugin/door-wire.ts`, the same `/^[\w-]{1,100}$/`.
- `readLoginEnv` moved into `runtimes/host-sessions.ts` (login-shell env, 15 s timeout, never logged).
- Send guard: `OWNER_WRITES` list byte-identical (moved to `core/write-allowlists.ts`); the regex now also refuses
  dash tokens before a command or verb (`bun life --yes pair …`): strictly stronger.

**Approved behaviour changes**
- Runtime isolation and indexed/batched scale (H3). `MAX_HANDED` unchanged.

**Unintended / breaking**
- MED `apps/server/src/desk/wakes/desk-polls.ts`, `event-queue.ts`, `desk-store/matter-wake-reads.ts` (its
  `readMatterWakeFilters`/`wakeFiltersOf` deleted, commit c917eae65; doc comments at `desk-polls.ts:95,281` and
  `event-queue.ts:71` still name `wakeFiltersOf`): BEFORE an assignment holding a matter's lease also woke
  directly on that matter's watch triggers and, for a matter he said to handle directly, on every message of its people
  (the message itself queued to the agent). AFTER desk polls use only the assignment's own wait filters; the matter's
  watch reaches the agent only through the watcher's facts-only `matter.woke` (`host/matter-waits.ts`), one per chat
  per look. `agents-now.ts` still *shows* the leased triggers as if the agent hears them (`leasedWatchesOf`), so the
  UI and the wake path now disagree. Possibly intended by the matters rebuild, but it is a wake-path change no ruling
  names.

**Tests**
- Gone without a direct successor: "a card asked before the desk kept its owner stays its agent" (fallback still in
  code), "W16a: a wake into a session past the old 120,000-token limit resumes it", "a stored filter without the key
  still matches every message of its chat", "a change in an old form (the Personal flag, a role) is refused…",
  "the plugin" (life-plugin). All legacy-shape cases; acceptable under no-compatibility.
- Send-guard: four tests folded into `send-guard-owner-writes-all-forms`, which iterates every `OWNER_WRITES` entry
  in four shell forms: no coverage lost.

---

## 8. connector (`host/http/**`, `desk/door/**`, `apps/claude-plugin/**`) — MINOR_DRIFT

**Preserving refactors**
- One admission for local routes: `host/local-key.ts` `localAdmission` (loopback `Host`, no browser `Origin`, local
  key) replaces the per-file checks in `status-reads.ts` and others; the port check is now exact when a port is given.
- Shared writes, door tools and connector tools read from one definition (`tools/shared-writes.ts`,
  `request-decision.ts`); door policy in one place (`desk/door/*`). Every refusal of the old code was checked by its
  words and is present exactly once in the new tree: steered turn, unread Ask Life question, main session acts only on
  his words, "he said more since this turn began", not active / not yours / another assignment, "the main session
  never changes itself", `continue_on_mac` his app only, revoke needs "Are you sure?" and typed words, agent-paired
  app's words are not his, files routes "his app's token only", tap/confirmation only from his phone, typed-card and
  suggestion checks, to-do `said`/`obs` rules, settings, Apify card ownership, `doing`/`eta`.
- `events/list|poll|stream` extension moved into `tools/event-tools.ts` (`requestHandler`) and `host/event-*.ts`.
- `READ_BUDGET` 30,000 for agent reads kept. Plugin `door-wire.ts` shares `SESSION_ID`, door URLs and `FILE_TOOLS` with
  the server (plugin 1.3.1 → 1.4.0).

**Approved behaviour changes**
- Unknown tool fields refused (`unchecked` schema wrapper removed; `.strict()` objects) — approved guard limit.
- Paged reads: optional `cursor`/`limit` (`answerPageOf`), default still "all" — approved, non-breaking.
- Typed refusals: errors carry `_meta["life/refusal"]` beside the same text. `MAX_HELD_POLLS = 32` on held
  `events/poll` (host) — approved "cap held polls". OAuth pending codes capped at 100; plugin session map at 200.

**Unintended / breaking**
- MED (same finding as decisions) `host/http/tools/decision-tools.ts` `answer_decision`/`read_inbox` `says`: no
  instruction to pass `cardVersion`; acting answers from a connector chat are refused as stale until the model sends
  it.

**Tests**
- Nothing lost; new `route-admission.test.ts`, paging and refusal tests added.

---

## 9. host (`host/*.ts`, `host/status/**`, `host/windows/**`) — MINOR_DRIFT

**Preserving refactors**
- CLI on commander (`cli.ts`, `memory-command.ts`, `cli-output.ts`); the hand-parsed `command.ts` deleted. The nightly
  stages became one inventory (`processing-steps.ts`: contact-people, gather, units, episodes, extract,
  project-situations, recorded-days, exchange-counts, mentions, closeness, pages, communication-styles, situations,
  appointments, personas, histories, exchange-reads, conversation-summaries, voice-naming, index, day-records,
  hear-voice-notes, historical-units, passages); `nightly.ts` runs them in the old order with the old gates
  (`settings().voiceNaming`, `isOn("appointmentsCalendar")`, `hasAddOn("personas")`), and `sweepMatters` still runs.
- Desk-agent CLI guard kept and strengthened (`cli.ts:239-247, 609`: commander `preAction` + pre-parse check of
  `OWNER_WRITES` under `LIFE_DESK_AGENT`); `--setup` limit kept (`settings-command.ts:86`).
- Backfill spend stop moved into `spendGuard` (`spending.ts:289`, `isPassed`) — approved "wider model-quota guard".
- Apple Health background sync generalised to any source's `backgroundSync` (still auto-adds the source when the
  phone uploaded data).
- Watcher reindex is now incremental every tick (`reindex()` returns whether anything changed); embedding after it
  is unchanged. `report.ts` (strict path) only renamed (`checks` → `decisions`, `health` → `watcher-health`).
- Glossary renames (`health.ts` → `watcher-health.ts`, `card-chat-files` → `decision-chat-files`,
  `core/service.ts` → `host/launchd.ts`, search worker into host).

**Unintended / breaking**
- MED `apps/server/src/host/migrate.ts` deleted (H4, 529a38257): BEFORE Life.app start ran `runReleaseMigrations`
  (settings retired keys, corrections `not-worth-naming`, `attention:` matter keys, decision names, seen-decisions
  move, message senders #2532, draft files, decision event tags). AFTER no release step runs at all. Consistent with the
  "migrate the archive once at the end" ruling, but every one of those rewrites is now owed by the final migration;
  they should be on `docs/plans/2026-12-10-rebuild-data-changes.md`.
- LOW-MED `apps/server/src/core/settings.ts:351-355`: BEFORE `readSettings` stripped retired keys (`desk.handOut`,
  `desk.asksAnsweredBy`, `personal.relationshipReads`, `voice.backups`) before the strict parse. AFTER a file holding
  any of them throws ("a corrupt one throws": the watcher and the nightly stop). Checked his live
  `state/settings.json`: none present and it parses under the new schema. Risk is only for other installs / old copies.

**Questionable**
- `bun life memory status` verb is gone from the memory CLI (status lives at `bun life status`).

**Tests**
- 13 `migrate.test.ts` cases and `command.test.ts` "renamed verbs gone under old names" / "unknown flag is a usage
  mistake" removed with their code. `watch.test.ts` "voice-off-staleness-reindex" and `nightly.test.ts` "a voice
  naming that cannot read lifelog" removed; the first loses the truth-staleness reindex check (see memory).

---

## 10. models (`models/**`, `prompts/**`) — CLEAN

- Prompt texts moved out of code into versioned files with `prompts/versions.json` (sha256 + "rechecked" line):
  `answer-first`, `ask-pages`, `decision-rules`, `decision-self-check`, `matter-words`, `owner-rule`, `life-voice`
  (rename to `.v1`), `messaging-quick-suggestions` v1 → v2 (rename only, 100% similar). Each moved text compared
  against the old literal: identical. `{{owner}}` fill still always the owner's name (`prompt-parts.ts`).
- `memory-matter-observer.v12` is the only prompt whose words changed (matters rebuild; see §2); versions.json says
  re-checked 8/8 fixtures with `scripts/matter-eval.ts --check`.
- Provider checks moved onto each provider (`check?.()`), `piRouteOf` moved to the pi runtime; OpenRouter engine kept.
- Tests: `llm.test.ts` "piRouteOf names the OpenRouter model" moved with the function.

---

## 11. kit (`apps/voice/apps/ios/Kit/**`) — CLEAN

- Thresholds named instead of inline (`ActivityAnalysis.swift`: −60/−50 dB, 0.01–0.3 crossing rate, 6 dB spread, 0.3/0.5/0.1):
  same values. BLE scan builds its service list from `DeviceKind.advertisedService` (Limitless + Omi when no kind).
- Deleted, all unused by the app at `0d69a96ff` (checked by grep in `Life/`): `TranscriptBlock.swift`, Library cache
  models (`CachedTurn`, `CachedChapter`, `CachedPerson`, `CachedEdit`, `ConversationFacts`, `notUploaded` rows) and
  the `feed_text` writes (nothing read that table), `Inbox.opening(pushId:)`, `guessState`.
- `cardVersion` wired through `Decision`, `AnswerRequest`, typed sends, edits and remainders (approved, see §1).
- `ThreadAsks` → `ThreadCards` (glossary rename).
- Tests: 15 Swift tests removed, all over the deleted dead code above (LibraryCache ×9, Inbox opening, guess state,
  ask decoding). No live path lost.

---

## 12. phone (`apps/voice/apps/ios/Life/**`, LifeUI, extensions) — CLEAN

- Design system split into one file per component (`DesignSystem/*.swift`, `Pieces.swift` deleted); user-facing words
  moved to `LifeUI/PhoneCopy.swift` / `UICopy.swift` with the same strings ("Try again", "Cancel", "Not paired").
- `AskFullScreenView` → `CardFullScreenView`, `ThreadAsk` → `ThreadCard` (rename).
- Removed components were catalog-only (`OfferBlock`, `SegmentedChoice`, `BadgedIcon`, `DecorativeIconLabelStyle`,
  `washed`) and `LifeStore.readAppointment` had no caller.
- Approved copy: "Mark read"/"Mark unread" → "Mark as read"/"Mark as unread".
- Every answer path sends `cardVersion` (see §1).

---

## 13. mac (`apps/mac/**`, `mac-quiet`) — CLEAN

- Setup's logic moved from `LifeApp` views into `LifeAppCore` (`Setup.swift`, `SetupAI.swift`, `SetupLanguages.swift`,
  `SetupSources.swift`, `WebAddressPicker.swift`, `Flow.swift`) with one view per step in `SetupSteps/`; the same 9
  steps (Computer, You, AI, Langs, Sources, Messaging, Far, Backup, Phone). Approved H8 "Mac setup from the server".
- Swift reformatted to the repo's one toolchain (2 → 4 spaces): most of the line count. Menu bar still offers network
  sign-in and the Full Disk Access link; passkey blocking kept (`NetworkSignIn.swift:208` `noPasskeys`, tested).
- `LifeEventKit` became a library target (`LifeEventKit.swift`) instead of `main.swift`.
- Tests: none lost (20 removed / 27 added, all renames into `SetupFlowTests` and core tests).

---

## 14. relay (`apps/push-relay/**`, `apps/web-relay/**`) — CLEAN

**Preserving refactors**
- Push relay moved out of the voice server into its own workspace `apps/push-relay` (`relay.ts`, `apns-request.ts`,
  `WIRE.md`, a digest-pinned Dockerfile). Same limits: `MAX_BODY_BYTES = 4096`, `PER_TOKEN = 300`, `PER_IP = 3000` an
  hour, caller from `fly-client-ip`; the in-memory maps became two named counters (`callers`, `phones`). `APNS_TOPIC`
  is now a fly `[env]` value instead of code; the relay refuses to start without all four APNs values.

**Approved behaviour changes**
- Web relay auto-deploys after merge (`tools/release-main.sh` target `web`, fly TCP check on 443): matched.

**Questionable deltas (all tighter, none loosening)**
- `apps/web-relay` `signup.ts`: the new-names-per-week limit moved from an in-memory limiter to a store count
  (`countCreatedSince`), so a relay restart no longer resets it.
- `own-domain` also refuses the bare relay domain; name checks exclude blocked names from suggestions; `dns.ts`
  validates the name shape before writing. Stricter, no owner ruling names them, low risk.

**Tests**: moved with the code; none lost.

---

## 15. foundations (`core/**`, `records/**`, `wire/**`, `test-data/**`) — CLEAN

**Preserving refactors**
- `core/files.ts` per-path caches (`linesAndTailOf`, `keptReader`, line indexes) replaced by H2's bounded incremental
  ledger reader; `core/cached.ts`, `core/sqlite.ts` keep-open maps bounded. `backUpDb` kept (now only used by
  `store-step.ts`). `readLoginEnv` moved to `desk/runtimes/host-sessions.ts`.
- New single homes: `core/refused.ts` (`Refused`, `notDone`/`notAsked`), `core/env-secret.ts` (`CAPTURE_SECRET_ENVS`),
  `core/fold-text.ts` (`withoutMarks`, now used by `relation-words.ts`), `core/mac-step-catalog.ts` (setup catalog
  served to the Mac; same steps and words), `SOURCE_NAMES`.
- `host/launchd.ts` (from `core/service.ts`): same plist; `stopRunning`'s `keepPlist` option dropped with the disk
  migration that used it. Its test `launchd-plist-preserves-schedule-and-identities` moved to `launchd.test.ts`.
- `records/matter-event.ts` / deleted `records/matter-version.ts`: pins, `notified`, `legacy` proof and the old
  version file are gone, `closing` gains `nextLook`, `closed.why` gains `quiet` (all part of the matters rebuild, §2;
  pins removal is the owner's "no matter pins" ruling).

**Tests gone**: `core/settings.test.ts` retired-key cases (see §9 LOW-MED), one `files.test.ts` fold case (the reader
it tested was replaced; H2 adds its own ledger tests).

---

## 16. tooling (`scripts/**`, `tools/**`, root configs) — CLEAN

**Preserving refactors**
- `scripts/app.ts`, `helper.ts`, `windows.ts`, `bundled-tools.ts`: same outputs, args now parsed by one helper;
  `search-worker.ts` moved `memory/` → `host/` (bundles updated). `@life/config` package (`packages/config`) deleted,
  unused. `@modelcontextprotocol/server` pinned in `apps/server/package.json` instead of the catalog.
- `tools/release-main.sh`: push relay deploy path follows the move; web target added (approved); mail text now goes
  through `scrub-check --mask` (stronger privacy). `build-and-swap.sh` now propagates the swap's exit code;
  `swap-life.sh` also reads the next UTC day's log for crashes (both fixes).

**Tests** "gone" by name are almost all renames: attention-eval stop rules → `scripts/matter-eval.test.ts`; zone/cycle
ratchet, setup-page parity, desk-table SQL ownership, plugin self-containment, release targets, check-trees Swift,
merge-pr verdict all still present under new titles; the voice-server core-file list moved to `layer-homes.test.ts`;
the migrations ratchet now asserts `host/migrate.ts` never returns.
Really gone (LOW, test-only):
- `scripts/workflow-scripts.test.ts` (parsed `.claude/workflows/*.js` with stub hooks): deleted in H4, nothing replaces
  it; workflow scripts are no longer checked by the gate.
- `ui-copy.test.ts` "queued, thinking, open-chat and Later render from the real state" and `design-accessibility`
  "questions preserve answer text and tables expose column headers": the designs-app components they rendered were
  removed; no Swift-side replacement asserts the same.

---

## 17. repo + _unmapped (`AGENTS.md`, `SECURITY.md`, `.claude/rules`, `docs/**`, wire fixtures) — CLEAN

- Docs follow the code: rules lost the `host/migrate.ts` migration paragraph (see §9), the night's
  `closeRetiredMatters` and `notified`/`pin` lines (§2); `SECURITY.md` dropped the long-stale "wide net" matter wake
  paragraph (that waker was retired in #2443, before the rebuild, so the doc only caught up); push-relay path updated.
- AGENTS.md: the owner's 10 Dec ruling (non-production changes straight to `main`) replaces the old design-lane lines.
- Wire fixtures: `cardVersion` added on every card read/answer (matches §1), matter `status`/`outcome`
  `probably_done` → `closing` (matters rebuild; the phone's `Matter.swift` enum carries `closing`), setup catalog
  fixtures (`automationActs` words, `free` disk space). No fixture lost a field the phone still reads.
- `docs/plans/2026-12-10-rebuild-data-changes/00-initial.md` is where stored-shape changes are listed.

---

## Summary: every REGRESSION and MINOR_DRIFT finding

No area is REGRESSION. Six areas are MINOR_DRIFT (decisions, matters, memory, desk, connector, host); eleven are CLEAN.

MED
1. **cardVersion not taught to the model** (decisions, connector): `answer-decision.ts` now refuses an acting answer
   without `cardVersion` (`STALE_DECISION`), but the `says` of `answer_decision`/`read_inbox`
   (`host/http/tools/decision-tools.ts`) never tells the model to pass it, so connector/chat answers can fail. The phone
   sends it everywhere.
2. **Matters close instantly instead of the nightly decision** (`matter-events.ts:118-170`, deleted
   `close-retired-matters.ts`): any actor's step endings fold the matter closed at read; contradicts the 9 Dec audit's
   "keep closeRetiredMatters"; regression case `matter-open-after-steps-ended` was rewritten to the new behaviour.
3. **Link-only endings no longer go to "closing (ask him)"**: that path is gone with the same deletion.
4. **Arrival chunk cap removed** (`matter-arrival.ts`): `MAX_CHUNKS_PER_TICK = 4` gone, `MAX_CHUNK_CHARS` 48k → 24k;
   a restart after a backlog can burst many model calls in one tick (quota risk).
5. **Leased matter watches no longer wake their agent directly** (`desk-polls.ts`, `event-queue.ts`,
   `matter-wake-reads.ts`): only the facts-only `matter.woke` reaches it; `agents-now.ts` `leasedWatchesOf` still shows
   those triggers, and comments still name the deleted `wakeFiltersOf`.
6. **Release migrations deleted** (`host/migrate.ts`, H4): its rewrites must be in the one end-of-rebuild archive
   migration, or his stored data keeps old shapes the strict parsers now refuse.

LOW-MED
7. Unranged memory search reads episode text from `index.sqlite` `searched_texts`, which can lag or show text from
   before a correction (`memory/search.ts`).
8. `readSettings` no longer strips retired keys before the strict parse (`core/settings.ts:351-355`); his live settings
   have none today and parse.

LOW
9. Matters: a throwing chunk no longer logs `run.error`; appointment reads marked seen before screening;
   `MAX_CATCH_CHUNKS` 25 → 20; `UNIT_BLIND` adds `all:`/`area:`; code-ended steps with only a derived proof skipped;
   `waitingIdsOf` dropped `!isClosing`; `observer-namesake-relative` case weakened to a prompt-text check.
10. Memory: `readStaleness` (truth staleness read) removed with its tests.
11. Decisions: SQL "settled" prefilter duplicates the JS settlement; inbox complaints now get only open cards.
12. Tooling: `workflow-scripts.test.ts` and two designs-app render/accessibility tests gone with no successor.
