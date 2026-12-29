# Life says when an agent's move fails or it can't run [DONE]

Created: 2026-12-28
Updated: 2026-12-29
Branch: `t3/notify-agent-move-failures`

**Goal (the owner, 28 Dec 2026):** "if an agent's move fails or it can't run, Life tells you once, in plain words, with the reason."

## What happened (read from the live store and logs, read-only)

- One agent's folder was missing after Life moved computer. T3 refused every start (`WorkspaceRootNotExistsError`): 383,233 refusals on 3 agents in two days, about 273,000 on this one. #6356 fixed that cause; every active agent's folder is there now, and its first start after was fine.
- Such a refusal is `PrePromptCancelled` with no classified reason. `runAgentTurn` rolls the claim back (no turn row), `wake` ignores it, the next tick tries again. No log line, no failure counted, nothing told.
- The four turns marked `cut` are only the starts in flight when the helper restarted. The first one ended the move by accident (`advanceStarting` reads any ended, unbegun turn as "did not start"). Without that restart it would still be "starting": in requests-only mode the 30-minute limit counts from a first turn row, which a refused start never leaves.
- `fail` in `agent-moves.ts` only logs. `afterFailure` also returns in silence when a matter's retries are spent and none began.

## Changes (as built, after the review)

1. **One record per agent**, `cannot_run:<agent>` in the store's `cursor` table (`agent-service-reads/cannot-run.ts`): why, since when its starts are refused, when he was told. From the first refused start or failed turn until a turn of it runs to its end. A restart loses nothing. No table, no schema change.
2. **One notice** (`agent-turns/cannot-run-notices.ts`): on his thread, with one push that obeys Only what I ask. Told when every start was refused for 10 minutes, or when a turn's retries are spent. Two refusals over an hour apart are two outages.
   - A whole AI down (signed out, over its limit, unreachable) is told once for all its agents. A model or account of one agent's own, or a missing folder, is that agent's.
   - Work he handed on is told in its own conversation instead (`tellStillFailing`), a reminder on its own line. A first turn that never began is the answer to whoever started it.
   - Once told, a start is tried once a minute.
3. **A failed move** is told in the write that fails it, with the same reason: what moved, where it stays, why. Silent for `replaced`, `stopped`, `matter_closed`. While a move is under way its agent is not told apart. A setting's switch refused with no one waiting for the answer is told too.
4. **Refused starts count toward a move's 30 minutes**, in requests-only mode too, so it rolls back. A turn cut by a helper restart no longer fails it; the 30 minutes run from its first try.
5. **An agent's health says why** (`agentHealthOf`, read by `read_registered_agents`) once he was told, so Ask Life sees it too.

**Reason, never raw error text:** its folder is missing; the classified refusal's words (`presentPrePromptRefusal`); the provider's limit words; else "Something went wrong on your computer before it could start."

**Why code writes the notice, not a model:** the AI may be the thing that is down, and "told once" is a guarantee. Why it happened and what to do next stay Ask Life's judgment, on the reason in the read and the raw error in Life's log.

## Not doing

No settings, no new screen, no card, no model call. No notice for a refusal at the ask itself: the asker gets it as the answer. (`change_registered_agent` now waits for the agent service's yes or no on a move, as on every other change: it used to answer "asked" before the refusal.)

## Checks

`agent-turns/cannot-run-notices.test.ts`: the original case (a switch, a missing folder, both modes) and different ones (a matter's move to a signed-out AI, a model gone, retries spent), told once over many ticks, again only after a turn ran, silent before 10 minutes, on Stop and on a cut. `handoff-on-matter.test.ts`: handed work told in its own conversation. `setting-runtimes.test.ts`: a refused setting switch, a worker's too, and silence while the same switch is under way.

## Milestones

- [x] Plan reviewed · P01 (reshape: the corrections below)
- [x] Built with tests · B01
- [x] Reviewed and landed · L01 (#6387, #6398, #6403). Read live on 29 Dec, after 2 h 38 min on 1.7.3 (20 turns; 86 since that morning's update): no refused start, no failed move, no notice. No real failure has exercised it yet; the tests above cover those.
