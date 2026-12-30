# Main's Linux tests run all day, and red ones are repaired [DONE]

Created: 2026-12-28
Branch: t3/main-tests-watch
Work-Outcome: a merge that breaks main's server, voice or static checks is found within about 20 minutes and repaired, even while the promoter is busy with a frozen batch, and no merge ever waits for it.

## Why

- The owner approved this on 28 Dec: "Keep `main` continuously repaired in the background (zero PR wait): run Linux server tests + Swift lint on `main` pushes (concurrency-cancelling older runs) and auto-repair", and asked again that evening: "do the main continuous test". #6258 shipped only a 10-minute promotion cadence, which does nothing while a batch is being repaired.
- 28 Dec: three batches in a row failed server tests, each on breakage that had landed while the one before was frozen.
- He refused a gate on each merge: 7 minutes is too slow at about 270 merges a day.

## Design

A third lane of `tools/release-main.sh`: `tick tests`, its own LaunchAgent (`<label>-tests`, every 2 minutes) and lock. That script runs main's own code, so this works as soon as it lands, not after a promotion. Its own lane because the computer lane holds one process for up to 45 minutes during a Mac build. It ends before any release code, touches no checkout, and runs held or busy, like the crash watch. It does nothing on a parked Mac.

Each tick makes bounded calls only (`timeout`), and a failed one ends the tick with nothing changed:

1. **Read.** Main's tip from the remote (`git ls-remote`, no fetch) and the newest 30 dispatches of `portable.yml` on `main` whose title is exactly `Main Linux watch`. Only our own title counts, so an unrelated run of the same commit, filtered or of another group, is never read as proof. A title also turns off the workflow's proof reuse, so every run really tests.
2. **Sort.** Unfinished: a run is active. `success`, `failure` or `timed_out`: conclusive. Anything else (cancelled, startup failure): inconclusive, as if it had not run.
3. **Repair.** The newest conclusive run failed: start ONE coordinator through `LIFE_RELEASE_AGENT` (role `coordinate`), and keep its time and thread in `tests.repair`. Still red 2 hours later: start another, whose brief names the earlier thread and says to read it first and stop if it is still working. A launch that fails keeps the earlier mark and is tried again after 10 minutes, since a timed-out launcher may still have started one. The coordinator's job ends at the first green run after its fixes, not at a merged PR: a fixed static failure can uncover server ones the same run had skipped. Only a success removes a standing mark: a cancelled run after a red one hides nothing.
4. **Run.** No active run, and main's tip has no conclusive run: dispatch `portable.yml --ref main -f group=linux -f title='Main Linux watch'`. One run at a time, always the newest commit, never cancelled by us: at a merge every 5 minutes and about 10 minutes a run, cancelling would mean never finishing. That is the one change to the approved wording. An inconclusive tip runs again.

`status` prints one line: the last conclusive result, its commit, and the repair thread while red.

The brief names the run, the commit and the last green commit, asks for fixes on main through normal reviewed PRs, says to reuse an open PR for the same cause, never to weaken a check, and that a frozen batch and its candidate belong to the promoter's coordinator.

Not in scope: a merge gate, a mail, Mac or Windows suites, and any use of these runs as promotion evidence.

## Risks

- **Two agents on one failure** (this and a batch's coordinator). The brief says to look for the open PR first; both land through main.
- **Model spend:** at most one coordinator per 2 hours while red.
- **Hosted capacity:** Linux only, one run at a time.
- **A lost dispatch:** the next tick sees no run for the tip and tries again. GitHub listing a new run late could start a second one: the workflow's concurrency group queues it and it costs one run.

## Proof

- Fixture tests on the real script, with stub `gh` and launcher: dispatches an untested tip with the exact title; not while one runs; not when the tip is tested; an unrelated green run on the same commit does not count; a cancelled tip runs again; a failure starts one coordinator and a second tick none; after 2 hours the next brief names the first thread; a cancellation after red keeps the mark; success clears it; a failed launch keeps the first thread for the retry's brief; red, then a different red, then green stays with one coordinator; `gh` failing changes nothing; works while held and while the computer lane's lock is taken; nothing on a parked Mac.
- Live on the mini: a run on main's tip, and on a real red one a repair coordinator and then green.

## Milestones

- [x] M1 · Independent plan review: its last two findings are in this version, checked again with the PR
- [x] M2 · (#6379) The lane, its tests, docs (`docs/workflow.md`, `docs/releasing.md`), independent PR review, landed, and the third LaunchAgent installed and seen running on the mini
- [x] M3 · Seen live: run, failure, repair, green (29 Dec: red at 01:23, green again at 01:41; many since)
