# Ask Life client telemetry and deterministic read speedups [DONE]

Created: 2026-12-17
Updated: 2026-12-17
Branch: t3/ask-life-telemetry-and-reads

Work-Outcome: Phone-side Ask Life timing and reconnect visibility (`life.ask` event) matching `life.action` privacy guarantees.
Work-Outcome: Faster, stall-resistant `read_matter`, `read_open_todo_items`, `search` voice lookup, and cold interactive inbox reads with unchanged correctness, freshness, and contracts.

## Objective

Close the two deterministic gaps found in the Ask Life end-to-end latency investigation without touching prompts, model choices, stored data, permissions, or public wire contracts:

1. **Client-side observability (#1):** Measure tap-to-answer latency, first status/step/words timing, and reconnect counts on iPhone (`life.ask`), closing the gap where only server timings exist today.
2. **Deterministic server read bottlenecks (#2):** Remove repeated whole-book rebuilds in `read_matter`, duplicate `lists()` spawns in `read_open_todo_items`, and 30–60 s voice-server stalls on interactive display/search reads (`readPendingOwnerRequests`, `readLifeConversation`, `searchVoice`, and `needsYou`).

This plan is orthogonal to [Ask Life native continuity](2026-12-17-ask-life-native-continuity.md) (which covers the 5-minute cutoff, handoffs, and session compaction) and builds on [Ask Life read latency](2026-12-17-ask-read-latency.md) (#3419).

## Review Decisions Incorporated

Independent plan review (`codex:gpt-6.3-astra`, `medium`, rev `84a3437e9edd8eb7c41908c876686f70b0fccca6`) returned `Plan: reshape` with 3 blockers and 2 M2/M4 refinements, all folded below:
- **M3 reshaped:** Dropped persistent `REMINDERS_STORE` snapshot caching (a filesystem stamp cannot prove EventKit caught up with external edits, multi-process writes, or live shared-list exclusions). Kept only the pure, freshness-preserving `openItemsAndSectionsNow` single-`lists()` deduplication.
- **M4 reshaped:** Made the 3 s cold naming-queue wait **strictly opt-in** for interactive display reads (`readPendingOwnerRequests`, `readLifeConversation`), keeping `readOpenRequestForOwner` (`answer-result.ts:529`) and `voice-naming-on-arrival.ts:129` on the full 30 s path so valid voice answers and arrival naming are never falsely rejected.
- **M1 reshaped:** Keyed ask traces by `ask.key` (not row UUID, since `askAgain` reuses the row UUID with a new key), centralized terminal emission on `@MainActor` across `deliver`, `adopt`, `stop`, and `startOver`, recorded milestones strictly after replay deduplication (`position > answer.lineCount`), and explicitly defined restored-ask and reset behavior.
- **M2 tightened:** Refuse `readThreadBook` misses directly (no whole-book fallback when `found == undefined`) and pass the pre-read `people` snapshot into `oneMatter` so `readPeople()` runs once.

## Observable Success

- Every iPhone Ask Life turn emits **exactly one** metadata-only `life.ask` app event when it settles via `deliver`, `adopt`, `stop`, or pairing reset (`startOver` drops/closes active traces explicitly), readable through `bun run events life.ask` with zero ask text, reply text, or private identifiers.
- `read_matter` projects only the requested matter/step via `readThreadBook`, refuses misses directly without a whole-book fallback, uses `forMatters: true` (0 `/naming-queue` calls), and enriches only that matter's own open `requestsForOwner` with `withNetworkIdentities`, producing output identical to today across both reader permissions.
- `read_open_todo_items` invokes `lists()` once per read instead of twice, preserving flattened items, filtered sections, empty section arrays, and live freshness on every backend without backend-name branching.
- A stalled voice server never blocks interactive `readPendingOwnerRequests` / `readLifeConversation` cold reads past 3 s or `searchVoice` past 5 s, while `readOpenRequestForOwner` (voice answer resolution), `voice-naming-on-arrival.ts`, and `naming-day.ts` retain full 30 s reliability.

## Milestones

- [x] Telemetry · Emit single metadata-only `life.ask` timing event per ask key on `@MainActor` (M1)
- [x] Scoped matters · Scope `read_matter` to `readThreadBook` + `forMatters` + per-matter identities and switch `needsYou` to `forMatters` (M2)
- [x] Todo reads · Deduplicate `lists()` in `openItemsAndSectionsNow` for `read_open_todo_items` (M3)
- [x] Voice bounds · Add opt-in 3 s cold wait for interactive display inbox reads and 5 s timeout for `searchVoice` (M4)
- [x] Verify · Run focused Swift/Bun tests, synthetic voice-stall + multi-matter benchmarks, and repo gates (M5)

## Found while building

- `readThreadBook` did not open a matter from an episode step id (`ep_…`), which the whole book did. Scoping `read_matter` alone would have refused those ids, so the scoped read now expands an episode to its units. Case: `one-matter-scoped-parity`.
- `read_matter` adds network identities to the matter's requests before shaping them, the order the whole inbox used.
- Synthetic benchmark, 8 parallel `read_matter` over 603 made-up matters on a loaded Mac, 10 rounds interleaved: median 1,587 ms before, 568 ms after (the new side also paid for HTTP and auth).

## Affected Callers & Approach

### M1. Phone-side `life.ask` telemetry (`apps/ios`)

- **Callers:** `LifeThread` (`apps/ios/Kit/Sources/LifeThreadState/Thread/LifeThread.swift` — `ask`, `askAgain`, `deliver`, `adopt`, `stop`, `startOver`, `restoreIfNeeded`, `sendWaiting`), `LifeApp` wiring (`apps/ios/Life/Connector/ActionTrace.swift` or sibling `AskTrace.swift`), and `LifeThreadTests`.
- **Approach:**
  - Track in-flight timing state in a `@MainActor` dictionary keyed by **`ask.key: String`** (never row `UUID`, because `askAgain` reuses the row UUID with a fresh `key`).
  - Record milestones on `@MainActor` **strictly after replay deduplication** (`position > answer.lineCount` in `deliver`):
    - `beganAt`: `now()` when created in `ask`/`askAgain`, or for a restored `.waiting` ask from `restoreIfNeeded()`, `now()` on first `deliver` attempt (with a boolean `restored=yes` flag so elapsed seconds reflect live delivery rather than overnight offline time).
    - `attempts` (incremented on each `deliver` call for that key) and `reconnects` (incremented on `reconnect`).
    - `firstStatusAt` (first `.status(.received)` or `.status(.queued)`), `firstStepAt` (first `.step`), `firstWordsAt` (first non-empty `.words`).
  - Centralize terminal emission in one `@MainActor` helper `finishAskTrace(key:outcome:reason:)` that removes the trace entry from the map before invoking `traceAsk` (guaranteeing at-most-once emission):
    - `deliver` settled reply: `outcome = replyEntry == nil ? "replied" : "steered"`
    - `deliver` failed / error: `outcome = "failed"`, `reason` from a **closed enum of error kinds** (`MCPError.kind` or `MainSessionErrorCode`, never arbitrary error strings)
    - `deliver` stopped or `stop()` during backoff: `outcome = "stopped"`
    - `adopt()` settling a disconnected pending ask (`!flying.contains(ask.id)`): `outcome = record.error != nil ? "failed" : (record.replyEntry != nil ? "steered" : "replied")` with `reason = "adopted_error"` when `record.error != nil`
    - `startOver()`: clears active traces and emits `outcome = "reset"`.
  - Wire `traceAsk` in `apps/ios/Life/Connector/` to `appEvent("life.ask", fields)` with `seconds`, `firstStatus`, `firstStep`, `firstWords`, `attempts`, `reconnects`, `outcome`, optional closed `reason`, `restored`, and 8-char `key` prefix. Keep `MCPClient.swift`'s `onProgress == nil` guard intact so streamed asks never double-log under `life.call.failed`.
- **Checks that expose a wrong result:** `LifeThreadTests` covering: (a) normal reply with status + step + words, (b) stream drop → replay prefix deduplication → reconnect → reply (`attempts=2, reconnects=1`, milestones not overwritten on replay), (c) `adopt()` settling a disconnected ask during backoff, (d) `stop()` during backoff, (e) `askAgain()` reusing row UUID with a fresh key (two distinct events, one per key), (f) steered reply (`outcome="steered"`), (g) offline resume / restored ask (`restored=yes`), (h) `startOver()` clearing active state with no late duplicate emission, and (i) privacy assertion that ask text, reply text, and error messages never appear in emitted fields.

### M2. Scoped `read_matter` and `needsYou` (`apps/server`)

- **Callers:** `MATTER_TOOLS` `read_matter` (`apps/server/src/host/http/tools/matter-tools.ts`), `oneMatter` (`apps/server/src/memory/matters/matter-list.ts`), `readThreadBook` (`apps/server/src/memory/matters/matters.ts`), `readOpenRequestsAndKey` (`apps/server/src/host/owner-requests/inbox.ts`), `withNetworkIdentities` (`apps/server/src/memory/people/network-identity.ts`), and `needsYou` in `apps/server/src/host/agents/registered-agents.ts`.
- **Approach:**
  - Add an optional `people?: People` parameter to `oneMatter` (`matter-list.ts`) so callers that already read `people` do not call `readPeople()` a second time.
  - In `read_matter` (`matter-tools.ts`):
    1. Call `const people = await readPeople()`.
    2. Call `const found = await readThreadBook(id, people, dayNow())`. If `!found`, throw `new Refused("not_done", \`No matter ${id}.\`)` directly — **never** pass `book: undefined` into `oneMatter` (which would fall back to whole-book `readMatterBook`).
    3. Pass `{ agentsOf: readAgentsOnMatter, book: found.book, people, spendingOf: readMatterSpending }` to `oneMatter([id], ...)`.
    4. Call `const { requestsForOwner: open } = await readOpenRequestsAndKey(true)` (PR #3419 `forMatters: true` view — safe because `voiceConfirmationsOf` never sets `matter`, and `readOpenRequestsAndKey` still filters unsafe payment cards via `isSafePaymentCard`).
    5. Compute `[row] = matterRowsNowOf([matter], open)` (preserving `pendingOwnerRequestCount`, `needsYou`, `deepLink`) and `matterRequests = matterRequestsForOwnerOf(open, matter.id, can.isHisRead)` (preserving `requestsForReaderOf`, `can.isHisRead` owner-only IBAN enrichment, `requestWithEventZones`, `withRequestDeepLink`, nested `confirm`, `ridesOn.matterIds`, and `byAsked` ordering).
    6. Enrich ONLY `matterRequests` via `await withNetworkIdentities(matterRequests, people)` (0–3 cards instead of the whole inbox) so `contactsCard` / network avatars stay identical.
  - In `registered-agents.ts:595` (`needsYou`): switch `await readOpenRequests()` to `(await readOpenRequestsAndKey(true)).requestsForOwner` (only feeds `matterRowsNowOf(...).filter((r) => r.needsYou).length`).
- **Checks that expose a wrong result:**
  - Deep-equality parity tests comparing old vs new `read_matter` across: open matter with agent question + your-move + ending + nested draft `confirm` + `ridesOn.matterIds`, lookup by step id, lookup by linked ledger instruction id, equal-size shared-step holders tie-breaking, merged matter id (refused without whole-book read), unknown id (refused without whole-book read), deleted matter, and both `can.isHisRead = true` and `false` (confirming `contactsCard` and owner-only fields match identically).
  - Voice-stall regression test asserting `read_matter` (hit and miss!) and `needsYou` make **0** calls to `/naming-queue` and do not wait on a stalled voice server.
  - Synthetic 8x parallel `read_matter` benchmark verifying elimination of the repeated whole-book rebuild.

### M3. Deduplicated `lists()` in `read_open_todo_items` (`apps/server`)

- **Callers:** `TODO_LIST_TOOLS` `read_open_todo_items` (`apps/server/src/host/http/tools/todo-list-tools.ts`), `openItemsNow` / `sectionsOf` (`apps/server/src/todo-list/backend.ts`), `reminders` (`apps/server/src/todo-list/apple-reminders.ts`), and `google` (`apps/server/src/todo-list/google.ts`).
- **Approach:**
  - Add `openItemsAndSectionsNow(list?: string)` in `backend.ts` that resolves `lists = await listsOf(b, list)` **once**, then runs `Promise.all([Promise.all(lists.map((l) => b.items(l, false))), b.sections()])`, returning `{ items: open.flat(), sections: Object.fromEntries(lists.map((l) => [l.title, all[l.title] ?? []])) }`.
  - Update `read_open_todo_items` (`todo-list-tools.ts`) to call `openItemsAndSectionsNow(list)`.
  - **No persistent Reminders snapshot cache:** keeps live EventKit freshness, external edits, multi-process writes, backend readiness checks (`checks()`), and `pull()` shared-list exclusions completely intact.
- **Checks that expose a wrong result:** Unit tests in `apps/server/src/todo-list/` verifying `openItemsAndSectionsNow` calls `lists()` exactly once (for both filtered `list` and unfiltered all-lists), preserves flattened item ordering, filters sections to matched lists, and preserves empty section arrays (`[]`) for lists absent from `b.sections()`.

### M4. Opt-in interactive fail-fast bounds on voice-server reads (`apps/server`)

- **Callers:** `readNamingQueue` / `readNamingQueueNow` (`apps/server/src/sources/voice-server/voice-server-speakers.ts`), `ownerRequestsAndKeyNow` (`apps/server/src/memory/owner-requests/owner-request-model.ts`), `readOpenRequestsAndKey` / `readPendingOwnerRequests` (`apps/server/src/host/owner-requests/inbox.ts`), `readLifeConversation` (`apps/server/src/host/owner-requests/life-thread.ts`), `readOpenRequestForOwner` (`answer-result.ts:529`), `voice-naming-on-arrival.ts:129`, `naming-day.ts:267`, `searchVoice` (`apps/server/src/sources/voice-server/voice-server-search.ts`), `search` (`apps/server/src/memory/search/search.ts`).
- **Approach:**
  - Keep `readNamingQueueNow` at `timeoutS: 30` and keep `readNamingQueue()`'s **default** behavior unchanged (`coldWaitMs?: number` omitted → awaits `next` as before), so `readOpenRequestForOwner` (`answer-result.ts:529`), `voice-naming-on-arrival.ts:129`, and `naming-day.ts:267` never falsely reject a valid voice answer or skip arrival naming during a cold rebuild.
  - Add an opt-in `coldNamingWaitMs?: number` option plumbed from **interactive display readers only** (`readPendingOwnerRequests` and `readLifeConversation` → `readOpenRequestsAndKey(false, { coldNamingWaitMs: 3000 })` → `ownerRequestsAndKeyNow` → `readNamingQueue(undefined, 3000)`).
  - When `coldWaitMs` is set and `cache.kept === undefined`, race `next` against a cancellable timer (`clearTimeout` in `.finally()` so the timer never leaks or logs after a successful read). On timeout, return `[]` while letting `cache.reading` continue in the background to populate `cache.kept`; once it resolves, the next poll's `viewKey` / conversation `version` changes naturally (including `ifNot`).
  - In `searchVoice` (`voice-server-search.ts`), pass `{ body: ..., timeoutS: 5 }` (overridable for tests) instead of inheriting the 60 s default; `search.ts` already degrades cleanly to `(voice search unavailable: ...)` while returning episodes, observations, units, chats, and mail.
- **Checks that expose a wrong result:**
  - Regression test: cold `readOpenRequestForOwner` (answer path, no `coldWaitMs`) waits past 3 s (e.g. 4 s simulated voice rebuild) and **resolves** a valid voice card instead of throwing `NO_LONGER_OPEN`.
  - Regression test: `voice-naming-on-arrival` (`jobs`-scoped `readNamingQueue`) waits past 3 s and returns the queue intact.
  - Interactive display test: `readPendingOwnerRequests` with `coldNamingWaitMs` returns within ~3 s on a 5 s stalled mock voice server, does not leak/log after late success, updates `version` / busts `ifNot` once the background refresh lands, and respects an answer submitted while the refresh was in flight (`answered` guard).
  - Search test: `searchVoice` / `search` with a stalled mock voice server completes within ~5 s with `(voice search unavailable: ...)` and intact non-voice results.

## Outcome

Landed as #3453 (7e1667fbb0e3c565b6e0019196f5b256de24eaa0). Focused suites, gates and the hosted static, server, voice and Swift checks passed. Read real ask timings with `bun run events life.ask` once the phone runs a build from this commit or later.
