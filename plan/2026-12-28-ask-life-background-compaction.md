# Ask Life compacts between asks, never during one [DONE]

Created: 2026-12-28
Branch: t3/compaction-context-regressions

## Goal

The owner never waits for a compaction in Ask Life, and the first ask after one carries his full state.

Owner's ruling, 28 Dec 2026 ("ok let's enable that then and make it all plays nice with context injection full send"): one
exception to 17 Dec 2026 ("never add a size, idle or compaction rule of Life's"), for the main session alone: T3's
background compaction runs on Claude and its copy is swapped in while he is not asking. Accepted with it: it compacts from
about 240k tokens instead of 367k, so more often.

Measured on the live host, 21 to 26 Dec: 256 Claude asks, 16 compactions, all inside an ask, 31 to 148 s. Codex: none, its
own background compaction is already on.

## What is wrong today

- Patch 0011 keeps T3's background compaction off for Claude. Turning it on alone breaks:
  - The copy's process opens with Life's two tool doors. They are disarmed between turns, so its handshake is recorded as
    stray traffic (patch 0015), and the next ask must unload the session.
  - The copy opens without tool hooks, so without the send guard.
  - T3 swaps only at the start of an ask that would pass the limit, and drops the copy when the session unloads (20 min).
  - A swap does not say the host instructions again (patch 0016 does so only for a compaction inside a turn).
- Life hears a compaction only while it follows a run. One between asks would leave `main-told.json` claiming the session
  still holds what the summary dropped: the next ask would send changes against text that is gone.

## Decisions

1. **T3 patch 0018**, one setting `claudePreparedCompactionOnThreads` (thread id prefixes, default none; Life holds
   `life-main-`). For those Claude threads:
   - background compaction is on (else patch 0011's drivers decide, unchanged);
   - the copy opens without the host-armed doors, and one `PreToolUse` hook refuses every tool: it only summarizes;
   - 15 s after a completed run, once a copy is ready and no run is active or queued, T3 sends itself `/compact` marked
     `idleCompaction: "prepared"`, message id `prepared-compact:…`. Turn start swaps the copy in, with no model call. The
     15 s lets Life's own end of turn finish (its stop, the suggestion's 5 s, the 5 s quiet read);
   - that marked run never falls back to a native `/compact`: with no copy left it ends at once;
   - the swap forgets which host instructions were delivered, so the next prompt says them again.
   An ask sent meanwhile runs on the original session; T3 replays it onto the copy's tail. An ask sent during the swap
   queues behind it (it closes one process and writes a file).
2. **Life reads the compaction from T3 before it builds the digest.** `Runtime.session(ref)` gives the state and the newest
   compaction's id (a swap still running counts) from the one projection `state` already reads. `main-told.json` keeps the
   id it was told under; another id makes the digest whole. This also covers a restart that missed the event.
3. **A prepared swap is no unexpected run**: `talk` does not mark the thread dirty for a newest run whose message is
   `prepared-compact:…`.
4. `agentService.backgroundCompaction` (his existing setting) switches both; its words stop saying Codex only.
5. **Life stops only what a turn left behind** (found by the live test, 28 Dec). Life sent `thread.stop` milliseconds after
   every turn; T3's end-of-run checkpoint then rewrote the finished run as interrupted (327 of 372 main runs on the live
   host), and an interrupted run drops the copy. Without this, neither provider's copy could survive a turn. A main
   session that T3's projection shows quiet is now kept with no stop; a turn that left or delegated anything
   is stopped at once, before the up to 5 s wait for its suggestion, then unloaded; a quiet one is read again after it.

## Not doing

- No timer, size or compaction rule in Life's code: T3 decides when.
- T3's idle compaction stays off (Claude only, blocks an ask that arrives during it).
- Workers keep today's behavior. Pi stays off.
- The copy's tokens are not counted in a turn's spending: it runs between turns. Named in the rule file.
- T3's 30 s limit on copying a session's file stays: a made-up 66 MB session copies in 0.4 s, and the largest real one is
  63 MB.

## Accepted

- The copy needs one quiet moment (about a minute) between the session passing 240k and reaching 367k. One ask that adds
  the 127k by itself, or asks back to back that do before the copy is ready, still compact inside an ask. Replaying the
  rule over the 16 real compactions of 21 to 26 Dec, with a minute to prepare and 15 s of quiet: all 16 avoided.
- An ask sent in the second or two between Life's read and T3 starting a swap gets changes only; the next one is whole.
- An ordinary ask that is itself due to compact, with a copy ready and not yet taken, still takes it at its start (T3's
  own rule). It then has changes only, as after today's compaction inside an ask; the next one is whole. Refusing the
  copy there would bring back the 40 second wait.
- The first ask after a swap starts Claude's process again, as after 20 idle minutes today.

## Plan review (28 Dec, GPT-6.3 Astra: reshape)

- Ordinary ask taking the copy: kept on purpose, see Accepted.
- A swap inside a Life turn that still waits for a delegate: can't happen, the send guard refuses every helper on the main
  thread (`mainHelperRefusalOf`), and any active or queued run drops the swap.
- Turn start asks Claude to hand compaction over (up to 5 s if it does not answer): measured in the live test.

## PR review (28 Dec, GPT-6.3 Astra: two findings)

- An ask can still reach the limit while the copy is being made: true and accepted, see above. Holding or stopping his
  ask for the copy would be the wait this removes.
- The skipped `prepared` run had no turn start test: added (`claude_prepared_compaction_gone`, a T3 replay fixture).
- Recheck: leftovers ran on through the suggestion's wait before they were stopped: fixed (`warm-session-left-quiet`).

## Tests

- T3: a copy ready after a completed run is swapped once, later than 15 s; not while a run is active; an ask during
  preparation keeps the copy; no copy left means no native compaction; other threads and drivers unchanged; the copy has
  no host door and refuses a tool; host instructions are said again after a swap.
- Life: whole digest after a compaction it never heard, across a restart, and while a swap runs; only changes after that;
  an unexpected run still unloads, a prepared swap does not; words deleted since the session began still start a fresh one.
- Live: the real T3 and Claude, a session past the threshold, an ask during the copy and one after the swap.

## Callers and stored data

`Runtime.state` callers are unchanged. `main-told.json` is disposable. `SECURITY.md`: same words to the same provider,
now also between asks. Rule file, agent harness, docs-site page and glossary change with the code.

## Milestones

- [x] A01 T3 patch 0018, pinned and built
- [x] A02 Life: `session`, digest, `talk`
- [x] A03 Docs and rules, landed, checked on the running host

## Live proof (1.6.0 on the running host, 28 and 29 Dec)

- Landed as #6311 (`5c435693a4`), shipped in v1.6.0, running since 28 Dec 22:53 UTC.
- The first compaction since (run 73, 22:57:58 UTC) was a prepared swap between two asks: 0.5 s, 72 s after the ask
  before it ended. None was inside an ask. Before: 5 of 5 since 26 Dec were.
- The next ask (run 74) carried the whole digest, 41,251 characters; the one after it 263. `main-told.json` names run 73.
  Its first output came 1.8 s after it was sent.
- All 7 asks since ended `completed`. Before: 34 of 53 runs since 26 Dec ended `interrupted`.
