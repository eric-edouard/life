# Borrowed features to 9, round 4 (4 Dec 2026)

Explanation: the plan to bring areas 4 and 5 of `docs/research/2026-12-04-borrowed-features-round-3/report.md` to 9
or more, and close the two bugs that lose the owner's words or acts, measured by rerunning `score-borrowed`.

**Out of scope.** Gap 3 (pi subagent and search spend counted only at the turn's end): the spending stop is off by his
ruling, and spend is counted correctly once the turn ends (the orchestrator, 4 Dec). Area 6.6 stays where the code puts
it. The gate's live speed (gap 5) is proven after the next app swap, not here. Everything under "Not taken" and "Owned
by the owner's later plans" in `.claude/skills/score-borrowed/areas.md` stays out.

**How the PRs are batched.** Three PRs, one per lane, all starting at once: each owns its own files. Every PR is strict
(attention writers, the desk, the handoff), runs its own plan review and debt verdict on Gemini, adds a glossary line
per new concept, carries a regression case per bug (case files go into the data repo only after the merge), and stays
under about 1,000 changed lines.

**Needs his yes before building (through the orchestrator thread):** none planned. If a fix needs stored matters
rewritten or a prompt in `prompts/` changed, the PR stops at that part and asks.

## A4: attention (`memory/attention-store.ts`, `attention-controls.ts`, `attention-catch.ts`, `attention-arrival.ts`, `attention-eval.ts`, `scripts/eval-attention.ts`)

- [ ] **Bug 1, a deletion freezes a matter.** A deletion hides revisions by key `attention:<id>:<rev>` with no time
  check (`attention-store.ts:91`, `d.hidden.has`). The read falls back to the earlier revision, and the next write
  computes the same `rev` (`attention-controls.ts:80`, `current.rev + 1`; the same in `attention-state.ts`), which the
  stored key then hides. His Done and every later write stay hidden. Fix at the one place every writer routes through
  so a revision written after the deletion is never hidden by it (`isHiddenUntilRedone` compares times), and/or new
  revisions numbered past every stored one. Regression test: delete a source, then Done, and the matter reads done.
- [ ] Catch-up keeps what a stale write drops: `screenChunk`'s `isSeen: false` is read (`attention-catch.ts:112`),
  so a chunk dropped as stale is screened again, never lost. A stale chunk re-screened by arrivals rewrites only the
  dropped matters, not every matter of the chunk (`attention-arrival.ts:397-401`).
- [ ] The eval gate skips a fixture the provider refused, names it, and fails only when too few were judged; it also
  gates unwanted interrupts and duplicate nudges, as Nod's sum does (`evals/src/proactivity.ts`).
- [ ] Stale-write tests for every non-owner writer: arrivals, the arrival mark, the matter waits, the inbox mark (only
  the sweep has one).

## B4: the desk (`desk/agent-wait.ts`, `desk/agent-actions.ts` contract, `desk/send-guard.ts`, `desk/runtimes/send-guard-hook.ts`)

- [ ] **Bug 4, a reaction is finished away.** `refuseWhileHisWordsUnread` (`agent-wait.ts:200-206`) checks only
  `ask.spoken`. Read every type in `HIS_WORDS` (`reply.reacted`, `main_question` too), from the one query
  `isHoldingHisWords` already uses. Regression test: he reacts mid-turn, `finish` is refused, the next turn gets it.
- [ ] The agent's contract (`contractOf`, `agent-actions.ts`) says what a `reply.reacted` event is and what to do with
  it, as it does for `ask.spoken`.
- [ ] Shell writes by redirection are acts: `programsOf` (`send-guard.ts:273`) counts `>`, `>>` and `tee` to a file,
  so `echo x >> file` reaches the action log.
- [ ] Codex logs an act once it ran, not when it was asked (the guard's pre-call hook today): on its `PostToolUse` or
  the item's completion, if Codex gives one; else say why in the PR.

## C4: the handoff (`core/session-exchanges.ts`, `desk/agent-moves.ts`, `host/move-read.ts`)

- [ ] **Codex code mode is read.** Codex 0.173 runs in code mode by default: every call is `custom_tool_call`
  `name: "exec"`, its input JavaScript calling `tools.exec_command(...)`, `tools.apply_patch(...)` and MCP tools; the
  output is `custom_tool_call_output` text. `core/session-exchanges.ts:49,257` unwraps it into files touched, commands
  run and their outcomes, as for bare tools. Proved on a copy of a real 0.173 session, made-up data in the test.
- [ ] The move and return lines tell the receiver to read `git status` and `git diff` first: the workspace beats the
  record (Cindy `agentHandoff.ts:1200-1225`; `agent-moves.ts:647,676,708`).
- [ ] An old move never reads as a fallback: `parkedBeforeOf` (`move-read.ts:213`) keys on a trip home made by
  `returnFromFallbacks`, not on any session ended `runtime`, now the day bound is gone.

## Then

- [ ] Rerun `score-borrowed`; write the new report. Every area at 9 or more, or the gap comes back.

## Debt plan

Track: strict (attention writers, the desk, the handoff)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: the round 3 report's file:line findings; each PR re-runs `rg` over its lane before its plan review.
Shape: one deletion rule for revisions, keyed by time; one "his words unread" query for every close; one reader per
runtime's tool shapes, code mode included.
State: none new (the trip-home flag, if needed, is a desk column through a store step).
Deletes: the duplicate unread query in `refuseWhileHisWordsUnread`; the bare-`ask.spoken` check.
Net lines: about +600 / −150; every fix aims at zero or below beside its test.
