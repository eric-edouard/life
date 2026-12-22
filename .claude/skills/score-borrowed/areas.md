# Areas to score

Each section is one reviewer's brief, appended to the shared brief in `SKILL.md`. Life paths are under
`$LIFE/apps/server/src/` unless stated. The original borrowing lists are `nod.md` (beside this file)
and the 1 Dec comparison of Life, Nod and Cindy (summarized in `docs/research/2026-12-03-borrowed-features/report.md`).

## 1. When to tell the owner something (Nod)

1. A model gives readings, code decides delivery: `$NOD/src/server/proactivity.ts` (the gate), `src/shared/proactivity.ts` → `agent-service/owner-requests/gate.ts`, `prompts/agent-service-gate.v1.md`.
2. Hold at a bad moment unless the deadline comes first: `preferences.ts`, `proactivity.ts due()` → `host/owner-requests/owner-state.ts`, the gate's hold.
3. Ask again only on a real change: matter key, notified versions → `memory/owner-requests/owner-request-problems.ts` (`changed`), `memory/matters/matter-delivery.ts`.
4. A failed read is never a change: `schedules.ts` (`schedule_record_observation`) → `memory/owner-requests/fix-owner-requests.ts`.
5. A spending check per task, in two strikes: `ledger.ts checkIn`, `runtime/index.ts` → `host/spending*.ts`, `agent-service/owner-requests/spending-stop.ts`.
6. No background model work at a bad moment: `proactivity.ts due()`.

## 2. How agents run (Nod), across every provider on the embedded T3 (`agent-service/runtimes/`)

1. Large tool results kept outside the context, with a head-and-tail preview and a size cap from the model's window: `src/providers/pi/context-output.ts`, `context.ts`.
2. Tool results wrapped as untrusted data, with the delimiter neutralised and a notice saying what the wrapper means: `src/shared/untrusted.ts`, `src/runtime/untrusted.ts`.
3. A dangling tool call closed as "interrupted, outcome unknown" before resume, skipping aborted or failed answers: `src/providers/pi/checkpoint.ts`.
4. Compaction thresholds from the model's window: `pi/context.ts`.
5. A rate limit is never taken for an overflow: `patches/` (pi-ai).
6. Background work pauses on a failing provider, per model, saved to disk; the owner's asks still try; a silent model times out: `server/models.ts failureWindow`, `providers/pi/models.ts`.
7. A turn stops after repeated invalid calls of one tool, resetting on success: `runtime/index.ts toolProgress`.
8. A guard around every tool call: `runtime/index.ts` (guard).
9. A message arriving mid-turn is queued with its wrapper sentence: `runtime/prompt.ts steeredInstruction`, `server/thread.ts`.
10. The owner's context added to every request, outside compaction: `providers/pi/index.ts` (`nod-owner-context`).
11. Only the last few images kept in context: `checkpoint.ts keptImages`.

## 3. How agents behave toward the owner (Nod)

1. A refusal beats a grant, and a later correction changes only what it addresses: `src/server/owner-instructions.ts` → `memory/matters/instructions.ts`, and every reader of instructions (`agent-service/owner-requests/gate.ts`, `host/owner-requests/owner-request-push.ts`, `memory/owner-requests/owner-request-problems.ts`).
2. Helpers lose parent-only tools, on every runtime: `src/runtime/tools.ts parentTools`.
3. `finish_assignment` refused while the owner's update is unread: `src/server/tasks.ts` (`revision`) → `agent-service/registered-agent-tools/turn-refusal.ts`.
4. Working-line rules, in code, for every line the owner sees: `src/server/activity.ts`, `src/shared/task-ack.ts` → `agent-service/main-session/main-session-lines.ts`, the agents' `doing` line.
5. Reactions both ways, read back as feedback: `src/server/agent-reactions.ts` → `agent-service/main-session/thread-entries.ts`.
6. Already Life's (verify they still hold): idempotent wakes, a stranded turn never replayed, approval bound to the exact content and used once, the owner's words as the only authority (`hisWordsIn`).
7. An action log: each act with the owner's words that allowed it (`usage_get`).

## 4. The attention system (Nod's proactivity)

Life: `memory/attention-*.ts`, `agent-service/wakes/arrival-route.ts`, the attention prompts, `scripts/eval-matters.ts`. Nod:
`src/server/proactivity.ts`, `src/shared/proactivity.ts`, `src/server/preferences.ts`, `evals/src/proactivity.ts`.

1. Screening, bounded input, re-screen when the owner's rules change.
2. Matter identity: key, primary source record, revision.
3. The state machine and closures.
4. The interrupt decision: offer + strong evidence + impact, delivery time, quiet hours, the high-impact deadline exception, pending delivery.
5. Notified versions: no repeat ping.
6. Closure on a fresh re-read of the cited records; every open matter re-checked in time.
7. Learning from feedback: useful, not useful, dismissed, a wrong closure rejected, "catch this next time".
8. The open-matters index sent to the model: bounded, relevant only.
9. The population eval (`summarizePopulation`), with committed fixtures, used as a gate.
10. Deletion.

Also check the live log counts: items per run, matters per run, run time, runs that never end.

## 5. Switching between runtimes (Cindy)

Life: `agent-service/runtimes/`, `agent-service/moves/agent-moves.ts`, `agent-service-reads/move-read.ts`. Cindy: `packages/maker-core/src/agents/`,
`sessionAgentSwitchHandler.ts`, `agentHandoff.ts`, `codex/app-server/client.ts`, `maker-ipc/agent-input-coordinator.ts`.

1. Each provider driven through its native protocol (Life: through the embedded T3's provider adapters).
2. One warm server for every turn, no cold start per turn (Life: the one embedded T3 child).
3. One MCP bridge for every runtime, no keyless route.
4. A capabilities object in place of branches on runtime names.
5. Parked sessions reused, with an age and model watermark.
6. A delta handoff with no model-written summary.
7. A fallback that never overwrites: a fresh session when a resume fails, no permanent move.
8. One config folder per pi session (no settings race).
9. Bash without secrets, on every runtime.
10. The guard in each adapter, re-verified at each start.
11. Input coordination: steer or queue mid-turn.

## 6. Never repeating an action; stopping runaway work (Nod, Cindy)

Nod: `src/server/thread.ts`, `tasks.ts`, `trust.ts` (`outside_action_at`, `fence_token`, leases). Cindy: `loop-guard.ts`,
`tool-loop-review.ts`, `session.ts` (stall), `schemaMigrationBootIdentity.ts`. Life: `agent-service/` (`agent-service-cycle.ts`, `wakes/wake-due.ts`,
`assignments/assignment-writes.ts`, `agent-turns/settle-agent-turn.ts`, `agent-turns/recover-agent-turns.ts`, `agent-tool-mcp.ts`), `core/lock.ts`.

1. Turn fencing: a stale run's late calls are refused.
2. A turn that acted outside is marked uncertain and never retried blind.
3. A time limit on every begun turn.
4. The tool-loop guard: repeats, a hard stop, search rotation.
5. The stall watchdog.
6. Spending visible and stopped on every runtime.
7. Lock reclaim keyed on the boot session.
8. Pending handed steps survive a restart.

Trace concretely: can one yes from the owner drive two payments? Can an agent loop for hours?

## 7. Security and memory (Nod, Cindy)

1. The isolated trust check: `$NOD/src/server/trust.ts`, `trust-basis.ts`; `$CINDY/packages/maker-core/src/agents/shared/auto-review.ts` → `agent-service/runtimes/send-guard.ts`.
2. Login codes, magic links and password resets withheld from agents and connector reads: `src/server/mail-check.ts` → `core/redact.ts`.
3. The owner-started gate: content-woken turns get weaker powers: `src/server/owner-started.ts`.
4. Prompt-injection evals: WhisperBench, pass/fail.
5. Aggregate recall for "how many" and "every time" questions: `src/server/memory-recall.ts` → `memory/search/search.ts`.
6. Credential handover without the model seeing secrets: `vault*.ts`, `$CINDY input-handoff.ts`.
7. Learned procedures: `learned-skills.ts`.
8. Wake checks with no model: `tasks.ts wakeCheck`.

## Not taken (score n/a)

- A hard monthly spending cap: the owner chose a soft one (23 Nov, `docs/product.md`).
- pi's SDK in process, CodeMode, the Docker sandbox, Nod's trained classifier, settings pages, Nod's memory (`nod.md` "No").
- Repeated statistical gates on evals: a pass/fail set is enough for one owner.
- Suggested asks on agent cards (Nod `schedule-ideas.ts`, Life's card `follow`): the owner chose to drop them
  (3 Dec, #2006).
- Page watching for outside or paired agents (his T3 sessions on `events/poll`): Life's waits cover only what Life
  itself reads; such an agent watches pages with its own harness (the owner, 4 Dec).
- No background model work at a bad moment (area 1 item 6, and holding attention's own interrupts): the owner chose
  the card hold at the gate only (4 Dec); holding the work itself never caused a real problem.
- A default night or fixed quiet hours: the card hold rests on Focus, a meeting, a call, a recent phone check-in, or
  quiet hours he states himself (the owner, 4 Dec, keeping v4 verdict 12). Never score a night floor as a gap.
- Wake checks with no model (area 7 item 8): Life's waits cover only Life's own sources (the owner, 4 Dec); the page
  watch of #2024 is deleted.
- A spending amount or a default for it: the spending stop stays off until he sets an amount himself (the owner,
  4 Dec). Score area 1 item 5 and 6.6 on the code alone; never count the stop being off live as a gap.

## Owned by the owner's later plans (score n/a, 3 Dec)

These are separate features the owner will build later; never count them here.

- Trust & Safety Enforcement: area 7 items 1, 2 and 3 (trust check, login codes and links, owner-started gate).
- Execution Reliability: area 6 items 1 to 5, 7 and 8.
- Procedural Skill Memory, Aggregate Recall & Eval Rigor: area 7 items 4, 5 and 7.
- Zero-Secret Credential Handoff: area 7 item 6.

What is left to score in areas 6 and 7: spending on every runtime (6.6). Area 7 has nothing left to score.
