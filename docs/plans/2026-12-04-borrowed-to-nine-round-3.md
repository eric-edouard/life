# Borrowed features to 9, round 3 (4 Dec 2026)

Explanation: the plan to bring every area of `docs/research/2026-12-04-borrowed-features-round-2/report.md` (#2157)
to 9, measured by rerunning `score-borrowed`. Round 2: `docs/plans/2026-12-04-borrowed-to-nine-round-2.md`. The
owner's word (4 Dec): bugs 1 to 5 of that report are real and must be fixed, each with its regression case.

**Out of scope (the owner's rulings, in `areas.md` "Not taken"):** holding background work at a bad moment (the card
hold is the only hold), a default night, page watching and wake checks with no model, and a spending amount or default
(the stop stays off until he sets one; 4 Dec). Everything "Owned by the owner's later plans" stays out.

**How the PRs are batched.** Five PRs, five lanes, all started at once; each owns its files. Every PR is strict, runs
its own plan review and debt verdict on Gemini, adds a glossary line per new concept, carries a regression case per bug,
and stays under about 1,500 changed lines. **Needs his yes before building (asked through the orchestrator thread):**
a prompt version bump (E's feedback in the observer prompt), a migration, a new connector write.

## A3: delivery (`desk/gate.ts`, `memory/decision-delivery.ts`, `memory/answer-check.ts`, `memory/fix-checks.ts`)

- [ ] **Bug 3, the gate times out live.** 3 of 4 verdicts on 3–4 Dec hit 10 s on the `"deep"` tier (`gate.ts:37,268`).
  Measure the gate's latency on his provider, then pick the tier and limit that answer within the limit most of the
  time; say the numbers in the PR. His provider only.
- [ ] **Bug 4, an ungated card pushes.** Past `PENDING_FOR` an ungated card is delivered with a push
  (`decision-delivery.ts:36-38`): deliver it with no push.
- [ ] A hold that ends ("not now", `quiet`, `batch`, reply time, `decision-delivery.ts:51-54`) is read against the
  moment before it pushes, like a bad-moment hold. A high urgency reading passes a meeting or Focus only with strong
  evidence and a deadline before the moment ends (Nod `proactivity.ts:955-973`; `gate.ts:144`).
- [ ] The Later timing reads the same instructions as the gate: person and project, not the matter alone
  (`answer-check.ts:317`).
- [ ] The last good sign-in survives a restart (`fix-checks.ts`), so a failed first read can't hide a needed card.

## B3: attention (`memory/attention-*.ts`, `host/nightly.ts` sweep, `scripts/eval-attention.ts`)

- [ ] **Bug 1, a stale write undoes his control.** A write appends a revision with no check that the stored one is
  still the one read (`attention-store.ts:25`); a 30–290 s run writes back over his Dismiss, Done, mark or Reopen.
  Before appending, re-read the latest revision; if it moved on, re-apply the model's change to it or drop it, and his
  controls always win (Nod locks the row, `proactivity.ts:1585`). Covers the observer, the sweep and the catch re-check.
- [ ] A closure rests on a fresh re-read of its cited records, not their stored text (#2055).
- [ ] Matters he marked stay in the observer's index after they close, so similar new items are judged by them (Nod
  keeps matters with feedback in its 30).
- [ ] The catch re-check takes voice too, and logs when it cuts at 25 chunks.
- [ ] The population eval becomes a gate: `scripts/eval-attention.ts` exits non-zero under its threshold, and a PR
  touching the observer or its prompts runs it (`docs/operations.md`, "Measuring").
- [ ] Feedback in the observer's prompt, so a not-useful mark shapes new matters: a prompt version bump, so **ask
  first**; build the rest while waiting, and land this part only on his yes.

## C3a: runtime results (`desk/runtimes/tool-results.ts`, `claude-result-hook.ts`, `host-sessions.ts`, `pi-session-repair.ts`, `pi-runtime.ts`)

- [ ] **Bug 5, a spilled result read back is unwrapped.** `Read`/`read` are neither wrapped nor spilled
  (`tool-results.ts:48,94-100`). Wrap a read of a spilled file (Nod wraps its `files` tool, `runtime/index.ts:163`).
- [ ] Claude's spill cap from the running model's window, not a fixed 200k row.
- [ ] Codex spill and wrap through `PostToolUse` `decision: "block"` with a reason (the hooks docs say it replaces the
  result): prove it on a live Codex, with a reason that says the call succeeded; ship it if the model reads it right,
  else say why in the PR.
- [ ] One `CHARS_PER_TOKEN` (`tool-results.ts:34` vs `models/llm.ts:580`).
- [ ] Session repair follows pi's active branch, not file order (`pi-session-repair.ts:40`).
- [ ] Nod's output-token cap for small windows (`pi/context.ts`).

## C3b: handoff, steering, spending card (`desk/agent-moves.ts`, `host/move-read.ts`, `core/session-exchanges.ts`, `desk/agent-turns/run-agent-turn.ts`, `desk/spending-stop.ts`)

- [ ] The delta carries each command's outcome and failing test paths (Cindy `agentHandoff.ts:449-539`), and Codex's
  `local_shell_call` items (`session-exchanges.ts:126`); tools classified by kind, not by a name match (`:32`).
- [ ] The trip back's delta survives a long wait: `parkedBeforeOf`'s age counts from the first turn back
  (`move-read.ts:230`).
- [ ] A steer accepted as its turn ends is not handed again by the next wake (`run-agent-turn.ts:419-480`).
- [ ] The spending card marks its "keep going" option by id, not English words (`spending-stop.ts:33`).

## D3: the desk and what he sees (`desk/hand-out-tick.ts`, `desk/matter-net.ts`, `desk/agent-actions.ts`, `desk/thread-entries.ts`, `host/action-log.ts`)

- [ ] **Bug 2, a timed close swallows his words.** The 2-hour no-card close and the matter-over close
  (`hand-out-tick.ts:141`, `matter-net.ts:484`) settle a turn holding his unread `ask.spoken` as `finished`. Skip the
  close while his words or handed work on that assignment are newer than its last ended turn (Nod reopens the task,
  `tasks.ts:367`).
- [ ] A reaction of his on an agent's line wakes a reply turn (Nod `thread.ts:1366-1380`), and a reaction on an agent's
  late reply reaches that agent.
- [ ] The action log shows what agents did on his Mac outside reads (shell, file writes, web posts), from the guard,
  which sees every call.

## Then

- [ ] Rerun `score-borrowed`; write the new report. Every area at 9 or more, or the gap comes back.

## Debt plan

Track: strict (desk, runtimes, memory writers, possibly prompts)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: the round 2 report's file:line findings; each PR re-runs `rg` over its lane before its plan review.
Shape: one rule for when a held card may push; one revision check for every attention writer; one wrapper for every
outside result, read-backs included; tools classified by kind.
State: the last good sign-in on disk; agents' acts in the action log.
Deletes: the English-word option match, the second `CHARS_PER_TOKEN`, name-matched tool classification.
Net lines: about +1,400 / −400.
