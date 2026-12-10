# Rebuild Behaviour & Feature Preservation Audit (10 Dec 2026)

Compares the exact state **before** all health/matters rebuild PRs merged against the exact state **after** all 11 PRs merged, area by area, to verify whether any outcome, feature, default, limit, wiring, or user-visible behaviour changed unintentionally.

- **BEFORE baseline:** `0d69a96ff` (*Fix voice projection upgrades and incremental to-do reads (#2958)* — immediately before H3 `#2981`)
- **AFTER target:** `27b2fa5d4` (*Batch H2: Incremental ledger reader ... (#2992)* — all 11 rebuild PRs merged)
- **Auditors (independent blind dual-pass, merged with all discrepancies preserved):**
  - **Gemini** (`google/gemini-4-neon`, this file)
  - **Opus** (`anthropic/claude-opus-5-5`, independent log in `docs/handoff/2026-12-10-rebuild-behaviour-audit-opus.md`, merged here once complete)

## Explicitly Approved Behaviour Changes (Not Regressions)

From owner rulings (10 Dec 2026) and rebuild PR specs:
1. **Agent guard limits** (H3/H1) and **wider quota guard** using the same rule (H6).
2. **Relay auto-deploy** and **web-relay durable weekly signup cap + empty-name apex refusal** (H1/H9).
3. **Near-exact voice search** via cluster index (H7).
4. **Chat list menu copy:** `"Mark as read"` / `"Mark as unread"` matching chat info (H8).
5. **Phone/Mac Swift minor intentional fixes (H8):** serialized overlapping message-act taps, superseded Messaging reads cancelled without hurting reachability, cancelled thumbnail reads retried, unknown `life-setup://` page ignored, two curly apostrophes under `ui-copy`.
6. **Matters delete-first rebuild (#2993):** legacy `matter-versions.jsonl` readers/writers/migrations deleted; live state lives in `matter-log.jsonl` + `matter-index.sqlite`; retired matter correction kinds dropped (keeping `matter-reopened`).
7. **Voice auth (H1):** Life reads voice server via scoped `lifeToken` instead of `deviceToken`.
8. **Add-ons off means off (H1):** disabled personal add-ons produce/expose nothing and reject/hide reads cleanly.
9. **Decision `cardVersion` (H1):** acting answers and `edit` refuse stale revisions with `STALE_DECISION`; `later`, `your move` `not-now`, `revise`, `undo`, `rate` keep existing behaviour.
10. **Unlimited history everywhere** (voice `change_log`, desk events; only existing 14d voice events and 90d diagnostics/heartbeats cleanups kept).
11. **Android parked** (`0` files touched).

## Line Counts by Area (`0d69a96ff` → `27b2fa5d4`)

Non-overlapping assignment (`decisions` and `matters` split out from `memory`, matching `docs/health/map.json` globs). `Prod` excludes tests, fixtures, `test-data/`, `test-support/`, `LifeE2E/`, and `LifeDev/`.

| # | Area | Total Before | Total After | Total Δ | Prod Before | Prod After | Prod Δ | Audit Status | Gemini | Opus | Discrepancies |
|---|---|---:|---:|---:|---:|---:|---:|---|---|---|---|
| 1 | `decisions` | 17,168 | 18,339 | +1,171 | 9,039 | 10,074 | +1,035 | 🔄 Gemini done | ❌ REGRESSION (1) | pending | pending Opus |
| 2 | `matters` | 23,451 | 16,695 | -6,756 | 10,508 | 8,923 | -1,585 | 🔄 Gemini done | ❌ REGRESSION (2) | pending | pending Opus |
| 3 | `memory` | 75,064 | 77,990 | +2,926 | 38,183 | 40,344 | +2,161 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 4 | `addons` | 2,531 | 3,406 | +875 | 1,359 | 1,898 | +539 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 5 | `capture` | 28,908 | 31,068 | +2,160 | 17,741 | 19,002 | +1,261 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 6 | `voice` | 132,301 | 135,130 | +2,829 | 109,124 | 112,197 | +3,073 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 7 | `desk` | 53,627 | 55,272 | +1,645 | 23,346 | 24,514 | +1,168 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 8 | `connector` | 16,955 | 17,233 | +278 | 7,749 | 7,684 | -65 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 9 | `host` | 63,248 | 65,261 | +2,013 | 32,793 | 34,172 | +1,379 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 10 | `models` | 4,698 | 5,069 | +371 | 3,578 | 3,942 | +364 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 11 | `kit` | 59,911 | 59,799 | -112 | 34,242 | 34,126 | -116 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 12 | `phone` | 37,338 | 37,262 | -76 | 35,340 | 35,264 | -76 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 13 | `mac` | 8,106 | 8,577 | +471 | 6,892 | 7,126 | +234 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 14 | `relay` | 2,265 | 3,474 | +1,209 | 1,315 | 2,069 | +754 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 15 | `foundations` | 20,836 | 20,623 | -213 | 13,276 | 12,564 | -712 | 🔄 Gemini done | ⚠️ MIGRATION DEP | pending | pending Opus |
| 16 | `tooling` | 33,601 | 38,404 | +4,803 | 20,903 | 22,829 | +1,926 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| 17 | `repo` + `_unmapped` | 118,877 | 120,220 | +1,343 | 90,666 | 91,394 | +728 | 🔄 Gemini done | ✅ CLEAN | pending | pending Opus |
| — | `android` (parked) | 4,132 | 4,132 | +0 | 3,465 | 3,465 | +0 | ⏭ skipped | unchanged | unchanged | none |
| | **TOTAL** | **703,017** | **717,954** | **+14,937** | **459,519** | **471,587** | **+12,068** | | | | |

---

## Area-by-Area Findings

### 1. `decisions` (`+1,171` total / `+1,035` prod, 36 files)

#### Gemini (`google/gemini-4-neon`) — **REGRESSION (1)**
- **Approved / intended changes verified:**
  - `cardVersion` computed via `cardVersionOf` on act-relevant fields and enforced in `answerDecision` with `STALE_DECISION`, exempting `later` and `your move` `not-now` (`answer-decision.ts:713-718`).
  - Fixed pre-existing bug in `fix:budget` `raise` writer (`answer-decision.ts:533-538`): now returns `[await x.changeSetting(...)]` instead of `[]`.
  - Scoped poll cache (`decision-poll-slices.ts`, `decisions.ts` `inboxCache` bounded to 4, monotonic `#lock-N` locked-refresh keys preserving 5s locked reuse + release refresh).
  - `card-later.ts` honors matter delivery marks (`deliveredHoldsOf`); `decision-request.ts` loads `ask-pages.v1` from `prompts/ask-pages.v1.md`.
- **REGRESSION FOUND (MEDIUM — WhatsApp `@lid` / canonical chat key mismatch in SQLite decision closure):**
  - **Where:** `apps/server/src/memory/decisions/decision-store.ts:49-56` (`decisionChatKeyOf`) vs `apps/server/src/memory/draft-contest.ts:69-104` (`chatKeyOf`).
  - **Before (`0d69a96ff`):** `agentQuestionsNow()` loaded all cards and settled contests, send-ahead (`sendsAheadEndOf`), `ownIdsOf`, and `withdrawDraftsAnsweredInChat` using `chatKeyOf`, which folds WhatsApp `@lid` handles to phone JIDs via `canonicalOf` (*"never `draft.chat` raw"*).
  - **After (`27b2fa5d4`, H2):** `decision-store.ts` indexes `decision_cards.chat_key` as raw `${channel}|${d.chat}` without `canonicalOf`. In `readDecisionClosureLines` / `expandDecisionClosure`, cards targeting the same WhatsApp chat under `@lid` vs phone JID do not match `chat_key = ?`, breaking cross-card closure for contests, send-ahead serialization, and `ownIdsOf`.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 1
*(Pending merge with Opus.)*

### 2. `matters` (`-6,756` total / `-1,585` prod, 59 files)

#### Gemini (`google/gemini-4-neon`) — **REGRESSION (2)**
- **Approved / intended changes verified:**
  - Delete-first rebuild (#2993): retired `matter-carry.ts`, `matter-legacy.ts`, `matter-snapshot-attention.ts`, `matter-state.ts`, `matter-store.ts`, `close-retired-matters.ts` (all pre-listed in `scripts/retiring.json`). Live state reads exclusively from `matter-log.jsonl` + `matter-index.sqlite`; delivery marks moved to `derived/matter-deliveries.json` with baseline-on-missing guard.
  - `endStepsOnRecords` + fold-close replaces `closeRetiredMatters`; `quietSteplessClosuresOf` closes quiet stepless matters (`!m.watch && m.control !== "owner"`).
  - **Test purge check:** 17/17 regression case IDs from the 11 deleted test files are re-homed into surviving test files.
- **REGRESSION 1 (MEDIUM — per-tick chunk cap removed & chunk size halved in `matter-arrival.ts`):**
  - **Where:** `apps/server/src/memory/matters/matter-arrival.ts:54,550-551`.
  - **Before (`0d69a96ff`):** `MAX_CHUNK_CHARS = 48_000` and `MAX_CHUNKS_PER_TICK = 4` (`chunksOf(items, chars).slice(0, MAX_CHUNKS_PER_TICK)`), bounding each watcher tick.
  - **After (`27b2fa5d4`, #2993):** `MAX_CHUNKS_PER_TICK` deleted (unbounded chunks per watcher tick) and `MAX_CHUNK_CHARS` halved to `24_000`, doubling LLM chunks on backlogs.
- **REGRESSION 2 (MEDIUM — silent error swallowing in `screenChunks`):**
  - **Where:** `apps/server/src/memory/matters/matter-arrival.ts:456-458`.
  - **Before (`0d69a96ff`):** logged `log("run.error", { ...errorOf(e), step: "matter.arrival" })`.
  - **After (`27b2fa5d4`, #2993):** `catch { break; }` silently swallows exceptions with zero logging.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 2
*(Pending merge with Opus.)*

### 3. `memory` (`+2,926` total / `+2,161` prod, 122 non-decision/non-matter files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- Unified `index.sqlite` (`memory-store.ts`, `memory-reads.ts`, `ledger-store.ts`, `index-writer.ts`, `user_version = 2`): raw JSONL mirrors synced via `file_cursors`; deletions/corrections applied at read/projection time; `unit-quotes.sqlite` folded into `unit_quotes`.
- `delete-from-memory.ts`: decoupled from `personal/` via required `addOnShownDerivedOf` (`addons-delete-while-off`); `search-worker` moved to `host/`.
- `sources.ts`: `CUT_ORDER` matches BEFORE identically and asserts completeness against `SOURCE_NAMES`.
- `extract.ts`: `matterConfirmedUnitIds` moved to `memory/matter-confirmed-units.ts` with identical matching semantics.
- No live test coverage dropped (3 obsolete pre-v2 index-staleness tests superseded by `memory-store.test.ts` parity suite).

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 3
*(Pending merge with Opus.)*

### 4. `addons` (`+875` total / `+539` prod, 8 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- `personal-add-ons.ts`: single `PERSONAL_ADD_ONS` inventory enforces `addons-off-means-off` across `personalParts()`, `histories`, and `personas` while preserving `--estimate --from YYYY-MM`.
- `addon-cursors.ts`: durable cursors + opaque per-`(person, month)` digests (`h2-addons-unchanged-cursor`).
- `personas.ts`: early-exits before `OWN_WRITING`/voice-unit reads when no paged person is past `REBUILD_AFTER` while still safely pruning unpaged files; replaces `new Date(0)` with `earliestOf(s)` / `YEARS * 366` day floor.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 4
*(Pending merge with Opus.)*

### 5. `capture` (`+2,160` total / `+1,261` prod, 96 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- Archive helpers extracted (`archive-store.ts`, `whatsapp-copy.ts`, `gmail-copy.ts`, `notes-copy.ts`, `bridged-copy.ts`, `mail-mime.ts`, `formats/bplist.ts`, `formats/protobuf.ts`), Matrix facade (`matrix-service.ts`), iMessage split (`imessage-source.ts`, `messages-app-automation.ts`). `matrix-send.ts`, `matrix-redact.ts`, and `imessage-automation-proof.ts` have import-only changes.
- `openNativeStore` validates macOS native DB shapes (`native-shape-drift.test.ts`); `LATEST_VERSIONS` CTE materialized for scale.
- `todo-list/remctl.ts` narrows child env to `["HOME", "LANG", "LC_ALL", "PATH", "TMPDIR", "USER"]`; `apify/backend.ts` uses `envSecret`. Zero deleted capture tests.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 5
*(Pending merge with Opus.)*

### 6. `voice` (`+2,829` total / `+3,073` prod, 198 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- Stage folder reorganization, push-relay extracted to `apps/push-relay`, thin routes delegating to domain modules.
- **OpenAPI parity:** `0` routes added, `0` routes removed between `0d69a96ff` and `27b2fa5d4`.
- Scoped `lifeToken` (`LIFE` routes in `app.ts` + `voice-server-call.ts`) replaces `deviceToken` (approved in H1).
- Near-exact search cluster index (`reads/search-clusters.ts`, DB migration `20261210033714_queue_and_search_indexes.sql`) explicitly approved; `change-log.ts` unlimited history preserved; all background timers in `index.ts` intact.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 6
*(Pending merge with Opus.)*

### 7. `desk` (`+1,645` total / `+1,168` prod, 119 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- SQL ownership moved into `desk-store/` (`agent-reads.ts`, `decision-owner-reads.ts`, `desk-turn-reads.ts`, `thread-reads.ts`); runtime lookup isolated through `runtimeFor(desk, ...)`; `sessionAgentFor` extracted to `assignments/session-agent.ts`.
- `gate.ts`: top-of-tick idempotent `queueSentBacks` reconciler replaces inline `queue(SENT_BACK)` in `gateCard` (approved in H1; closes crash window `desk-gate-send-back-crash`).
- `send-guard.test.ts`: 4 individual owner-write tests consolidated into one stronger `send-guard-owner-writes-all-forms` loop covering every `OWNER_WRITES` entry in 4 shell forms. No live coverage lost.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 7
*(Pending merge with Opus.)*

### 8. `connector` (`+278` total / `-65` prod, 67 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- `desk-door.ts`: one `admissionOf` middleware checked before method/path dispatch, strict Zod schemas for `Spend`/`GuardBody`, `TransformStream` ensures MCP server closes cleanly after response stream finishes.
- `host/http/auth.ts` + `oauth.ts`: unified `admitted()` middleware preserving 401/403 and `"his app's token only"` checks; `oauth-store.ts` extracted to `host/`.
- `turn-refusal.ts` + `mcp-tool.ts`: typed `notDone()` refusals preserving exact refusal strings and steered-turn handling; `decision-tools.ts` passes `cardVersion` cleanly; `claude-plugin/door-wire.ts` consolidates plugin wire types.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 8
*(Pending merge with Opus.)*

### 9. `host` (`+2,013` total / `+1,379` prod, 198 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- CLI unified onto `commander` (`cli.ts`, `memory-command.ts`, `bridges.ts`, `voice.ts`), deleting legacy hand-rolled `command.ts` and retired `migrate.ts` (gated by `scripts/cli-commands.test.ts` verifying every `OWNER_WRITES` command and native Swift/Windows caller).
- `nightly.ts`: verified 100% of nightly steps remain present and in exact execution order (`contact-people` → `gather` → `units` → `episodes` → `extract` → `matters` → `icons` → `matter-situations` → `project-situations` → `recorded-days` → `prepareYearWork` → `closeness` → `pages` → `communication-styles` → `situations` → `appointments` → `personas` → `histories` → `exchange-reads` → `conversation-summaries` → `index` → `day-records` → `actions` → `commit` → `spending` → `report`), dispatched through `processing-steps.ts`.
- `watch.ts`: uses incremental `reindex()` + `hasTruthChanged()`, keeping same settle/publish triggers.
- `voice.ts`: adds `lifeToken` to `MINTED` secrets; `backup.ts`: adds `isBackupReady` (`life backup check`) for Mac app; `answer-result.ts`: adds `editDraftWithVersion` (`STALE_DECISION` guard on hand edits).

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 9
*(Pending merge with Opus.)*

### 10. `models` (`+371` total / `+364` prod, 18 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- `llm.ts` / `providers/api-engines.ts` / `providers/claude.ts`: `readEngineCheck` delegates cleanly to per-provider `check()`; `piRouteOf` moved cleanly out of `llm.ts`; quota guard widened under the same rule (approved in H6).
- `prompts/`: inline prompt blocks extracted to versioned files (`answer-first.v1.md`, `ask-pages.v1.md`, `decision-rules.v1.md`, `decision-self-check.v1.md`, `matter-words.v1.md`, `owner-rule.v1.md`, `life-voice.v1.md`), tracked in `prompts/versions.json`; `memory-matter-observer.v12.md` added for Matters #2993; `messaging-quick-suggestions.v2.md` bumped with matching `quick-suggestions.ts` constant.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 10
*(Pending merge with Opus.)*

### 11. `kit` (`-112` total / `-116` prod, 93 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- `LifeAPI.swift`, `LifeActions.swift`, `ChatSends.swift`, `AnswerResult.swift`, `Decision.swift`: `cardVersion` cleanly threaded across acting answers, `edit`, `tryAgain` (`remainderCardVersion`), and typed chat cards.
- `ChatPageStore.swift` / `MessagingStore.swift` / `LatestRead.swift`: optimistic message acts moved to store with latest-act guard; superseded Messaging reads cancelled without hurting reachability (approved in H8).
- `PictureCache.swift` bounded (256 shown / 4096 asked); Mac link uploads stream in 64 KB chunks; dead `TranscriptBlock`, dead Inbox guess types, and `feed_text` FTS index deleted (`LibraryCache.swift`, recorded in data-changes); `LifeThread.swift` dropped bare-array legacy cache fallback (note: cold start with a very old bare-array cache drops pending queue cleanly without crash).

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 11
*(Pending merge with Opus.)*

### 12. `phone` (`-76` total / `-76` prod, 96 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- `LifeStore+Actions.swift`, `DraftChangeSection.swift`, `ChatComposer.swift`, `ChatPageSends.swift`: `cardVersion` wired on hand edits and answers (`editedCard` returned from `commitDraftEdit`); `"Mark as read"` / `"Mark as unread"` unified via `UICopy`/`PhoneCopy` (approved in H8).
- `Pieces.swift` split into 27 one-job files; files organized into `Root/`, `Messaging/`, `Onboarding/`, `Dictation/`; dead components deleted (`BadgedIcon`, `SegmentedChoice`, `paperBox`, `OfferBlock`, `DecorativeIconLabelStyle`, `washed`, `lit`). No live screen behaviour altered.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 12
*(Pending merge with Opus.)*

### 13. `mac` (`+471` total / `+234` prod, 64 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- `LifeAppWire` (`SetupAnswers.swift`), `LifeAppCore` (`Setup.swift`, `Flow.swift`, `WebAddressPicker.swift`), and `SetupSteps/` cleanly separate decoding, flow logic, and views; setup lists read from server's `core/mac-step-catalog.ts`; `life backup check` (`isBackupReady`) replaces local `verifyBackup`.
- `Supervisor.swift`: fixes relaunch-failure wedge (`supervisor-relaunch-failure`).
- `LifeEventKit`: converted from Swift 5 + `DispatchSemaphore` to Swift 6 async `@main` (`LifeEventKit.swift` + `Access.swift`) with identical CLI flags and JSON output.
- `mac-quiet`: split into `Commands.swift`, `StayAwake.swift`, `main.swift` preserving behaviour.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 13
*(Pending merge with Opus.)*

### 14. `relay` (`+1,209` total / `+754` prod, 21 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- `apps/web-relay/`: durable SQLite weekly signup cap (`store.countCreatedSince(since) >= NEW_PER_WEEK`), empty-name apex refusal (`isNameShape` guard in `dns.ts` + `statusOf` in `signup.ts`), `WIRE.md` added (all approved in H1/H9).
- `apps/push-relay/`: extracted from `apps/voice/apps/server/` into its own self-contained app with bounded separate IP/token counters (`push-relay-token-flood-keeps-ip-limit`), `fly.toml` rollback notes, and `WIRE.md`.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 14
*(Pending merge with Opus.)*

### 15. `foundations` (`-213` total / `-712` prod, 58 files)

#### Gemini (`google/gemini-4-neon`) — **MIGRATION DEPENDENCY (NO UNINTENDED REGRESSION)**
- Single-layer modules moved out of `core/` (`bplist`, `protobuf`, `push`, `service`, `owner-changes`, `web-fetch`) and `records/` (`design-*`, `relation-words`, `wire/` split); `BoundedCache`, `FileCursor`/`readLogSince`/`readFolderSince`, `cloneFileAtomically`, `envSecret`, `core/git.ts`, `core/refused.ts`, `core/runtimes.ts`, `core/write-allowlists.ts` cleanly added.
- **Migration dependency (`core/settings.ts:352-354`):** `withoutRetiredOf` was intentionally removed per the no-compat rebuild ruling. `Settings.parse(raw)` now throws on retired keys (`desk.handOut`, `desk.asksAnsweredBy`, `personal.relationshipReads`, `voice.backups`) and `githubRepos` (`settings.test.ts`). **Must be stripped by the one-shot rebuild migration before Life restarts** (already logged in `rebuild-data-changes`).

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 15
*(Pending merge with Opus.)*

### 16. `tooling` (`+4,803` total / `+1,926` prod, 141 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- Production packaging scripts (`scripts/app.ts`, `scripts/bundled-tools.ts`, `scripts/helper.ts`, `scripts/windows.ts`): switched argument parsing to `parseScriptArgs` (same defaults/positionals) and updated `search-worker.ts` path from `memory/` to `host/`.
- Added static/contract gates (`bounded-caches`, `cli-commands`, `door-policy`, `inline-regression-cases`, `instructions-paths`, `layer-homes`, `line-caps`, `phone-views-render`, `processing-steps`, `prompt-versions`, `provider-imports`, `swift-toolchain`, `test-only-exports`, `voice-zones`), renamed `eval-matters.ts` → `matter-eval.ts`, and added per-run temp dir + 3-slot heavy lane.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 16
*(Pending merge with Opus.)*

### 17. `repo` + `_unmapped` (`+1,343` total / `+728` prod, 135 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- `AGENTS.md`, `SECURITY.md`, `.claude/rules/*`, `apps/voice/SECURITY.md`: updated for owner gate-override rule (#3002), non-production straight-to-main rule, `lifeToken` scope, and retired matters/memory paths.
- `_unmapped` (70 files): all docs, wire/e2e fixtures (updated for `cardVersion` + new Mac setup/backup fixtures), `docs/design/system/ui-copy.js`, `bun.lock`, and deleted stray files (`-`, `.claude/workflows/life-architecture-audit.js`, `packages/config/`). No hidden production code regressions.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies — Area 17
*(Pending merge with Opus.)*

<!-- NEXT_AREA_ANCHOR -->
