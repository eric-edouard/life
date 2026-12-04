# Borrowed features to 9, round 4 (4 Dec 2026)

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

## A4: attention (`memory/attention-store.ts`, `attention-controls.ts`, `attention-catch.ts`, `attention-arrival.ts`, `attention-eval.ts`, `scripts/eval-attention.ts`, `desk/arrival-route.test.ts`, `host/matter-waits.test.ts`)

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

## B4: the desk (`desk/agent-wait.ts`, `desk/agent-actions.ts` contract, `desk/send-guard.ts`, `desk/send-guard-hook.ts`, `desk/runtimes/host-sessions.ts`)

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

## C4: the handoff (`core/session-exchanges.ts`, `desk/agent-moves.ts`, `host/move-read.ts`, `desk/runtime-fallback.ts`)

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

## Then

- [x] Rerun `score-borrowed`; write the new report. Every area at 9 or more, or the gap comes back.

## Debt plan

Track: strict (attention writers, the desk, the handoff)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: the round 3 report's file:line findings; each PR re-runs `rg` over its lane before its plan review.
Shape: one deletion rule for revisions, keyed by time; one "his words unread" query for every close; one reader per
runtime's tool shapes, code mode included.
State: none new (the trip home is a new `why_ended` value, no store step).
Deletes: the duplicate unread query in `refuseWhileHisWordsUnread`; the bare-`ask.spoken` check.
Net lines: about +600 / −150; every fix aims at zero or below beside its test.
