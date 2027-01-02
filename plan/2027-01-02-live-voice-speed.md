# Speed up live voice answers without regressions [REVIEWING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/live-voice-speed
Thread: mcp:ede10c2f-8a94-4a68-aa29-3cdd1b6bab2c
PRs: pending

## Goal

Cut live voice answer latency from the measured ~25 s median (and multi-minute synchronous tail) without regressing answer quality, warm-session continuity, prompt caching, or Life invariants.

## Evidence (measured on 1.11.5 before #7065 / #7097)

- Across 75 live asks: median 18.3 s (25 s on recent calls), p75 33.2 s, max 171.9 s. Zero-tool asks finish in 3.3–3.9 s.
- Across 9 provider-traced asks (345 s total): thinking 28.5% + tool-call generation 21.0% (~50% LLM reasoning on `claude-opus-5-6` at `effort: medium` with 150k–290k context), tool execution 43.4% (2–5 serial `Bash` rounds, `ToolSearch`, and one 24-round 171.9 s synchronous desktop/unlock task), final answer writing 5.0%, dispatch 1.9%.
- Already landed on `origin/main` (not yet installed on 1.11.5): `#7065` and `#7097` added `isLoadedAtStart: ["main"]` (`anthropic/alwaysLoad: true`) to `search`, `fetch`, `read_people_and_organizations`, `read_chat_history`, `search_chat_messages`, `read_matter`, `submit_request_for_owner`, `change_registered_agent`, `read_registered_agents`, `forward_owner_ask_to_agent`, `answer_follow_up`, `change_reminder`, `read_assignment`.

## Milestones

- [x] Plan review · Neon independent plan review passes (`Plan: passes`).
- [x] Live reasoning effort · Step down concrete reasoning above `"low"` to `"low"` in-place for `ask.input === "live"` turns on `main`, keeping `"default"`/unset/lower values, non-reasoning options, provider/model choice, and warm sessions intact.
- [x] Eager schedule tools · Add `isLoadedAtStart: ["main"]` to `read_day` and `read_calendar` to eliminate `ToolSearch` round-trips on schedule/day voice asks.
- [x] Live voice factual framing · Update `wordsLineOf` for `ask.input === "live"` in `main-session-prompt.ts` to state the factual channel state (`waiting in silence`) without writing behavioral directives in code.
- [ ] Verification & delivery · Focused unit tests, `prompt-source-contracts.test.ts`, PR review, green hosted Static checks (Linux), and merge to `origin/main`.

## Proposed Approach

1. **Per-turn `"low"` reasoning for `ask.input === "live"` (in-place replacement, concrete values only)**
   - Add a pure helper `withCappedReasoningOf` in `apps/server/src/agent-service-reads/agent-choices.ts` (alongside `withReasoningOf`):
     - Looks up the model's `role: "reasoning"` option descriptor in T3's catalog (`choices`) and requires `"low"` to be offered in `reasoning.values`.
     - Finds the existing entry in `s.options` matching `reasoning.id`.
     - **Only steps down** when that entry already carries a **concrete** value strictly above `"low"` in `reasoning.values` (and not `"default"`, unset/absent, `"none"`, `"minimal"`, `"off"`, or `"low"`). Normal `main` turns already carry concrete `"medium"` from `runSelectionOf`'s `withReasoningOf`, so they step `"medium" -> "low"` and cleanly restore `"medium"` on the next non-live turn — preventing Claude warm-session restarts (`canApplyClaudeSelectionLive` requires `next.effort !== undefined || live.effort === undefined`) and preventing Pi from sticking at `"low"` when non-live omits `thinking`.
     - **Replaces** the matching option entry in-place (`s.options.map(...)`), never appending a duplicate (since `assertSelectionOptions` does not reject duplicate IDs), and preserves all non-reasoning options (`contextWindow`, `fastMode`, `ultracode`, `serviceTier`, etc.).
     - Never switches provider or model.
   - Pass `isLiveVoice: ask.input === "live"` from `apps/server/src/agent-service/main-session/main-session-run.ts` into `sessionAgentFor` (`apps/server/src/agent-service/assignments/session-agent.ts`), applying `withCappedReasoningOf(selection, "low")` **only** when `a.role === "main" && start.isLiveVoice === true`.
   - Non-live asks (typed, dictated, spoken wake/press, workers, reminders) are completely unchanged. Workers spawned from a live ask run at their full default reasoning effort.
   - If T3's backup account kicks in via `selectionForTurn`, the backup runs at its own configured effort (acceptable to skip per `ponytail ultra`).

2. **Always-load `read_day` and `read_calendar` for `main`**
   - Add `isLoadedAtStart: ["main"]` to `read_day` (`apps/server/src/host/http/tools/memory-read-tools.ts`) and `read_calendar` (`apps/server/src/host/http/tools/appointment-tools.ts`).
   - Completes the hot voice-read set started by `#7065`/`#7097`; small schema overhead is cached on the warm main session and removes a ~9 s `ToolSearch` round-trip on day/schedule asks.

3. **Factual live-voice channel framing in `wordsLineOf` (no instructions in code)**
   - Keep `wordsLineOf` (`apps/server/src/agent-service/main-session/main-session-prompt.ts`) strictly to factual channel state, preserving `"write it to be heard"` (`live-voice-input.test.ts`):
     `(speech-to-text: names or short words may be misheard; a voice is waiting in silence to tell your answer aloud, so write it to be heard)`
   - Respects `.claude/rules/models-and-prompts.md` (no behavioral directives or trace-specific rules in code). If post-release telemetry shows live voice still blocks on long work after `#7065`, `#7097`, and `"low"` effort, request owner approval for a separate versioned bump to `prompts/host-access.v5.md`.

## Non-goals (skipped per ponytail ultra)

- Streaming TTS during final text generation (5–12% of wait; high complexity).
- Switching model/provider behind the owner's back (violates Life's provider-choice invariant).
- Bumping versioned `prompts/*.vN.md` files without explicit owner approval (deferred unless post-release telemetry still shows synchronous long-work stalls).

## Checks & Regression Guards

- Unit tests in `agent-choices` / `session-agent` / `t3-catalog`:
  - Concrete values strictly above `"low"` (`medium`, `high`, `xhigh`, `max`, `ultracode`) step down to `"low"` in-place (exact single option entry, no duplicate IDs) on Claude (`effort`) and Codex (`reasoningEffort`).
  - `"default"`, unset/absent reasoning option, `"none"`, `"minimal"`, `"off"`, `"low"`, and models without `"low"` are left unchanged.
  - Non-reasoning options (`contextWindow`, `fastMode`, `serviceTier`, etc.) are preserved intact.
  - `sessionAgentFor` applies step-down only when `role === "main" && isLiveVoice === true`; non-live main turns and worker turns are untouched.
- Unit tests for `isLoadedAtStart: ["main"]`:
  - Update the `"main"` `alwaysLoad` assertion in `apps/server/src/agent-service/registered-agent-tools/agent-tool-server-roles.test.ts` for `read_day`.
  - Add a test with `settings().appointmentsCalendar` set verifying `read_calendar` has `anthropic/alwaysLoad: true` for `"main"` and not for unrelated roles.
- `apps/server/src/agent-service/main-session/live-voice-input.test.ts`, `main-session-prompt.test.ts`, and `scripts/gates/prompt-source-contracts.test.ts`.
- Hosted `Static checks (Linux)` green on the exact PR head.
- **Post-merge live verification (tracked in thread, not a merge blocker):** once a release with `#7065`, `#7097`, and this PR is installed on the Mac, verify:
  1. Claude `tokens_cached` / cache-hit rate across `medium -> low -> medium` transitions on a real warm main session (confirming `applyFlagSettings({ effortLevel })` does not bust the prompt cache).
  2. Live median/p75/max latency and rounds-per-ask on real calls.

## Decisions after independent review

- Folded both blockers from Neon plan review round 1:
  1. Replaced behavioral directives in `wordsLineOf` with factual channel state only (`waiting in silence`), preserving `"write it to be heard"` and keeping prompt changes out of code.
  2. Tightened reasoning step-down to concrete values strictly above `"low"` only (never touching `"default"`/unset/lower values), replacing the option entry in-place rather than appending, and added post-merge cache-hit verification across `medium -> low -> medium` transitions.
