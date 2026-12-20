# Composer Prompt Suggestions [REVIEWING]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/t3-composer-suggestions
Thread: e9cb3a81-9093-408f-b5c8-77f43f0d3c53
PRs: pending

## Objective

Mirror T3 Code's predictive prompt suggestions in Life's iOS Ask Life composer (`AskField` / `AskComposer`), reusing the embedded T3 server's native prompt-suggestion pipeline scoped strictly to main-session threads, and matching T3 mobile's placeholder, `"Space to use"` pill, and leading-space accept behavior.

## Observable success

1. Only main-session threads (`life-main-` prefix) enable T3's `promptSuggestions`; worker turns and `reads` turns never trigger post-turn prompt-suggestion sampling.
2. After a completed non-continuation Ask Life turn, Life captures the provider's prompt suggestion within a 5 s bounded window (without delaying the answer, weakening tool-credential revocation, or leaving an unfollowed run alive) and serves it on `read_life_conversation`, including for steered turns (`replyEntry ?? entry`).
3. In Life's iOS app on the main Life thread, when the composer is empty and idle (no draft edit, overlay prompt, naming, or dictation), the placeholder shows the predicted prompt followed by an inline outlined `"Space to use"` capsule pill — single-line truncated when unfocused (no post-answer height jump) and wrapping up to 4 lines when stacked/focused.
4. Typing a single space `" "` into the empty composer fills the field with the suggestion and places the caret at the end (gated on `!isDictationShown`). Typing any other character hides the suggestion; clearing back to empty restores it until a newer turn starts or the entry changes.

## Architecture & Decisions (incorporating Fable's review)

### 1. Scoped embedded T3 prompt suggestions (`scripts/packaging/embedded-t3-patches/0010-prompt-suggestions-allowlist.patch` + `t3-server.ts`)
- **Per-thread allowlist in T3 (Fable blocker #1):** Follow `hostedWebSearchOffThreads` in patch `0006`: add a host-held setting `promptSuggestionsOnThreads: string[]` (thread-id prefixes, default `undefined` = normal upstream behavior). When `promptSuggestionsOnThreads` is set, `ProviderSessionManager` enables `promptSuggestions` ONLY for threads whose `threadId` starts with a listed prefix (e.g. `MAIN_THREAD = "life-main-"`). Worker threads and `READS_THREAD` threads get `promptSuggestions = false` inside T3 itself, so neither Codex (`thread/sample`) nor Claude (`promptSuggestions: true`) nor ACP/Pi ever fires a post-turn model call on them.
- In `t3-server.ts`: set `promptSuggestionsEnabled: true` and `promptSuggestionsOnThreads: [MAIN_THREAD]` in `T3_SETTINGS_LIFE_HOLDS` (updating the comment and `t3-server.test.ts`). Note: prompt-suggestion token usage is provider-side (T3 does not emit usage on `prompt_suggestion.updated`) and is not added to Life's per-turn usage record.
- In `t3-runtime.ts`: main-session threads (`agent.isMainSession === true`) use the `MAIN_THREAD` (`"life-main-"`) prefix on launch, just like `READS_THREAD`.

### 2. Bounded post-turn suggestion capture (`t3-wire.ts`, `t3-client.ts`, `t3-runtime.ts`, `contract.ts`)
- Add `subscribePromptSuggestion: "orchestration.subscribePromptSuggestion"` to `T3_METHODS` and `T3PromptSuggestion` (`z.object({ runId: z.string(), text: z.string() }).nullable()`) to `t3-wire.ts`.
- Add `watchPromptSuggestion(threadId, hear) -> () => void` on `T3Client` (reuses the WebSocket RPC request/chunk/interrupt machinery; interrupts cleanly on unsubscribe; on socket close/error, notifies via callback so the wait gives up and detaches immediately).
- Add optional `onPromptSuggestion?: (text: string) => void` on `Runtime.talk` (deleted `Promise` alternative per Fable).
- **Safe post-turn wait (Fable blocker #2):**
  - When `finish(end)` runs:
    1. `disarmT3Tools(threadId)` runs synchronously as today.
    2. `ended.resolve(...)` runs immediately (zero added latency to Ask Life answers).
    3. Only when `agent.isMainSession && end.ok && followers.length === 1 && lastRunId !== undefined` (skipping continuation runs where Claude emits no suggestion and non-main-session turns):
       - Keep `follow` (or watch `run.updated`) and abort + detach IMMEDIATELY if any new run appears on `threadId` during the wait.
       - Subscribe to `watchPromptSuggestion(threadId, ...)` and wait for a non-empty suggestion whose `runId === lastRunId` (ignoring replayed stale suggestions from earlier runs).
       - Bounded by `PROMPT_SUGGESTION_WAIT_MS = 5_000` (5 seconds) and a per-thread `AbortController` aborted immediately on a new turn, `stop(ref)`, socket loss, or client close.
       - `unload(r.client, threadId)` always runs in `finally` right after.
    4. All other turns (`!agent.isMainSession`, failed/stopped turns, continuation turns) call `unload(r.client, threadId)` immediately as today.

### 3. Ephemeral cross-process handoff (`core/paths.ts`, `main-session.ts`, `thread-deletions.ts`, `agent-service-reads/`, `host/owner-requests/life-thread.ts`)
- Add `AGENT_SERVICE_PROMPT_SUGGESTION = agentServicePath("prompt-suggestion.json")` in `apps/server/src/core/paths.ts` (no DB migration/table; respects one-way `host/` -> `agent-service-reads/` dependency).
- **Steered turns (Fable blocker #3):** Key the suggestion on the **reply entry** (`replyEntry ?? entry`) — the entry holding the settled answer.
- `main-session.ts`:
  - Clears `AGENT_SERVICE_PROMPT_SUGGESTION` when a new main-session ask begins.
  - When `onPromptSuggestion(text)` fires for completed `replyEntry`, writes `{ entry: replyEntry, text }` atomically via `writePrivate` only if `replyEntry` is still the latest undeleted answered reply entry.
- Deletion path (`apps/server/src/memory/corrections/delete-from-memory.ts` / `thread-deletions.ts`): unlinks `AGENT_SERVICE_PROMPT_SUGGESTION` whenever a thread entry is deleted (so deleted-entry text doesn't linger on disk).
- `apps/server/src/agent-service-reads/prompt-suggestion-read.ts`: reads and validates `{ entry: number, text: string }` from `AGENT_SERVICE_PROMPT_SUGGESTION` (returns `null` if missing/corrupt/empty).
- `apps/server/src/host/owner-requests/life-thread.ts` (`readLifeConversation`):
  - On the first page (`!o.before && !o.pushId`), includes `promptSuggestion: { entry, text }` ONLY when `entry` equals the latest undeleted answered entry's effective reply entry (`e.replyEntry ?? e.id`) and no entry is currently running/unanswered after it.
  - Includes `promptSuggestion` in `answerVersionOf(JSON.stringify({ items, opening, deleted, promptSuggestion }))` so `ifNot` detects arrival.

### 4. iOS Wire, State, Delivery & Composer UI (`apps/ios/LifeWire`, `apps/ios/Kit`, `apps/ios/Life`)
- **Wire (`LifeWire/Cards/RequestThreadItem.swift`):** Add `ThreadRead.PromptSuggestion` (`entry: Int`, `text: String`) and `public let promptSuggestion: PromptSuggestion?`.
- **State (`LifeThreadState/Thread/LifeThread.swift`):**
  - Store `public private(set) var promptSuggestion: ThreadRead.PromptSuggestion?` (reset in `startOver()`, cleared when a new local ask is sent, updated on first-page `ThreadRead` apply). Note: the read cache persists `ThreadRead` including `promptSuggestion` across cold launches, mirroring T3.
  - `public var offeredPromptSuggestion: String?`: returns `promptSuggestion?.text` only when `!isWorking`, `pending.isEmpty`, and `promptSuggestion.entry` matches the latest answered entry's reply entry (`entry.replyEntry ?? entry.entry`).
- **Aligned post-answer refresh (`RootView.swift`):**
  - After `answerLanded()`'s immediate `life.refreshItems()`, if `thread.offeredPromptSuggestion == nil`, run up to two `ifNot` re-checks at **2 s** and **6 s** (matching the 5 s server bound) in a cancellable task — cancelled as soon as a suggestion arrives, `thread.isWorking` becomes true, the user starts typing, or a new answer lands.
- **Composer pure logic (`LifeThreadState/Thread/Composer.swift`):**
  - `Composer.offeredPromptSuggestion(suggestion: String?, text: String, canOffer: Bool) -> String?`
  - `Composer.acceptingPromptSuggestion(old: String, new: String, offered: String?, isDictating: Bool) -> String?` (returns `offered` only when `!isDictating && old.isEmpty && new == " "` and `offered != nil`).
- **Composer UI (`AskField.swift`, `AskComposer.swift`, `RootView.swift`):**
  - `RootView` passes `promptSuggestion: thread.offeredPromptSuggestion` to `AskField` (only when `owner == .thread`, `draftEdit == nil`, `contextPrompt == nil`, `!isWorking`).
  - `AskComposer` renders the suggestion + inline `"Space to use"` outlined capsule pill inside the existing `ZStack(alignment: .topLeading)` with `.allowsHitTesting(false)` and `.accessibilityHidden(true)`, while `TextField` gets `prompt: Text("")` and `.accessibilityLabel("\(offeredSuggestion), Space to use")`.
  - **No unfocused height jump:** `lineLimit(isStacked ? 4 : 1)` with `.truncationMode(.tail)` so the unfocused single-line pill never jumps vertically seconds after an answer lands, and expands up to 4 lines when focused/stacked.
  - **Space-to-accept & caret:** In `onChange(of: text)`, handle `acceptingPromptSuggestion` cleanly (avoiding collision with the existing `old.isEmpty, new.count > 1` handler) and place `run.selection` at `accepted.endIndex`. Cut `.onKeyPress(.tab)` (per Fable).
- **Docs:** Add glossary entry in `docs/glossary.md` and product note in `docs/product.md`.

## Verification

- Embedded T3 patch test (`embedded-t3-pin.test.ts` + patch applies cleanly to pinned T3).
- Server unit & integration tests:
  - `t3-server.test.ts` (asserts `promptSuggestionsEnabled: true` and `promptSuggestionsOnThreads: [MAIN_THREAD]`).
  - `t3-runtime` tests: main-session suggestion capture (with stale prior suggestion replayed first) + detach; 5 s timeout detach; abort on new turn / `stop()` / socket drop / new unexpected run; continuation skip; non-main-session immediate detach without subscribing; `disarmT3Tools` before wait.
  - Real main-session integration test showing `prompt-suggestion.json` written on turn completion, steered-turn `replyEntry` keying, deletion unlink, and `read_life_conversation` returning/gating it.
- Swift / Kit tests (`swift test --package-path apps/ios/Kit --scratch-path .build/kit`):
  - `ComposerAndAskScreenTests.swift` + `LifeThread` tests (including steered `replyEntry`, clearing on new ask / `startOver()`).
- Gates: `scripts/gates/imports.test.ts`, `scripts/gates/brand.test.ts`, `scripts/gates/wire-fixtures.test.ts`, `scripts/gates/design-system.test.ts`.
- iOS builds & simulator proof:
  - Debug + Release simulator `xcodebuild`.
  - `bun run e2e:phone ComposerMotionTests` (or composer E2E flow).
  - Light + dark simulator captures on iPhone 18 and Duo with a visible suggestion + space-accept verification.

## Milestones

- [x] Plan review via Fable · P01
- [x] Server T3 suggestion capture and handoff · S01
- [x] iOS wire, thread state, and composer UI · I01
- [x] Tests, gates, and iOS build verification · V01
- [ ] Independent PR review and landing · R01
