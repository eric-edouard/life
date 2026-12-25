# Hey Life Manual Cancel Durability & Fast Wake Intent Screening [REVIEWING]

Created: 2026-12-25
Updated: 2026-12-25
Branch: `t3/voice-wake-cancel-intent`
Worktree: `t3-84f93b32-eb32c45d4978626f`
PRs: pending

Work-Outcome: Manual in-app wake cancellations block every local/batch voice pickup (including multi-wake asks, continuations, pre-wake-start turns, and offline retries)
Work-Outcome: Fast instant-tier AI pass detects request end, spoken cancellation, and no-intent accidental wakes across both live and batch wake-word paths
Work-Outcome: Spoken cancellations and no-intent wakes surface calmly in the thread, composer notice, and Live Activity on iOS and Android without running a main-session turn

## Goal

Fix three connected gaps in the "Hey Life" wake-word pipeline:
1. **Manual cancel must stay cancelled:** Cancelling a wake from within the app must never allow local/batch voice transcription to pick it up and follow up on it.
2. **Fast AI intent screening across the whole wake-word pipeline:** Extend the existing instant-tier `hey-life-request-end` pass so the same fast model detects (a) where the request ends, (b) spoken cancellation ("cancel it", "skip that", "never mind"), and (c) accidental triggers with no real request/intent — covering both live phone previews and final dispatch (live wake sends and always-on batch recordings).
3. **Clear, calm UI surfacing (iOS & Android):** When "Hey Life" was heard and cancelled by speech or understood to hold no request, surface why Life did nothing in the thread, Live Activity, and phone UI without triggering a main-session turn, push alert, error chime/haptic, or red error styling.

## Root Causes Verified in Code

### Manual Cancel Leaks
1. **Multi-wake asks (`HeyLifeAsks.swift`):** When a second wake joins an active ask (`ask.wakes.count > 1`), `cancel(ask:)` emits only one `HeyLifeCancel` for `active.wakeStart`, leaving joined wake starts uncancelled.
2. **Continuations of a cancelled wake (`spoken-and-told-ask-intake.ts`):** `sentByTapOf` only checks `a.after.wakeStart`. A continuation ask (`trigger: "continuation"`) carries `rootWakeStart` with no `wakeStart` and `saidAt > cancelledAt`, bypassing `tappedEntryHolding` completely.
3. **Diarized turns starting before `wakeStart` without a wake mark (`thread-entries.ts`):** A turn opening with filler words before "Hey Life" starts 1–2+ s before `wakeStart` (`instruction.at < wakeStart - 500 ms`). Without a matched `wakeStart` mark (delayed post, twin computer recording, or multi-wake job), `isInTappedSpan` misses it even though `[saidAt, saidEnd]` overlaps `[wakeStart, sentAt]`.
4. **Volatile phone cancel queues:** iOS `LifeThread.pendingWakeCancels` is in-memory only (lost across app restart/suspension while offline). Android `HeyLifeLiveCoordinator.cancelAsk()` does a single fire-and-forget `runCatching { cancelTurn(...) }` with no persistence or retry.
5. **In-flight teardown (`HeyLifeRun.swift`):** `onCancelHeyLife` cancels `verifyingTask`, leaving `silenceWatchdog` / `requestEnd` cleanup reliant on `follow()` transition timing.

### Fast Intent & Stop Coverage Gaps
1. `prompts/hey-life-request-end.v1.md` only returns `{"last": 1..N}` — it cannot represent spoken cancellation or no-request accidental triggers.
2. It only runs on live phone previews (`lines.count > 1` with 2 consecutive matches). It does not run at final dispatch on either short live verified auto-sends or batch recordings (`spoken-and-told-ask-intake.ts`).
3. Existing batch hearing (`hear-wake-words.ts`) only filters literal bare `"Hey Life"` via regex (`isBareGreeting`), so accidental mentions ("hey life stuff") and spoken self-cancellations ("skip that") still wake the main session.

## Architecture & Decisions

### 1. Harden Manual Cancel Across Server, iOS & Android
- **iOS `HeyLifeAsks.cancel(ask:)`:** Return `[HeyLifeCancel]`: when cancelling an unsent whole ask (`rest == nil`), emit one `HeyLifeCancel` per wake in `tracked[index].wakes`; when cancelling only a continuation/tail (`rest != nil`), keep the single `rest` cancel.
- **iOS `LifeThread`:** Persist `pendingWakeCancels` in `LifeThread`'s persisted state alongside pending asks so offline/reconnecting cancels survive app restart and flush on reconnect.
- **iOS `HeyLifeRun.cancelCheck()`:** Synchronously cancel `verifyingTask` and `silenceWatchdog`, and call `requestEnd.forget()`.
- **Android `HeyLifeLiveCoordinator` + `Store`:** Persist/retry pending wake cancels across reconnects and emit cancels for all joined wakes (matching iOS).
- **Server `thread-entries.ts` (`tappedEntryHolding`):**
  - Accept optional `saidEnd?: string` and `rootWakeStart?: string`.
  - For whole-wake cancellations (`isCancelled && followUpStart === undefined`):
    - Match `rootWakeStart` via `isSameWake` (so continuations of a cancelled wake are always dropped).
    - Match when `[saidAt, saidEnd]` overlaps `[start - WAKE_TOLERANCE_MS, sentAt]` (so pre-wake-start turns without a matched `wakeStart` are dropped, without colliding with a later genuine wake whose `wakeStart > sentAt`).
  - Keep `dropWakeRest` (`followUpStart !== undefined`) on its exact start-based span rule.
- **Server `thread-writes.ts` (`tappedWakeEntriesSinceOf` AND `threadEntriesAskedBetweenOf`):**
  - Mark quiet wake-dismissed entries with `kind = 'wake_dismissed'` (reusing the existing nullable `thread_entry.kind` column; zero schema migration).
  - Compute `isCancelled` in **both** queries as `((deleted_at is not null and words = '') or kind = 'wake_dismissed')` so dismissed wakes block both racing live sends and later batch uploads/continuations identically to manual tombstones without confusing voice-unverified or failed rows.

### 2. Unified Fast Intent + Request-End Pass (`hey-life-request-end.v2`)
- **Layer placement:** Keep `apps/server/src/host/status/hey-life-request-end.ts` in `host-status` (allowed by both `host-http` and `agent-service-main-session` in `.fallowrc.json`) and expose `"status/hey-life-request-end.ts"` under `"host"` in `scripts/gates/public-surface.json` (preserving `PUBLIC_SURFACE_CAPS.memory <= 106`).
- **Prompt (`prompts/hey-life-request-end.v2.md`):**
  - Same instant-tier model, 3 s hard timeout, ephemeral (nothing stored/logged of words), zero tools.
  - Output JSON schema:
    - `{"intent":"request","last":k}` (`1 <= k <= N`): genuine request to Life, ending at line `k` (`k < N` means speaker turned away after line `k`). Corrections, refinements, thinking aloud, and second tasks stay `"request"`.
    - `{"intent":"cancelled"}`: speaker started a request for Life and explicitly called it off / withdrew it ("never mind", "cancel it", "skip that", "forget it", "actually don't", "laisse tomber", etc.) with no replacement ask after.
    - `{"intent":"no_request"}`: accidental wake with no real request or intent for Life (mentioning "Hey Life" in conversation about the app, quoting it, addressing someone else, or trailing off with no question/task).
  - Fail-open: malformed output, refusal, timeout, or provider failure yields `{ intent: null, last: null }` so real requests are never lost.
- **Wire contract (`read_hey_life_request_end`):**
  - Returns `{ last: number | null, intent?: "request" | "cancelled" | "no_request" }` (strictly backwards-compatible with older phones that only decode `last`).
- **Live phone preview handling (iOS `HeyLifeRequestEnd` / `HeyLifeRun`, Android `HeyLifeRequestEnd.kt` / `HeyLifeLiveCoordinator`):**
  - `intent == "request"` with `last < lines.count` on 2 consecutive previews naming the same stretch -> close at `last` (unchanged).
  - `intent == "cancelled"` on 2 consecutive previews -> immediately stop listening/verifying, transition live ask to `.ended(.spokenCancelled)`, and enqueue persisted/retried `cancelWake(..., cancelReason: "spoken_cancelled")` for all wakes in the ask so the host writes the quiet cancelled row and drops any batch recording.
  - `intent == "no_request"` during live listening -> **ignored while listening** (speaker may still be pausing before stating the ask); only judged once speech ends.
- **Final server-side intent gate (two clean entry points, zero sync/async breakage):**
  - **Scope (decided, `ponytail ultra`):** Screen **all** initial wake-word asks — both batch initial wakes (`a.after.trigger !== "press" && a.after.trigger !== "continuation"`) and all live initial `wakeStart` sends (`ask.wakeStart !== undefined && followUpStartOf(...) === undefined`, with zero new wire arg to distinguish manual `↑` Send from hands-free auto-send; the prompt is fail-open and passes any real request straight through).
  - **Excluded (zero added latency / never auto-cancelled):** typed asks, dictated asks, Siri, pendant short presses (`trigger === "press"`), and follow-up continuations (`trigger === "continuation"` or `followUpStart !== undefined` — so a follow-up saying "skip that" still steers the running turn).
  - **Batch path (`askSpoken` in `spoken-and-told-ask-intake.ts`):**
    - Keep `askLife` synchronous up to `openEntry` for batch asks so `askEntryOf(db, a.id)?.id` is immediately present for `sendThreadReceipt` / `log("spoken.direct")` and `spoken-health.ts`.
    - Compute `left = turnsLeftOf(db, a)` before deciding whether to screen: skip screening when `left?.isLater === true` (a follow-up continuation after a phone send must still steer the main session), and pass `[left?.words ?? a.instruction?.quote ?? ""]` to `readHeyLifeRequestEnd` (so turns already dropped by `dropWakeRest` are excluded).
    - Guard in-flight batch screening with a per-`db` `WeakMap<Database, Set<string>>` (`screeningBatch`). While `a.id` is in `screeningBatch`, subsequent ticks skip dispatching it and `isSettled` remains `false`, keeping `a.id` in `cursor.waiting` until settled.
    - Run `readHeyLifeRequestEnd([wordsToScreen])` asynchronously (~600 ms, 3 s timeout, fail-open). On completion (in `.finally` remove from `screeningBatch`), re-check `askEntryOf(db, a.id) === null && droppedOf(db, a) === undefined`:
      - If `intent === "cancelled"` or `"no_request"`: write the quiet visible `thread_entry` (`kind: "wake_dismissed"`, `key: a.id`, `words: ""`, `wakeStart: a.after.wakeStart ?? a.after.rootWakeStart`, `wakeSentAt: a.timing?.ended ?? a.at`, `error: line`, `answered_at: now`, `isQuiet: true`), call `trackLiveActivity` + `postLiveActivities`, and log `spoken.direct` with `isQuiet: true` (so `spoken-health.ts` never flags missing receipts/pushes).
      - Otherwise (`request` or `null`): proceed straight into the existing synchronous `askLife` + `sendThreadReceipt` / `log("spoken.direct")` dispatch.
  - **Live path (`askLife` in `apps/server/src/agent-service/main-session/main-session.ts`):**
    - Only for initial live `wakeStart` asks (`stored === undefined && wakeEntry === undefined && ask.wakeStart !== undefined && followUpStart === undefined && ask.spoken === undefined`).
    - Deduplicate concurrent retries under the same `key` while screening is in flight via a per-`db` `WeakMap<Database, Map<string, { hearers: Set<(l: MainSessionLine) => void>; promise: Promise<MainSessionAnswer> }>>` (`screeningLive`), attaching retry callers' `hear` callbacks (cleaned up via `left` `AbortSignal`) and handing `hearers` directly into `asksOf` once `openEntry` runs so reconnected phones never miss live `MainSessionLine` updates.
    - Run `readHeyLifeRequestEnd([ask.words])`. On completion, re-run `storedAnswerOf` and `wakeEntryOf` on **both** branches (`cancelled`/`no_request` AND `request`/fail-open) so any manual `×` cancel (`cancelMainSessionWake`) or batch intake that landed during the 600 ms–3 s screening window wins instead of opening a duplicate or cancelled wake:
      - If `intent === "cancelled"` or `"no_request"`: insert the quiet visible `thread_entry` (`kind: "wake_dismissed"`, `key`, `words: ""`, `wakeStart`, `wakeSentAt: ask.wroteAt ?? now`, `error: line`, `answered_at: now`, `isQuiet: true`), call `trackLiveActivity` + `postLiveActivities`, and return `{ entry, kind: "error", code: "wake_dismissed", what: line }`.
      - Otherwise: proceed synchronously into `openEntry` + `asksOf` (carrying `hearers`) + `answer(...)`.
    - **Retries & prompt history:** Add `kind` to `askEntryOf`'s `SELECT` (`thread-entries.ts`); in `storedAnswerOf` (`stored-ask-answers.ts`), if `e.words === "" && e.kind === "wake_dismissed"` (and `e.error !== null`), return `{ entry: e.id, kind: "error", code: "wake_dismissed", what: e.error }` instead of rejecting with `"this key asked other words."`. In `asksBeforeOf` (`main-session-prompt.ts:122`), add `and kind is null` so `wake_dismissed` rows never shift `last.id`/`last.asked_at` for `postedSinceOf` and `cardsSettledSinceOf`.

### 3. UI Surfacing & Calm Reconciliation (iOS, Android, Live Activity)
- **Copy (plain, calm, no em/en dashes):**
  - `SPOKEN_CANCELLED`: `"Hey Life was heard, but you cancelled it."`
  - `SPOKEN_NO_REQUEST`: `"Hey Life was heard, with no request for Life."`
- **Server `ask_life` cancel with `cancelReason: "spoken_cancelled"`:**
  - Optional `cancelReason: z.literal("spoken_cancelled").optional()` on `MainSessionAskFields` (only valid with `stop: true` and `wakeStart`, documented in `mcp-compat-gate.test.ts` `KNOWN_V0_14_0_ARG_GAPS`).
  - Manual `×` cancel omits `cancelReason`: stays an invisible deleted tombstone (no redundant card nagging the user after tapping `×`).
  - Live spoken cancel passes `cancelReason: "spoken_cancelled"`: writes the quiet visible `thread_entry` (`kind: "wake_dismissed"`, `words: ""`, `error: SPOKEN_CANCELLED`, `isQuiet: true`), updates Live Activity, and blocks batch pickup (if a racing turn already started, stops it and marks the tombstone).
- **Cues (iOS `HeyLifeCueRouter.swift` & Android `HeyLifeCueRouter.kt`):**
  - Add both calm dismissal lines to `nonFailureEntryLines` on both platforms so neither plays a failure chime/haptic.
- **iOS:**
  - Add `HeyLifeEnd.spokenCancelled` (`isFinal: true`, silent in `HeyLifeCueRouter`, calm `.info` `PendantNotice`, Live Activity line `"Hey Life was heard, but you cancelled it."`).
  - `HeyLifeAsks.reconcile(_:into:)`: when `active.kind == .ended(.spokenCancelled)` and a wake-matched `.entryEnded` entry arrives (even with `incomingCoverage == nil`), clear `ask.active = nil` so it never double-surfaces.
  - `LifeThread.swift`: on `.success(.error(let what, let number?, .wakeDismissed, _))` (where `e.wakeStart != nil`), remove the local `pending` entry (avoiding immutable non-empty `words` flashing as an owner bubble and avoiding `asksFailed += 1` error haptic), call `heyLife.delivered(entry: number, localKey: e.key, wakeStart: wake, answer: nil, error: what, canContinue: false)`, and trigger `refreshConversation?()` so the server's quiet entry renders cleanly.
  - `ThreadView.swift` & `RootView.swift`: keep voice-refusal UI strictly scoped to voice-unverified refusals (not generic `spoken?.turn != nil` if ever present); render calm wake-dismissed rows (`words.isEmpty && phase == .failed` with calm dismissal line) with `Glyph(.info)` + muted text and no `"Try again"` chip.
- **Android:**
  - Add `HeyLifeEnd.SpokenCancelled` (included in `HeyLifeState.showsBanner`, silent in `HeyLifeCueRouter.kt`) and `AskCode.WAKE_DISMISSED` (handled in `HeyLifeAskTransport.kt` / `ThreadModel.kt` without incrementing `asksFailed` or flashing local words).
  - Update `HeyLifeAskRow.kt` (`isError` excludes `SpokenCancelled` and calm wake-dismissal lines -> renders in `brand.muted`, not `brand.flag`) and `TurnView.kt` (render calm wake-dismissed thread rows with `QuietNote(entry.failure)` instead of red `Failure(entry.failure)`).

### 4. Docs, Prompt Catalog & Security
- Update `SECURITY.md` ("What leaves the Mac") for the expanded `hey-life-request-end` check.
- Update `docs/voice/hey-life.md`, `docs/status-reads.md`, `prompts/versions.json`, `scripts/gen/prompt-catalog.ts`, `docs/prompts.md` (`bun scripts/gen/prompts-doc.ts`), `apps/server/src/host/http/mcp-compat-gate.test.ts`, and wire fixtures.
- Add synthetic prompt eval cases in `scripts/evals/` covering spoken cancel, mid-sentence self-correction (stays `request`), accidental "Hey Life" mention (`no_request`), genuine short asks (`request`), French cancel, and prompt injection as data; run live prompt-version recheck and commit its receipt.

## Affected Callers & Contracts
- Server: `memory/runs/hey-life-request-end.ts`, `host/status/hey-life-request-end.ts`, `host/http/tools/life-status-tools.ts`, `wire/main-session-wire.ts`, `agent-service/store/thread-writes.ts`, `agent-service/main-session/{thread-entries,stored-ask-answers,main-session-prompt,main-session,main-session-requests,spoken-and-told-ask-intake}.ts`, `agent-service/server-enums.test.ts`, `host/http/mcp-compat-gate.test.ts`.
- Prompts & Evals: `prompts/hey-life-request-end.v2.md`, `prompts/versions.json`, `prompts/rechecks/hey-life-request-end.*`, `scripts/gen/prompt-catalog.ts`, `scripts/evals/prompt-versions.ts`.
- iOS: `LifeWire/Thread/MainSessionWire.swift`, `Kit/Sources/{Glance/HeyLife.swift,Glance/HeyLifeCueRouter.swift,HeyLife/HeyLifeRequestEnd.swift,HeyLife/HeyLifeRun.swift,LifeTransport/LifeAPI.swift,LifeThreadState/Thread/HeyLifeAsks.swift,LifeThreadState/Thread/LifeThread.swift}`, `Life/{Root/LifeApp.swift,Root/RootView.swift,Thread/ThreadView.swift}`.
- Android: `heylife/{HeyLifeAPI.kt,HeyLifeRequestEnd.kt,HeyLifeSession.kt,HeyLifeLive.kt,HeyLifeCueRouter.kt,HeyLifeAskRow.kt}`, `thread/{ThreadAPI.kt,ThreadEntry.kt,ThreadModel.kt,HeyLifeAskTransport.kt,TurnView.kt}`, `Store.kt`.

## Milestones

- [x] Plan review · M01
- [x] Hardened manual cancel & fast wake intent server + prompt v2 · M02
- [x] iOS & Android wake cancel durability, live spoken cancel & UI surfacing · M03
- [x] Focused tests, live prompt eval, docs & gates · M04
- [ ] Independent PR review & land on main · M05

## Verification Plan
- **Server unit & integration tests:**
  - Multi-wake cancel, continuation of cancelled wake dropped, pre-wake-start turn without `wakeStart` dropped, `dropWakeRest` boundary preserved.
  - `read_hey_life_request_end` parses `request`, `cancelled`, `no_request`, fails open on junk/timeout/refusal, preserves backwards-compatible `last`.
  - `askSpoken` async screening keeps in-flight asks in `cursor.waiting`, preserves synchronous `sendThreadReceipt` / `spoken.direct` on genuine wakes, writes quiet `kind = 'wake_dismissed'` entries with `wake_start` on `cancelled`/`no_request` (blocking batch continuations and racing sends).
  - `askLife` + `storedAnswerOf` live screening returns `code: "wake_dismissed"` both on first call and on key retry without `"asked other words"`; continuations, presses, typed, dictated, and Siri asks are never screened.
  - Prompt eval suite (`scripts/evals/prompt-versions.ts --run-cases --stage hey-life-request-end`) green on live instant tier.
- **iOS Kit tests (on Mac mini via `mini`):** `HeyLifeTests`, `LifeConnectorTests` covering multi-wake cancel, persisted `pendingWakeCancels`, two-preview spoken cancel, no mid-speech `no_request` drop, `HeyLifeAsks` reconciliation of `spokenCancelled` + `.entryEnded`, `LifeThread` `.wakeDismissed` handling (no error haptic, `heyLife.delivered` called), and silent cue routing.
- **Android tests:** `./gradlew testDebugUnitTest assembleDebug` covering persisted/retried cancel queue, two-preview spoken cancel, no mid-speech `no_request` drop, `AskCode.WAKE_DISMISSED`, and calm `QuietNote` / `HeyLifeAskRow` styling.
- **Repo gates:** `bun run check`, `scripts/gates/mcp-compat-gate.test.ts`, `scripts/gates/wire-fixtures.test.ts`, `scripts/evals/prompt-versions.test.ts`, `scripts/gen/prompts-doc.test.ts`.
