# The Mac never waits for an iPhone build, and its swaps can pause alone [REVIEWING]

Created: 2026-12-22
Branch: t3/release-lanes

Goal (the owner, 22 Dec 2026, "let's do everything that you said"): agents stop queueing for his Mac to update; an
agent can ask for the Mac's update now, safely; and his Mac's swaps can pause alone, so he can test an update approved
from his phone on a public release (#4669), then follow main again.

## Now

- One LaunchAgent runs `tools/release-main.sh tick`, one release at a time. The phone starts at once and alone; the
  Mac waits for main to rest, and by then the phone holds the job: 30 to 60 min on 22 Dec, two hours at most since #4696.
  launchd starts no second run meanwhile, so nothing inside the script alone can fix it. A Mac swap takes about 5 min.
- An agent running `build-and-swap.sh` itself skips the release checks and the records, can delete another run's build
  folder, and can be killed with its turn while no Life.app is in place.
- `hold` stops every target, and so does the job's own hold when a rollback fails. On 22 Dec at 22:37 the phone's
  install page was unreachable (a VPN cut the tailnet): the phone's failed recovery held the Mac and the relays too.

## Decisions

- **D1 Two lanes, one script.** `tick` takes a lane: `phone` (the phone) or `computer` (mac, relay, web, the crash
  watch). Each has its own LaunchAgent, lock, `due.since` and `waiting` line. The phone lane keeps only its 15 min
  spacing; the computer lane keeps the 10 min rest and 15 min cap. The "phone alone" branch (`REST`) goes.
- **D2 The shared checkout.** Both lanes and the 5 min pull fast-forward it, so losing git's lock, or a checkout moved
  under the release checks, is a wait for the next tick, never a failure, mail or repair builder. Only a checkout off
  main or diverged from it fails.
- **D3 `release-main.sh now mac` only asks.** It writes a request and starts the computer lane through launchd; the job
  does the work, so an agent's death never interrupts a swap. The request skips the 10 min rest, nothing else: checks,
  open agent turns, memory, holds, one failure per sha all stand. Asking twice is one request. It says so at once when
  the Mac is up to date, held, or failed at that sha.
- **D4 `hold [target] "<reason>"`, `resume [target]`.** Without a target, all of them, as today. A held target keeps
  its last released sha, so resume brings it to main's head.

- **D5 A failed recovery holds its own lane.** The phone's holds the phone; the Mac's or a relay's holds the computer
  lane, as `release-recovery-failed-holds` proves today. The mail names what is held.

The offline guard of #4709 (the phone waits while this Mac is off the tailnet) lands first and moves into the phone lane.

## Not doing

A queue, a daemon, parallel relays, or a change to `build-and-swap.sh`, `swap-life.sh` or `heavy.sh`.

## Proof

- Fixture tests through the real script: a Mac landing is released while the phone lane's lock is live, and the
  reverse; `now mac` skips the rest and not a hold, a failed sha or an open turn; a held Mac leaves the relay and phone
  releasing, and resumes to head; a locked or moved checkout waits, a diverged one
  fails; a failed phone recovery leaves the Mac releasing.
- Live after landing: reinstall the agents, then a Mac swap in the log during a phone build.

## Milestones

- [ ] Lanes, request, hold · R1
- [ ] Landed, agents reinstalled, seen live · R2
