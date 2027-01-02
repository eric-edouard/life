# Fix Hey Life stuck on "Waiting for the recording…" [IMPLEMENTING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/fix-wake-recording-wait
Thread: mcp:4bd9aa57-3303-495a-894b-466f153253e0
PRs: pending

Work-Outcome: Once spoken words appear on screen after "Hey Life", the request starts quickly on the fast or recording path, or Life stops waiting and says plainly what went wrong while keeping the request ready to send.
Work-Outcome: Repeatable tests reproduce the slow/stuck cases, fail before the fix, pass after, and report before/after timings from last word to start.

## Objective

Eliminate long stalls and hangs in `.recording` ("Waiting for the recording…") after a "Hey Life" wake without weakening speaker verification, allowing bystander/casual-speech false starts, or cutting off requests mid-sentence.

## Diagnosis (from live records, genericized)

1. **Fast path skips short wakes:** `apps/voice-server/src/naming/hey-life/hey-life-verified.ts` requires `1.5 s` clean speech (`MIN_CLEAN_SAMPLES`) for every turn, even though `apps/voice-server/src/naming/excerpts.ts` already lowered the clean floor strictly for wake-marked turns to `1.0 s` (`WAKE_EXCERPT.minTurnSeconds = 1`). Short solo requests clip below `1.5 s` in live diarization and fall into `.recording` (`short_greeting`).
2. **Batch recording fallback misses wake-marked owner turns with a phonetic greeting near-miss:** `apps/server/src/host/watcher/spoken-ask/wake/hear-wake-words.ts` only matches `GREETING_WORD` (`hey|hej|hei|hé|hay|ey`) or a completely dropped greeting (`isWakeMarkedLeadingName`: `^\W*life\b`). When the recording hears a phonetic `"hey"` near-miss like `"day life let's talk"` or `"okay life ..."` on a wake-marked, speaker-recognized owner turn, `hear-wake-words.ts` drops the request even though on-device wake detection, biometric owner recognition, `"life"` at onset, and downstream `readHeyLifeRequestEnd` intent screening are all present.
3. **`marked-wake-ends.ts` blindly waits 70 s after completed, named wakes:** `apps/server/src/host/watcher/spoken-ask/wake/marked-wake-ends.ts` waits `max(wake_end + 60 s, turn.seen + 40 s, turn.end + 60 s) + 10 s` even when `turns.length > 0`, `pending` has no entry for its conversation, the job is settled or accelerated (`endedOnSilence || isAcceleratedCut`), and every wake turn is already named (`me`/`other`).
4. **Phone state hangs for 180 s on "Waiting for the recording…" and erases kept words:**
   - `apps/ios/Kit/Sources/LifeThreadState/Thread/SpokenAsk/SpokenAsks.swift` (`reconcile`) leaves `ask.active` stuck in `.transcribing` (`.recording`) when a terminal `.entryEnded` arrives without `speechStart`/`speechEnd` coverage or with `speechEnd < lastSpeechAt`, causing 180 s `noNews` hangs after the server already ended the wake.
   - On both iOS (`SpokenAskState.noNewsAfter = 180`) and Android (`HeyLifeLive.NO_NEWS_AFTER_MS = 180_000L`), an ask in `.recording` with words on screen spins silently for up to 195 s, then drops the preview words and `Send` button.

## Approach (ponytail ultra + unhobble, reshaped after plan review round 1)

Keep all deterministic security boundaries in code (on-device wake mark, biometric `ownerTurnOf`, no unverified auto-send, no mid-sentence cutoffs).

### 1. Voice server (`apps/voice-server`) — M1

- **Scoped `1.0 s` wake-turn floor only:**
  - In `src/naming/spoken-ask/turn-voices.ts`, export `WAKE_MIN_CLEAN_SAMPLES = Math.round(1 * IDENTITY_SAMPLE_RATE)` alongside `MIN_CLEAN_SAMPLES` (1.5 s).
  - In `src/naming/spoken-ask/clip-words.ts`, allow `cleanRangesOf` to accept an optional `minSamplesForTurn?: (turnIndex: number) => number` (defaulting to `MIN_CLEAN_SAMPLES`).
  - In `src/naming/hey-life/hey-life-verified.ts`, inside `check === "wake" && !continuation`, compute `greetingTurns = new Set(matches.map((m) => m.turnIndex))` and pass `(i) => (greetingTurns.has(i) ? WAKE_MIN_CLEAN_SAMPLES : MIN_CLEAN_SAMPLES)` to `cleanRangesOf`. Every non-greeting turn (including other speakers in `bestOtherBySpeaker` and later turns), `everything` mode, and continuations remain at `1.5 s`. `ownerTurnOf` thresholds remain unchanged.
- **No arbitrary-word widening in `recoveredGreetingOf`:** Leave `recoveredGreetingOf` untouched (it auto-sends without `readHeyLifeRequestEnd` screening, so widening it to arbitrary words would violate the no-false-start safeguard).

### 2. Life server (`apps/server`) — M2

- **Phonetic `"hey"` near-miss recovery on wake-marked owner turns (`hear-wake-words.ts` + `core/wake-words.ts`):**
  - Keep `isWakeMarkedLeadingName` (`^\W*life\b`) unchanged as a cut boundary in `spansIn` and `continuationSpanAt` so mid-ask continuations like `"...my life is..."` are never split or dropped.
  - Add a narrow, explicit helper `LEADING_WAKE_MARKED_PHONETIC_NAME` matching only a phonetic `"hey"` near-miss immediately before exact `"life"` at turn onset:
    `^\W*(?:a|ay|aye|day|eh|kay|may|ok|okay|pay|play|say|stay|they|way)\W+life\b` (explicitly excluding possessives/adjectives/determiners like `my`, `his`, `her`, `our`, `your`, `real`, `good`, `bad`, `no`, `the`, `this`, `that`, `new`, `old`, `whole`).
  - Match it ONLY as a wake root in `spansIn` (not as a continuation cut boundary) when `overlapsWakeRange(t)` and `t.who !== "other"` (`verified()` still enforces `t.who === "me" && t.basis !== "owner"`, and `spoken-and-told-ask-intake.ts` still screens every batch wake ask through `readHeyLifeRequestEnd`).
  - Update `isBareGreeting` to also strip `LEADING_WAKE_MARKED_PHONETIC_NAME` (only when `overlapsWakeRange` matched it, or pass a flag/strip at onset) so a bare `"day life."` or `"okay life."` waits as a bare greeting instead of firing empty. Also include it in `isWakeCandidateTurn` so marks stay consistent.
- **Safe shortened settlement in `marked-wake-ends.ts`:**
  - Never shorten when `turns.length === 0` (delayed feed/transcript keeps `wake_end_at + MIN + MARGIN_MS`), when any wake turn has `whose(t) === "unknown"` (keeps `t.seen + NAMING_MS + MARGIN_MS`), or when the job is neither settled nor accelerated (`!(endedOnSilence(store, job.id) || isAcceleratedCut(store, job.id))` keeps `MIN + MARGIN_MS`).
  - Shorten ONLY when ALL hold: `job.state === "completed"`, `turns.length > 0`, `!turns.some((t) => pending.has(t.conversation))` (meaning `hear()` already ran and held no bare/trailing greeting or `open` wait), `(endedOnSilence(store, job.id) || isAcceleratedCut(store, job.id))`, and every wake turn is already named (`whose(t) === "me" || whose(t) === "other"`).
  - Under those exact conditions, settle once `Math.max(wake_end_at + ASK_JOIN_GAP_MS, lastTurnEnd + ASK_JOIN_GAP_MS, lastTurnSeen + SETTLE_MS)` has passed (`ASK_JOIN_GAP_MS = 15 s`, `SETTLE_MS = 5 s`), cutting 70+ s waits to ~15–20 s without racing delayed empty turns, `open` speech, bare/trailing greetings, or speaker naming.
- **Allow owner `Send` tap after a wordless wake refusal (`apps/server/src/agent-service/main-session/thread-entries.ts`, Strict path):**
  - In `wakeEntryOf`, ignore entries where `a.markedWakeEnd !== undefined || a.refusedTurn !== undefined` (wordless refusals that never ran a request). An explicit owner `Send` tap on kept preview words (whether racing `marked-wake-ends.ts` or tapped after `.entryEnded` landed) will run cleanly instead of being dropped with `wake_already_asked`, while still running `shouldScreenLiveWake` / `readHeyLifeRequestEnd` and recording a real entry that prevents double-sends. Automated batch re-runs remain permanently blocked by `isAfterSilentMarkedWakeEnd` and `hasSilentMarkedWakeEnd`.

### 3. iPhone, Mac app, and Android (`apps/ios/Kit`, `apps/ios/Life`, `apps/android`) — M3

**Data-backed `.recording` wait bound:** Measured live batch `speechEnd -> heard its wake` latency across 43 recent wakes: p50 = `10.9 s`, p80 = `20.5 s`, 88% (38/43) <= `31.5 s`. Use **`30 s`** (`SpokenAskState.recordingWaitLimit = 30`, `HeyLifeLive.RECORDING_WAIT_LIMIT_MS = 30_000L`) past speech end before stopping the spinner and explaining why.

**Exact state-machine contract (phone-local only; wire/push payloads unchanged):**

- **New phone-local `.recording` wait reason & settled-with-words state:**
  - Keep `HeyLifeWait` phone-local (never serialized to wire/push) and keep it as a plain enum on both platforms for backward compatibility:
    - iOS `HeyLifeWait: String`: `.confirming`, `.recording`, `.sending`, `.needsSend`, plus phone-local `SpokenAskState.waitLine: String?` (preserved in `SpokenAsks.init(asks:)` alongside `.needsSend`).
    - Android `enum class HeyLifeWait`: `Recording`, `NeedsSend` (keeping `HeyLifeWait.entries` intact), plus `SpokenAskState.waitLine: String?`.
  - **`SpokenAskState` / `HeyLifeSession` invariants while `waitingOn == .needsSend`:**
    - `phase` remains `.transcribing` (so `isBeforeEntry == true`, `isFinal == false`, `words` stay shown, `canSend == true`, `canCancel == true`).
    - `HeyLifePresentation` renders `waitLine` (fallback: `"Couldn’t confirm this automatically."`), uses a non-spinning `.ended` glyph (calm, no spinner), keeps `words` visible, and keeps `Send` (`↑`) + `Cancel` (`×`) active.
    - `SpokenAsks.advance(to:)` / `HeyLifeLive`:
      - When `active.kind == .transcribing` and `active.checkWait == .recording` and `active.preview != nil` (words on screen), once `now >= (active.activeSpeechEnd ?? active.startedAt) + recordingWaitLimit` (30 s): transition `active.checkWait = .needsSend` with `active.waitLine = plainReasonFor(recordingWhy)` instead of spinning for 180 s or wiping words with `.noNews`!
      - Once `active.checkWait == .needsSend`, `advance(to:)` does **not** overwrite it with `.ended(.noNews)` (keeps the request on screen until the user taps `Send`, taps `×`, starts a new wake, or a late server entry arrives!).
      - Live Activity `staleAt` still bounds Lock Screen lifetime so a Live Activity never lingers forever when the app is suspended.
      - When `active.preview == nil` (no words on screen), `.noNews` still cleans up the wordless ask as before.
  - **`SpokenAsks.reconcile` (iOS) & `HeyLifeLive.onThreadEntries` (Android) on `.entryEnded`:**
    - When a terminal `.entryEnded` entry arrives matching `active.wakeStart` (`!active.isContinuation`, no later uncovered wake in `ask.wakes`):
      - **If `active.preview == nil`** (no words on screen): clear `ask.active = nil` and close `windowClosed = true` even when `incomingCoverage == nil` or `speechEnd < lastSpeechAt` — eliminating the 180 s `noNews` hang on wordless/false wakes!
      - **If `active.preview != nil` and `sent == nil`** (words ARE on screen, e.g. server returned `markedWakeEnd` `noRequest` or `voiceUnknown` while live preview already captured his words): **do NOT wipe `active.preview` or kill `canSend`!** Transition `active.checkWait = .needsSend` with `active.waitLine = entryErrorLine` (keeping `active` non-final and sendable with the server's plain explanation right under his kept words and `Send` button).
      - **If server sends `.answering` or `.answered`** (a late recording DID start/answer the request): reconcile normally into `.answering` / `.answered` and clear `active`, even from `.needsSend`!
  - **Android `Send` parity:** Wire `sendPreview()` on `HeyLifeLiveCoordinator` (using the existing `sendVerified` / `ask_life` transport and `SpokenAskState.canSend`) and render the `Send` button on `HeyLifeAskRow` when `state.canSend` is true.
  - **Owner rule for interface work:** Delegate all iOS/Mac/Android UI & copy design, edits, and visual checks (`HeyLifePresentation`, `ThreadTurnQuestion.swift`, `RootView.swift`, `HeyLifeAskRow.kt`, `life-ui-ux-design` + `.claude/rules/surfaces.md`) to **Claude Opus 5.6**.

## Affected callers & invariants

- `apps/voice-server`: `turn-voices.ts`, `clip-words.ts`, `hey-life-verified.ts` (+ tests).
- `apps/server`: `core/wake-words.ts`, `hear-wake-words.ts`, `marked-wake-ends.ts`, `agent-service/main-session/thread-entries.ts` (Strict) (+ tests).
- `apps/ios`: `SpokenAskState.swift`, `SpokenAsks.swift`, `HeyLifeRun.swift`, `ThreadTurnQuestion.swift`, `RootView.swift` (+ Kit tests; wire/push types untouched).
- `apps/android`: `HeyLifeSession.kt`, `HeyLifeLive.kt`, `HeyLifeAskRow.kt`, `ThreadScreen.kt` (+ unit tests).
- Invariants preserved: no bystander trigger, no casual-speech auto-start, no unverified auto-send, no mid-sentence cutoffs, no personal data in repo/tests, no wire/push contract breakage.

## Milestones

- [x] Independent plan review passes · M0
- [x] Voice server scoped 1.0 s wake-turn floor + tests · M1
- [x] Life server phonetic wake-marked onset + safe shortened marked-wake settlement + tests · M2
- [ ] iOS/Mac/Android reconciliation, 30 s bounded recording wait, and kept-request UI (UI/copy via Claude Opus 5.6) + tests · M3
- [ ] Repeatable before/after timing proof, independent code review, static gate, and merge to main · M4
