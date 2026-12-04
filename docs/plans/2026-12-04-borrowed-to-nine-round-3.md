# Borrowed features to 9, round 3 (4 Dec 2026)

Explanation: the plan to bring every area of `docs/research/2026-12-04-borrowed-features-round-2/report.md` (#2157)
to 9, measured by rerunning `score-borrowed`. Round 2: `docs/plans/2026-12-04-borrowed-to-nine-round-2.md`. The
owner's word (4 Dec): bugs 1 to 5 of that report are real and must be fixed, each with its regression case.

**Out of scope (the owner's rulings, in `areas.md` "Not taken"):** holding background work at a bad moment (the card
hold is the only hold), a default night, page watching and wake checks with no model, and a spending amount or default
(the stop stays off until he sets one; 4 Dec). Everything "Owned by the owner's later plans" stays out.

**How the PRs are batched.** Five PRs, five lanes, all started at once; each owns its files. Reshaped after a Gemini plan review (4 Dec). Every PR is strict, runs
its own plan review and debt verdict on Gemini, adds a glossary line per new concept, carries a regression case per bug,
and stays under about 1,500 changed lines. **Needs his yes before building (asked through the orchestrator thread):**
a prompt version bump (E's feedback in the observer prompt), a migration, a new connector write.

## A3: delivery (`desk/gate.ts`, `memory/decision-delivery.ts`, `memory/answer-check.ts`, `memory/fix-checks.ts`)

- [x] **Bug 3, the gate times out live.** 3 of 4 verdicts on 3–4 Dec hit 10 s on the `"deep"` tier (`gate.ts:37,268`).
  Measure the gate's latency on his provider, then pick the tier and limit that answer within the limit most of the
  time; say the numbers in the PR. His provider only.
- [x] **Bug 4, an ungated card pushes.** Past `PENDING_FOR` an ungated agent card (`d.agent && d.ask`) is delivered
  with a push (`decision-delivery.ts:36-38`): deliver it with no push. Cards that never go through the gate keep theirs.
- [x] A hold that ends ("not now", `quiet`, `batch`, reply time, `decision-delivery.ts:51-54`) is read against the
  moment before it pushes, like a bad-moment hold: reuse the stored readings (`gate.ts:411` today reuses them only for
  "bad moment"), and check only the moment now, never the expired hold's rule (re-running `batch` re-holds forever,
  `gate.ts:120`). A high urgency reading passes a meeting or Focus only with strong
  evidence and a deadline before the moment ends (Nod `proactivity.ts:955-973`; `gate.ts:144`).
- [x] The Later timing reads the same instructions as the gate: person and project, not the matter alone
  (`answer-check.ts:317`): `laterOf` takes the check's drafts and project and calls `cardInstructionsOf`.
- [x] The last good sign-in survives a restart, so a failed first read can't hide a needed card: the watcher stores it
  (under its state), `fix-checks.ts` only reads it (`fixesNow` stays read-only in every process).

## B3: attention (`memory/attention-*.ts`, `desk/arrival-route.ts`, `host/matter-waits.ts`, `host/nightly.ts` sweep, `scripts/eval-attention.ts`)

- [x] **Bug 1, a stale write undoes his control.** A write appends a revision with no check that the stored one is
  still the one read (`attention-store.ts:25`); a 30–290 s run writes back over his Dismiss, Done, mark or Reopen.
  Before appending, re-read the latest revision; if it moved on, re-apply the model's change to it or drop it, and his
  controls always win (Nod locks the row, `proactivity.ts:1585`). One helper in `attention-store.ts`, used by all six
  writers: the observer, the sweep, the catch re-check, `markOfferedForInbox` (`attention-store.ts:121`),
  `desk/arrival-route.ts:242` and `host/matter-waits.ts:217`.
- [x] A closure rests on a fresh re-read of its cited records, not their stored text (#2055): `applyResolve` requires
  every closing source read in this run (`readInRun`; `sourcesCheckedOf`, `attention-state.ts:520,540`).
- [x] Matters he marked stay in the observer's index after they close, so similar new items are judged by them (Nod
  keeps matters with feedback in its 30).
- [x] The catch re-check takes voice too (`attention-catch.ts:77,112` drop it today), and logs when it cuts at 25
  chunks.
- [x] The population eval becomes a gate: `scripts/eval-attention.ts` exits non-zero under its threshold, and a PR
  touching the observer or its prompts runs it (`docs/operations.md`, "Measuring").
- [x] Feedback in the observer's prompt, so a not-useful mark shapes new matters: a prompt version bump, so **ask
  first**; build the rest while waiting, and land this part only on his yes.

## C3a: runtime results and agents' acts (`desk/runtimes/tool-results.ts`, `claude-result-hook.ts`, `claude-sdk-runtime.ts`, `pi-extension.ts`, `host-sessions.ts`, `pi-session-repair.ts`, `pi-runtime.ts`, `desk/send-guard-hook.ts`, `host/action-log.ts`)

- [x] **Bug 5, a spilled result read back is unwrapped.** `Read`/`read` are neither wrapped nor spilled
  (`tool-results.ts:48,94-100`). Wrap a read of a spilled file (Nod wraps its `files` tool, `runtime/index.ts:163`):
  `OUTSIDE_MATCHER` (`claude-result-hook.ts:12`) matches `Read`, and `resultTextOf` gets the file path, on pi
  (`pi-extension.ts:447`) and Claude.
- [x] Claude's spill cap from the running model's window, not a fixed 200k row.
- [x] Codex spill and wrap through `PostToolUse` `decision: "block"` with a reason (the hooks docs say it replaces the
  result): prove it on a live Codex, with a reason that says the call succeeded; ship it if the model reads it right,
  else say why in the PR.
- [x] One `CHARS_PER_TOKEN` (`tool-results.ts:34` vs `models/llm.ts:580`).
- [x] Session repair follows pi's active branch, not file order (`pi-session-repair.ts:40`).
- [x] Nod's output-token cap for small windows (`pi/context.ts`).
- [x] The action log shows what agents did on his Mac outside reads (shell, file writes, web posts): the guard, which
  sees every call on all three runtimes, appends a short line (agent, assignment, tool, target; never raw arguments or
  secrets) to a log in `core/` or the desk store, read by `host/action-log.ts` with the assignment's ask as its words.
  Moved here from D3: it touches this lane's files.

## C3b: handoff, steering, spending card (`desk/agent-moves.ts`, `host/move-read.ts`, `core/session-exchanges.ts`, `desk/agent-turns/run-agent-turn.ts`, `desk/spending-stop.ts`)

- [x] The delta carries each command's outcome and failing test paths (Cindy `agentHandoff.ts:449-539`), and Codex's
  `local_shell_call` items (`session-exchanges.ts:126`); tools classified by kind, not by a name match (`:32`).
- [x] The trip back's delta survives a long wait: `parkedBeforeOf`'s age counts from the first turn back
  (`move-read.ts:230`).
- [x] A steer accepted as its turn ends is not handed again by the next wake (`run-agent-turn.ts:419-480`).
- [x] The spending card marks its "keep going" option by id, not English words (`spending-stop.ts:33`): the stop's
  instruction gives the agent fixed option ids, checked when the card is asked. If that needs `desk/agent-actions.ts`,
  land after D3.

## D3: the desk (`desk/agent-turns/recover-agent-turns.ts`, `desk/hand-out-tick.ts`, `desk/matter-net.ts`, `desk/agent-actions.ts`, `desk/thread-entries.ts`)

- [x] **Bug 2, a timed close swallows his words.** The 2-hour no-card close and the matter-over close
  (`hand-out-tick.ts:141`, `matter-net.ts:484`), and `openIntentions` (`hand-out-tick.ts:66`), settle a turn holding
  his unread `ask.spoken` as `finished`. Guard once, inside `closeAssignment` (`recover-agent-turns.ts:85`): no close
  while his words or handed work on that assignment are newer than its last ended turn (Nod reopens the task,
  `tasks.ts:367`).
- [x] A reaction of his on a worker's late reply reaches that worker and wakes its reply turn (Nod
  `thread.ts:1366-1380`). The main session keeps waking only on his words (`desk.md`): his reactions reach it at his
  next ask, as now.

## Then

- [x] Rerun `score-borrowed`; write the new report. Every area at 9 or more, or the gap comes back.

## Debt plan

Track: strict (desk, runtimes, memory writers, possibly prompts)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: the round 2 report's file:line findings; each PR re-runs `rg` over its lane before its plan review.
Shape: one rule for when a held card may push; one revision check for every attention writer; one wrapper for every
outside result, read-backs included; tools classified by kind.
State: the last good sign-in on disk; agents' acts in the action log.
Deletes: the English-word option match, the second `CHARS_PER_TOKEN`, name-matched tool classification.
Net lines: about +1,400 / −400.
