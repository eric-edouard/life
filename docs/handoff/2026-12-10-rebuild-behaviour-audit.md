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
| 7 | `desk` | 53,627 | 55,272 | +1,645 | 23,346 | 24,514 | +1,168 | 🔄 in progress | pending | pending | — |
| 8 | `connector` | 16,955 | 17,233 | +278 | 7,749 | 7,684 | -65 | ⏳ pending | pending | pending | — |
| 9 | `host` | 63,248 | 65,261 | +2,013 | 32,793 | 34,172 | +1,379 | ⏳ pending | pending | pending | — |
| 10 | `models` | 4,698 | 5,069 | +371 | 3,578 | 3,942 | +364 | ⏳ pending | pending | pending | — |
| 11 | `kit` | 59,911 | 59,799 | -112 | 34,242 | 34,126 | -116 | ⏳ pending | pending | pending | — |
| 12 | `phone` | 37,338 | 37,262 | -76 | 35,340 | 35,264 | -76 | ⏳ pending | pending | pending | — |
| 13 | `mac` | 8,106 | 8,577 | +471 | 6,892 | 7,126 | +234 | ⏳ pending | pending | pending | — |
| 14 | `relay` | 2,265 | 3,474 | +1,209 | 1,315 | 2,069 | +754 | ⏳ pending | pending | pending | — |
| 15 | `foundations` | 20,836 | 20,623 | -213 | 13,276 | 12,564 | -712 | ⏳ pending | pending | pending | — |
| 16 | `tooling` | 33,601 | 38,404 | +4,803 | 20,903 | 22,829 | +1,926 | ⏳ pending | pending | pending | — |
| 17 | `repo` + `_unmapped` | 118,877 | 120,220 | +1,343 | 90,666 | 91,394 | +728 | ⏳ pending | pending | pending | — |
| — | `android` (parked) | 4,132 | 4,132 | +0 | 3,465 | 3,465 | +0 | ⏭ skipped | unchanged | unchanged | none |
| | **TOTAL** | **703,017** | **717,954** | **+14,937** | **459,519** | **471,587** | **+12,068** | | | | |

---

## Area-by-Area Findings

### 1. `decisions` (`+1,171` total / `+1,035` prod, 36 files)

#### Gemini (`google/gemini-4-neon`) — **REGRESSION (1)**
- **Approved / intended changes verified:**
  - `cardVersion` computed via `cardVersionOf` on act-relevant fields (`about`, `draft` minus display-only fields, `goal`, `group`, `options`, `ref`, `subject`, `budgetMonthly`, `closingSteps`, `doneSeen`, `endingBasis`) and enforced in `answerDecision` with `STALE_DECISION`, exempting `later` and `your move` `not-now` (`answer-decision.ts:713-718`).
  - Fixed pre-existing bug in `fix:budget` `raise` writer (`answer-decision.ts:533-538`): now returns the result of `x.changeSetting(...)` instead of `[]`.
  - Scoped poll cache (`decision-poll-slices.ts`, `decisions.ts` `inboxCache` bounded to 4, monotonic `#lock-N` locked-refresh keys preserving 5s locked reuse + release refresh).
  - `card-later.ts` now honors matter delivery marks (`deliveredHoldsOf`) when computing active snooze/defer holds, consistent with Matters #2993.
  - `decision-request.ts` loads `ask-pages.v1` from `prompts/ask-pages.v1.md` instead of inline strings (same headings/placeholders).
- **REGRESSION FOUND (MEDIUM — WhatsApp `@lid` / canonical chat key mismatch in SQLite decision closure):**
  - **Where:** `apps/server/src/memory/decisions/decision-store.ts:49-56` (`decisionChatKeyOf`) vs `apps/server/src/memory/draft-contest.ts:69-104` (`chatKeyOf`).
  - **Before (`0d69a96ff`):** `agentQuestionsNow()` loaded all cards and settled contests, send-ahead (`sendsAheadEndOf`), `ownIdsOf`, and `withdrawDraftsAnsweredInChat` using `chatKeyOf`, which folds WhatsApp `@lid` handles to phone JIDs via `canonicalOf` (explicitly documented at `draft-contest.ts:94`: *"never `draft.chat` raw"*).
  - **After (`27b2fa5d4`, H2):** `decision-store.ts` indexes `decision_cards.chat_key` as raw `${channel}|${d.chat}` without `canonicalOf`. In `readDecisionClosureLines` / `expandDecisionClosure`, cards targeting the same WhatsApp chat under `@lid` vs phone JID do not match `chat_key = ?`, breaking cross-card closure for `readAgentQuestionById` / `readOpenAgentQuestionsWithClosure` (contests, send-ahead serialization, and `ownIdsOf` filtering).
  - **Fix:** Either canonicalize or expand closure by both raw and canonical chat keys (or fall back to scanning/canonicalizing open-chat cards when WhatsApp `@lid` mapping applies).
- **Tests:** `decisions-key.test.ts` replaced the old random-UUID locked-key test with `h2-decisions-locked-reuse` + scoped poll slice + key-completeness gate; `answer-decision-defer.test.ts` / `decision-delivery.test.ts` / `one-send-per-chat.test.ts` updated field names (`snoozedUntil` undefined vs null, `heldSince` vs `ownerHoldsSince`) matching Matters #2993. No live behaviour coverage dropped.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 5. `capture` (`+2,160` total / `+1,261` prod, 96 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Verified behaviour preservation:**
  - Archive copy helpers extracted (`archive-store.ts`, `whatsapp-copy.ts`, `gmail-copy.ts`, `notes-copy.ts`, `bridged-copy.ts`, `mail-mime.ts`, `formats/bplist.ts`, `formats/protobuf.ts`), Matrix facade (`matrix-service.ts`), iMessage split (`imessage-source.ts`, `messages-app-automation.ts`). `matrix-send.ts`, `matrix-redact.ts`, and `imessage-automation-proof.ts` have import-only changes.
  - `openNativeStore` validates expected schema on macOS native DBs (`imessage`, `whatsapp`) with `native-shape-drift.test.ts` pinning drift detection; `LATEST_VERSIONS` CTE materialized for query plan scale without changing returned rows.
  - `todo-list/remctl.ts` narrows child env to `["HOME", "LANG", "LC_ALL", "PATH", "TMPDIR", "USER"]` (security hardening, no behaviour change).
  - `apify/backend.ts` reads `APIFY_TOKEN` via `envSecret` (identical value).
  - No live tests deleted (zero deleted capture test files).

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 6. `voice` (`+2,829` total / `+3,073` prod, 198 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Approved / intended changes verified:**
  - Stage folder reorganization (`backup/`, `cut/`, `intelligence/`, `mac/`, `naming/`, `phone/`, `reads/`, `speakers/`, `transcribe/`), push-relay extracted to `apps/push-relay`, thin routes delegating to domain modules.
  - **OpenAPI contract parity:** `0` routes added, `0` routes removed between `0d69a96ff` and `27b2fa5d4`.
  - Scoped `lifeToken` (`LIFE` route list in `app.ts` + `voice-server-call.ts`) replaces `deviceToken` for Life's voice reads/writes (explicitly approved in H1; `voice-server-contract.test.ts` pins every route's scope).
  - Near-exact search cluster index (`reads/search-clusters.ts`, DB migration `20261210033714_queue_and_search_indexes.sql`) explicitly approved by owner; `change-log.ts` retains unlimited history; all background loops in `index.ts` (`rolling.drain`, `voices.nightly`, `excerpts.pending`, `askForUploads`, `snapshotArchive`) remain wired identically.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 3. `memory` (`+2,926` total / `+2,161` prod, 122 non-decision/non-matter files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Verified behaviour preservation:**
  - Unified `index.sqlite` (`memory-store.ts`, `memory-reads.ts`, `ledger-store.ts`, `index-writer.ts`, `user_version = 2`): raw JSONL mirrors synced via `file_cursors`; deletions and corrections still applied strictly at read/projection time (`deletionsNow()`, `deleted.refs`); `unit-quotes.sqlite` folded into `unit_quotes` table with `quote-day-index` preserved.
  - `delete-from-memory.ts`: decoupled from `personal/` via required `addOnShownDerivedOf` (`DeletionHostReads`), preserving deletion of derived files even when an add-on is currently off (`addons-delete-while-off`). `search-worker.ts`/`search-in-worker.ts` moved cleanly to `host/` with `host/deletion-door.ts` passing `searchInWorker`.
  - `sources.ts`: `CUT_ORDER` matches BEFORE's `LISTED` order identically (`voice`, `imessage`, `whatsapp`, `phone`, `...bridgedSources`, `github`, `mail`, `gmail`, `notes`, `...assistantSources`, `told-life`, `agent`, `git`, `screen`, `apple-health`, `photos`) and adds runtime completeness assertion against `SOURCE_NAMES`.
  - `extract.ts`: `matterConfirmedUnitIds` moved to `memory/matter-confirmed-units.ts` with identical matching semantics; `readEpisodeLinesForUnits` replaces full episode scan.
  - `readUnit(id)` now reads via `readUnitsFor([id])` over cursor-indexed `unit_lines` (broader than old `.slice(-14)` fallback).
- **Tests:** 3 obsolete pre-v2 index-staleness tests removed in `index-writer.test.ts` / `historical-collection-search.test.ts` (superseded by `user_version = 2` rebuild + `memory-store.test.ts` parity suite). No live behaviour coverage dropped.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 5. `capture` (`+2,160` total / `+1,261` prod, 96 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Verified behaviour preservation:**
  - Archive copy helpers extracted (`archive-store.ts`, `whatsapp-copy.ts`, `gmail-copy.ts`, `notes-copy.ts`, `bridged-copy.ts`, `mail-mime.ts`, `formats/bplist.ts`, `formats/protobuf.ts`), Matrix facade (`matrix-service.ts`), iMessage split (`imessage-source.ts`, `messages-app-automation.ts`). `matrix-send.ts`, `matrix-redact.ts`, and `imessage-automation-proof.ts` have import-only changes.
  - `openNativeStore` validates expected schema on macOS native DBs (`imessage`, `whatsapp`) with `native-shape-drift.test.ts` pinning drift detection; `LATEST_VERSIONS` CTE materialized for query plan scale without changing returned rows.
  - `todo-list/remctl.ts` narrows child env to `["HOME", "LANG", "LC_ALL", "PATH", "TMPDIR", "USER"]` (security hardening, no behaviour change).
  - `apify/backend.ts` reads `APIFY_TOKEN` via `envSecret` (identical value).
  - No live tests deleted (zero deleted capture test files).

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 6. `voice` (`+2,829` total / `+3,073` prod, 198 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Approved / intended changes verified:**
  - Stage folder reorganization (`backup/`, `cut/`, `intelligence/`, `mac/`, `naming/`, `phone/`, `reads/`, `speakers/`, `transcribe/`), push-relay extracted to `apps/push-relay`, thin routes delegating to domain modules.
  - **OpenAPI contract parity:** `0` routes added, `0` routes removed between `0d69a96ff` and `27b2fa5d4`.
  - Scoped `lifeToken` (`LIFE` route list in `app.ts` + `voice-server-call.ts`) replaces `deviceToken` for Life's voice reads/writes (explicitly approved in H1; `voice-server-contract.test.ts` pins every route's scope).
  - Near-exact search cluster index (`reads/search-clusters.ts`, DB migration `20261210033714_queue_and_search_indexes.sql`) explicitly approved by owner; `change-log.ts` retains unlimited history; all background loops in `index.ts` (`rolling.drain`, `voices.nightly`, `excerpts.pending`, `askForUploads`, `snapshotArchive`) remain wired identically.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 4. `addons` (`+875` total / `+539` prod, 8 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Approved / intended changes verified:**
  - `personal-add-ons.ts`: single `PERSONAL_ADD_ONS` inventory drives `personalParts()`, `histories` (`hasStoryNow`, `storyTextOf`, `readHistoryWork`), and `personas` (`personaReadingsOf`, `personas`) — enforcing `addons-off-means-off` (returns `null`/empty or throws when `refuseWhenOff: true`, while keeping `--estimate --from YYYY-MM` working before turning `histories` on).
  - `addon-cursors.ts`: durable cursors + opaque per-`(person, month)` digests skip redundant `monthCallsOf` without storing raw writing (`h2-addons-unchanged-cursor`).
  - `personas.ts`: skips `OWN_WRITING` and voice-unit reads when no paged person is past `REBUILD_AFTER`, while still pruning unpaged files safely (only after `withPeople.failed.length === 0`); replaces `new Date(0)` with `earliestOf(s)` / `YEARS * 366` day floor.
- **No unintended behaviour changes or regressions found.**

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 5. `capture` (`+2,160` total / `+1,261` prod, 96 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Verified behaviour preservation:**
  - Archive copy helpers extracted (`archive-store.ts`, `whatsapp-copy.ts`, `gmail-copy.ts`, `notes-copy.ts`, `bridged-copy.ts`, `mail-mime.ts`, `formats/bplist.ts`, `formats/protobuf.ts`), Matrix facade (`matrix-service.ts`), iMessage split (`imessage-source.ts`, `messages-app-automation.ts`). `matrix-send.ts`, `matrix-redact.ts`, and `imessage-automation-proof.ts` have import-only changes.
  - `openNativeStore` validates expected schema on macOS native DBs (`imessage`, `whatsapp`) with `native-shape-drift.test.ts` pinning drift detection; `LATEST_VERSIONS` CTE materialized for query plan scale without changing returned rows.
  - `todo-list/remctl.ts` narrows child env to `["HOME", "LANG", "LC_ALL", "PATH", "TMPDIR", "USER"]` (security hardening, no behaviour change).
  - `apify/backend.ts` reads `APIFY_TOKEN` via `envSecret` (identical value).
  - No live tests deleted (zero deleted capture test files).

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 6. `voice` (`+2,829` total / `+3,073` prod, 198 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Approved / intended changes verified:**
  - Stage folder reorganization (`backup/`, `cut/`, `intelligence/`, `mac/`, `naming/`, `phone/`, `reads/`, `speakers/`, `transcribe/`), push-relay extracted to `apps/push-relay`, thin routes delegating to domain modules.
  - **OpenAPI contract parity:** `0` routes added, `0` routes removed between `0d69a96ff` and `27b2fa5d4`.
  - Scoped `lifeToken` (`LIFE` route list in `app.ts` + `voice-server-call.ts`) replaces `deviceToken` for Life's voice reads/writes (explicitly approved in H1; `voice-server-contract.test.ts` pins every route's scope).
  - Near-exact search cluster index (`reads/search-clusters.ts`, DB migration `20261210033714_queue_and_search_indexes.sql`) explicitly approved by owner; `change-log.ts` retains unlimited history; all background loops in `index.ts` (`rolling.drain`, `voices.nightly`, `excerpts.pending`, `askForUploads`, `snapshotArchive`) remain wired identically.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 2. `matters` (`-6,756` total / `-1,585` prod, 59 files)

#### Gemini (`google/gemini-4-neon`) — **REGRESSION (2)**
- **Approved / intended changes verified:**
  - Delete-first rebuild (#2993): deleted `matter-carry.ts`, `matter-legacy.ts`, `matter-snapshot-attention.ts`, `matter-state.ts`, `matter-store.ts`, `close-retired-matters.ts` (all pre-listed in `scripts/retiring.json`). Live state reads exclusively from `matter-log.jsonl` + `matter-index.sqlite`; delivery marks moved out of memory to `derived/matter-deliveries.json` (`matter-delivery.ts`) with baseline-on-missing guard so a wiped `derived/` never mass-pushes.
  - `endStepsOnRecords` + fold-close replaces `closeRetiredMatters` (`fold-close-respects-reopen`, `matter-log-closes-when-steps-retire`).
  - `quietSteplessClosuresOf` in `matter-sweep.ts` closes quiet stepless matters (`!m.watch && m.control !== "owner"`).
  - **Test purge check:** verified all 17 regression case IDs from the 11 deleted test files (`matter-candidates.test.ts`, `matter-ending.test.ts`, `matter-observer-admission.test.ts`, `matter-observer-ids.test.ts`, `matter-raw-support.test.ts`, `matter-wait.test.ts`, `matter-wait-checks.test.ts`, etc.) — **17/17 are re-homed** into surviving test files (`matter-observer.test.ts`, `matter-sweep.test.ts`, `matter-events.test.ts`, `matter-delivery.test.ts`, `matter-controls.test.ts`, `scripts/matter-eval.test.ts`).
- **REGRESSION 1 (MEDIUM — per-tick chunk cap removed & chunk size halved in `matter-arrival.ts`):**
  - **Where:** `apps/server/src/memory/matters/matter-arrival.ts:54,550-551`.
  - **Before (`0d69a96ff`):** `MAX_CHUNK_CHARS = 48_000` and `MAX_CHUNKS_PER_TICK = 4` (`chunksOf(items, chars).slice(0, MAX_CHUNKS_PER_TICK)`), explicitly bounding each watcher tick so a backlog (e.g., offline catch-up) cannot monopolize a watch tick or burst unbounded LLM calls.
  - **After (`27b2fa5d4`, #2993):** `MAX_CHUNKS_PER_TICK` was deleted (`chunksOf(items, chars)` runs unbounded in one tick) and `MAX_CHUNK_CHARS` was halved to `24_000` (doubling LLM chunk count on large batches), and its test (`matter-arrival.test.ts:430`) was dropped.
- **REGRESSION 2 (MEDIUM — silent error swallowing in `screenChunks`):**
  - **Where:** `apps/server/src/memory/matters/matter-arrival.ts:456-458`.
  - **Before (`0d69a96ff`):** `screenChunks` caught chunk errors and logged `log("run.error", { ...errorOf(e), step: "matter.arrival" })`.
  - **After (`27b2fa5d4`, #2993):** `catch { break; }` silently swallows exceptions with zero logging (`log`/`errorOf` imports deleted).

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 5. `capture` (`+2,160` total / `+1,261` prod, 96 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Verified behaviour preservation:**
  - Archive copy helpers extracted (`archive-store.ts`, `whatsapp-copy.ts`, `gmail-copy.ts`, `notes-copy.ts`, `bridged-copy.ts`, `mail-mime.ts`, `formats/bplist.ts`, `formats/protobuf.ts`), Matrix facade (`matrix-service.ts`), iMessage split (`imessage-source.ts`, `messages-app-automation.ts`). `matrix-send.ts`, `matrix-redact.ts`, and `imessage-automation-proof.ts` have import-only changes.
  - `openNativeStore` validates expected schema on macOS native DBs (`imessage`, `whatsapp`) with `native-shape-drift.test.ts` pinning drift detection; `LATEST_VERSIONS` CTE materialized for query plan scale without changing returned rows.
  - `todo-list/remctl.ts` narrows child env to `["HOME", "LANG", "LC_ALL", "PATH", "TMPDIR", "USER"]` (security hardening, no behaviour change).
  - `apify/backend.ts` reads `APIFY_TOKEN` via `envSecret` (identical value).
  - No live tests deleted (zero deleted capture test files).

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 6. `voice` (`+2,829` total / `+3,073` prod, 198 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Approved / intended changes verified:**
  - Stage folder reorganization (`backup/`, `cut/`, `intelligence/`, `mac/`, `naming/`, `phone/`, `reads/`, `speakers/`, `transcribe/`), push-relay extracted to `apps/push-relay`, thin routes delegating to domain modules.
  - **OpenAPI contract parity:** `0` routes added, `0` routes removed between `0d69a96ff` and `27b2fa5d4`.
  - Scoped `lifeToken` (`LIFE` route list in `app.ts` + `voice-server-call.ts`) replaces `deviceToken` for Life's voice reads/writes (explicitly approved in H1; `voice-server-contract.test.ts` pins every route's scope).
  - Near-exact search cluster index (`reads/search-clusters.ts`, DB migration `20261210033714_queue_and_search_indexes.sql`) explicitly approved by owner; `change-log.ts` retains unlimited history; all background loops in `index.ts` (`rolling.drain`, `voices.nightly`, `excerpts.pending`, `askForUploads`, `snapshotArchive`) remain wired identically.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 3. `memory` (`+2,926` total / `+2,161` prod, 122 non-decision/non-matter files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Verified behaviour preservation:**
  - Unified `index.sqlite` (`memory-store.ts`, `memory-reads.ts`, `ledger-store.ts`, `index-writer.ts`, `user_version = 2`): raw JSONL mirrors synced via `file_cursors`; deletions and corrections still applied strictly at read/projection time (`deletionsNow()`, `deleted.refs`); `unit-quotes.sqlite` folded into `unit_quotes` table with `quote-day-index` preserved.
  - `delete-from-memory.ts`: decoupled from `personal/` via required `addOnShownDerivedOf` (`DeletionHostReads`), preserving deletion of derived files even when an add-on is currently off (`addons-delete-while-off`). `search-worker.ts`/`search-in-worker.ts` moved cleanly to `host/` with `host/deletion-door.ts` passing `searchInWorker`.
  - `sources.ts`: `CUT_ORDER` matches BEFORE's `LISTED` order identically (`voice`, `imessage`, `whatsapp`, `phone`, `...bridgedSources`, `github`, `mail`, `gmail`, `notes`, `...assistantSources`, `told-life`, `agent`, `git`, `screen`, `apple-health`, `photos`) and adds runtime completeness assertion against `SOURCE_NAMES`.
  - `extract.ts`: `matterConfirmedUnitIds` moved to `memory/matter-confirmed-units.ts` with identical matching semantics; `readEpisodeLinesForUnits` replaces full episode scan.
  - `readUnit(id)` now reads via `readUnitsFor([id])` over cursor-indexed `unit_lines` (broader than old `.slice(-14)` fallback).
- **Tests:** 3 obsolete pre-v2 index-staleness tests removed in `index-writer.test.ts` / `historical-collection-search.test.ts` (superseded by `user_version = 2` rebuild + `memory-store.test.ts` parity suite). No live behaviour coverage dropped.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 5. `capture` (`+2,160` total / `+1,261` prod, 96 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Verified behaviour preservation:**
  - Archive copy helpers extracted (`archive-store.ts`, `whatsapp-copy.ts`, `gmail-copy.ts`, `notes-copy.ts`, `bridged-copy.ts`, `mail-mime.ts`, `formats/bplist.ts`, `formats/protobuf.ts`), Matrix facade (`matrix-service.ts`), iMessage split (`imessage-source.ts`, `messages-app-automation.ts`). `matrix-send.ts`, `matrix-redact.ts`, and `imessage-automation-proof.ts` have import-only changes.
  - `openNativeStore` validates expected schema on macOS native DBs (`imessage`, `whatsapp`) with `native-shape-drift.test.ts` pinning drift detection; `LATEST_VERSIONS` CTE materialized for query plan scale without changing returned rows.
  - `todo-list/remctl.ts` narrows child env to `["HOME", "LANG", "LC_ALL", "PATH", "TMPDIR", "USER"]` (security hardening, no behaviour change).
  - `apify/backend.ts` reads `APIFY_TOKEN` via `envSecret` (identical value).
  - No live tests deleted (zero deleted capture test files).

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 6. `voice` (`+2,829` total / `+3,073` prod, 198 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Approved / intended changes verified:**
  - Stage folder reorganization (`backup/`, `cut/`, `intelligence/`, `mac/`, `naming/`, `phone/`, `reads/`, `speakers/`, `transcribe/`), push-relay extracted to `apps/push-relay`, thin routes delegating to domain modules.
  - **OpenAPI contract parity:** `0` routes added, `0` routes removed between `0d69a96ff` and `27b2fa5d4`.
  - Scoped `lifeToken` (`LIFE` route list in `app.ts` + `voice-server-call.ts`) replaces `deviceToken` for Life's voice reads/writes (explicitly approved in H1; `voice-server-contract.test.ts` pins every route's scope).
  - Near-exact search cluster index (`reads/search-clusters.ts`, DB migration `20261210033714_queue_and_search_indexes.sql`) explicitly approved by owner; `change-log.ts` retains unlimited history; all background loops in `index.ts` (`rolling.drain`, `voices.nightly`, `excerpts.pending`, `askForUploads`, `snapshotArchive`) remain wired identically.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 4. `addons` (`+875` total / `+539` prod, 8 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Approved / intended changes verified:**
  - `personal-add-ons.ts`: single `PERSONAL_ADD_ONS` inventory drives `personalParts()`, `histories` (`hasStoryNow`, `storyTextOf`, `readHistoryWork`), and `personas` (`personaReadingsOf`, `personas`) — enforcing `addons-off-means-off` (returns `null`/empty or throws when `refuseWhenOff: true`, while keeping `--estimate --from YYYY-MM` working before turning `histories` on).
  - `addon-cursors.ts`: durable cursors + opaque per-`(person, month)` digests skip redundant `monthCallsOf` without storing raw writing (`h2-addons-unchanged-cursor`).
  - `personas.ts`: skips `OWN_WRITING` and voice-unit reads when no paged person is past `REBUILD_AFTER`, while still pruning unpaged files safely (only after `withPeople.failed.length === 0`); replaces `new Date(0)` with `earliestOf(s)` / `YEARS * 366` day floor.
- **No unintended behaviour changes or regressions found.**

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 5. `capture` (`+2,160` total / `+1,261` prod, 96 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Verified behaviour preservation:**
  - Archive copy helpers extracted (`archive-store.ts`, `whatsapp-copy.ts`, `gmail-copy.ts`, `notes-copy.ts`, `bridged-copy.ts`, `mail-mime.ts`, `formats/bplist.ts`, `formats/protobuf.ts`), Matrix facade (`matrix-service.ts`), iMessage split (`imessage-source.ts`, `messages-app-automation.ts`). `matrix-send.ts`, `matrix-redact.ts`, and `imessage-automation-proof.ts` have import-only changes.
  - `openNativeStore` validates expected schema on macOS native DBs (`imessage`, `whatsapp`) with `native-shape-drift.test.ts` pinning drift detection; `LATEST_VERSIONS` CTE materialized for query plan scale without changing returned rows.
  - `todo-list/remctl.ts` narrows child env to `["HOME", "LANG", "LC_ALL", "PATH", "TMPDIR", "USER"]` (security hardening, no behaviour change).
  - `apify/backend.ts` reads `APIFY_TOKEN` via `envSecret` (identical value).
  - No live tests deleted (zero deleted capture test files).

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*

### 6. `voice` (`+2,829` total / `+3,073` prod, 198 files)

#### Gemini (`google/gemini-4-neon`) — **CLEAN**
- **Approved / intended changes verified:**
  - Stage folder reorganization (`backup/`, `cut/`, `intelligence/`, `mac/`, `naming/`, `phone/`, `reads/`, `speakers/`, `transcribe/`), push-relay extracted to `apps/push-relay`, thin routes delegating to domain modules.
  - **OpenAPI contract parity:** `0` routes added, `0` routes removed between `0d69a96ff` and `27b2fa5d4`.
  - Scoped `lifeToken` (`LIFE` route list in `app.ts` + `voice-server-call.ts`) replaces `deviceToken` for Life's voice reads/writes (explicitly approved in H1; `voice-server-contract.test.ts` pins every route's scope).
  - Near-exact search cluster index (`reads/search-clusters.ts`, DB migration `20261210033714_queue_and_search_indexes.sql`) explicitly approved by owner; `change-log.ts` retains unlimited history; all background loops in `index.ts` (`rolling.drain`, `voices.nightly`, `excerpts.pending`, `askForUploads`, `snapshotArchive`) remain wired identically.

#### Opus (`anthropic/claude-opus-5-5`)
*(Pending Opus independent audit.)*

#### Discrepancies (Gemini vs Opus)
*(To be merged once Opus finishes.)*
