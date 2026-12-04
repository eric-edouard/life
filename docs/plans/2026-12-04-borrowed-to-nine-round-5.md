# Borrowed features to 9, round 5 (4 Dec 2026)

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

## D5: the desk (`desk/runtime-fallback.ts`, `desk/desk-store.ts`, `desk/store-step.ts`, `host/desk-shape.ts`, `desk/desk-helper.ts`, `desk/agent-wait.ts`, `desk/agent-turns/settle-agent-turn.ts`; never `run-agent-turn.ts`, `desk-clock.ts` or `main-session.ts`, the steer thread's)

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

## A5: attention (`memory/attention-store.ts`, `memory/attention-arrival.ts`, `memory/attention-state.ts`, `memory/attention-observer.ts`, their tests)

- [x] **Gap 2, a whole-matter deletion lets him be pinged again.** When a matter's first source is deleted, every
  revision is hidden. A new message on that thread cites only itself, so the observer makes a new matter with a new id
  (`attention-state.ts:75-76`, `attention-observer.ts:360-374`), and nothing stops its push. His closure must keep
  its effect without any deleted words: a matter he closed (Done, dismissed, a not-useful mark) that a deletion hid
  whole leaves an id-only mark (its thread and people, never `matterKey`, which the model wrote from the deleted
  words), and a new matter on that thread with the same people within the hold's span is never pushed: it shows,
  quietly, and he decides. Regression test: Done, delete the first source, a new message on the thread: no push, and
  the matter still shows.

## Then

- [x] Rerun `score-borrowed` on the areas touched; write the new report.

## Debt plan

Track: strict (the desk, runtimes, attention writers)
Signed: anthropic/claude-opus-5-5 (effort: default)
Inventory: the round 4 report's file:line findings; each PR re-runs `rg` over its lane before its plan review.
Shape: a fallback is a round trip that keeps his choices; one "his words since this step" check for `finish`; his
controls outlive deleted words.
State: `from_model` and `from_effort` on `runtime_fallback` (a store step, nullable columns); the id-only mark of a
hidden closed matter (A5 says where it lives).
Deletes: nothing planned.
Net lines: about +200 / −30.
