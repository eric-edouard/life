# Agent work overview (21 Dec 2026)

Goal: the owner always knows what Life's agents are doing in the background. A glass pill floats above the Life tab's
field while any agent other than the main session runs a turn; tapping it zooms into a page of what is running.

## What exists

- Main session = role `main`, the Life tab's chat (`agent-service/main-session/main-session.ts`). Excluded.
- A running worker turn = `turn` row with `ended_at is null` (`openTurn`, `agent-service-read.ts:250`), its matter,
  the agent's quiet line (`doing` ≤ 80 chars + `eta`, `quietLineOf`).
- T3 already normalises Claude `TodoWrite`/`TaskCreate` and Codex `update_plan` into a `todo_list` plan
  (`steps[{text, status: pending|running|completed}]`) in the thread projection's `plans`. Life drops it today
  (`t3-wire.ts` skips it; worker `send` has no listener).
- Phone: zoom push via `door.open(_, zoomFrom:)` + `OverlayPage`; toast motion `Motion.toast` + `ToastTravel`.

## Server (one read, no writes; reviewed by Fable 21 Dec, PASS WITH CHANGES, all taken)

1. Agent service: `t3-wire.ts` maps `plan.updated` (todo_list). The worker turn's stream listener (today
   `talk(..., () => undefined)` in `t3-runtime.ts`) keeps, for the open turn only, `{done, total, running}` from
   plans whose `runId` is that turn's run; reset at turn start, cleared at turn end. Stored in a small
   `turn_plan` table of the agent service store (schema only on a fresh install; no data converted).
2. `agent-service-reads/`: `turnPlanOf(db, turn)`, beside `quietLineOf`.
3. New connector status read `read_agent_work` (his token only, versioned `ifNot`), a slim projection of the same
   rows `agentsNow` uses, no people/matter-book/spending reads:
   `{ running: AgentWork[], finished: AgentWork[] }`,
   `AgentWork = { agent, matter?, title, doing?, steps?: {done, total}, eta?, since, isSilent, isStarting, endedAt? }`.
   - Every active non-`main` agent with an open turn. `title` = matter title, else the brief's first line.
   - `doing` = the running step's text, else the quiet line's `doing`.
   - `isStarting`: claimed, not begun; `isSilent`: `flagsOf(...).silent` (ring goes static, not spinning forever).
   - `finished` = turns ended in the last 10 min. Agent and model names never cross.
4. Docs: `docs/status-reads.md`, glossary (`agent work overview`), `docs/product.md`.

## Phone

1. `AgentWorkStore` polls `read_agent_work` (with `ifNot`) while the app is foreground, never in the background: 10 s while anything runs, 30 s otherwise,
   and once after each main-session answer (handing work starts a turn).
2. `AgentWorkPill` inside `RootView.bottomBar`'s existing VStack above `AskField` (no new layer: `RootView` is
   held by `scripts/gates/thread-covers.test.ts`), only when `door.selectedTab == .life`, not over `.file`,
   `.artifact` or `.agentWork`, hidden while `isAsking`: up to 3 overlapping `WorkRing`s +
   label (one agent: its `doing`/title; more: "N agents working"). 44 pt tap target. Glass via `Glass.bar`.
   Enters/leaves with `Motion.toast` and the toast's travel mirrored upward from the bottom (`ToastTravel` moved to `LifeUI` with an edge);
   Reduce Motion cross-fades.
3. `WorkRing`: steps → `done/total` arc in `ai`; no steps but `eta` → elapsed/eta capped at 90 %; else a short
   spinning arc (static under Reduce Motion). Finished → `ok` check.
4. New `OutsideThread.agentWork` (with its `TabbedPage` mapping), pushed with `zoomFrom` the pill (`OverlayPage`). Page "Working on": a row per
   running item (ring, `ai` title + `↗` opening its matter, `doing`, "Step 3 of 5 · 6 min"), then "Just finished".
   Empty: "Nothing running." The page stays live on the same poll.

## Proof

- Server: tests for the read (main excluded; plan steps; quiet-line fallback; finished window; a second turn on the
  same thread with no new list shows no steps; a plan from another run ignored) on made-up data.
- Phone: unit tests for ring progress and pill label; live check on simulator in light and dark with a real worker
  turn that writes a todo list; independent visual review (`surfaces.md`).

## Not doing

Push/live stream for progress (poll is enough for minutes-long work), T3 subagent children as separate rows, cost or
model shown, a Mac surface.
