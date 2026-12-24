# Systemic Fix: Per-Assignment Worker Sessions & Unhobbled Overlap Visibility

**Date:** 2026-12-24 (Rev 2 — reshaped after Astra + Neon council review)  
**Exposure:** Strict (`agent-service` session resumption + `reads`/`full` trust boundary, `SECURITY.md`, `.claude/rules/agent-service.md`)

## Problem (verified on live `agent-service.sqlite` + T3 `statev2.sqlite`, 24 Dec 2026)

A single worker profile hosts multiple open matter assignments. Two harness flaws cause duplicate T3 threads, context/cache thrashing, and competing work:

1. **One `agent.session` slot shared across all assignments (`recordSession` + `resumedSessionOf`):**
   - `canResumeWork` enforces that a conversation belongs to one assignment/matter, yet `agent.session` holds only one live session per agent.
   - Whenever a shared worker switches from Matter A to Matter B (or runs a `reads` turn on Matter C), `recordSession` ends the agent's previous open session (`why_ended = 'fresh'`), forcing Matter A to cold-start a new T3 thread on its next wake.
   - For `reads` turns (`power === "reads"`), `recordSession(..., isReads = true)` immediately ends the session (`why_ended = 'reads'`) on start, and `resumedSessionOf` requires `power === "full"`. Even two wakes 60s apart on the exact same assignment spawn two separate cold `life-reads-*` threads.

2. **Workers are blind to sibling open matters on the same chat:**
   - Multiple open matters watched the same chat, woke the shared worker on the same messages, and drafted competing cards.

## Systemic Fix (Rev 2 — Ponytail Ultra + Unhobble)

### Part A — Per-assignment session reuse (one open session per assignment, rotated on power change)
1. **Schema (`store-step.ts`):** Add one immutable column `is_reads integer not null default 0` on `session` (and one small forward step with backup, backfilling `is_reads = 1` where `why_ended = 'reads' or ref like 'life-reads-%'`).
   - `isReadsSession(db, agentId, ref)` checks `is_reads = 1 or why_ended = 'reads' or ref like 'life-reads-%'`. It never loses track of a `reads` session even when `ended_at` is null or `why_ended` later changes to `'fresh'`, `'runtime'`, `'full'`, etc.
2. **Candidate lookup (`resumedSessionOf` in `wake-due.ts`):**
   - Exclude judged reminders (`s.reminder_id !== null`) — reminders always start fresh so `readReminderPacket` always runs.
   - Resolve the candidate session for `(s.agent_id, s.id, a.runtime)` from the assignment's latest **open** session (`session.ended_at is null` and `session.runtime = a.runtime`) that has a prior begun turn on `(s.id, s.matter_id)` (enforced in `canResumeWork` even when `requestedWorkSince()` is undefined).
   - Require exact power-kind match: `power === "reads"` iff `isReadsSession(db, s.agent_id, candidate)` is true. Any power flip (`full ↔ reads`) returns `null` (forces a fresh session of the new kind, avoiding dual-conversation `handedSteps` drift).
   - Still enforce `isSessionClearOfDeletions(db, s.agent_id, candidate)` and `canResumeWork`.
3. **Probe & active-session binding (`wake-due.ts`, `run-agent-turn.ts`, `steer-running-turns.ts`, `settle-agent-turn.ts`):**
   - Do **not** probe `runtime.state(a.session)` before knowing the assignment's candidate. Inside `dispatchWake`, probe `runtime.state(candidate)` on the **assignment's** candidate session: if `"running"` throw `SessionLive` (clean rollback); if `"gone"` fall back to fresh.
   - `claimAgentTurn` claims with `session: null` (or binds when dispatched). When a resumed turn dispatches (`runtime.send`), record/bind `turn.session = candidate` and update `agent.session = candidate, agent.link = link` (so active steering, cancellation, `deleted-content-sessions` `lastEnded`, `matterWorkOf`, and `tryRemind` all target the live running turn's session).
   - In `steerRunningTurns`, `tryRemind`, and `finishLaunchedTurn`, resolve the target session from `turn.session ?? a.session`.
   - In `recordSession`, only end prior open sessions belonging to the **same assignment** (for worker assignments: `ref in (select distinct session from turn where assignment_id = ? and session is not null)`), never sibling assignments' open sessions on the same agent. Keep main-session behavior unchanged (`role === "main"` ends all open sessions of the main agent as before).
4. **Runtime switches & rollbacks (`agent-session-writes.ts`, `move-read.ts`):**
   - `parkedSessionOf` explicitly excludes `is_reads = 1` sessions so a runtime switch-back never reopens a `reads` session as a full session, and restores `model`/`options` from the parking move (`recordMoveRuntimeOrigin`) independently of which parked session wins.
   - `tryRemind` after restart continues to check `isReadsSession(db, curAgent.id, session)` (now backed by immutable `is_reads = 1`) and refuses/keeps `reads` power before credential issuance.

### Part B — Same-assignment `reads` thread reuse *(owner approved 24 Dec 2026)*
- `recordSession(..., isReads = true)` sets `is_reads = 1` and leaves `ended_at = null` (instead of immediately ending with `why_ended = 'reads'`), ending only any prior open session of that **same assignment**.
- Same-assignment `reads → reads` wakes reuse that assignment's `life-reads-*` thread.
- Cross-kind isolation (`full ↔ reads`) remains enforced in 3 independent layers:
  1. `resumedSessionOf`: strict `power === "reads"` ↔ `isReadsSession` match; power flip rotates to a fresh session.
  2. `resolveT3ThreadId` (`t3-turn.ts`): refuses cross-kind resume by `READS_THREAD` prefix.
  3. `send-guard.ts` (`readsRefusalOf`) + `agent-tool-server` (`reader` role) + `hostedWebSearchOffThreads`.
- Update `SECURITY.md` ("Agents") — including residual risk that untrusted text from Wake 1 remains in that assignment's read-only thread on Wake 2 — and `.claude/rules/agent-service.md` in the same PR.

### Part C — Dropped from this PR (owned by PR #5321)
- Sibling-matter / chat overlap visibility is owned by PR #5321 (`t3/ask-live-conversation-fix`, `chatContextLinesOf` in `chat-context.ts`, which folds in `scopeRefusalOf` and stranger-sibling exclusion on `full` turns). This PR ships Parts A + B cleanly with zero overlap.

## Verification Plan
1. **Session reuse & isolation tests:**
   - Multi-assignment worker: A (`full`) → B (`full`) → A (`full`) resumes A's thread without ending B's; `turn.session` and `agent.session` follow the active turn; steering and `tryRemind` target the active turn's session, never the sibling's.
   - Mixed-power isolation (Strict): A (`full`) → B (`reads`) → A (`full`) resumes A's full thread; A (`reads`) → A (`full`) rotates to a fresh full thread (never resumes `life-reads-*`); A (`full`) → A (`reads`) rotates to a fresh `life-reads-*` thread (never resumes full).
   - Same-assignment `reads` reuse: B (`reads`) wake 1 → wake 2 reuses B's `life-reads-*` thread; `isSessionClearOfDeletions` forces fresh after a deletion.
   - Restarted nudge on `reads` session whose assignment became `full`: stays `reads` (`read-only-reminders.test.ts`).
   - Runtime switch & rollback: `parkedSessionOf` never reopens an `is_reads = 1` session.
   - Judged reminder (`s.reminder_id !== null`): always starts fresh (`readReminderPacket` runs).
2. **Sibling-matter visibility tests:**
   - Both fresh (`readAgentTurnContext`) and resumed (`resumedRecordOf`) include matching same-chat siblings + visible open cards as `sibling_matters` data; hidden, deleted, out-of-scope, and (on full turns) unauthorized stranger siblings are excluded.
3. **Existing gates:** `bun test` on `apps/server/src/agent-service/` + `apps/server/src/agent-service-reads/` + `scripts/gates/imports.test.ts` + `scripts/gates/data-migration-gate.test.ts`.
