# Life says when an agent's move fails or it can't run [REVIEWING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: `t3/notify-agent-move-failures`

**Goal (the owner, 28 Dec 2026):** "if an agent's move fails or it can't run, Life tells you once, in plain words, with the reason."

## What happened (read from the live store and logs, read-only)

- One agent's folder was missing after Life moved computer. T3 refused every start (`WorkspaceRootNotExistsError`): 383,233 refusals on 3 agents in two days, about 273,000 on this one. #6356 fixed that cause; every active agent's folder is there now, and its first start after was fine.
- Such a refusal is `PrePromptCancelled` with no classified reason. `runAgentTurn` rolls the claim back (no turn row), `wake` ignores it, the next tick tries again. No log line, no failure counted, nothing told.
- The four turns marked `cut` are only the starts in flight when the helper restarted. The first one ended the move by accident (`advanceStarting` reads any ended, unbegun turn as "did not start"). Without that restart it would still be "starting": in requests-only mode the 30-minute limit counts from a first turn row, which a refused start never leaves.
- `fail` in `agent-moves.ts` only logs. `afterFailure` also returns in silence when a matter's retries are spent and none began.

## Changes (all in `agent-service/`)

1. **One notice, two writers** (`agent-turns/tell-agent-trouble.ts`): an entry of Life's own on his thread plus one push, in the caller's transaction. "Once" is `thread_entry.ask_key` (`insert or ignore`), as for host updates: no table, no schema change.
   - Move failed: key `move_failed:<ask>`. "“House” couldn’t switch to Claude. It’s still on ChatGPT. <reason>" Written by `fail` with the failure, so a rollback and its notice commit together. Silent for `replaced` and `stopped` (his own acts) and `matter_closed` (nothing left to move).
   - Can't run: key `cannot_run:<agent>:<id of its last begun turn>`, so once until a turn begins. When the whole AI refuses (a classified refusal, a provider failure), the key names the runtime and its last begun turn instead: one notice for all its agents.
   - Work he handed on from his thread keeps its own reply there (`tellStillFailing`), never both.
2. **Refused starts are remembered** (`agent-turns/refused-starts.ts`, in memory per store): since when, the last try, why. Reset by a start that goes through, or 5 minutes without a try. The first is logged with its raw error.
   - Told after 10 minutes unbroken (as reminders already are, `UNCHECKED_AFTER_MS`). An agent whose move is still starting is not told apart: its move's failure says it.
   - After that, tried once a minute instead of every tick.
   - A reminder's refused start tells through `tellUnchecked`, as a blocked AI does.
3. **A refused start counts toward the move's 30 minutes** in requests-only mode, so the move rolls back.
4. **A turn cut by a helper restart no longer fails a move**: it is owed again (`TurnOutcome`), the 30 minutes still bound it.
5. `afterFailure`'s silent return (retries spent, none begun) tells too.
6. **Ask Life can see it too.** An agent's health (`agentHealthOf`, read by `read_registered_agents`) says "broken" with the same reason while its can't-run notice stands, read from that notice. Today it says only "Its deadline passed with no turn." The model then decides what to do; no prompt rule, no scripted repair.

**Reason, never raw error text:** its folder is missing; the classified refusal's words (`presentPrePromptRefusal`); the provider's limit words; else "Something went wrong on your computer before it could start."

**Why code writes the notice, not a model:** the AI may be the thing that is down, and "told once" is a guarantee. Why it happened and what to do next stay Ask Life's judgment, on the reason in the read and the raw error in Life's log.

## Not doing

No settings, no new screen, no card, no model call. No notice for a refusal at the ask itself: the asker gets it as the answer.

## Checks

- Input classes at `wake`: started, busy, `SessionLive`, cancelled by Stop, unclassified refusal, classified refusal, runtime blocked, reminder. Only the refusals tell.
- Tests through `wakeDue` and `advanceReassignmentsAndRuntimeSwitches`: the original case (switch, missing folder, requests-only mode) and a different one (matter move that never starts; a signed-out AI with two agents: one notice). Told once over many ticks and a helper restart; again after a turn began; the agents read gives the reason meanwhile and drops it after; nothing before 10 minutes, on Stop, `replaced`, or a cut.

## Milestones

- [ ] Plan reviewed · P01
- [ ] Built with tests · B01
- [ ] Reviewed and landed · L01
