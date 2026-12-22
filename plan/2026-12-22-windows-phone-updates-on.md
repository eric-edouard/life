# Turn phone updates on for Windows

**Goal:** a paired phone can update a Windows computer. If the update fails, Life either comes back on the previous version or keeps running and can be updated again. Nobody has to edit a file to get out.

**Not in this plan:** the Mac switch (its own items in [#4669](https://github.com/eric-edouard/life/issues/4669)). Shared code below also runs on the Mac, whose switch stays off.

## Decisions

1. **A parked update stops nothing.** `manual` and `repairNeeded` are terminal: the watcher has exited and never puts the previous app back. So startup admission converts as it does after an update approved at the computer, which has no watcher at all.
   - It still tells the developer once (`reportParkedUpdate`). A conversion that keeps failing is retried on the usual loops, as today without a journal; the store's backup is reused.
   - Once Life is admitted, the Windows supervisor's heartbeat moves `transaction.json` into that attempt's folder (`clearParkedUpdate`), so the next update is offered without a restart. If the previous version is the one running, the failed release stays marked as failed.
2. **A leftover or unreadable journal heals itself on Windows.** Before admission, the supervisor starts the recovery script again when a journal isn't settled. The script's lock makes a second one exit at once. The script moves a journal aside only when it was read, makes no sense and an app is installed; otherwise the journal and the login entry stay. Each save is flushed to disk.
3. **One gate for commands.** `buildProgram`'s `preAction` refuses every command while `isBeforeWriteBoundary()`, except `supervise`, `app`, `admit`, `gateway` and `agent-service migrate`. The check in `voiceRun` goes. The gateway's local routes need no gate: setup, the only one that changes a store in the rollback shape, is refused until admission on Windows. The Mac settles this in its own work.
4. **Rehearse a real shape change.** The recovery job builds N+1 with one harmless line added to a file in the rollback shape.
5. **Recovery fits the disk.** Arming deletes the app copies of earlier attempts and keeps their records. `mayOffer` asks for the space the script asks for, so a PC short of space keeps today's direct update.
6. **Turn it on.** `recoveryProven` is deleted on Windows, with the workflow step that flips it. That also puts updates accepted at the PC under recovery.

## Proof
- Unit: a parked update converts again and reports once; the journal clears only when parked; every command allowed or refused at the gate; on Windows, the script's journal reading and cleanup.
- Windows runner, recovery mode, between two store shapes: N+1's supervisor starts but can't reach the boundary, recovery is killed, Life resumes it, N comes back; a failure after the boundary parks; the store is readable again and the update clears without a restart; a full update ends in `updated` with one app copy left; a corrupt backup and an unreadable journal are contained.
- Windows runner, desktop mode, once under recovery: accept at the PC ends in `updated`.

## Order
1. PR A: decisions 1 to 5, switch still off.
2. PR B: decision 6, after PR A's rehearsals pass and an independent review clears it.

## Risks
- Retrying a conversion that half finished. Every store step is a transaction or a whole-file write with a backup, and must be safe to run twice (`memory.md`, category C). That already holds for updates approved at the computer.
- Windows packages stay unsigned, so the feed's SHA-256 is the only proof of origin. Unchanged by this plan.

**Reviewed 2026-12-22** (independent, `fe39898ae6`): reshape, five blockers, all folded in above with the reviewer's own fixes (`supervise` at the gate, clearing without a restart, old copies, disk space, never moving a journal aside without an app).
