# Turn phone updates on for Windows

**Goal:** a paired phone can update a Windows computer. If the update fails, Life either comes back on the previous version or keeps running and can be updated again. Nobody has to edit a file to get out.

**Not in this plan:** the Mac switch (its own items in [#4669](https://github.com/eric-edouard/life/issues/4669)). Shared code below also runs on the Mac, whose switch stays off.

## Decisions

1. **A parked update stops nothing.** `manual` and `repairNeeded` are terminal: the watcher has exited and never puts the previous app back. Refusing to convert then protects nothing, and today no version starts again. So startup admission treats them like the other settled phases, exactly as an update approved at the computer, which has no watcher at all.
   - The refusal in `startup-admission.ts` goes. The gateway's 5 s retry stays paused while parked, so a conversion that keeps failing is not hammered.
   - It is still reported to the developer once (`reportParkedUpdate`).
   - When admission then succeeds, it moves `transaction.json` into that attempt's folder. No journal means a clean slate: the next offer, the desktop prompt and the arming script all work without a new rule.
   - A conversion that fails again leaves the journal, the diagnostic gateway and the phone's "needs attention" as they are now. A corrective release installed at the computer then starts normally.
2. **A leftover or unreadable journal heals itself on Windows.** The supervisor, before admission, starts the recovery script again when a journal exists and isn't settled. The script's own lock makes a second one exit at once. When the script can't read the journal, it moves it aside, logs it and stops; nothing could have restored from it. The journal is flushed to disk on each save, since a power cut is the likely cause.
3. **One gate for commands.** `buildProgram`'s `preAction` refuses every command while `isBeforeWriteBoundary()`, except `app`, `admit`, `gateway` and `agent-service migrate`. Reads are refused too: the window is short and a list of pure reads would rot. The check in `voiceRun` goes. The gateway's local port answers 503 to anything but GET in that window.
4. **Rehearse a real shape change.** The Windows recovery job builds N+1 from a checkout with one harmless line added to a file in the rollback shape, so its shape differs from N's. Expected results change: a late crash after the boundary parks and never rolls back. Rollback is proven before the boundary instead.
5. **Turn it on.** `recoveryProven` is deleted on Windows, not set to true, together with the workflow step that flips it. That also puts updates accepted at the PC under recovery, as the code already intends.

## Proof
- Unit: parked + working stores starts and clears the journal; parked + failing store stays parked and reports once; the previous version starts from `manual`; each allowed and refused command; local POST refused and GET answered.
- Windows runner, recovery mode: rollback before the boundary; failure after it parks; **then the broken store is put back, Life restarts, serves, and is offered the next update**; an unreadable journal is moved aside at start.
- Windows runner, desktop mode, now under recovery: accept at the PC ends in `updated`.

## Order
1. PR A: decisions 1 to 4, switch still off.
2. PR B: decision 5, after PR A's rehearsals pass and an independent review clears it.

## Risks
- Retrying a conversion that half finished. Every store step is a transaction or a whole-file write with a backup, and must be safe to run twice (`memory.md`, category C). That already holds for updates approved at the computer.
- Windows packages stay unsigned, so the feed's SHA-256 is the only proof of origin. Unchanged by this plan.
