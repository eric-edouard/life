# The Mac never waits for an iPhone build, and its swaps can pause alone [DONE]

Created: 2026-12-22
Branch: t3/release-lanes

Goal (the owner, 22 Dec 2026, "let's do everything that you said"): agents stop queueing for his Mac to update; an
agent can ask for the Mac's update now, safely; and his Mac's swaps can pause alone, so he can test an update approved
from his phone on a public release (#4669), then follow main again.

## Now

- One LaunchAgent runs `tools/release-main.sh tick`, one release at a time. The phone starts at once and alone; the
  Mac waits for main to rest, and by then the phone holds the job: 30 to 60 min on 22 Dec, two hours at most since #4696.
  launchd starts no second run meanwhile, so nothing inside the script alone can fix it. A Mac swap takes about 5 min.
- `app.ts` then waits for the phone build's `heavy.sh` lock too, inside its own 45 min limit.
- An agent running `build-and-swap.sh` itself skips the release checks and the records, can delete another run's build
  folder, and can be killed with its turn while no Life.app is in place.
- `hold` stops every target, and so does the job's own hold when a rollback fails. On 22 Dec at 22:37 the phone's
  install page was unreachable (a VPN cut the tailnet): the phone's failed recovery held the Mac and the relays too.

## Decisions

- **D1 Two lanes, one script.** `tick` stays the computer lane (mac, push relay, web relay, crash watch), with today's
  LaunchAgent, `lock`, `main.seen`, `due.since` and `waiting`, so the installed plist stays valid. `tick phone` is the
  phone lane: a second LaunchAgent, `phone.lock`, `phone.waiting`. It keeps the 15 min spacing and #4709's offline
  guard, and needs no rest clock. Each lane's `pgrep` guard names only its own kind of build, and
  matches the program itself, not an agent's shell that merely mentions the path (it cost a tick on 22 Dec, 22:48).
- **D2 Life.app builds in their own `heavy.sh` lane, `mac`.** Today `app.ts` and the phone build share the `release`
  lane, which the phone holds for its whole run, so lanes alone would change nothing. `mac` pauses new default jobs as
  `release` does. It can overlap a phone compile that fell back to this Mac: most builds take 10 to 100 s, and each
  tick checks memory first.
- **D3 One checkout.** The phone lane holds the computer lane's lock (waiting up to 10 min for it) through the
  fast-forward and the checks, then frees it before it builds, so the checks never run twice at once and an old-format run mid phone build is respected. The computer lane never waits
  for the phone. A failed fast-forward is a failure off main, diverged from it, or stuck for 30 min; a failed check
  is a wait only if a pull moved the checkout to another commit of main.
- **D4 `now mac` only asks.** It writes main's sha to `mac.now` and runs `launchctl kickstart` (never `-k`), so an
  agent's death never interrupts a swap. A request skips the 10 min rest, for the Mac alone; the relays keep theirs.
  Checks, open turns, memory, holds and one failure per sha all stand. It goes once 15 min have passed since the last
  swap, so many agents asking never restart Life in a loop. It is dropped only when `mac.released` or `mac.failed`
  contains its sha; every wait keeps it. The command prints when it will go, or why it won't.
- **D5 Holds.** `hold "<reason>"` stops everything, as today. `hold <target> "<reason>"` writes `<target>.hold`.
  A failed recovery writes `<target>.recovery` and stops its lane, not the other. Bare `resume` clears the global hold
  and the recoveries, and names any target hold it leaves. `resume <target>` clears that target's own hold,
  `resume <target> recovery` its recovery alone, which is what the repair brief says. A held target is skipped before
  the silent "nothing to do" step.
- **D6 Pausing the Mac.** `build-and-swap.sh` reads the hold again right before the swap. `hold mac` waits out a swap
  already under way, then prints the commit the Mac runs: only a public release containing it may be installed, since an
  older app can't read newer data. A build stopped by the hold is a wait: no
  failure, mail or repair. `resume mac` forgets the last failure once and leaves a mark that makes the Mac due at an
  unchanged head, without the 10 min rest, but while main is still moving, never within 15 min of a swap. The first attempt drops the mark: after
  a failure the Mac follows the usual rules, at its next change on main.
- **D7 `install <mail-to>`** adds the phone agent, leaves an unchanged loaded agent alone, and refuses to replace a
  changed one while its lane is running.

## Not doing

A queue, a daemon, parallel relays, or a second checkout.

## Proof

Fixture tests through the real scripts, where `pgrep` answers for a live phone build:

- The Mac releases while the phone lane's lock and build are live. The phone waits for the computer lane's lock.
- `heavy.sh`: a `mac` job starts while `release` is held; a default job waits for `mac`.
- `now mac` skips the rest for the Mac alone; keeps its request through a busy turn; not within 15 min of a swap, held
  or failed at that sha; dropped once released.
- A Mac hold leaves the relay releasing and survives bare `resume` and a phone recovery; it stops a build at the swap with no
  failure, mail or repair;
  `resume mac` releases at an unchanged head,
  and a failure there is not retried.
- A failed phone recovery leaves the Mac releasing; a relay's still stops the web relay (`release-recovery-failed-holds`).
- A checkout locked or moved waits; diverged fails. An existing global `hold` still stops both lanes.

Live after landing: `install`, then a Mac swap in the log during a phone build.

## Milestones

- [x] Lanes, request, hold · R1 (#4714)
- [x] Landed, agents reinstalled, seen live · R2 (23 Dec 00:57: the Mac swapped to 3432925db during an iPhone build)
