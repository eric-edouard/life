# Speed up Hey Life from last word to request start [IMPLEMENTING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/faster-hey-life-start
Thread: mcp:4bd9aa57-3303-495a-894b-466f153253e0
PRs: pending

Work-Outcome: Cut end-to-end latency from last spoken word to request start across voice-server verification, server intent screening/batch wake hearing, and iPhone/Mac/Android live capture without weakening speaker verification, false-start guards, or mid-sentence cut protection.
Work-Outcome: Prove before/after speedups and preserved accuracy end-to-end on real historical wake-word recordings (run locally against an isolated read-only snapshot; synthetic tests committed to the public repo).

## Measured bottlenecks (local replay of historical wake audio, genericized)

1. **MECT-B2 speaker embedding takes 85–92% of `POST /dictation/hey-life/verified`:**
   - Local Parakeet + Sortformer (`hearingMs`) takes `84–288 ms`, while CPU MECT-B2 (`embedMs`) takes `p50 = 784–1,249 ms`, `p90 = 1,136–2,674 ms` (up to `3,950 ms`) because `hey-life-verified.ts` embeds up to `MAX_EMBED_SECONDS = 30 s` per turn.
   - Early pre-embedding (`prepareVerifiedHeyLife`) currently sets `EARLY_S = 10` and skips open turns until `30 s`, so 6–16 s requests never hit `app.py`'s `embed_once` audio-hash cache (`25–35 ms` warm vs `784–2,360 ms` cold).
   - Measured cold sweep across real owner wake turns (>5.5 s) and real non-owner turns (>5.5 s):
     - `30 s`: owner `6/6` (`minScore 0.706`), false-accept `0/10`, `embedMs` `p50 = 784 ms`, `p90 = 1,136 ms`.
     - `5 s`: owner `6/6` (`minScore 0.722`), false-accept `0/10`, `embedMs` `p50 = 466 ms`, `p90 = 490 ms` (-41% p50, -57% p90, and enables warm `25–35 ms` cache hits via `prepareVerifiedHeyLife`).
2. **Serial `readHeyLifeRequestEnd` adds `500–855 ms` on every live wake, closed ask, and manual `Send` tap:**
   - `main-session.ts` runs `readHeyLifeRequestEnd([ask.words])` serially after `ask_life` arrives, even when the phone already called `read_hey_life_request_end` on those exact words seconds earlier, when `ask.closed === true` (already confirmed twice by `HeyLifeRequestEnd`), or when the owner explicitly tapped `Send`.
3. **Batch fallback `speechIn()` adds a `5,000 ms` dead wait on settled wake-marked jobs:**
   - `hear-wake-words.ts` checks `isSettledAfter` before checking whether the job carries a wake mark, returning `"complete"` (`5,000 ms` wait in `hearing-queue.ts`) instead of `0 ms` when a wake-marked job ended on silence or closed.
4. **Live `packet_gap` aborts in trailing silence kick clean requests onto the 10–20 s batch path:**
   - `HeyLifeLiveWords.verifySnapshot` checks `SpokenAskLiveAudio.gapFailureReason` across the entire `fullThrough = speechEnd + 1.0 s` window, so any BLE packet drop in trailing silence after `speechEnd` aborts the whole fast check.
5. **Hard `speculativeSilenceCeiling = 0.1` throws away finished speculative checks in noisy environments:**
   - `HeyLifeRun.observeSpeculativeFrames` discards a completed speculative verdict whenever a single 100 ms ambient frame reaches `0.1`, even though `SpokenAskState.speechLevel = 0.42`, forcing a second full upload + verify round-trip in cafes/airports.

## Approach (ponytail ultra + unhobble, reshaped after plan review round 1)

Preserve every deterministic boundary: `ownerTurnOf` thresholds, `everything` mode, continuations, bystander rejection, no-cut-mid-sentence, no-unverified-auto-send, and no-false-start screening on auto-sends.

### 1. Voice server (`apps/voice-server/src/naming/hey-life/hey-life-verified.ts`) — M1

- Add `const WAKE_MAX_EMBED_SECONDS = 5` (keeping `MAX_EMBED_SECONDS = 30` untouched for `everything` mode, continuations, `press-check.ts`, and `excerpts.ts`).
- In `heyLifeCandidatesOf` strictly when `check === "wake" && !continuation`, cap each candidate's sample range to at most `WAKE_MAX_EMBED_SECONDS` (`5 s`):
  - Keep `anchor = start` whenever `wakeWordStart < start + WAKE_MAX_EMBED_SECONDS - 1` (the common case — zero dependency on `end` or Parakeet word-boundary jitter, maximizing `embed_once` cache hits!). Only shift to `anchor = Math.max(start, Math.min(wakeWordStart, end - WAKE_MAX_EMBED_SECONDS))` when a long preamble actually pushes `"Hey Life"` past `start + 4 s`.
  - Cap at `[anchor, Math.min(end, anchor + WAKE_MAX_EMBED_SECONDS)]`.
  - For other candidate turns (same speaker's later turns or `bestOtherBySpeaker`), cap `[start, Math.min(end, start + WAKE_MAX_EMBED_SECONDS)]`.
- In `prepareVerifiedHeyLife`:
  - Set `EARLY_S = 6` (so on the first trigger at `seconds >= 6`, a `5 s` capped range starting near `0 s` already satisfies `range[1] <= seconds - 1` and embeds on the first pass instead of locking out 6–10 s asks).
  - Only advance `earlyHeard.set(from, seconds)` once `turns > 0` (so an early pass that embedded 0 turns never locks out subsequent previews).

### 2. Life server (`apps/server`) — M2

- **`readHeyLifeRequestEnd` line-safe short-TTL cache & in-flight coalescing (`apps/server/src/host/status/hey-life-request-end.ts`):**
  - Maintain two bounded in-memory caches (`TTL = 15 s`, max `32` entries each, definite `intent !== undefined` results only — never caching `{ last: null }` errors/timeouts):
    1. **Exact line-preserving cache + in-flight map:** keyed by `trimmed.map(normalizeLine).join("\n")` (lowercased, collapsed whitespace, trimmed). Used by all callers (1-line and multi-line) so `last` (1-based line index) is always exact and never out of bounds.
    2. **Single-line intent cache (consulted ONLY when `trimmed.length === 1`):** keyed by punctuation-stripped normalized joined text (`trimmed.join(" ").toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/g, " ").trim()`). Populated by any definite result where `intent !== "request"` or `last === trimmed.length` (the whole utterance was the request), returning `{ intent, last: intent === "request" ? 1 : null }`. Never consulted by `trimmed.length > 1` callers, preventing any mid-sentence cutoff or index mismatch.
  - Export `clearHeyLifeRequestEndCache()` for deterministic tests.
- **Skip `readHeyLifeRequestEnd` on explicit manual `Send` taps and already-closed asks (`main-session-wire.ts`, `agent-tools.ts` [Strict], `main-session.ts` [Strict], `connector-tool-signatures.ts`, `mcp-compat-gate.test.ts`):**
  - Add optional `byTap: z.literal(true).optional()` to `ask_life` wire schema (allowed only with `wakeStart !== undefined && words !== undefined` and `call.isHisPhone === true`, matching `closed` and `isPartlyUnconfirmed`), and add `ask_life.byTap` to `connector-tool-signatures.ts` and `mcp-compat-gate.test.ts`.
  - Keep `byTap` completely separate from `ask.tap` (which requires `isQuestionAskKey` and changes redraft semantics).
  - In `main-session.ts`, set `shouldScreenLiveWake` to require `ask.byTap !== true && ask.closed !== true` (when `ask.closed === true`, the phone's `HeyLifeRequestEnd` already received 2 consecutive `"request"` confirmations). Unclosed automatic sends remain 100% screened (and hit the 15 s cache when warmed).
- **Zero-wait settled wake batch hearing (`apps/server/src/host/watcher/spoken-ask/wake/hear-wake-words.ts`):**
  - In `speechIn`, when `isSettledAfter(store, { conversation, jobId: last.jobId })` is true AND `wakeRangeOf(store, last.jobId) !== null`, return `"accelerated"` (`0 ms` wait in `hearing-queue.ts`) instead of `"complete"` (`5,000 ms` wait). Unmarked settled conversations keep `"complete"` (`5,000 ms`).
  - In `hear()`, compute the 60 s continuation hold flag (`accelerated`) strictly for unsettled accelerated cuts: `!isSettledAfter(store, { conversation, jobId: last.jobId }) && isAcceleratedCut(store, last.jobId)` (when `last` exists), so an already-settled wake-marked bare/trailing greeting settles immediately instead of being held for 60 s.

### 3. iPhone, Mac app, and Android (`apps/ios`, `apps/android`) — M3

- **Trailing-silence `packet_gap` trim (`apps/ios/Kit` — no 1.2 s dead retry):**
  - Add optional `speechEnd: Date? = nil` parameter to `HeyLifeLiveWords.verifiedWords` / `speculativeVerifiedWords` / `verifySnapshot` (and `HeyLifeRun.VerifiedWords` closure, forwarding `speechEnd: end` from `HeyLifeRun`).
  - Inside `verifySnapshot`, when `speechEnd` is provided:
    - Split `packets` at `speechEndMs` into `speechPackets` (`endMs <= speechEndMs`) and `trailingPackets` (`endMs > speechEndMs`).
    - Run `SpokenAskLiveAudio.gapFailureReason` (with cumulative `lostMs`) strictly on `speechPackets` — preserving the strict `200 ms` guard across all spoken words, never silently bridging missing speech.
    - Walk `trailingPackets` starting from `prev = speechPackets.last` and carrying `lostMs` from `speechPackets`: append each trailing packet only while `lostMillis(between: prev, and: next)` is non-nil (no pendant restart) and `gap <= DeviceKind.packetMillis || lostMs + gap <= maxLostMillis`; stop and trim the remaining trailing silence at the first boundary or trailing gap instead of failing the fast check.
  - Drop the 1.2 s retry from round 1 (`ponytail` ultra: flash catch-up pages don't arrive via live `observe` while `.transcribing`).
- **Noise-aware speculative invalidation (`apps/ios/Kit/Sources/HeyLife/HeyLifeRun.swift`):**
  - Track `ambientFloor` strictly from quiet frames (`< SpokenAskState.speechLevel`) seen **before `spec.through`** (during `[lastLoud, through]` in `heardLive`, captured into `SpeculativeCheck.ambientFloor` at creation time), and **never** update `ambientFloor` from the post-`through` frame being evaluated.
  - If `spec.ambientFloor == nil` (no quiet frames seen before `through`), fall back strictly to `Self.speculativeSilenceCeiling` (`0.1`).
  - Otherwise use `max(Self.speculativeSilenceCeiling, min(floor * 1.8, SpokenAskState.speechLevel * 0.65))` (quiet room `floor = 0.02` keeps exact `0.1`; noisy airport `floor = 0.14` raises to `0.252`, still safely below `speechLevel = 0.42`).
- **Parallel `requestEnd` cache warming + `byTap: true` on manual `Send` (iOS, Mac, Android):**
  - **iOS/Mac (`HeyLifeRun.swift`, `LifeThread.swift`, `apps/ios/LifeWire/Sources/LifeWire/Thread/MainSessionWire.swift`, `LifeApp.swift`):**
    - In `HeyLifeRun.cut`: when `!isContinuation`, `!isHeld`, `request == nil`, `shown.words` is non-empty, AND the preview already covers `speechEnd` (`previewEnd >= end`), fire a single read-only background `needs.requestEnd([words])` task in parallel with `verifyingTask` so the server's 15 s cache is already warm when `ask_life` arrives (never delaying `cut()`, cancelled on `cancelCheck()`).
    - Add optional `byTap: Bool?` to `ThreadEntry` (`LifeThread.swift`, backwards-compatible Codable decode) and `MainSessionRequest.ask(...)` (`MainSessionWire.swift`), set ONLY in `LifeThread.sendHeyLifeWords()` (explicit manual `Send` tap).
  - **Android (`HeyLifeLive.kt`, `HeyLifeSession.kt`, `HeyLifeAskTransport.kt`, `AskRequest`):**
    - In `HeyLifeLiveCoordinator.cutAndVerify`: when `!isContinuation`, `!closed`, preview words are non-empty, AND `previewToMs != null && throughMs != null && previewToMs >= throughMs`, fire a single read-only background `fetchRequestEnd(listOf(words))` in parallel with `fetchVerified`.
    - Add `byTap: Boolean = false` on `HeyLifeVerifiedSend` and optional `byTap: Boolean? = null` on `AskRequest`, set ONLY in `HeyLifeLiveCoordinator.sendPreview()` (explicit manual `Send` tap).
    - Zero visible UI layout/pixel changes (pure transport/latency optimization; existing surfaces unchanged).

## Affected callers & invariants

- `apps/voice-server`: `hey-life-verified.ts` (+ `hey-life-verified.test.ts`).
- `apps/server`: `hey-life-request-end.ts`, `main-session-wire.ts`, `agent-tools.ts` (Strict), `main-session.ts` (Strict), `connector-tool-signatures.ts`, `mcp-compat-gate.test.ts`, `hear-wake-words.ts` (+ unit tests).
- `apps/ios`: `HeyLifeLiveWords.swift`, `SpokenAskLiveAudio.swift`, `HeyLifeRun.swift`, `LifeThread.swift`, `MainSessionWire.swift`, `LifeApp.swift` (+ Kit tests).
- `apps/android`: `HeyLifeLive.kt`, `HeyLifeSession.kt`, `HeyLifeAskTransport.kt`, `AskRequest` (+ unit tests).
- **Invariants preserved:** zero weakened speaker thresholds, zero unverified auto-sends, zero mid-sentence cutoffs, zero missing-word bridging across speech gaps, backwards-compatible wire/Codable schema (`byTap` optional), zero personal data in repo/tests.

## Verification & historical end-to-end proof

- **Unit/regression tests (synthetic, committed):**
  - Voice server: 5 s wake embed cap (default `start` anchor + long-preamble shift), `EARLY_S = 6` pre-embed + 0-turn non-lockout + cache-hit range match, `everything` / continuation / stranger rejection untouched.
  - Server: `readHeyLifeRequestEnd` exact-line cache, 1-line punctuation-insensitive intent cache without poisoning multi-line calls, in-flight coalescing, non-caching of errors/timeouts; `byTap: true` and `closed: true` skipping `readHeyLifeRequestEnd` (while unclosed auto-send still screens and `byTap` rejected without `isHisPhone` / `wakeStart` / `words`); `speechIn` returning `"accelerated"` for settled wake jobs without triggering 60 s bare-greeting holds, and `"complete"` for unmarked settled jobs.
  - iOS & Android: trailing-silence `packet_gap` trim (including boundary gap/restart check against `speechPackets.last` + carried `lostMs`) vs in-speech `packet_gap` rejection; noise-aware speculative adoption using pre-`through` `ambientFloor` vs quiet-room soft-word re-verify; gated parallel `requestEnd` warm + `byTap` propagation.
- **Historical end-to-end replay (local, isolated read-only snapshot, never committed):**
  - Replay real historical owner wake audio + non-owner clips + `readHeyLifeRequestEnd` + batch `speechIn` BEFORE vs AFTER our changes, including real early-prepare -> final-verify `embed_once` cache-hit check, reporting exact p50/p90/max latencies, owner pass rate, and 0% stranger false-accept rate. Clean up `/tmp/life-replay-bench` right after.

## Milestones

- [x] Independent plan review passes · M0
- [x] Voice server 5 s wake embed cap + 6 s early pre-embed + tests · M1
- [x] Server `readHeyLifeRequestEnd` line-safe cache/coalesce + `byTap`/`closed` skip + settled-wake `speechIn` + tests · M2
- [x] iOS/Mac/Android trailing-silence `packet_gap` trim, pre-`through` noise-aware speculation, gated parallel `requestEnd` warm, and `byTap` + tests · M3
- [ ] Real historical wake-word end-to-end before/after proof, independent strict PR review, hosted static + Android + Apple CI, and merge to main · M4

## Historical replay results (local isolated read-only snapshot, genericized)

- **Cold `hearVerifiedHeyLife` (baseline owner wake clips <= 30 s, n=12, 11 verified):** `p50` `1,249 ms -> 654 ms` (-48%), `p90` `2,674 ms -> 1,165 ms` (-56%), `max` `3,952 ms -> 1,201 ms` (-70%).
- **Warm streaming `prepareVerifiedHeyLife` (6.5 s prefix) -> `hearVerifiedHeyLife` (full clip, disjoint owner wake jobs, n=12, 5 true wakes):** `p50 = 517 ms`, `min = 73 ms` (real `embed_once` cache hit: `embedMs = 9 ms`, `hearingMs = 63 ms`), `max = 1,113 ms`.
- **Stranger safety (non-owner-only clips 5.5–30 s, n=10):** `0/10` false accepts through production `hearVerifiedHeyLife` (and `0/10` raw 5 s MECT-B2 sweep).
- **Batch fallback `speechIn` (settled wake jobs, n=12):** `12/12` return `"accelerated"` (`0 ms` queue wait instead of `5,000 ms` `"complete"` wait) at live arrival.
