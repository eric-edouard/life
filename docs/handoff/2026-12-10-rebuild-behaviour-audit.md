# Rebuild Behaviour & Feature Preservation Audit — Merged (Gemini + Opus, 10 Dec 2026)

Compares the exact state **before** all health/matters rebuild PRs merged against the exact state **after** all 11 PRs merged, area by area, to verify whether any outcome, feature, default, limit, wiring, or user-visible behaviour changed unintentionally.

- **BEFORE baseline:** `0d69a96ff` (*Fix voice projection upgrades and incremental to-do reads (#2958)* — immediately before H3 `#2981`)
- **AFTER target:** `27b2fa5d4` (*Batch H2: Incremental ledger reader ... (#2992)* — all 11 rebuild PRs merged)
- **Auditors (independent blind dual-pass; ALL discrepancies preserved verbatim):**
  - **Gemini** (`google/gemini-4-neon`)
  - **Opus** (`anthropic/claude-opus-5-5`, raw blind log preserved at `docs/handoff/2026-12-10-rebuild-behaviour-audit-opus.md`)

---

## Executive Summary: Merged Findings & All Discrepancies

### Agreed by Both Models (Independently Flagged)
1. **MED — `matters`: Arrival per-tick chunk cap removed & chunk size halved** (`apps/server/src/memory/matters/matter-arrival.ts:54,550-551`): `MAX_CHUNKS_PER_TICK = 4` deleted (unbounded chunks per watcher tick) and `MAX_CHUNK_CHARS` halved `48_000 → 24_000`. Risk: quota/LLM call burst on restart after a backlog.
2. **LOW/MED — `matters`: Silent error swallowing in `screenChunks`** (`apps/server/src/memory/matters/matter-arrival.ts:456-458`): `log("run.error", { ...errorOf(e), step: "matter.arrival" })` replaced by silent `catch { break; }`. *(Severity discrepancy: Gemini rated MED, Opus rated LOW.)*
3. **MIGRATION DEP / LOW-MED — `foundations` / `host`: `readSettings` strict parse drops `withoutRetiredOf`** (`apps/server/src/core/settings.ts:351-355`): throws on retired keys (`desk.handOut`, `desk.asksAnsweredBy`, `personal.relationshipReads`, `voice.backups`). Opus verified the owner's live `state/settings.json` has none today and parses cleanly; older installs/copies require the migration. *(Area/severity discrepancy: Gemini filed under `foundations` as MIGRATION DEP; Opus filed under `host` as LOW-MED.)*

### Discrepancy: Caught by Gemini Only (Not Flagged by Opus)
4. **MED — `decisions`: Raw vs canonical chat key mismatch in SQLite decision closure** (`apps/server/src/memory/decisions/decision-store.ts:49-56` vs `apps/server/src/memory/draft-contest.ts:69-104`): `decisionChatKeyOf` indexes raw `${channel}|${d.chat}` instead of `chatKeyOf`'s canonical key (`canonicalOf` folds WhatsApp `@lid` handles to phone JIDs — `draft-contest.ts:94` explicitly says *"never `draft.chat` raw"*). Cards in the same WhatsApp chat drafted under `@lid` vs phone JID miss each other in `expandDecisionClosure` (contests, send-ahead serialization, `ownIdsOf`). *(Gemini: REGRESSION; Opus: did not flag.)*

### Discrepancies: Caught by Opus Only (Not Flagged by Gemini)
5. **MED — `decisions` + `connector`: `cardVersion` not explained in connector tool descriptions** (`apps/server/src/host/http/tools/decision-tools.ts:163`): `answer_decision` now refuses acting answers without `cardVersion` (`STALE_DECISION`), and the phone sends it everywhere, but neither `read_inbox`'s nor `answer_decision`'s `says` text instructs an LLM caller in connector/chat to copy `cardVersion` from the card it read. *(Opus: MED MINOR_DRIFT; Gemini: CLEAN on `connector`, missed `says` gap.)*
6. **MED — `matters`: Matters fold-close immediately instead of nightly `closeRetiredMatters`** (`apps/server/src/memory/matters/matter-events.ts:118-170`, deleted `close-retired-matters.ts`): any actor's `step_ended` now fold-closes the matter at read when its last actionable step ends. Contradicts the 9 Dec audit ("keep `closeRetiredMatters`"), rewrote `matter-open-after-steps-ended`, and replaying existing logs may read previously-open matters as closed. *(Opus: MED unintended drift; Gemini: treated as approved via `scripts/retiring.json`.)*
7. **MED — `matters`: Link-only endings no longer enter `"closing"` (ask him)** (same deletion of `close-retired-matters.ts`): BEFORE, when all ended steps were `by: "link"`, the night wrote `closing` to ask him; AFTER, link endings live only in the derived view and nothing writes `closing` or closes them, so they stay open indefinitely. *(Opus: MED unintended drift; Gemini: missed.)*
8. **MED — `desk` + `host`: Leased matter watches no longer wake their agent directly** (`apps/server/src/desk/wakes/desk-polls.ts:95,281`, `event-queue.ts:71`, `desk-store/matter-wake-reads.ts`): `readMatterWakeFilters`/`wakeFiltersOf` deleted in `#2993`; only facts-only `matter.woke` reaches the agent now, yet `agents-now.ts` (`leasedWatchesOf`) still displays those triggers and comments still name `wakeFiltersOf`. *(Opus: MED MINOR_DRIFT; Gemini: CLEAN on `desk`/`host`, missed.)*
9. **MED — `host`: Release migrations deleted (`apps/server/src/host/migrate.ts`, H4)** (`529a38257`): `runReleaseMigrations` (settings retired keys, `not-worth-naming`, `attention:` keys, decision names, seen-decisions move, message senders #2532, draft files, decision event tags) no longer runs on startup; every rewrite is now owed by the final archive migration. *(Opus: MED MINOR_DRIFT; Gemini: noted deletion without listing all 8 owed rewrites.)*
10. **LOW-MED — `memory`: Unranged search reads episode text from `index.sqlite` `searched_texts`** (`apps/server/src/memory/search.ts`): BEFORE read live episodes with corrections applied (`episodeTextNow`); AFTER unranged search reads indexed `searched_texts` which can lag or show pre-correction text until reindex catches up. *(Opus: LOW-MED MINOR_DRIFT; Gemini: CLEAN, missed.)*
11. **LOW — `matters` additional drifts (Opus only):**
    - Appointment candidates marked seen before screening instead of after all items settle (`matter-arrival.ts`).
    - `MAX_CATCH_CHUNKS` lowered `25 → 20` and `UNIT_BLIND` now also skips `all:` and `area:` rules (`matter-catch.ts`).
    - `stepEndingsOf` skips code-ended steps with only a derived proof ref (`matter-controls.ts`).
    - `waitingIdsOf` dropped `!s.isClosing` filter (`matter-list.ts`).
    - Regression case `observer-namesake-relative` weakened from a live eval fixture (`matter-eval.test.ts`) to a prompt-text substring check (`matter-observer.test.ts:306`).
12. **LOW — `decisions` questionable deltas (Opus only):**
    - `decision-store.ts` `nextSettledOf` duplicates JS settlement heuristic (risk of drift if a new line kind reopens a card).
    - Inbox `complaints` now receive only open cards (`decisions.ts:638`) instead of all cards.
13. **LOW — `memory` / `host` test & staleness gaps (Opus only):**
    - `readStaleness` removed with its tests (`index-writer.test.ts`, `watch.test.ts` `voice-off-staleness-reindex`); truth-edit reindex test has no direct successor.
    - `bun life memory status` verb removed (now `bun life status` only).
14. **LOW — `tooling` test gaps (Opus only):**
    - `scripts/workflow-scripts.test.ts` deleted in H4 with no replacement.
    - Two designs-app render/accessibility tests (`ui-copy.test.ts`, `design-accessibility`) removed with their components without Swift-side replacements.

---

## Explicitly Approved Behaviour Changes (Not Regressions)

From owner rulings (10 Dec 2026) and rebuild PR specs:
1. **Agent guard limits** (refuse unknown tool fields, page big reads, cap held polls) and **wider quota guard** using the same rule (H3/H6).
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

---

## Line Counts & Merged Verdict Table (`0d69a96ff` → `27b2fa5d4`)

Non-overlapping assignment (`decisions` and `matters` split out from `memory`, matching `docs/health/map.json` globs). `Prod` excludes tests, fixtures, `test-data/`, `test-support/`, `LifeE2E/`, and `LifeDev/`.

| # | Area | Total Before | Total After | Total Δ | Prod Before | Prod After | Prod Δ | Status | Gemini | Opus | Discrepancy? |
|---|---|---:|---:|---:|---:|---:|---:|---|---|---|---|
| 1 | `decisions` | 17,168 | 18,339 | +1,171 | 9,039 | 10,074 | +1,035 | ✅ merged | ❌ REGRESSION (1) | ⚠️ MINOR_DRIFT | **YES** (Gemini: `@lid` chat key; Opus: tool `says` + `nextSettledOf`/complaints) |
| 2 | `matters` | 23,451 | 16,695 | -6,756 | 10,508 | 8,923 | -1,585 | ✅ merged | ❌ REGRESSION (2) | ⚠️ MINOR_DRIFT | **YES** (Both: chunk cap + silent catch; Opus adds fold-close, link-only closing, 5 LOW drifts, weakened eval) |
| 3 | `memory` | 75,064 | 77,990 | +2,926 | 38,183 | 40,344 | +2,161 | ✅ merged | ✅ CLEAN | ⚠️ MINOR_DRIFT | **YES** (Opus: unranged search index lag + `readStaleness` test gap) |
| 4 | `addons` | 2,531 | 3,406 | +875 | 1,359 | 1,898 | +539 | ✅ merged | ✅ CLEAN | ✅ CLEAN | none |
| 5 | `capture` | 28,908 | 31,068 | +2,160 | 17,741 | 19,002 | +1,261 | ✅ merged | ✅ CLEAN | ✅ CLEAN | none |
| 6 | `voice` | 132,301 | 135,130 | +2,829 | 109,124 | 112,197 | +3,073 | ✅ merged | ✅ CLEAN | ✅ CLEAN | minor note (Opus: 3 migration-recovery tests dropped; first-launch `lifeToken` ordering) |
| 7 | `desk` | 53,627 | 55,272 | +1,645 | 23,346 | 24,514 | +1,168 | ✅ merged | ✅ CLEAN | ⚠️ MINOR_DRIFT | **YES** (Opus: `wakeFiltersOf` deleted while `leasedWatchesOf` UI still shows triggers) |
| 8 | `connector` | 16,955 | 17,233 | +278 | 7,749 | 7,684 | -65 | ✅ merged | ✅ CLEAN | ⚠️ MINOR_DRIFT | **YES** (Opus: `answer_decision`/`read_inbox` `says` missing `cardVersion` guidance) |
| 9 | `host` | 63,248 | 65,261 | +2,013 | 32,793 | 34,172 | +1,379 | ✅ merged | ✅ CLEAN | ⚠️ MINOR_DRIFT | **YES** (Opus: `host/migrate.ts` 8 owed rewrites, `memory status` verb removed, `watch.test.ts` truth-staleness test gone) |
| 10 | `models` | 4,698 | 5,069 | +371 | 3,578 | 3,942 | +364 | ✅ merged | ✅ CLEAN | ✅ CLEAN | none |
| 11 | `kit` | 59,911 | 59,799 | -112 | 34,242 | 34,126 | -116 | ✅ merged | ✅ CLEAN | ✅ CLEAN | none |
| 12 | `phone` | 37,338 | 37,262 | -76 | 35,340 | 35,264 | -76 | ✅ merged | ✅ CLEAN | ✅ CLEAN | none |
| 13 | `mac` | 8,106 | 8,577 | +471 | 6,892 | 7,126 | +234 | ✅ merged | ✅ CLEAN | ✅ CLEAN | none |
| 14 | `relay` | 2,265 | 3,474 | +1,209 | 1,315 | 2,069 | +754 | ✅ merged | ✅ CLEAN | ✅ CLEAN | minor note (Opus: notes web-relay tightening is unruled but low-risk; Gemini treated as H1-approved) |
| 15 | `foundations` | 20,836 | 20,623 | -213 | 13,276 | 12,564 | -712 | ✅ merged | ⚠️ MIGRATION DEP | ✅ CLEAN | classification only (Opus filed `core/settings.ts` under `host` instead of `foundations`) |
| 16 | `tooling` | 33,601 | 38,404 | +4,803 | 20,903 | 22,829 | +1,926 | ✅ merged | ✅ CLEAN | ✅ CLEAN | minor note (Opus: `workflow-scripts.test.ts` & 2 designs-app tests deleted with no successor) |
| 17 | `repo` + `_unmapped` | 118,877 | 120,220 | +1,343 | 90,666 | 91,394 | +728 | ✅ merged | ✅ CLEAN | ✅ CLEAN | none |
| — | `android` (parked) | 4,132 | 4,132 | +0 | 3,465 | 3,465 | +0 | ⏭ skipped | unchanged | unchanged | none |
| | **TOTAL** | **703,017** | **717,954** | **+14,937** | **459,519** | **471,587** | **+12,068** | | | | |

---

## Area-by-Area Detailed Merged Findings

### 1. `decisions` (`+1,171` total / `+1,035` prod, 36 files)

- **Gemini (`REGRESSION`):**
  - Verified `cardVersion` enforcement (`STALE_DECISION`, `later`/`not-now` exempt), `fix:budget` `raise` bug fix (returns `[await x.changeSetting(...)]`), scoped poll slices + `BoundedCache(4)` + `#lock-N`, `deliveredHoldsOf` in `card-later.ts`, `ask-pages.v1.md` prompt extraction.
  - **MED REGRESSION (`decision-store.ts:49-56` vs `draft-contest.ts:69-104`):** `decisionChatKeyOf` indexes raw `${channel}|${d.chat}` instead of canonical `chatKeyOf` (`canonicalOf` folds WhatsApp `@lid` handles to phone JIDs — `draft-contest.ts:94` explicitly forbids raw `draft.chat`). Cards in the same WhatsApp chat under `@lid` vs phone JID miss each other in `expandDecisionClosure` (breaking contests, send-ahead serialization, `ownIdsOf`).
- **Opus (`MINOR_DRIFT`):**
  - Verified incremental SQLite fold, `channelNameOf` parity, prompt strings word-for-word identical, phone `cardVersion` wiring complete.
  - **MED (`answer-decision.ts` + `host/http/tools/decision-tools.ts:163`):** `answer_decision` and `read_inbox` `says` text never instructs the model to pass `cardVersion`, so connector/chat acting answers can fail with `STALE_DECISION`.
  - **LOW / Questionable:** `decision-store.ts` `nextSettledOf` duplicates JS settlement logic (drift risk if new line kinds reopen cards); inbox `complaints` now receive only open cards (`decisions.ts:638`).
- **Discrepancies (kept verbatim):**
  - Gemini flagged raw vs canonical WhatsApp `@lid` `chat_key` mismatch in `decision-store.ts` (Opus missed).
  - Opus flagged missing `cardVersion` instruction in `decision-tools.ts` `says`, duplicate SQL settlement heuristic, and narrowed `complaints` input (Gemini missed).

### 2. `matters` (`-6,756` total / `-1,585` prod, 59 files)

- **Gemini (`REGRESSION`):**
  - Verified snapshot model deletion (`matter-carry`, `matter-legacy`, `matter-snapshot-attention`, `matter-state`, `matter-store`, `close-retired-matters`), `derived/matter-deliveries.json` with baseline guard, `quietSteplessClosuresOf`, and 17/17 regression case IDs re-homed.
  - **MED REGRESSION 1 (`matter-arrival.ts:54,550-551`):** `MAX_CHUNKS_PER_TICK = 4` deleted (unbounded chunks per tick) and `MAX_CHUNK_CHARS` halved `48_000 → 24_000`.
  - **MED REGRESSION 2 (`matter-arrival.ts:456-458`):** `screenChunks` changed from `log("run.error", ...)` to silent `catch { break; }`.
- **Opus (`MINOR_DRIFT`):**
  - Verified `memory-matter-observer.v12`, `QUIET_DAYS = 7`, 3 rounds / 12 reads, and all 24 moved regression IDs present.
  - **MED (`matter-events.ts:118-170`, deleted `close-retired-matters.ts`):** Matters now fold-close immediately at read when the last actionable step ends (contradicting 9 Dec audit "keep `closeRetiredMatters`"; rewrote `matter-open-after-steps-ended`; existing log replay may close previously open matters).
  - **MED (same deletion):** Link-only endings (`by: "link"`) no longer produce `closing` (ask him); they stay open indefinitely.
  - **MED (`matter-arrival.ts`):** `MAX_CHUNKS_PER_TICK = 4` removed and `MAX_CHUNK_CHARS` halved `48k → 24k` (quota-burst risk on restart). *(AGREED with Gemini.)*
  - **LOW (`matter-arrival.ts`):** `screenChunks` silent catch *(AGREED with Gemini, rated LOW vs Gemini's MED)*; appointment reads marked seen before screening.
  - **LOW:** `matter-catch.ts` `MAX_CATCH_CHUNKS` 25 → 20 and `UNIT_BLIND` skips `all:`/`area:`; `matter-controls.ts` `stepEndingsOf` skips code-ended steps with only derived proof ref; `matter-list.ts` `waitingIdsOf` dropped `!s.isClosing`; `observer-namesake-relative` weakened from eval fixture to prompt substring check (`matter-observer.test.ts:306`).
- **Discrepancies (kept verbatim):**
  - Both independently caught `MAX_CHUNKS_PER_TICK` removal + `48k → 24k` + silent `screenChunks` catch (severity MED vs LOW on silent catch).
  - Gemini treated `closeRetiredMatters` removal as approved (pre-listed in `scripts/retiring.json`); Opus flagged immediate fold-close AND lost link-only `"closing"` path as MED unintended drifts.
  - Opus additionally flagged 5 LOW drifts (`MAX_CATCH_CHUNKS`, `UNIT_BLIND`, derived-proof step endings, `waitingIdsOf` `!isClosing`, appointment-seen ordering) and the weakened `observer-namesake-relative` test (Gemini missed).

### 3. `memory` (`+2,926` total / `+2,161` prod, 122 non-decision/non-matter files)

- **Gemini (`CLEAN`):** Unified `index.sqlite` (`user_version = 2`), read-time deletions/corrections, `delete-from-memory.ts` decoupled via `addOnShownDerivedOf`, `sources.ts` `CUT_ORDER` identical, `matter-confirmed-units.ts` extracted cleanly.
- **Opus (`MINOR_DRIFT`):**
  - Verified `normalize`/`nameKey` parity, `handleAliases`, `{ inPlace: true }` folds, `life-voice.v1.md`.
  - **LOW-MED (`apps/server/src/memory/search.ts`):** Unranged search (no `from`/`to`) now reads episode text from `index.sqlite` `searched_texts` instead of live `episodeTextNow`, so newly written or freshly corrected episodes can lag or show pre-correction text until reindex runs.
  - **Questionable / Test gap:** `readStaleness` removed with its tests (`index-writer.test.ts`); truth-edit reindex test has no direct successor (`index-writer.ts:370` compares `newestIn(TRUTH)`).
- **Discrepancies (kept verbatim):** Gemini rated `CLEAN`; Opus flagged unranged episode-search index lag (LOW-MED) and the missing direct truth-staleness test.

### 4. `addons` (`+875` total / `+539` prod, 8 files)

- **Gemini (`CLEAN`):** `PERSONAL_ADD_ONS` enforces `addons-off-means-off`, `addon-cursors.ts` skips unchanged closed months losslessly, `personas.ts` skips unused reads when none due.
- **Opus (`CLEAN`):** Same verification; no tests removed.
- **Discrepancies:** None.

### 5. `capture` (`+2,160` total / `+1,261` prod, 96 files)

- **Gemini (`CLEAN`):** Archive/source splits, `openNativeStore` shape checks, Reminders helper narrowed env, `LATEST_VERSIONS` CTE, zero deleted tests.
- **Opus (`CLEAN`):** Verified archive DDL 100% identical (no new archive table), `QUIET_MS`/`IN_PLACE_MS`/`ALWAYS_MS`/WhatsApp type-59 call history preserved verbatim, `INCOMING_LIMIT = 501` preserves cursor pagination, `mail-mime.ts` memo bounded to 2,000.
- **Discrepancies:** None.

### 6. `voice` (`+2,829` total / `+3,073` prod, 198 files)

- **Gemini (`CLEAN`):** Stage folders, 0 OpenAPI routes added/removed, scoped `lifeToken`, approved near-exact search cluster index, unlimited `change-log`, all `index.ts` loops intact.
- **Opus (`CLEAN`):** Verified compiled worker URLs updated (`build-server.ts`, `worker-urls.ts`), chapters SQL identical, index-only DB migration, `lifeToken` + `deviceToken` compatibility. Noted (questionable): first launch depends on `lifeToken` minting before first read (self-heals), and 3 old migration-recovery tests removed with `undoNewestMigrations`.
- **Discrepancies:** Both `CLEAN`; Opus additionally noted the 3 removed migration-recovery tests and first-launch `lifeToken` ordering.

### 7. `desk` (`+1,645` total / `+1,168` prod, 119 files)

- **Gemini (`CLEAN`):** SQL ownership moved to `desk-store/`, `runtimeFor`, `queueSentBacks` top-of-tick reconciler, `send-guard-owner-writes-all-forms` consolidates 4 tests into a stronger loop.
- **Opus (`MINOR_DRIFT`):**
  - Verified SQL parity, `decisionAssignmentsOf` fallback chain, `MAIN_EFFORT = "low"`, moved prompt strings identical, `OWNER_WRITES` byte-identical + stronger dash-token guard.
  - **MED (`desk/wakes/desk-polls.ts:95,281`, `event-queue.ts:71`, `desk-store/matter-wake-reads.ts`):** `readMatterWakeFilters` and `wakeFiltersOf` were deleted in `#2993`. Assignments holding a matter's lease no longer wake directly on that matter's watch triggers or direct-handle person messages — only facts-only `matter.woke` reaches them — yet `agents-now.ts` (`leasedWatchesOf`) still displays those triggers and stale comments still reference `wakeFiltersOf`.
- **Discrepancies (kept verbatim):** Gemini rated `CLEAN`; Opus caught the deleted `wakeFiltersOf` wake path + UI mismatch in `agents-now.ts` (MED).

### 8. `connector` (`+278` total / `-65` prod, 67 files)

- **Gemini (`CLEAN`):** `desk-door.ts` `admissionOf` + stream close, `admitted()` middleware, typed refusals, `cardVersion` wired, `claude-plugin/door-wire.ts`.
- **Opus (`MINOR_DRIFT`):** Verified every refusal wording preserved, `.strict()` schemas, paging default "all", `MAX_HELD_POLLS = 32`, `READ_BUDGET = 30,000`. Flagged **MED** `host/http/tools/decision-tools.ts` `answer_decision`/`read_inbox` `says` missing `cardVersion` guidance (shared with Area 1).
- **Discrepancies (kept verbatim):** Gemini rated `CLEAN`; Opus flagged the missing `cardVersion` instruction in `decision-tools.ts` `says` (MED).

### 9. `host` (`+2,013` total / `+1,379` prod, 198 files)

- **Gemini (`CLEAN`):** Commander CLI + `cli-commands.test.ts`, all nightly steps in exact order via `processing-steps.ts`, incremental `watch.ts` reindex, `lifeToken` minting, `isBackupReady`, `editDraftWithVersion`.
- **Opus (`MINOR_DRIFT`):**
  - Verified nightly step order & gates, CLI desk-agent guard, `spendGuard`, `backgroundSync`, `report.ts` renames.
  - **MED (`apps/server/src/host/migrate.ts` deleted in H4 `529a38257`):** `runReleaseMigrations` (8 rewrites: retired settings keys, `not-worth-naming`, `attention:` keys, decision names, seen-decisions move, message senders #2532, draft files, decision event tags) no longer runs at boot; all 8 must be ensured in the final archive migration.
  - **LOW-MED (`core/settings.ts:351-355`):** Strict parse refuses retired keys (owner's live `state/settings.json` checked clean).
  - **Questionable / Tests:** `bun life memory status` verb gone (`bun life status` remains); `watch.test.ts` `voice-off-staleness-reindex` and `nightly.test.ts` voice-naming test removed.
- **Discrepancies (kept verbatim):** Gemini rated `CLEAN` (noting `migrate.ts` deletion and filing `settings.ts` under Area 15); Opus rated `MINOR_DRIFT`, enumerating all 8 owed `migrate.ts` rewrites, the dropped `memory status` verb, and the dropped `watch.test.ts` truth-staleness test.

### 10. `models` (`+371` total / `+364` prod, 18 files)

- **Gemini (`CLEAN`):** Prompt files versioned in `prompts/versions.json`, `readEngineCheck` delegated to provider `check()`, `memory-matter-observer.v12`, `messaging-quick-suggestions.v2`.
- **Opus (`CLEAN`):** Verified every moved prompt identical to old literal, `{{owner}}` preserved, `v12` re-checked 8/8 fixtures.
- **Discrepancies:** None.

### 11. `kit` (`-112` total / `-116` prod, 93 files)

- **Gemini (`CLEAN`):** `cardVersion` across `LifeAPI`/`LifeActions`/`ChatSends`/`Decision`, optimistic message acts with latest-act guard, bounded `PictureCache`, 64 KB streaming uploads, dead Library/Inbox code + `feed_text` + bare-array fallback deleted.
- **Opus (`CLEAN`):** Verified `ActivityAnalysis` thresholds identical, BLE service list intact, all 15 removed Swift tests covered deleted dead code.
- **Discrepancies:** None.

### 12. `phone` (`-76` total / `-76` prod, 96 files)

- **Gemini (`CLEAN`):** `cardVersion` wired on answers/edits, approved `"Mark as read"/"Mark as unread"`, `Pieces.swift` split into 27 files, dead catalog-only components deleted.
- **Opus (`CLEAN`):** Verified `PhoneCopy`/`UICopy` strings identical, dead components had no app callers, every answer path sends `cardVersion`.
- **Discrepancies:** None.

### 13. `mac` (`+471` total / `+234` prod, 64 files)

- **Gemini (`CLEAN`):** `LifeAppWire`/`LifeAppCore`/`SetupSteps` split, server setup catalog, `life backup check`, `Supervisor` relaunch fix, `LifeEventKit` Swift 6 async `@main`, `mac-quiet` split.
- **Opus (`CLEAN`):** Verified all 9 setup steps intact, passkey blocking kept, 0 net test coverage lost.
- **Discrepancies:** None.

### 14. `relay` (`+1,209` total / `+754` prod, 21 files)

- **Gemini (`CLEAN`):** `web-relay` durable weekly cap + empty-name apex guard + `WIRE.md`; `push-relay` self-contained with bounded IP/token counters.
- **Opus (`CLEAN`):** Verified push-relay limits unchanged (`MAX_BODY_BYTES = 4096`, `PER_TOKEN = 300/h`, `PER_IP = 3000/h`); noted web-relay's stricter checks (durable weekly cap, bare domain refusal, `dns.ts` shape check) are tighter/low-risk without explicit ruling.
- **Discrepancies:** Both `CLEAN`; minor framing difference on whether web-relay's stricter checks were explicitly ruled (Gemini: H1-approved; Opus: unruled low-risk tightening).

### 15. `foundations` (`-213` total / `-712` prod, 58 files)

- **Gemini (`MIGRATION DEP`):** Core/records/wire moves, bounded caches, `FileCursor`; flagged `core/settings.ts` `withoutRetiredOf` removal as a migration dependency.
- **Opus (`CLEAN`):** Verified core moves, `withoutMarks` parity, `launchd.ts` plist parity, `matter-event.ts` changes; filed `core/settings.ts` under Area 9 (`host`) instead.
- **Discrepancies:** Classification/area placement only (both caught `core/settings.ts` `withoutRetiredOf`).

### 16. `tooling` (`+4,803` total / `+1,926` prod, 141 files)

- **Gemini (`CLEAN`):** Packaging scripts (`app.ts`, `helper.ts`, `windows.ts`, `bundled-tools.ts`) updated for `parseScriptArgs` + `host/search-worker.ts`; 14 new static/contract gates added.
- **Opus (`CLEAN`):** Verified `release-main.sh` scrub masking, `build-and-swap.sh` exit code propagation, `swap-life.sh` UTC-day crash check. Noted (LOW, test-only): `scripts/workflow-scripts.test.ts` deleted with no replacement, and 2 designs-app render/accessibility tests deleted with their components.
- **Discrepancies:** Both `CLEAN`; Opus additionally noted the 3 deleted tooling/design tests (LOW).

### 17. `repo` + `_unmapped` (`+1,343` total / `+728` prod, 135 files)

- **Gemini (`CLEAN`):** Rules/docs/fixtures/stray deletions match code changes; no hidden production regressions.
- **Opus (`CLEAN`):** Verified wire fixtures preserve all phone-read fields (`cardVersion` added, `probably_done` → `closing`), `SECURITY.md` cleanup matches prior `#2443` retirement.
- **Discrepancies:** None.
