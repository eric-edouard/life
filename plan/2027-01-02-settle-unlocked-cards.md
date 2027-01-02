# Settle unlock cards when the computer is already unlocked [REVIEWING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/settle-unlocked-cards
Plan-Review: passed (independent read-only review; all 4 non-blocking notes folded in)
Work-Outcome: Unlock cards are never asked and never stay open when the computer is already unlocked, however it unlocked; tapping Unlock on an already-unlocked computer settles the card with no red error and releases the waiting agent.

## Root cause (verified)

Live logs from 2 Jan 2027 show the Mac was genuinely locked when the agent turn began (`computer_now` read `screen: "locked"` via `ioreg`, matching `MacLockScreen.screen()` on `IOConsoleUsers`). When the owner tapped Unlock on the phone, `life-unlock` woke the display and ran its 20-step `reveal()` loop (5 s), during which macOS unlocked before a password field was found. `life-unlock` then reported `{ outcome: "refused", stage: "checked", why: "not-locked" }`.

Four gaps then combined:
1. **`ask_owner_to_unlock_host` (`apps/server/src/host/owner-requests/unlock-host-ask.ts`)** never checked `readIsLocked()` before submitting a card, on `ref` resume, or while polling in `waitForFaceId`. Even after the computer unlocked, the tool returned `status: "pending"` every ~50 s until the agent gave up.
2. **Nothing withdrew open unlock cards when the computer unlocked** — neither `POST /unlock/start` / `POST /unlock/finish` on `not-locked`, nor the background watcher when the computer unlocked by another route (keyboard, Touch ID, Apple Watch, Settings, or See my computer).
3. **Both phone apps treated `.alreadyOpen` / `AlreadyOpen` as a card failure** (`LifeStore+Actions.swift`, `Answers.kt`), leaving the card open with red "Already unlocked" and sending nothing.
4. **`UnlockRun.reveal()` (`apps/mac/Sources/UnlockRules/UnlockRun.swift`)** kept looping all 20 attempts (5 s) and posting Shift even after `lock.screen()` already flipped to `.open`.

## Goal and observable success

1. Calling `ask_owner_to_unlock_host({ why })` while the computer reads unlocked (`readIsLocked() === false`) never asks a card, withdraws any stale open unlock cards, and immediately returns `{ status: "unlocked" }`.
2. Calling `ask_owner_to_unlock_host({ ref })` or waiting in its poll loop while the computer unlocks withdraws open unlock cards and immediately returns `{ ref, status: "unlocked" }` (without waiting 50 s).
3. However the computer becomes unlocked (keyboard, Touch ID, Apple Watch, Settings > Computer, See my computer, or tapping Unlock on an already-unlocked computer), open unlock cards are withdrawn by Life and removed from notifications and open requests.
4. Tapping Unlock on an already-unlocked computer settles the card cleanly on both iPhone and Android (calm green confirmed state, 1 s auto-return, refresh, zero red error), without weakening `verifiesOwner` / `OwnerProof`, and releases any waiting agent.
5. `UnlockRun.reveal()` stops as soon as `lock.screen() != .locked`, avoiding a 5 s stall and stray Shift events on an unlocked desktop.

## Decisions

- **D01 · Single shared withdrawal helper (`ALREADY_UNLOCKED_WHY`):** Add `withdrawOpenUnlockAsks` and `withdrawOpenUnlockAsksIfUnlocked` in `apps/server/src/host/owner-requests/unlock-host-ask.ts` using the existing `withdrawRequestsByLife` (`memory/needs-owner/submit-owner-request.ts`). Fast-path skips `readIsLocked()` whenever zero open/held `unlocksHost` cards exist. Only strict `isLocked === false` withdraws (never `null`).
- **D02 · `ask_owner_to_unlock_host` checks lock state before asking, on `ref`, and during wait (`unhobble`):**
  - New ask (`ref === undefined`): validate non-empty `why` and `isMacHost`; if `readIsLocked() === false`, withdraw stale open unlock cards and return `{ status: "unlocked" }` with no card created.
  - Waiting / `ref` resume: validate ownership and card kind; if already withdrawn with `ALREADY_UNLOCKED_WHY` and `readIsLocked() === false`, return `{ ref, status: "unlocked" }` (if re-locked since withdrawal, return `withdrawn`); if still open, check `readIsLocked()` immediately and periodically (throttled every `lockPollMs = 2_000` ms inside `waitForFaceId`'s loop via an optional `onPoll` hook in `face-id-check.ts`), withdrawing and returning `{ ref, status: "unlocked" }` as soon as unlocked.
  - Update `UnlockAskResult`, `ASK_OWNER_TO_UNLOCK_HOST`'s description (`owner-request-tools.ts`, `shared-write-digests.json`), and `docs/glossary/memory.md`.
- **D03 · Settle open unlock cards on `not-locked` and in watcher:**
  - `apps/server/src/host/http/unlock-routes.ts`: when `session.start()` returns `{ status: "refused", why: "not-locked" }` or `session.finish()` returns `{ outcome: "refused", why: "not-locked" }`, call `withdrawOpenUnlockAsks()` before responding. (Errors logged and swallowed so unlock route responses never fail on withdrawal I/O.)
  - `apps/server/src/host/watcher/watch-jobs.ts` + `job-status.ts`: add `watch.unlock-asks` (`every: 5 * SECOND`, `isOn: () => hostPlatform.unlocksFromPhone`, in-memory `persistRuns: false` via `every < MIN`), calling `withdrawOpenUnlockAsksIfUnlocked()`. Zero subprocesses when no unlock card is open.
- **D04 · Eliminate race on normal locked -> unlocked card tap:**
  - In `apps/server/src/host/owner-requests/answer-result.ts`: if his phone (`call.isHisPhone === true`) sends `answer_request_for_owner` with `ownerVerified: true` for an `unlocksHost` option on a card that was already withdrawn by Life with `ALREADY_UNLOCKED_WHY` (e.g., `watch.unlock-asks` or `ask_owner_to_unlock_host` ticked in the gap between `POST /unlock/finish` and `answer_request_for_owner`), return `ownerRequestResult(ref, answerKey)` idempotently instead of throwing `no_longer_open`. Never weakens `verifiesOwner` (still requires `isHisPhone === true`, `ownerVerified === true`, and `unlocksHost` option).
- **D05 · Phone clients settle `.alreadyOpen` / `AlreadyOpen` cleanly without forging `ownerVerified`:**
  - iPhone (`apps/ios/Life/Connector/LifeStore+Actions.swift`, `apps/ios/Kit/Sources/LifeTransport/HostUnlock.swift`): on `.alreadyOpen`, record local `.succeeded(.recorded)` via `runs.performAnswer`, mark `cards.keepAnswered`, call `settled(outcome)`, and `refreshItems()`, returning `true` so the pill shows confirmed tick, auto-returns after 1 s, and shows no red error.
  - Android (`apps/android/app/src/main/kotlin/com/ericedouard/life/answers/Answers.kt`, `apps/android/app/src/main/kotlin/com/ericedouard/life/answers/AnswerRequest.kt`): on `HostUnlock.Outcome.AlreadyOpen`, when pairing still matches, record `ActionState.Succeeded(ActionProof.Recorded)` via `runs.performAnswer` and emit `ended.tryEmit(request.ref)` so `CardRoute` shows the confirmed tick, auto-returns after 1 s, refreshes the thread, and shows no red error, without calling `answer_request_for_owner` or creating `OwnerProof`.
  - Mac app, Watch, Notifications: verified no extra UI change needed — Mac app hides the Unlock button ("Unlock it from Life on your phone.") and open cards vanish once withdrawn; Watch & Notifications already block direct unlock actions and clear on withdrawal/push removal.
- **D06 · Early exit in `UnlockRun.reveal()`:**
  - `apps/mac/Sources/UnlockRules/UnlockRun.swift`: bail out of `reveal()` immediately when `lock.screen() != .locked` (before `declareActivity()` and before `pressShift()`).

## Affected files

- Server:
  - `apps/server/src/host/owner-requests/unlock-host-ask.ts`
  - `apps/server/src/host/owner-requests/face-id-check.ts`
  - `apps/server/src/host/owner-requests/answer-result.ts`
  - `apps/server/src/host/http/unlock-routes.ts`
  - `apps/server/src/host/http/tools/owner-request-tools.ts`
  - `apps/server/src/agent-service/registered-agent-tools/shared-write-digests.json`
  - `apps/server/src/host/watcher/watch-jobs.ts`
  - `apps/server/src/host/health/job-status.ts`
  - Tests: `unlock-host-ask.test.ts`, `unlock-routes.test.ts`, `answer-result.test.ts` (or focused test), `shared-writes.test.ts`
- Mac unlock rules:
  - `apps/mac/Sources/UnlockRules/UnlockRun.swift`
  - `apps/mac/Tests/UnlockRulesTests/UnlockRunTests.swift`
- iPhone / Mac app:
  - `apps/ios/Life/Connector/LifeStore+Actions.swift`
  - `apps/ios/Kit/Sources/LifeTransport/HostUnlock.swift`
  - Tests: `apps/ios/Kit/Tests/LifeConnectorTests/` (add/verify unlock settle behavior)
- Android:
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/answers/Answers.kt`
  - `apps/android/app/src/main/kotlin/com/ericedouard/life/answers/AnswerRequest.kt`
  - `apps/android/app/src/test/kotlin/com/ericedouard/life/answers/AnswersTest.kt`
- Docs:
  - `docs/glossary/memory.md`

## Milestones

- [x] Server unlock ask, routes, watcher & race guard · M01
- [x] Mac `UnlockRun` early exit on unlocked screen · M02
- [x] iPhone & Android `.alreadyOpen` card settle · M03
- [ ] Regression tests, static CI & strict PR review · M04
- [ ] Merge and verify delivered versions · M05

## Checks

- Server unit tests (`bun test`):
  - `unlock-host-ask.test.ts`: already unlocked before asking (no card created, returns `unlocked`, withdraws stale open unlock card); unlocked during wait loop (withdraws card, returns `unlocked` promptly); unlocked externally before `ref` resume (returns `unlocked` when still unlocked, returns `withdrawn` if re-locked); asker withdrawal / owner decline / unreadable lock screen (`null`) still behave unchanged.
  - `unlock-routes.test.ts`: `POST /unlock/start` and `POST /unlock/finish` returning `not-locked` withdraw open unlock cards (leaving non-unlock cards untouched); other refusals leave unlock cards open.
  - `answer-result.test.ts`: phone's verified `unlock` answer on a card already withdrawn with `ALREADY_UNLOCKED_WHY` returns idempotently without error; non-phone or unverified callers are still refused.
  - `shared-writes.test.ts` + `scripts/gates/imports.test.ts`.
- Mac helper test (`UnlockRunTests.swift`): screen opening mid-`reveal()` returns `.notLocked` immediately without posting Shift.
- Android test (`AnswersTest.kt`): `HostUnlock.Outcome.AlreadyOpen` settles the unlock card (`ActionState.Succeeded(ActionProof.Recorded)`), emits `settled`, shows no failure, sends no `answer_request_for_owner` call, and ignores stale pairing.
- Hosted CI: `portable.yml` `group=static` (required for merge), plus `apple` / `android` as needed to verify Swift/Kotlin compilation and unit tests without loading the local Mac.
