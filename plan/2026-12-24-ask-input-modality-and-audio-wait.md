# Ask Life Input Modality & Live Audio Transcription Wait [IMPLEMENTING]

Created: 2026-12-24
Updated: 2026-12-24
Branch: t3/ask-input-source-and-voice-wait
PRs:

## Goal

Two gaps from the 24 Dec morning Ask Life traces (moments 11:02 and 11:15), fixed systemically with zero monkey patches:

1. **Input modality (11:02):** Life already tells Ask Life when words came from Siri, the pendant, or a live "Hey Life" wake,
   but asks from the iPhone Ask Life composer all read `"His words, through Ask Life"` — whether typed or dictated. When
   dictation mishears a short name (e.g. a short contact name → a common English word), Ask Life treats the words as deliberately typed.
2. **Waiting for live audio transcription (11:15):** When a live recording is still transcribing (e.g. the end of a phone
   call right before the owner asks Life to act on it), `fetch` only marks `pending` when `turns.length === 0` (missing
   in-progress recordings that already have earlier turns) and offers no way to wait. Ask Life either answers missing the
   ending or runs `bash: sleep` in a loop, which shows `"Running a command"` on the owner's phone.

## Changes (Rev 2 — Astra plan review folded in)

### Part 1 — Input modality (`input: "typed" | "dictated"` on `MainSessionAsk` + `wordsLineOf`)
1. **Wire (`apps/server/src/wire/main-session-wire.ts`, `apps/ios/LifeWire/Sources/LifeWire/Thread/MainSessionWire.swift`):**
   - Add optional `input: z.enum(["typed", "dictated"]).optional()` on `MainSessionAskFields` (allowed only with `words`,
     mutually exclusive with `siri`, `tap`, `wakeStart`). Never infer `"typed"` when omitted (older clients, CLI, `tapKey()`).
   - Mirror `public enum Input: String, Codable, Sendable, Equatable { case typed, dictated }` and `public var input: Input?`
     on `MainSessionRequest` and `MainSessionRequest.ask(...)`.
2. **iOS composer & thread state (`DictationField.swift`, `AskComposer.swift`, `AskField.swift`, `RootView.swift`, `LifeThread.swift`):**
   - Track `hasDictatedText` directly on `DictationRun` at insertion in `land(...)` BEFORE synchronous auto-send runs, clearing
     when text empties or after send. Pass `input` provenance alongside completed text through `AskComposer` → `AskField` →
     `RootView` → `LifeThread.answerQuestion` / `tell` / `ask` → persisted `ThreadEntry` (surviving offline retries) →
     `MainSessionRequest.ask(...)`.
3. **Prompt (`apps/server/src/agent-service/main-session/main-session-prompt.ts`):**
   - In `wordsLineOf(ask)`:
     - `ask.input === "dictated"`: `His words, dictated in Ask Life... (speech-to-text: names or short words may be misheard): "..."`
     - `ask.input === "typed"`: `His words, typed in Ask Life...: "..."`
     - `ask.tap === true`: `His tap in Ask Life...: "..."`
     - otherwise (untagged / older client): `His words, through Ask Life...: "..."`
   - No hardcoded name replacements or per-contact hacks: the model sees the real modality and uses judgment.

### Part 2 — Live audio transcription wait (`fetch({ waitSeconds })` + progress label)
1. **Fix `pending` detection & visibility re-check (`apps/server/src/memory/lookups/words.ts`):**
   - In `voicePage`, remove `turns.length === 0` so `pending` is true whenever `meta !== null && meta.isLive && (meta.state === "uploaded" || meta.state === "transcribing")`.
   - Distinguish transient catch-up failure (`unavailable: true`, keeping `pending: true` during wait) from finished (`pending: false`).
   - When `pending` is true and `turns.length > 0`, append a note that newer speech is still transcribing and `fetch` accepts `waitSeconds` to wait for it (always keeping the pending note visible until `meta.state` actually finishes, even after a batch of new turns lands).
2. **Bounded, abortable wait on `fetch` (`apps/server/src/host/http/tools/memory-read-tools.ts`, `apps/server/src/memory/lookups/words.ts`):**
   - Add optional `waitSeconds: z.number().int().min(1).max(120).optional()` to `FetchArgs` (and update `fetch` tool description).
   - Thread `caller.left` (`AbortSignal` from `mcp-tool.ts`) into `openFetched` → `readConversation`.
   - When `waitSeconds` is passed on a voice recording whose initial read is `pending`, loop against an absolute wall-clock
     deadline (`Date.now() + waitSeconds * 1000`) with an abortable 2 s delay:
     - Re-check `isSourceHidden("voice")`, `listening()`, and `deletionsNow()` on EVERY iteration and before returning (mid-wait
       revocation exits immediately without returning words).
     - Exit early when `signal?.aborted`, when `!pending && !unavailable` (transcription finished), or when new turns arrive
       beyond `initialTotal` (still preserving the pending note if `pending` remains true so the caller can fetch subsequent batches
       with `fromTurn`).
3. **Clear progress status (`apps/server/src/agent-service/main-session/main-session-lines.ts`, `main-session-prompt.ts`):**
   - In `activityOf("fetch", args)`, when `typeof args.waitSeconds === "number"`, return `["Waiting", "for the audio to finish transcribing"]`.
   - In `liveWakeLineOf`, when `pending` is true, note `; pass waitSeconds on fetch to wait`.
   - On non-wake Ask Life asks (`wordsLineOf`), if a live visible recording ended within the last 5 minutes and is currently
     `uploaded` or `transcribing`, include the same compact ref + `transcript pending; fetch with waitSeconds to wait` note
     (respecting `isSourceHidden("voice")`, `listening()`, and `deletionsNow()`).

## Plan review

Independent review by Astra (24 Dec 2026): RESHAPE with 4 blockers — all folded in above:
1. Capture dictation provenance at insertion on `DictationRun` before synchronous auto-send, preserve across `answerQuestion`/retries, and use `input: "typed" | "dictated"` so untagged callers never falsely claim "typed".
2. Re-check `isSourceHidden("voice")`, `listening()`, and `deletionsNow()` on every wait iteration and before return.
3. Keep transient catch-up failure (`unavailable`) distinct from finished (`pending: false`), use absolute deadline + abortable delay, and test cancellation through the actual MCP caller.
4. Preserve pending note when returning early on a new turn batch and test multi-page recordings with `fromTurn` at the previous end across batches.

## Milestones
- [x] Plan reviewed · D01
- [ ] Server + iOS changes built with tests · D02
- [ ] Verified on tests + snapshot check · D03
- [ ] Reviewed and landed · D04
