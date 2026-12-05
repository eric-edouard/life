# Borrowed features to 9, rounds 2 to 5 (4 Dec 2026)

The four rounds of 4 Dec that followed round 1 (`docs/plans/2026-12-03-borrowed-to-nine.md`), each as it was planned, in order. Each round's score is its `docs/research/2026-12-04-borrowed-features-round-<n>/report.md`.

## Borrowed features to 9, round 2 (4 Dec 2026)

Explanation: the plan to bring every area of `docs/research/2026-12-04-borrowed-features/report.md` to 9 or more,
measured by rerunning the `score-borrowed` skill. Round 1 was `docs/plans/2026-12-03-borrowed-to-nine.md`
(#2017–#2029); its A2 lane never landed and is folded in here. The owner called these gaps important (4 Dec).

**Out of scope.** Gap 9 is n/a: page watching for outside or paired agents is not taken (the owner, 4 Dec; now under
"Not taken" in `areas.md`). The page watch's URL safety and the PDF digest (`core/web-fetch.ts:41`) belong to the
waits thread ("Waits: every source, proper filters, a net that tunes
itself"), which owns `events/poll`, `host/event-channels.ts` and `core/web-fetch.ts`. No PR here edits those files.
Everything under "Not taken" and "Owned by the owner's later plans" in `.claude/skills/score-borrowed/areas.md` stays
out (run fences, the loop guard, time limits on turns, the trust check, and the rest).

**How the PRs are batched.** Eight PRs in four lanes; each lane owns its files. Wave 1 starts at once (A, B1, C1, C3,
D); B2 waits for A and B1; C2a and C2b wait for C1. Reshaped after a Gemini plan review (4 Dec). Every PR is strict (desk, runtimes, memory writers), runs its own plan
review and debt verdict on Gemini, adds a glossary line per new concept, carries a regression case per bug, and stays
under about 1,500 changed lines.

**Needs his yes before building (asked through the orchestrator thread, never of him directly):** a migration (B1's
primary record for old matters, if a backfill is needed), a prompt version bump (B2 if the attention prompts change), a
new connector write (none planned). The PR builds everything else and stops at that part until the answer comes.

### Lane A: delivery (`desk/gate.ts`, `host/owner-state.ts`, `host/card-push.ts`, `memory/instructions.ts`, `sources/matrix.ts`, `desk/desk-clock.ts` `wakeDue`)

- [x] **A, one provider, every instruction.** Gaps 2, 7; area 1 items 1, 4; area 3 item 1.
  - **The card hold is the only hold** (the owner, 4 Dec): gap 1 and area 1 item 6 are not taken. Background work is
    never held at a bad moment; the gate's card hold stays as it is (held at a meeting, call or Focus, released early
    near a deadline). Remove the scheduled-wake hold (`desk-clock.ts:612-650`) if that makes the code simpler and the
    rule clearer; the PR says which. **No default night** either (4 Dec, keeping v4 verdict 12). Never raise either.
  - The gate runs on the provider he chose: drop the `"openrouter"` pin (`gate.ts:253`). A failed gate read delivers
    quietly, with no push, never a fail-open push (check Nod's failure path and match it).
  - One instructions reader for cards: `cardInstructionsOf` takes the matter's subject (`subjectOfMatter`), so the
    gate, the push (`card-push.ts:159`) and the card door read the same person and project rules.
  - Precedence on mixed scopes: a later correction changes only what it addresses, ordered by time, not by narrowness
    alone (Nod `owner-instructions.ts`).
  - A failed read is never a change: `readLogins` throws on a 200 whose `logins` is not an array, instead of reading
    "never linked" (`sources/matrix.ts:337`). Area 1 item 4.
  - Regression cases: a gate with no OpenRouter key still gates; a project's
    "never push" reaches the push.

### Lane B: attention (`memory/attention-*.ts`, `memory/rule-matches.ts`, the night step that runs the sweep, `desk/thread-entries.ts`)

- [x] **B1, every matter re-checked, identity, bounded index.** Gap 3; area 4 items 2, 6, 8, 9.
  - The sweep never starves the oldest: due matters ordered oldest-due first, and the per-night cap set from the due
    count so each due matter is looked at within a bounded number of nights (`attention-sweep.ts:25,66-72`). Say what
    it reads per night at 10 years of data.
  - Matter identity: a matter made before 3 Dec stops matching any primary (`attention-observer.ts:315`). If that
    needs stored matters rewritten, it is a migration: ask first (see above).
  - The open-matters index: rank by relevance so the 60 cap stops binding on most chunks (26 of 33 live), the lookup
    read covering the rest.
  - Every observer run writes its end line, even on a throw: `try/finally` from right after `begin()`, awaited
    (`attention-observer.ts:633-685`; one run from 03:55Z has none).
  - The population eval: the PR that changes an attention prompt or the observer runs `scripts/eval-attention.ts` on
    its small sample and reports pass/fail; written into `docs/operations.md` "Measuring".
- [x] **B2, attention learns.** Waits for A and B1. Gap 5; area 4 item 7; area 3 item 5. Round 1's A2.
  - Reactions on Life's cards and agent lines become replaceable and removable, and reach the agent's next turn.
  - Feedback writers: useful and not useful from those reactions and from his own words; a wrong closure rejected
    through Undo; each kept where the observer and the gate read it.
  - A new "catch" rule re-checks the last 14 days of already-seen items, never the whole archive
    (`rule-matches.ts:80` reads only open matters today).
  - If the attention prompts or `memory-rule-matches.v1` must change, that is a prompt version bump: ask first.

### Lane C: runtimes (`desk/runtimes/*`, `desk/spending-stop.ts`, `core/prices.ts`, `desk/coding-worktree.ts`, `desk/door-mcp.ts`; C3: `desk/agent-moves.ts`, `desk/runtime-fallback.ts`, `core/session-exchanges.ts`, `host/move-read.ts`)

- [x] **C1, safety across runtimes.** Gaps 4, 6, 8; area 6; area 5 item 9.
  - Helpers lose the door on Claude SDK and Codex: a Task or `spawn_agent` helper can't call `finish`,
    `request_decision` or `set_wait` (`claude-sdk-runtime.ts:306`, `door-mcp.ts:214`). Proved by a live run, not only
    a test.
  - An unpriced model is never free: it is counted at the dearest known price of its runtime and logged
    (`spending-in-turn.ts:97`, `prices.ts:41`). The main session's background turns get the spending stop; his own
    asks never stop (`spending-stop.ts:214`). The stop says "used", not "billed", for plan usage (`:197`).
  - Codex refuses the call past the limit instead of interrupting the turn at the 5th.
  - `coding-worktree.ts` asks the capabilities object, not `"pi"`: a coding agent moved off pi keeps its worktree.
    Claude and Codex find sessions by folder (`settle-agent-turn.ts:169`): an agent with a session in its old folder
    starts fresh cleanly in the worktree, never resumes into the wrong one.
  - Bash without secrets: refuse a Claude CLI old enough to leak the door key (a minimum version at start).
- [x] **C2a, pi and steering.** Waits for C1. Area 2 items 4, 5; area 5 item 11.
  - A 429 is a rate limit, never an overflow, on pi 1.6.0 (patch pi-ai, as Nod's `patches/`).
  - Compaction settings for small windows.
  - A message arriving mid-turn steers a worker's turn too, not only the main session's.
- [x] **C2b, Claude and Codex parity.** Waits for C1; beside C2a. Area 2 items 1, 2, 6, 7, 8, 11.
  - The stop after repeated invalid calls of one tool on Claude and Codex, resetting on success.
  - Codex's own silent-model timeout.
  - Large results spilled with the cap from the model's window on Claude; on Codex too if its hooks allow (prove or
    say why not); the data wrapper on Codex results, not only the notice.
  - The last few images kept on Claude and Codex.
  - A test proving Codex's guard hook fires on MCP calls.
- [x] **C3, handoff.** Area 5 items 6, 7. Its own files (above), so it runs beside C1.
  - The delta handoff carries the files touched and the commands run, sized from the target's window, not a fixed
    8,000 characters.
  - The trip back from pi carries its delta: `returnFromFallbacks` (`runtime-fallback.ts:145-188`) goes through the
    move's handoff instead of a bare `switchRuntime`.

### Lane D: what he sees agents do (`memory/action-log.ts` moved to `host/`, `host/http/mcp-action-log.ts`, `core/settings.ts`, `desk/main-session-lines.ts`)

- [x] **D, the full action log, no repeated lines.** Area 3 items 4, 7.
  - The action log gains settings, directory changes, agent changes, corrections, deletions and appointments, each
    with the words that allowed it. Its reader moves to `host/`, where agent and directory changes live
    (`memory/` can't import them).
  - Settings keep no history today (`core/settings.ts:423-453` overwrites): `changeSetting` appends one line per
    change with the words that allowed it, inside `changeSetting` itself so `door-mcp.ts` (C1's) stays untouched. A
    new append-only state record, not a connector write.
  - Acknowledgement dedup on the working line (Nod `task-ack.ts`).

### Then

- [x] Rerun `score-borrowed`; write `docs/research/<date>-borrowed-features/report.md`. Every area at 9 or more, or the
  gap comes back into a plan.

### Debt plan

Track: strict (desk, runtimes, memory writers, prompts possible)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: the 4 Dec report's file:line findings; each PR re-runs `rg` over its lane before its plan review.
Shape: one bad-moment rule for every background wake; one instructions reader for cards; one provider for model calls;
capabilities over runtime names; one feedback store read by observer and gate.
State: feedback on cards (B2); the settings change log (D); possibly a primary record on old matters (B1, migration, his yes).
Deletes: the gate's provider pin, the `"pi"` branch in `coding-worktree.ts`, the fixed 8,000-character handoff, the
main-session spending exemption.
Net lines: about +1,800 / −600; B2's feedback is most of the growth, every fix-only PR aims at zero or below.

## Borrowed features to 9, round 3 (4 Dec 2026)

Explanation: the plan to bring every area of `docs/research/2026-12-04-borrowed-features-round-2/report.md` (#2157)
to 9, measured by rerunning `score-borrowed`. Round 2: round 2 (above). The
owner's word (4 Dec): bugs 1 to 5 of that report are real and must be fixed, each with its regression case.

**Out of scope (the owner's rulings, in `areas.md` "Not taken"):** holding background work at a bad moment (the card
hold is the only hold), a default night, page watching and wake checks with no model, and a spending amount or default
(the stop stays off until he sets one; 4 Dec). Everything "Owned by the owner's later plans" stays out.

**How the PRs are batched.** Five PRs, five lanes, all started at once; each owns its files. Reshaped after a Gemini plan review (4 Dec). Every PR is strict, runs
its own plan review and debt verdict on Gemini, adds a glossary line per new concept, carries a regression case per bug,
and stays under about 1,500 changed lines. **Needs his yes before building (asked through the orchestrator thread):**
a prompt version bump (E's feedback in the observer prompt), a migration, a new connector write.

### A3: delivery (`desk/gate.ts`, `memory/decision-delivery.ts`, `memory/answer-check.ts`, `memory/fix-checks.ts`)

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

### B3: attention (`memory/attention-*.ts`, `desk/arrival-route.ts`, `host/matter-waits.ts`, `host/nightly.ts` sweep, `scripts/eval-attention.ts`)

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

### C3a: runtime results and agents' acts (`desk/runtimes/tool-results.ts`, `claude-result-hook.ts`, `claude-sdk-runtime.ts`, `pi-extension.ts`, `host-sessions.ts`, `pi-session-repair.ts`, `pi-runtime.ts`, `desk/send-guard-hook.ts`, `host/action-log.ts`)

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

### C3b: handoff, steering, spending card (`desk/agent-moves.ts`, `host/move-read.ts`, `core/session-exchanges.ts`, `desk/agent-turns/run-agent-turn.ts`, `desk/spending-stop.ts`)

- [x] The delta carries each command's outcome and failing test paths (Cindy `agentHandoff.ts:449-539`), and Codex's
  `local_shell_call` items (`session-exchanges.ts:126`); tools classified by kind, not by a name match (`:32`).
- [x] The trip back's delta survives a long wait: `parkedBeforeOf`'s age counts from the first turn back
  (`move-read.ts:230`).
- [x] A steer accepted as its turn ends is not handed again by the next wake (`run-agent-turn.ts:419-480`).
- [x] The spending card marks its "keep going" option by id, not English words (`spending-stop.ts:33`): the stop's
  instruction gives the agent fixed option ids, checked when the card is asked. If that needs `desk/agent-actions.ts`,
  land after D3.

### D3: the desk (`desk/agent-turns/recover-agent-turns.ts`, `desk/hand-out-tick.ts`, `desk/matter-net.ts`, `desk/agent-actions.ts`, `desk/thread-entries.ts`)

- [x] **Bug 2, a timed close swallows his words.** The 2-hour no-card close and the matter-over close
  (`hand-out-tick.ts:141`, `matter-net.ts:484`), and `openIntentions` (`hand-out-tick.ts:66`), settle a turn holding
  his unread `ask.spoken` as `finished`. Guard once, inside `closeAssignment` (`recover-agent-turns.ts:85`): no close
  while his words or handed work on that assignment are newer than its last ended turn (Nod reopens the task,
  `tasks.ts:367`).
- [x] A reaction of his on a worker's late reply reaches that worker and wakes its reply turn (Nod
  `thread.ts:1366-1380`). The main session keeps waking only on his words (`desk.md`): his reactions reach it at his
  next ask, as now.

### Then

- [x] Rerun `score-borrowed`; write the new report. Every area at 9 or more, or the gap comes back.

### Debt plan

Track: strict (desk, runtimes, memory writers, possibly prompts)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: the round 2 report's file:line findings; each PR re-runs `rg` over its lane before its plan review.
Shape: one rule for when a held card may push; one revision check for every attention writer; one wrapper for every
outside result, read-backs included; tools classified by kind.
State: the last good sign-in on disk; agents' acts in the action log.
Deletes: the English-word option match, the second `CHARS_PER_TOKEN`, name-matched tool classification.
Net lines: about +1,400 / −400.

## Borrowed features to 9, round 4 (4 Dec 2026)

Explanation: the plan to bring areas 4 and 5 of `docs/research/2026-12-04-borrowed-features-round-3/report.md` to 9
or more, and close the two bugs that lose the owner's words or acts, measured by rerunning `score-borrowed`.

**Out of scope.** Gap 3 (pi subagent and search spend counted only at the turn's end): the spending stop is off by his
ruling, and spend is counted correctly once the turn ends (the orchestrator, 4 Dec). Area 6.6 stays where the code puts
it. The gate's live speed (gap 5) is proven after the next app swap, not here. Everything under "Not taken" and "Owned
by the owner's later plans" in `.claude/skills/score-borrowed/areas.md` stays out. Gap 6 (downloads, grep and Codex
results unwrapped) waits: area 2 is already at 9.5, and Codex can't rewrite a result without failing the call.

**How the PRs are batched.** Three PRs, one per lane, all starting at once: each owns its own files. Every PR is strict
(attention writers, the desk, the handoff), runs its own plan review and debt verdict on Gemini, adds a glossary line
per new concept, carries a regression case per bug (case files go into the data repo only after the merge), and stays
under about 1,000 changed lines.

**Needs his yes before building (through the orchestrator thread):** none planned. If a fix needs stored matters
rewritten or a prompt in `prompts/` changed, the PR stops at that part and asks.

### A4: attention (`memory/attention-store.ts`, `attention-controls.ts`, `attention-catch.ts`, `attention-arrival.ts`, `attention-eval.ts`, `scripts/eval-attention.ts`, `desk/arrival-route.test.ts`, `host/matter-waits.test.ts`)

- [x] **Bug 1, a deletion freezes a matter.** A deletion hides revisions by key `attention:<id>:<rev>` with no time
  check (`attention-store.ts:91`, `d.hidden.has`). The read falls back to the earlier revision, and the next write
  computes the same `rev` (`attention-controls.ts:80`, `current.rev + 1`; the same in `attention-state.ts`), which the
  stored key then hides. His Done and every later write stay hidden. Both fixes (Gemini plan review): new revisions
  numbered past every stored one in `appendAttentionMatter` (the stale check in `appendUnlessMoved` runs before the
  renumbering; `appendAllUnlessMoved` carries a batch's later revisions of the same id along), so keys never repeat;
  and the hidden-key check compares times (`isHiddenUntilRedone`), so a matter already frozen on disk reads again with
  no migration. A revision citing a deleted source stays hidden by its sources check, which has no time check.
  Regression test: delete a source, then Done, and the matter reads done; a later deletion never hides a newer rev.
- [x] Catch-up keeps what a stale write drops: `screenChunk`'s `isSeen: false` is read (`attention-catch.ts:115-117`),
  so a chunk dropped as stale is screened again, never lost. A stale chunk re-screened by arrivals rewrites only the
  dropped matters, not every matter of the chunk (`attention-arrival.ts:397-401`).
- [x] The eval gate skips a fixture the provider refused, names it, and fails only when too few were judged; it also
  gates unwanted interrupts and duplicate nudges, as Nod's sum does (`evals/src/proactivity.ts`).
- [x] Stale-write tests for every non-owner writer: arrivals, the arrival mark, the matter waits, the inbox mark (only
  the sweep has one).

### B4: the desk (`desk/agent-wait.ts`, `desk/agent-actions.ts` contract, `desk/send-guard.ts`, `desk/send-guard-hook.ts`, `desk/runtimes/host-sessions.ts`)

- [x] **Bug 4, a reaction is finished away.** `refuseWhileHisWordsUnread` (`agent-wait.ts:200-206`) checks only
  `ask.spoken`. Read every type in `HIS_WORDS` (`reply.reacted`, `main_question` too), keeping `handed = 0`: one
  helper shared with `isHoldingHisWords`, which differs only by counting words already handed to the running turn
  (else a turn woken by his words would refuse its own `finish`). Regression test: he reacts mid-turn, `finish` is refused, the next turn gets it.
- [x] The agent's contract (`contractOf`, `agent-actions.ts`) says what a `reply.reacted` event is and what to do with
  it, as it does for `ask.spoken`.
- [x] Shell writes by redirection are acts: `programsOf` (`send-guard.ts:273`) counts `>` and `>>` to a file (not fd
  duplications like `2>&1`, nor `/dev/null`), so `echo x >> file` reaches the action log. `tee` is already logged.
- [x] Codex logs an act once it ran, not when it was asked (the guard's pre-call hook today): on its `PostToolUse` or
  the item's completion: Codex already runs a `PostToolUse` hook (`host-sessions.ts:113-142`, `CODEX_NOTICE_HOOK`,
  matcher `Bash|mcp__.*`, which misses `apply_patch`); else say why in the PR.

### C4: the handoff (`core/session-exchanges.ts`, `desk/agent-moves.ts`, `host/move-read.ts`, `desk/runtime-fallback.ts`)

- [x] **Codex code mode is read.** Codex 0.173 runs in code mode by default: every call is `custom_tool_call`
  `name: "exec"`, its input JavaScript calling `tools.exec_command(...)`, `tools.apply_patch(...)` and MCP tools; the
  output is `custom_tool_call_output` text. `core/session-exchanges.ts:49,257` unwraps it into files touched, commands
  run and their outcomes, as for bare tools. Proved on a copy of a real 0.173 session, made-up data in the test.
- [x] The move and return lines tell the receiver to read `git status` and `git diff` first: the workspace beats the
  record (Cindy `agentHandoff.ts:1200-1225`; `agent-moves.ts:647,676,708`).
- [x] An old move never reads as a fallback: `parkedBeforeOf` (`move-read.ts:213`) keys on a trip home made by
  `returnFromFallbacks`, not on any session ended `runtime`, now the day bound is gone: the trip home ends its
  session with `why_ended = 'fallback'` (no store step), which `parkedBeforeOf` reads and `parkedSessionOf` accepts
  beside `'runtime'`.

### Then

- [x] Rerun `score-borrowed`; write the new report. Every area at 9 or more, or the gap comes back.

### Debt plan

Track: strict (attention writers, the desk, the handoff)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: the round 3 report's file:line findings; each PR re-runs `rg` over its lane before its plan review.
Shape: one deletion rule for revisions, keyed by time; one "his words unread" query for every close; one reader per
runtime's tool shapes, code mode included.
State: none new (the trip home is a new `why_ended` value, no store step).
Deletes: the duplicate unread query in `refuseWhileHisWordsUnread`; the bare-`ask.spoken` check.
Net lines: about +600 / −150; every fix aims at zero or below beside its test.

## Borrowed features to 9, round 5 (4 Dec 2026)

Explanation: the plan to close gaps 1 to 3 of `docs/research/2026-12-04-borrowed-features-round-4/report.md`, each one a
way something the owner chose or said is lost, measured by rerunning `score-borrowed`.

**Out of scope.** Gap 4 is not a bug: Life's window table is stale (Claude runs 1M), and 300k fits every live model
(the orchestrator, 4 Dec); the table's own fix belongs to that thread. Gap 5 (live proofs: the sweep night, catch-up, the eval gate run, the gate's 5 s speed) waits for the
next app build. Gap 6's small items wait. Area 6 stays out by the orchestrator's ruling. Everything under "Not taken"
and "Owned by the owner's later plans" in `.claude/skills/score-borrowed/areas.md` stays out.

**How the PRs are batched.** Two PRs, one per lane, both starting at once, each on its own files. Both are strict,
with a plan review and debt verdict on Gemini, a glossary line per new concept, and a regression case per bug (case
files go into the data repo only after the merge; a branch cut before another lane's merge rebases on main).

**Needs his yes (through the orchestrator thread):** a migration of stored data or a `prompts/` change, if one turns
out to be needed. A desk store step that only adds a nullable column is not a data migration.

### D5: the desk (`desk/runtime-fallback.ts`, `desk/desk-store.ts`, `desk/store-step.ts`, `host/desk-shape.ts`, `desk/desk-helper.ts`, `desk/agent-wait.ts`, `desk/agent-turns/settle-agent-turn.ts`; never `run-agent-turn.ts`, `desk-clock.ts` or `main-session.ts`, the steer thread's)

- [x] **Gap 1, his model choice lost on a fallback.** Falling back to pi sets the agent's model and effort to null
  (`runtime-fallback.ts:47-51,117-123`), and `runtime_fallback` keeps only `from_runtime`. pi can't run his Claude or
  Codex model (`pi-runtime.ts:382-386`) and there is no parked session to read it from (`:112`), so `runtime_fallback`
  gains nullable `from_model` and `from_effort` (a store step), and `switchRuntime` restores them on the trip home when
  no parked session is reused (`:63-70,177`). The store step adds only nullable columns: the orchestrator confirms it
  needs no yes from him before it lands; build it meanwhile. Regression test: an agent on a chosen model falls back
  and returns on that model and effort.
- [x] **Gap 3, his words steered in while `finish` runs.** A steered event is marked handed and joins the turn's
  `turn_event` rows, so `refuseWhileHisWordsUnread` skips it and `settleAgentTurn` consumes it at the end
  (`settle-agent-turn.ts:357-374`), even if the model never read it. His words keep steering (the "waits steer, never
  queue" thread widens it to every wake, his decision): `finish` is refused once after any of his words were steered
  into the turn and not yet acknowledged by a refusal (Nod's revision counter: a steer raises it, a refused `finish`
  applies it), the refusal quoting nothing and saying he spoke while it worked. This lands first: the steer thread keeps
  workers' `ask.spoken` unsteered until it merges, then drops that exclusion on top of it (agreed with that thread). Regression test: a reaction steered in while `finish` is in flight: `finish` is refused, and the next
  `finish` passes only after a step that saw it.

### A5: attention (`memory/attention-store.ts`, `memory/attention-arrival.ts`, `memory/attention-state.ts`, `memory/attention-observer.ts`, their tests)

- [x] **Gap 2, a whole-matter deletion lets him be pinged again.** When a matter's first source is deleted, every
  revision is hidden. A new message on that thread cites only itself, so the observer makes a new matter with a new id
  (`attention-state.ts:75-76`, `attention-observer.ts:360-374`), and nothing stops its push. His closure must keep
  its effect without any deleted words: a matter he closed (Done, dismissed, a not-useful mark) that a deletion hid
  whole leaves an id-only mark (its thread and people, never `matterKey`, which the model wrote from the deleted
  words), and a new matter on that thread with the same people within the hold's span is never pushed: it shows,
  quietly, and he decides. Regression test: Done, delete the first source, a new message on the thread: no push, and
  the matter still shows.

### Then

- [x] Rerun `score-borrowed` on the areas touched; write the new report.

### Debt plan

Track: strict (the desk, runtimes, attention writers)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: the round 4 report's file:line findings; each PR re-runs `rg` over its lane before its plan review.
Shape: a fallback is a round trip that keeps his choices; one "his words since this step" check for `finish`; his
controls outlive deleted words.
State: `from_model` and `from_effort` on `runtime_fallback` (a store step, nullable columns); the id-only mark of a
hidden closed matter (A5 says where it lives).
Deletes: nothing planned.
Net lines: about +200 / −30.
